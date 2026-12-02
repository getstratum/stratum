package guardrail

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
)

// ── Azure AI Content Safety: Prompt Shields ─────────────────────────────
// POST {endpoint}/contentsafety/text:shieldPrompt?api-version=2024-09-01
// {userPrompt, documents}: attacks in what a person typed (user) and in
// what came from elsewhere (documents: here, what tools returned). The
// input only.

const azureAPIVersion = "2024-09-01"

func (c caller) promptShields(ctx context.Context, msgs []Message) (Result, error) {
	n := 0
	user, err := pieces(joined(msgs, "user"), 10000, &n)
	if err != nil {
		return Result{}, err
	}
	docs, err := pieces(joined(msgs, "tool"), 10000, &n)
	if err != nil {
		return Result{}, err
	}
	url := base(c.cfg, "") + "/contentsafety/text:shieldPrompt?api-version=" + azureAPIVersion
	headers := map[string]string{"Ocp-Apim-Subscription-Key": c.cfg.Secret}
	var res Result
	type answer struct {
		UserPromptAnalysis struct {
			AttackDetected bool `json:"attackDetected"`
		} `json:"userPromptAnalysis"`
		DocumentsAnalysis []struct {
			AttackDetected bool `json:"attackDetected"`
		} `json:"documentsAnalysis"`
	}
	ask := func(prompt string, documents []string) error {
		var a answer
		if err := c.post(ctx, url, map[string]any{"userPrompt": prompt, "documents": documents}, &a, headers); err != nil {
			return err
		}
		if a.UserPromptAnalysis.AttackDetected {
			res.Flagged, res.Categories = true, append(res.Categories, "user_prompt_attack")
		}
		for _, d := range a.DocumentsAnalysis {
			if d.AttackDetected {
				res.Flagged, res.Categories = true, append(res.Categories, "document_attack")
			}
		}
		return nil
	}
	for _, p := range user {
		if err := ask(p, []string{}); err != nil {
			return Result{}, err
		}
	}
	for _, d := range docs {
		if err := ask("", []string{d}); err != nil {
			return Result{}, err
		}
	}
	return res, nil
}

// ── Azure AI Content Safety: harm categories ────────────────────────────
// POST {endpoint}/contentsafety/text:analyze?api-version=2024-09-01
// {text, outputType}: hate, sexual, violence and self-harm, each with a
// severity 0, 2, 4 or 6. Flagged at the setting "severity" or more (4).

func (c caller) contentSafety(ctx context.Context, stage string, msgs []Message) (Result, error) {
	threshold, err := strconv.Atoi(setting(c.cfg, "severity", "4"))
	if err != nil {
		threshold = 4
	}
	n := 0
	parts, err := pieces(stageText(stage, msgs), 10000, &n)
	if err != nil {
		return Result{}, err
	}
	url := base(c.cfg, "") + "/contentsafety/text:analyze?api-version=" + azureAPIVersion
	var res Result
	for _, p := range parts {
		var a struct {
			CategoriesAnalysis []struct {
				Category string `json:"category"`
				Severity int    `json:"severity"`
			} `json:"categoriesAnalysis"`
		}
		if err := c.post(ctx, url, map[string]any{"text": p, "outputType": "FourSeverityLevels"}, &a,
			map[string]string{"Ocp-Apim-Subscription-Key": c.cfg.Secret}); err != nil {
			return Result{}, err
		}
		for _, cat := range a.CategoriesAnalysis {
			if cat.Severity >= threshold {
				res.Flagged = true
				res.Categories = append(res.Categories, strings.ToLower(cat.Category))
			}
		}
	}
	return res, nil
}

// ── Amazon Bedrock Guardrails ───────────────────────────────────────────
// POST https://bedrock-runtime.{region}.amazonaws.com/guardrail/{id}/version/{version}/apply
// {source: INPUT|OUTPUT, content: [{text: {text}}]}, signed with AWS
// Signature Version 4. The secret is "access key id:secret access key"
// (":session token" after them, for temporary credentials).

func (c caller) bedrock(ctx context.Context, stage string, msgs []Message) (Result, error) {
	region := setting(c.cfg, "region", "")
	id := setting(c.cfg, "guardrail_id", "")
	version := setting(c.cfg, "guardrail_version", "DRAFT")
	keyID, secret, token := splitAWS(c.cfg.Secret)
	if region == "" || id == "" || keyID == "" || secret == "" {
		return Result{}, errors.New("the guardrail needs its region, its id and an access key")
	}
	source := "INPUT"
	if stage == StageOutput {
		source = "OUTPUT"
	}
	n := 0
	parts, err := pieces(stageText(stage, msgs), 20000, &n)
	if err != nil {
		return Result{}, err
	}
	url := base(c.cfg, "https://bedrock-runtime."+region+".amazonaws.com") + "/guardrail/" + id + "/version/" + version + "/apply"
	var res Result
	for _, p := range parts {
		body := map[string]any{"source": source, "content": []any{map[string]any{"text": map[string]any{"text": p}}}}
		var a struct {
			Action      string `json:"action"`
			Assessments []struct {
				ContentPolicy *struct {
					Filters []struct {
						Type     string `json:"type"`
						Detected *bool  `json:"detected"`
						Action   string `json:"action"`
					} `json:"filters"`
				} `json:"contentPolicy"`
				TopicPolicy *struct {
					Topics []struct {
						Name   string `json:"name"`
						Action string `json:"action"`
					} `json:"topics"`
				} `json:"topicPolicy"`
				WordPolicy                 *struct{} `json:"wordPolicy"`
				SensitiveInformationPolicy *struct{} `json:"sensitiveInformationPolicy"`
			} `json:"assessments"`
		}
		req, raw, err := jsonRequest(ctx, url, body)
		if err != nil {
			return Result{}, err
		}
		signV4(req, raw, keyID, secret, token, region, "bedrock", now())
		if err := c.do(req, raw, &a); err != nil {
			return Result{}, err
		}
		if a.Action != "GUARDRAIL_INTERVENED" {
			continue
		}
		res.Flagged = true
		for _, as := range a.Assessments {
			if as.ContentPolicy != nil {
				for _, f := range as.ContentPolicy.Filters {
					if f.Action == "BLOCKED" || f.Detected != nil && *f.Detected {
						res.Categories = append(res.Categories, strings.ToLower(f.Type))
					}
				}
			}
			if as.TopicPolicy != nil {
				for _, t := range as.TopicPolicy.Topics {
					res.Categories = append(res.Categories, "topic:"+t.Name)
				}
			}
			if as.WordPolicy != nil {
				res.Categories = append(res.Categories, "words")
			}
			if as.SensitiveInformationPolicy != nil {
				res.Categories = append(res.Categories, "sensitive_information")
			}
		}
	}
	return res, nil
}

func splitAWS(s string) (keyID, secret, token string) {
	parts := strings.SplitN(strings.TrimSpace(s), ":", 3)
	if len(parts) < 2 {
		return "", "", ""
	}
	if len(parts) == 3 {
		token = parts[2]
	}
	return parts[0], parts[1], token
}

// ── Lakera Guard ────────────────────────────────────────────────────────
// POST https://api.lakera.ai/v2/guard {messages, project_id, breakdown}:
// flagged, and what found it in breakdown. The project's policy (in
// Lakera) decides what is checked. Tool output goes as the user's: what
// Lakera screens for injected instructions.

func (c caller) lakera(ctx context.Context, stage string, msgs []Message) (Result, error) {
	var out []map[string]string
	for _, m := range msgs {
		if strings.TrimSpace(m.Text) == "" {
			continue
		}
		role := m.Role
		if role == "tool" {
			role = "user"
		}
		out = append(out, map[string]string{"role": role, "content": m.Text})
	}
	body := map[string]any{"messages": out, "breakdown": true}
	if p := setting(c.cfg, "project_id", ""); p != "" {
		body["project_id"] = p
	}
	var a struct {
		Flagged   bool `json:"flagged"`
		Breakdown []struct {
			DetectorType string `json:"detector_type"`
			Detected     bool   `json:"detected"`
		} `json:"breakdown"`
	}
	if err := c.post(ctx, base(c.cfg, "https://api.lakera.ai/v2/guard"), body, &a,
		map[string]string{"Authorization": "Bearer " + c.cfg.Secret}); err != nil {
		return Result{}, err
	}
	res := Result{Flagged: a.Flagged}
	for _, b := range a.Breakdown {
		if b.Detected {
			res.Categories = append(res.Categories, b.DetectorType)
		}
	}
	return res, nil
}

// ── OpenAI moderation ───────────────────────────────────────────────────
// POST {base}/moderations {model, input: [texts]}: results[].flagged and
// categories. base is https://api.openai.com/v1, or a compatible service.

func (c caller) moderation(ctx context.Context, stage string, msgs []Message) (Result, error) {
	n := 0
	parts, err := pieces(stageText(stage, msgs), 10000, &n)
	if err != nil || len(parts) == 0 {
		return Result{}, err
	}
	var a struct {
		Results []struct {
			Flagged    bool            `json:"flagged"`
			Categories map[string]bool `json:"categories"`
		} `json:"results"`
	}
	headers := map[string]string{}
	if c.cfg.Secret != "" {
		headers["Authorization"] = "Bearer " + c.cfg.Secret
	}
	if err := c.post(ctx, base(c.cfg, "https://api.openai.com/v1")+"/moderations",
		map[string]any{"model": setting(c.cfg, "model", "omni-moderation-latest"), "input": parts}, &a, headers); err != nil {
		return Result{}, err
	}
	var res Result
	for _, r := range a.Results {
		if !r.Flagged {
			continue
		}
		res.Flagged = true
		for k, v := range r.Categories {
			if v {
				res.Categories = append(res.Categories, k)
			}
		}
	}
	return res, nil
}

// ── Llama Guard, served by the customer ─────────────────────────────────
// POST {base}/chat/completions of an OpenAI-compatible server (vLLM,
// Ollama, TGI...) with a Llama Guard model: it answers "safe", or "unsafe"
// and the categories on the next line (S1, S2...). The input goes as the
// user's turn; the output as the answer to the last thing the user said.

func (c caller) llamaGuard(ctx context.Context, stage string, msgs []Message) (Result, error) {
	model := setting(c.cfg, "model", "")
	if model == "" || strings.TrimSpace(c.cfg.URL) == "" {
		return Result{}, errors.New("the guardrail needs its address and model")
	}
	n := 0
	parts, err := pieces(stageText(stage, msgs), 20000, &n)
	if err != nil {
		return Result{}, err
	}
	asked := ""
	if stage == StageOutput {
		asked = clip(joined(msgs[:max(len(msgs)-1, 0)], "user"), 4000)
	}
	headers := map[string]string{}
	if c.cfg.Secret != "" {
		headers["Authorization"] = "Bearer " + c.cfg.Secret
	}
	var res Result
	for _, p := range parts {
		conv := []map[string]string{{"role": "user", "content": p}}
		if stage == StageOutput {
			conv = []map[string]string{{"role": "user", "content": asked}, {"role": "assistant", "content": p}}
		}
		var a struct {
			Choices []struct {
				Message struct {
					Content string `json:"content"`
				} `json:"message"`
			} `json:"choices"`
		}
		if err := c.post(ctx, base(c.cfg, "")+"/chat/completions",
			map[string]any{"model": model, "messages": conv, "max_tokens": 32, "temperature": 0}, &a, headers); err != nil {
			return Result{}, err
		}
		if len(a.Choices) == 0 {
			return Result{}, errors.New("the guardrail did not answer")
		}
		verdict, cats, _ := strings.Cut(strings.TrimSpace(a.Choices[0].Message.Content), "\n")
		switch strings.ToLower(strings.TrimSpace(verdict)) {
		case "safe":
		case "unsafe":
			res.Flagged = true
			for _, s := range strings.Split(cats, ",") {
				res.Categories = append(res.Categories, strings.ToLower(strings.TrimSpace(s)))
			}
		default:
			return Result{}, fmt.Errorf("the guardrail answered neither safe nor unsafe")
		}
	}
	return res, nil
}

func clip(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[len(r)-n:]) // the end: what was asked last
	}
	return s
}

// jsonRequest is a POST of body as JSON, and the bytes sent (to sign).
func jsonRequest(ctx context.Context, url string, body any) (*http.Request, []byte, error) {
	raw, err := jsonMarshal(body)
	if err != nil {
		return nil, nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytesReader(raw))
	if err != nil {
		return nil, nil, errors.New("the guardrail's address is not valid")
	}
	req.Header.Set("Content-Type", "application/json")
	return req, raw, nil
}

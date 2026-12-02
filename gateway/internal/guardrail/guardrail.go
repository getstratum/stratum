// Package guardrail asks external guardrails about what goes to a model and
// what comes back (ADR-0024): Azure AI Content Safety (Prompt Shields and
// harm categories), Amazon Bedrock Guardrails, Lakera Guard, the OpenAI
// moderation API, and Llama Guard served by the customer behind an
// OpenAI-compatible API.
//
// The gateway's other checks see no text outside the gateway (PII and DLP
// run in it; decision services get a hash). A guardrail is the one place
// where text leaves for someone else, so it is the organization's choice,
// per policy, and the console says where each one sends it. Llama Guard on
// the customer's own servers keeps it inside.
//
// Each kind takes the conversation as role and text and answers whether it
// is flagged and why (categories). A text longer than a service takes is
// sent in pieces, at most MaxPieces; longer than that is an error, so a
// long request cannot slip past by its length.
package guardrail

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

// The kinds.
const (
	KindAzurePromptShields  = "azure_prompt_shields"
	KindAzureContentSafety  = "azure_content_safety"
	KindAWSBedrock          = "aws_bedrock"
	KindLakera              = "lakera"
	KindOpenAIModeration    = "openai_moderation"
	KindLlamaGuard          = "llama_guard"
	StageInput, StageOutput = "input", "output"
)

// MaxPieces a text is split into for one guardrail; more is an error.
const MaxPieces = 10

const maxAnswer = 1 << 20

// Config is one guardrail of the organization, as the console sends it.
type Config struct {
	Name, Kind, URL string
	Secret          string
	Settings        map[string]string
	Timeout         time.Duration
	FailClosed      bool
}

// Message is one turn of the conversation: system, user, assistant or tool
// (what a tool returned: where injected instructions usually come from).
type Message struct {
	Role, Text string
}

// Result is a guardrail's answer.
type Result struct {
	Flagged    bool
	Categories []string // what it found, in its own words, when it says
}

// ErrTooLarge: more text than MaxPieces pieces.
var ErrTooLarge = errors.New("too much text for the guardrail")

// Supports says whether a kind checks a stage.
func Supports(kind, stage string) bool {
	switch kind {
	case KindAzurePromptShields:
		return stage == StageInput // attacks in prompts and documents
	case KindAzureContentSafety, KindAWSBedrock, KindLakera, KindOpenAIModeration, KindLlamaGuard:
		return stage == StageInput || stage == StageOutput
	}
	return false
}

// Check asks cfg about msgs. For StageOutput, the last message is the
// model's answer and the ones before it, if any, what it answered.
func Check(ctx context.Context, client *http.Client, cfg Config, stage string, msgs []Message) (Result, error) {
	if cfg.Timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, cfg.Timeout)
		defer cancel()
	}
	c := caller{client: client, cfg: cfg}
	var res Result
	var err error
	switch cfg.Kind {
	case KindAzurePromptShields:
		res, err = c.promptShields(ctx, msgs)
	case KindAzureContentSafety:
		res, err = c.contentSafety(ctx, stage, msgs)
	case KindAWSBedrock:
		res, err = c.bedrock(ctx, stage, msgs)
	case KindLakera:
		res, err = c.lakera(ctx, stage, msgs)
	case KindOpenAIModeration:
		res, err = c.moderation(ctx, stage, msgs)
	case KindLlamaGuard:
		res, err = c.llamaGuard(ctx, stage, msgs)
	default:
		return Result{}, fmt.Errorf("unknown kind %q", cfg.Kind)
	}
	res.Categories = unique(res.Categories)
	return res, err
}

type caller struct {
	client *http.Client
	cfg    Config
}

// post sends body as JSON and decodes the answer into out.
func (c caller) post(ctx context.Context, url string, body any, out any, headers map[string]string) error {
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(raw))
	if err != nil {
		return errors.New("the guardrail's address is not valid")
	}
	req.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	return c.do(req, raw, out)
}

func (c caller) do(req *http.Request, _ []byte, out any) error {
	res, err := c.client.Do(req)
	if err != nil {
		if req.Context().Err() != nil {
			return errors.New("the guardrail did not answer in time")
		}
		return errors.New("the guardrail could not be reached")
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, maxAnswer))
	if err != nil {
		return errors.New("the guardrail's answer could not be read")
	}
	if res.StatusCode >= 300 {
		return fmt.Errorf("the guardrail answered %d", res.StatusCode)
	}
	if json.Unmarshal(data, out) != nil {
		return errors.New("the guardrail's answer is not what was expected")
	}
	return nil
}

// pieces splits s into parts of at most n characters; ErrTooLarge past
// MaxPieces in all (count: the pieces already taken).
func pieces(s string, n int, count *int) ([]string, error) {
	var out []string
	for s != "" {
		if *count >= MaxPieces {
			return nil, ErrTooLarge
		}
		cut := len(s)
		if utf8.RuneCountInString(s) > n {
			cut = 0
			for i := 0; i < n; i++ {
				_, size := utf8.DecodeRuneInString(s[cut:])
				cut += size
			}
		}
		out = append(out, s[:cut])
		s = s[cut:]
		*count++
	}
	return out, nil
}

// joined is the text of the messages with the given roles (all, with none).
func joined(msgs []Message, roles ...string) string {
	var b strings.Builder
	for _, m := range msgs {
		if len(roles) > 0 && !contains(roles, m.Role) || strings.TrimSpace(m.Text) == "" {
			continue
		}
		if b.Len() > 0 {
			b.WriteString("\n\n")
		}
		b.WriteString(m.Text)
	}
	return b.String()
}

// stageText: for the input, the whole conversation; for the output, the
// answer (the last message).
func stageText(stage string, msgs []Message) string {
	if stage == StageOutput {
		if len(msgs) == 0 {
			return ""
		}
		return msgs[len(msgs)-1].Text
	}
	return joined(msgs)
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

func unique(in []string) []string {
	var out []string
	for _, s := range in {
		if s = strings.TrimSpace(s); s != "" && !contains(out, s) {
			out = append(out, s)
		}
	}
	return out
}

func setting(cfg Config, key, def string) string {
	if v := strings.TrimSpace(cfg.Settings[key]); v != "" {
		return v
	}
	return def
}

func base(cfg Config, def string) string {
	u := strings.TrimSpace(cfg.URL)
	if u == "" {
		u = def
	}
	return strings.TrimRight(u, "/")
}

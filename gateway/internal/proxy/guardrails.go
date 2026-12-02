package proxy

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"

	"github.com/getstratum/stratum/gateway/internal/guardrail"
	"github.com/getstratum/stratum/gateway/internal/policy"
	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

// External guardrails (ADR-0024): what a policy's guardrails say about the
// text that goes to a model (input), after PII and DLP so they see it
// redacted, and before the decision services; and about a model's answer
// (output), when it is not streamed. All of a stage's guardrails are asked
// at once; in the policy's order, the first that blocks decides.
//
// A flagged request a guardrail only logs goes on with the label
// guardrail_flagged and, in its content flags, guardrail_<name>. One that
// did not answer: refused (503 guardrail_unavailable) if it fails closed,
// otherwise on with guardrail_skipped. A streamed answer is not checked
// (guardrail_output_unchecked): it reaches the client as it comes.

// guardrailOp: the operations whose text guardrails read.
func guardrailOp(op string) bool {
	return op == "chat" || op == "text_completion" || op == "generate_content"
}

// usesFor: the policy's guardrails for a stage.
func usesFor(pol snapshot.Policy, stage string) []snapshot.GuardrailUse {
	var out []snapshot.GuardrailUse
	for _, u := range pol.Guardrails {
		if u.Stage == stage {
			out = append(out, u)
		}
	}
	return out
}

// requestMessages: the conversation in the body as it goes to the provider.
func requestMessages(final []byte) []guardrail.Message {
	var body map[string]any
	if json.Unmarshal(final, &body) != nil {
		return nil
	}
	return guardrail.FromRequest(body)
}

// guard asks the stage's guardrails about msgs: the labels and content
// flags to add, or why the request is refused.
func (h *Handler) guard(ctx context.Context, snap *snapshot.Snapshot, uses []snapshot.GuardrailUse, stage string,
	msgs []guardrail.Message) (labels, flags []string, v *policy.Violation) {
	if len(uses) == 0 || len(msgs) == 0 {
		return nil, nil, nil
	}
	type answer struct {
		cfg guardrail.Config
		res guardrail.Result
		err error
	}
	answers := make([]answer, len(uses))
	var wg sync.WaitGroup
	for i, u := range uses {
		cfg, ok := snap.Guardrail(u.Name)
		answers[i].cfg = cfg
		if !ok {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			answers[i].res, answers[i].err = guardrail.Check(ctx, h.Client, cfg, stage, msgs)
		}()
	}
	wg.Wait()
	for i, u := range uses {
		a := answers[i]
		if a.cfg.Name == "" {
			continue
		}
		h.Metrics.GuardrailChecks.Add(1)
		switch {
		case a.err != nil:
			h.Metrics.GuardrailErrors.Add(1)
			h.Log.Warn("guardrail did not answer", "guardrail", a.cfg.Name, "stage", stage, "error", a.err.Error())
			if a.cfg.FailClosed {
				return labels, flags, &policy.Violation{Status: http.StatusServiceUnavailable, Code: "guardrail_unavailable",
					Message: "the guardrail " + a.cfg.Name + " did not answer, and this organization refuses what it cannot check"}
			}
			labels = append(labels, "guardrail_skipped")
		case a.res.Flagged:
			h.Metrics.GuardrailFlagged.Add(1)
			flags = append(flags, "guardrail_"+a.cfg.Name)
			if !u.Block {
				labels = append(labels, "guardrail_flagged")
				continue
			}
			why := ""
			if len(a.res.Categories) > 0 {
				why = " (" + strings.Join(a.res.Categories, ", ") + ")"
			}
			if stage == guardrail.StageOutput {
				return labels, flags, &policy.Violation{Status: http.StatusForbidden, Code: "guardrail_blocked_output",
					Message: "the model's answer was withheld: the guardrail " + a.cfg.Name + " flagged it" + why}
			}
			return labels, flags, &policy.Violation{Status: http.StatusForbidden, Code: "guardrail_blocked",
				Message: "request blocked by the guardrail " + a.cfg.Name + why}
		}
	}
	return labels, flags, nil
}

// guardOutput reads an answer that was not streamed and asks the output
// guardrails about it. done: it answered the client itself (a refusal, or
// the answer). Otherwise body is what is left to pass on: an answer too
// large to hold goes as it comes, unchecked.
func (h *Handler) guardOutput(w http.ResponseWriter, r *http.Request, rec *record, res *http.Response, rt *route,
	snap *snapshot.Snapshot, uses []snapshot.GuardrailUse, asked []guardrail.Message) (usage Usage, body io.Reader, done bool) {
	raw, err := io.ReadAll(io.LimitReader(res.Body, maxBufferBody+1))
	if err != nil || len(raw) > maxBufferBody {
		rec.labels = mergeLabels(rec.labels, []string{"guardrail_output_unchecked"})
		return Usage{}, io.MultiReader(bytes.NewReader(raw), res.Body), false
	}
	parseBodyUsage(raw, rt.kind, &usage)
	answer := guardrail.FromResponse(raw)
	var labels, flags []string
	var v *policy.Violation
	if strings.TrimSpace(answer) != "" {
		var msgs []guardrail.Message
		for _, m := range asked {
			if m.Role == "user" {
				msgs = append(msgs, m)
			}
		}
		msgs = append(msgs, guardrail.Message{Role: "assistant", Text: answer})
		labels, flags, v = h.guard(r.Context(), snap, uses, guardrail.StageOutput, msgs)
	}
	rec.labels = mergeLabels(rec.labels, labels)
	rec.piiTypes = append(rec.piiTypes, flags...)
	rec.upStatus = res.StatusCode
	if v != nil {
		h.fail(w, rec, v)
		return usage, nil, true
	}
	copyResponseHeaders(w.Header(), res.Header)
	w.WriteHeader(res.StatusCode)
	rec.status, rec.reason = res.StatusCode, "ok"
	w.Write(raw)
	return usage, nil, true
}

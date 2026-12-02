package proxy

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/getstratum/stratum/gateway/internal/guardrail"
	"github.com/getstratum/stratum/gateway/internal/policy"
	"github.com/getstratum/stratum/gateway/internal/provider"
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
// otherwise on with guardrail_skipped. A streamed answer is checked in
// parts as it comes (guardStream, below).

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

// ── A streamed answer, checked in parts ────────────────────────────────
//
// With a guardrail that blocks answers, the gateway holds the events of a
// streamed answer until the text they carry reaches a window
// (GuardStreamChars, 500 characters; the first one smaller, 120, so the
// answer starts sooner), asks the output guardrails about it, and releases
// them. The question carries the end of the text checked before (200
// characters), so what is split between two windows is still read
// together. A flagged window is never released: the client gets an error
// event in its API's format instead, and the stream ends. Events without
// text (a role, a tool call, usage) wait in order with the rest.
//
// With guardrails that only log, nothing is held: the stream goes as it
// comes and the whole answer is checked once at its end.

const (
	firstStreamWindow = 120
	streamOverlap     = 200
	maxStreamEvent    = 4 << 20
)

// watchedReader resets the idle watchdog on each read.
type watchedReader struct {
	r     io.Reader
	reset func()
}

func (w *watchedReader) Read(p []byte) (int, error) {
	n, err := w.r.Read(p)
	if n > 0 {
		w.reset()
	}
	return n, err
}

func userMessages(asked []guardrail.Message) []guardrail.Message {
	var out []guardrail.Message
	for _, m := range asked {
		if m.Role == "user" {
			out = append(out, m)
		}
	}
	return out
}

func tail(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[len(r)-n:])
	}
	return s
}

// guardStream passes a streamed answer on as the output guardrails allow
// (see above). v: the guardrail that stopped it.
func (h *Handler) guardStream(r *http.Request, w http.ResponseWriter, rec *record, body io.Reader, cancel func(), rt *route,
	snap *snapshot.Snapshot, uses []snapshot.GuardrailUse, asked []guardrail.Message) (usage Usage, v *policy.Violation, err error) {
	held := false
	for _, u := range uses {
		held = held || u.Block
	}
	window := h.GuardStreamChars
	if window <= 0 {
		window = 500
	}
	var idleFired atomic.Bool
	watchdog := time.AfterFunc(h.StreamIdleTimeout, func() {
		idleFired.Store(true)
		cancel()
	})
	defer watchdog.Stop()
	br := bufio.NewReaderSize(&watchedReader{r: body, reset: func() { watchdog.Reset(h.StreamIdleTimeout) }}, 64<<10)
	flusher, _ := w.(http.Flusher)

	users := userMessages(asked)
	var labels, flags []string
	defer func() {
		rec.labels = mergeLabels(rec.labels, labels)
		for _, f := range flags {
			if !slices.Contains(rec.piiTypes, f) {
				rec.piiTypes = append(rec.piiTypes, f)
			}
		}
	}()
	check := func(text string) *policy.Violation {
		msgs := append(slices.Clone(users), guardrail.Message{Role: "assistant", Text: text})
		l, f, v := h.guard(r.Context(), snap, uses, guardrail.StageOutput, msgs)
		labels, flags = append(labels, l...), append(flags, f...)
		return v
	}
	write := func(b []byte) error {
		if len(b) == 0 {
			return nil
		}
		if _, err := w.Write(b); err != nil {
			return err
		}
		if flusher != nil {
			flusher.Flush()
		}
		return nil
	}

	var (
		pending, event bytes.Buffer
		data           [][]byte
		text, all      strings.Builder
		prev           string
		checked        int
	)
	// One event read: held, or written.
	handle := func() (*policy.Violation, error) {
		delta := guardrail.FromStreamEvent(bytes.Join(data, []byte("\n")))
		defer func() { event.Reset(); data = nil }()
		if !held {
			all.WriteString(delta)
			return nil, write(event.Bytes())
		}
		pending.Write(event.Bytes())
		text.WriteString(delta)
		limit := window
		if checked == 0 {
			limit = min(firstStreamWindow, window)
		}
		if utf8.RuneCountInString(text.String()) < limit {
			return nil, nil
		}
		part := prev + text.String()
		checked++
		if v := check(part); v != nil {
			return v, nil
		}
		prev = tail(part, streamOverlap)
		text.Reset()
		err := write(pending.Bytes())
		pending.Reset()
		return nil, err
	}
	stop := func(v *policy.Violation) (Usage, *policy.Violation, error) {
		write(streamError(rt, v))
		cancel()
		return usage, v, nil
	}

	for {
		line, rerr := br.ReadBytes('\n')
		if len(line) > 0 {
			event.Write(line)
			trimmed := bytes.TrimRight(line, "\r\n")
			if d, ok := bytes.CutPrefix(trimmed, []byte("data:")); ok {
				data = append(data, bytes.TrimPrefix(d, []byte(" ")))
				parseSSELine(trimmed, rt.kind, &usage)
			}
			switch {
			case len(trimmed) == 0:
				v, werr := handle()
				if v != nil {
					return stop(v)
				}
				if werr != nil {
					return usage, nil, werr
				}
			case event.Len() > maxStreamEvent:
				// Not server-sent events as expected: let the rest go as
				// it comes, unchecked.
				labels = append(labels, "guardrail_output_unchecked")
				if err := write(append(pending.Bytes(), event.Bytes()...)); err != nil {
					return usage, nil, err
				}
				pending.Reset()
				event.Reset()
				_, err := io.Copy(w, br)
				return usage, nil, err
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			if idleFired.Load() {
				return usage, nil, errIdle
			}
			return usage, nil, rerr
		}
	}
	if event.Len() > 0 { // the last event, without its blank line
		if v, werr := handle(); v != nil {
			return stop(v)
		} else if werr != nil {
			return usage, nil, werr
		}
	}
	if held {
		if strings.TrimSpace(text.String()) != "" {
			if v := check(prev + text.String()); v != nil {
				return stop(v)
			}
		}
		return usage, nil, write(pending.Bytes())
	}
	// Only logged: the whole answer, once it went. A guardrail that did
	// not answer cannot refuse what already reached the client.
	if strings.TrimSpace(all.String()) != "" {
		check(all.String())
	}
	return usage, nil, nil
}

// streamError is what ends a stream a guardrail stopped, in the format the
// client's SDK reads as an error.
func streamError(rt *route, v *policy.Violation) []byte {
	var event string
	var body any
	switch {
	case rt.kind == provider.KindAnthropic:
		event = "error"
		body = map[string]any{"type": "error", "error": map[string]any{"type": "stratum_error", "message": v.Message}}
	case strings.HasSuffix(strings.TrimSuffix(rt.path, "/"), "responses"):
		event = "error"
		body = map[string]any{"type": "error", "code": v.Code, "message": v.Message, "param": nil}
	case strings.Contains(rt.path, ":streamGenerateContent"):
		body = map[string]any{"error": map[string]any{"code": v.Status, "message": v.Message, "status": "PERMISSION_DENIED"}}
	default:
		body = map[string]any{"error": map[string]any{"message": v.Message, "type": "stratum_error", "code": v.Code}}
	}
	b, _ := json.Marshal(body)
	out := "data: " + string(b) + "\n\n"
	if event != "" {
		out = "event: " + event + "\n" + out
	}
	return []byte(out)
}

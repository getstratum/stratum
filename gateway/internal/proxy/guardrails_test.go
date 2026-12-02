package proxy

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

// moderator is an OpenAI-compatible moderation service: it flags any text
// with ATAQUE, and keeps what it was asked.
type moderator struct {
	mu   sync.Mutex
	seen []string
}

func (m *moderator) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Input []string `json:"input"`
	}
	json.NewDecoder(r.Body).Decode(&body)
	m.mu.Lock()
	m.seen = append(m.seen, strings.Join(body.Input, ""))
	m.mu.Unlock()
	var results []any
	for _, in := range body.Input {
		flagged := strings.Contains(in, "ATAQUE")
		results = append(results, map[string]any{"flagged": flagged, "categories": map[string]any{"violence": flagged}})
	}
	json.NewEncoder(w).Encode(map[string]any{"results": results})
}

func (m *moderator) last() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.seen) == 0 {
		return ""
	}
	return m.seen[len(m.seen)-1]
}

// guardEnv: the gateway with the guardrail "mod" at url, used by the
// policy as uses says.
func guardEnv(t *testing.T, uses, url string, failClosed bool) *env {
	t.Helper()
	pol := strings.Replace(allowAll, `"pii_action"`, `"guardrails":`+uses+`,"pii_action"`, 1)
	e := newEnv(t, pol, time.Minute)
	st, err := e.h.Holder.State().Apply(&snapshot.SyncResponse{CurrentVersion: 4, Guardrails: []snapshot.WireGuardrail{
		{Name: "mod", Kind: "openai_moderation", URL: url, Secret: "sk-mod", TimeoutMs: 500, FailClosed: failClosed},
	}}, false)
	if err != nil {
		t.Fatal(err)
	}
	e.h.Holder.Store(st, snapshot.Build(st, time.Now()))
	return e
}

func modService(t *testing.T) (*moderator, string) {
	m := &moderator{}
	srv := httptest.NewServer(m)
	t.Cleanup(srv.Close)
	return m, srv.URL
}

func chatBody(text string) string {
	b, _ := json.Marshal(text)
	return `{"model":"openai/gpt-4o","messages":[{"role":"user","content":` + string(b) + `}]}`
}

func TestGuardrailBlocksTheInput(t *testing.T) {
	mod, url := modService(t)
	e := guardEnv(t, `[{"name":"mod","stage":"input","action":"block"}]`, url, false)
	e.up.raw = nil
	res := e.post("/v1/chat/completions", devKey, chatBody("un ATAQUE"))
	if res.StatusCode != 403 || errCode(t, res) != "guardrail_blocked" {
		t.Fatalf("status %d", res.StatusCode)
	}
	if e.up.raw != nil {
		t.Error("a blocked request reached the provider")
	}
	got := e.usage.wait(t, 1)
	if len(got) != 1 || got[0].Reason != "guardrail_blocked" || strings.Join(got[0].ContentFlags, ",") != "guardrail_mod" {
		t.Errorf("usage %+v", got)
	}
	// After PII and DLP: the guardrail sees the text redacted.
	if res := e.post("/v1/chat/completions", devKey, chatBody("escribe a ana@acme.com")); res.StatusCode != 200 {
		t.Fatalf("clean: %d", res.StatusCode)
	}
	if s := mod.last(); strings.Contains(s, "ana@acme.com") || !strings.Contains(s, "[REDACTED:EMAIL]") {
		t.Errorf("the guardrail saw %q", s)
	}
	if e.m.GuardrailChecks.Load() != 2 || e.m.GuardrailFlagged.Load() != 1 {
		t.Errorf("metrics %d %d", e.m.GuardrailChecks.Load(), e.m.GuardrailFlagged.Load())
	}
}

func TestGuardrailOnTheAnswer(t *testing.T) {
	_, url := modService(t)
	answer := func(text string) func(w http.ResponseWriter, r *http.Request) {
		return func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			b, _ := json.Marshal(text)
			io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":`+string(b)+`}}],"usage":{"prompt_tokens":11,"completion_tokens":7}}`)
		}
	}
	// Block: the answer is withheld; its tokens still count.
	e := guardEnv(t, `[{"name":"mod","stage":"output","action":"block"}]`, url, false)
	e.up.handler = answer("un ATAQUE")
	res := e.post("/v1/chat/completions", devKey, chatBody("hola"))
	if res.StatusCode != 403 || errCode(t, res) != "guardrail_blocked_output" {
		t.Fatalf("blocked answer: %d", res.StatusCode)
	}
	if got := e.usage.wait(t, 1); len(got) != 1 || got[0].TokensIn != 11 || got[0].TokensOut != 7 {
		t.Errorf("usage %+v", got)
	}
	// Log: the answer goes, labeled.
	e = guardEnv(t, `[{"name":"mod","stage":"output","action":"log"}]`, url, false)
	e.up.handler = answer("un ATAQUE")
	res = e.post("/v1/chat/completions", devKey, chatBody("hola"))
	raw, _ := io.ReadAll(res.Body)
	if res.StatusCode != 200 || !strings.Contains(string(raw), "un ATAQUE") || res.Header.Get("Content-Type") != "application/json" {
		t.Fatalf("logged answer: %d %s", res.StatusCode, raw)
	}
	if got := e.usage.wait(t, 1); len(got) != 1 || strings.Join(got[0].Labels, ",") != "guardrail_flagged" || got[0].TokensOut != 7 {
		t.Errorf("usage %+v", got)
	}
	// Streamed: not checked, and said so.
	e = guardEnv(t, `[{"name":"mod","stage":"output","action":"block"}]`, url, false)
	res = e.post("/v1/chat/completions", devKey, `{"model":"openai/gpt-4o","stream":true,"messages":[{"role":"user","content":"hola"}]}`)
	if res.StatusCode != 200 {
		t.Fatalf("stream: %d", res.StatusCode)
	}
	if got := e.usage.wait(t, 1); len(got) != 1 || strings.Join(got[0].Labels, ",") != "guardrail_output_unchecked" {
		t.Errorf("usage %+v", got)
	}
}

func TestAGuardrailThatDoesNotAnswer(t *testing.T) {
	down := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(500) }))
	down.Close()
	uses := `[{"name":"mod","stage":"input","action":"block"}]`
	e := guardEnv(t, uses, down.URL, true)
	if res := e.post("/v1/chat/completions", devKey, chatBody("hola")); res.StatusCode != 503 || errCode(t, res) != "guardrail_unavailable" {
		t.Fatalf("closed: %d", res.StatusCode)
	}
	e = guardEnv(t, uses, down.URL, false)
	if res := e.post("/v1/chat/completions", devKey, chatBody("hola")); res.StatusCode != 200 {
		t.Fatalf("open: %d", res.StatusCode)
	}
	if got := e.usage.wait(t, 1); len(got) != 1 || strings.Join(got[0].Labels, ",") != "guardrail_skipped" {
		t.Errorf("usage %+v", got)
	}
	if e.m.GuardrailErrors.Load() != 1 {
		t.Errorf("errors %d", e.m.GuardrailErrors.Load())
	}
}

func TestGuardrailsLookOnlyAtText(t *testing.T) {
	mod, url := modService(t)
	e := guardEnv(t, `[{"name":"mod","stage":"input","action":"block"}]`, url, true)
	// An embedding is not a conversation: not checked.
	if res := e.post("/v1/embeddings", devKey, `{"model":"openai/text-embedding-3-small","input":"un ATAQUE"}`); res.StatusCode != 200 {
		t.Fatalf("embeddings: %d", res.StatusCode)
	}
	if mod.last() != "" {
		t.Error("an embedding went to the guardrail")
	}
}

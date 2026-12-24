package proxy

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

const fallbackPolicy = `{"id":"p","team_id":"t1","version":1,"allow_all_models":true,"fallback_same_model":true}`

// sameModels gives the catalog's same_model to openai/gpt-x (alias
// gpt-x-latest) and groq/llama-x, and any extra sync fields.
func sameModels(t *testing.T, e *env, extra string) *upstream {
	t.Helper()
	up2 := withAliases(t, e, `[]`)
	delta := `{"current_version": 5, "models": [
	    {"provider":"openai","id":"gpt-x","same_model":"m1","aliases":["gpt-x-latest"]},
	    {"provider":"groq","id":"llama-x","same_model":"m1"},
	    {"provider":"anthropic","id":"claude-y","same_model":"m2"}]` + extra + `}`
	var resp snapshot.SyncResponse
	if err := json.Unmarshal([]byte(delta), &resp); err != nil {
		t.Fatal(err)
	}
	st, err := e.h.Holder.State().Apply(&resp, false)
	if err != nil {
		t.Fatal(err)
	}
	e.h.Holder.Store(st, snapshot.Build(st, time.Now()))
	return up2
}

func failing(e *env, status int) {
	e.up.handler = func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		io.WriteString(w, `{"error":{"message":"no"}}`)
	}
}

func TestSameModelAtAnotherProvider(t *testing.T) {
	e := newEnv(t, fallbackPolicy, time.Minute)
	up2 := sameModels(t, e, "")
	failing(e, http.StatusServiceUnavailable)
	res := e.post("/v1/chat/completions", devKey, `{"model":"openai/gpt-x-latest","messages":[{"role":"user","content":"hola"}]}`)
	if res.StatusCode != 200 || res.Header.Get("X-Stratum-Routed-To") != "groq/llama-x" {
		t.Fatalf("status %d, routed to %q", res.StatusCode, res.Header.Get("X-Stratum-Routed-To"))
	}
	if up2.body["model"] != "llama-x" {
		t.Errorf("second provider got model %v", up2.body["model"])
	}
	got := e.usage.wait(t, 1)
	if len(got) != 1 || got[0].Provider != "groq" || got[0].Model != "llama-x" || strings.Join(got[0].Labels, ",") != "routed_fallback" {
		t.Errorf("usage %+v", got)
	}
	if n := e.m.SameModelFallbacks.Load(); n != 1 {
		t.Errorf("same model fallbacks %d", n)
	}

	// Answered by its own provider: nothing changes but the header.
	e.up.handler = func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"id":"x","choices":[],"usage":{"prompt_tokens":1,"completion_tokens":1}}`)
	}
	res = e.post("/v1/chat/completions", devKey, `{"model":"openai/gpt-x","messages":[{"role":"user","content":"hola"}]}`)
	if res.StatusCode != 200 || res.Header.Get("X-Stratum-Routed-To") != "openai/gpt-x" {
		t.Fatalf("status %d, routed to %q", res.StatusCode, res.Header.Get("X-Stratum-Routed-To"))
	}
}

func TestSameModelOnlyWhenThePolicySaysSo(t *testing.T) {
	cases := map[string]string{
		"off": `{"id":"p","team_id":"t1","version":1,"allow_all_models":true}`,
		// The policy allows only the model asked: the other is not allowed.
		"model not allowed": `{"id":"p","team_id":"t1","version":1,"allowed_models":["openai/gpt-x-latest"],"fallback_same_model":true}`,
		// Only providers marked ZDR: groq is not.
		"terms": `{"id":"p","team_id":"t1","version":1,"allow_all_models":true,"fallback_same_model":true,"require_zdr":true}`,
	}
	for name, pol := range cases {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t, pol, time.Minute)
			extra := ""
			if name == "terms" {
				extra = `, "provider_configs": [{"id":"oa","provider":"openai","api_key":"sk-up","base_url":"` + openaiBase(e) + `","enabled":true,"version":6,"revoked":false,"zdr":true}]`
			}
			up2 := sameModels(t, e, extra)
			failing(e, http.StatusServiceUnavailable)
			res := e.post("/v1/chat/completions", devKey, `{"model":"openai/gpt-x-latest","messages":[]}`)
			if res.StatusCode != 503 || up2.body != nil || res.Header.Get("X-Stratum-Routed-To") != "" {
				t.Errorf("status %d, second got %v, routed to %q", res.StatusCode, up2.body, res.Header.Get("X-Stratum-Routed-To"))
			}
		})
	}
}

func TestSameModelNotOnTheRequestsOwnErrors(t *testing.T) {
	e := newEnv(t, fallbackPolicy, time.Minute)
	up2 := sameModels(t, e, "")
	failing(e, http.StatusBadRequest)
	res := e.post("/v1/chat/completions", devKey, `{"model":"openai/gpt-x","messages":[]}`)
	if res.StatusCode != 400 || up2.body != nil {
		t.Errorf("status %d, second got %v", res.StatusCode, up2.body)
	}
	// /proxy/{provider}/... names its provider: no fallback either.
	failing(e, http.StatusServiceUnavailable)
	res = e.post("/proxy/openai/v1/chat/completions", devKey, `{"model":"gpt-x","messages":[]}`)
	if res.StatusCode != 503 || up2.body != nil {
		t.Errorf("explicit: status %d, second got %v", res.StatusCode, up2.body)
	}
	// A model with no other provider: none.
	res = e.post("/v1/messages", devKey, `{"model":"anthropic/claude-y","max_tokens":5,"messages":[]}`)
	if res.StatusCode != 503 {
		t.Errorf("single provider: status %d", res.StatusCode)
	}
}

func TestSameModelFollowsProviderSignals(t *testing.T) {
	e := newEnv(t, fallbackPolicy, time.Minute)
	until := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	up2 := sameModels(t, e, `, "provider_signals": [{"id":"s1","config":"oa","state":"out","until":"`+until+`","reason":"x"}]`)
	res := e.post("/v1/chat/completions", devKey, `{"model":"openai/gpt-x","messages":[]}`)
	if res.StatusCode != 200 || res.Header.Get("X-Stratum-Routed-To") != "groq/llama-x" || up2.body == nil || e.up.body != nil {
		t.Fatalf("status %d, routed to %q", res.StatusCode, res.Header.Get("X-Stratum-Routed-To"))
	}
	got := e.usage.wait(t, 1)
	if len(got) != 1 || strings.Join(got[0].Labels, ",") != "routed_signal" {
		t.Errorf("usage %+v", got)
	}
}

func TestSnapshotSameModel(t *testing.T) {
	st := &snapshot.State{Models: []snapshot.WireModel{
		{Provider: "vertex", ID: "claude-h@1", SameModel: "claude-h-1", Aliases: []string{"claude-h-1", "claude-h"}},
		{Provider: "anthropic", ID: "claude-h-1", SameModel: "claude-h-1", Aliases: []string{"claude-h"}},
		{Provider: "anthropic-gcp", ID: "claude-h-1", SameModel: "claude-h-1"},
		{Provider: "openai", ID: "gpt-z", SameModel: "alone"},
	}}
	s := snapshot.Build(st, time.Now())
	got := s.SameModel("vertex", "claude-h")
	if len(got) != 2 || got[0] != (snapshot.AliasTarget{Provider: "anthropic", Model: "claude-h-1"}) || got[1].Provider != "anthropic-gcp" {
		t.Errorf("vertex claude-h: %+v", got)
	}
	if got := s.SameModel("anthropic", "claude-h-1"); len(got) != 2 || got[1] != (snapshot.AliasTarget{Provider: "vertex", Model: "claude-h@1"}) {
		t.Errorf("anthropic: %+v", got)
	}
	if s.SameModel("openai", "gpt-z") != nil || s.SameModel("openai", "nope") != nil {
		t.Error("a model alone or unknown has none")
	}
}

func openaiBase(e *env) string {
	p, _ := e.h.Holder.Load().Provider("openai")
	return p.BaseURL
}

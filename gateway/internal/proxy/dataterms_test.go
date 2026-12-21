package proxy

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

// withMarkedGroq adds groq, marked as keeping no data and not training on
// it, answered by its own server, and the organization's aliases. openai
// (the env's own provider) has no marks.
func withMarkedGroq(t *testing.T, e *env, aliases string) *upstream {
	t.Helper()
	up2 := &upstream{handler: func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"id":"y","choices":[],"usage":{"prompt_tokens":5,"completion_tokens":3}}`)
	}}
	srv := httptest.NewServer(up2)
	t.Cleanup(srv.Close)
	delta := `{"current_version": 4,
	  "provider_configs": [{"id":"gq","provider":"groq","api_key":"gq-up","base_url":"` + srv.URL + `","enabled":true,"version":4,"revoked":false,
	                        "zdr":true,"no_training":true}],
	  "model_aliases": ` + aliases + `}`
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

const zdrOnly = `{"id":"p","team_id":"t1","version":1,"allow_all_models":true,"require_zdr":true}`

func TestDataTermsRefuseAnUnmarkedProvider(t *testing.T) {
	e := newEnv(t, zdrOnly, time.Minute)
	withMarkedGroq(t, e, rapido)
	res := e.post("/v1/chat/completions", devKey, `{"model":"openai/gpt-4o-mini","messages":[{"role":"user","content":"hola"}]}`)
	if res.StatusCode != 403 || errCode(t, res) != "provider_not_zdr" {
		t.Fatalf("an unmarked provider under require_zdr: %d", res.StatusCode)
	}
	if e.up.body != nil {
		t.Errorf("the request reached the provider: %v", e.up.body)
	}

	noTraining := `{"id":"p","team_id":"t1","version":1,"allow_all_models":true,"require_no_training":true}`
	e2 := newEnv(t, noTraining, time.Minute)
	withMarkedGroq(t, e2, rapido)
	if res := e2.post("/v1/chat/completions", devKey, `{"model":"openai/gpt-4o-mini"}`); res.StatusCode != 403 || errCode(t, res) != "provider_may_train" {
		t.Errorf("an unmarked provider under require_no_training: %d", res.StatusCode)
	}
}

func TestDataTermsAMarkedProviderAnswersAndIsLabelled(t *testing.T) {
	e := newEnv(t, zdrOnly, time.Minute)
	up2 := withMarkedGroq(t, e, rapido)
	res := e.post("/v1/chat/completions", devKey, `{"model":"groq/llama-3.3-70b","messages":[{"role":"user","content":"hola"}]}`)
	if res.StatusCode != 200 || up2.body["model"] != "llama-3.3-70b" {
		t.Fatalf("status %d; groq got %v", res.StatusCode, up2.body)
	}
	got := e.usage.wait(t, 1)
	if len(got) != 1 || strings.Join(got[0].Labels, ",") != "no_training,zdr" {
		t.Errorf("usage %+v", got)
	}
}

func TestDataTermsARouteSkipsAnUnmarkedProvider(t *testing.T) {
	e := newEnv(t, zdrOnly, time.Minute)
	up2 := withMarkedGroq(t, e, rapido)
	// rapido goes to openai first; under require_zdr only groq is left.
	res := e.post("/v1/chat/completions", devKey, `{"model":"stratum/rapido"}`)
	if res.StatusCode != 200 || res.Header.Get("X-Stratum-Routed-To") != "groq/llama-3.3-70b" || e.up.body != nil || up2.body == nil {
		t.Fatalf("status %d, routed to %q; openai got %v", res.StatusCode, res.Header.Get("X-Stratum-Routed-To"), e.up.body)
	}
	// A route with only unmarked providers says why.
	only := `[{"name":"solo","targets":[{"provider":"openai","model":"gpt-4o-mini"}]}]`
	e2 := newEnv(t, zdrOnly, time.Minute)
	withMarkedGroq(t, e2, only)
	if res := e2.post("/v1/chat/completions", devKey, `{"model":"stratum/solo"}`); res.StatusCode != 403 || errCode(t, res) != "provider_not_zdr" {
		t.Errorf("a route with no marked provider: %d", res.StatusCode)
	}
}

func TestDataTermsWithoutTheRuleAnyProvider(t *testing.T) {
	e := newEnv(t, allowAll, time.Minute)
	withMarkedGroq(t, e, rapido)
	res := e.post("/v1/chat/completions", devKey, `{"model":"openai/gpt-4o-mini"}`)
	if res.StatusCode != 200 {
		t.Fatalf("status %d", res.StatusCode)
	}
	if got := e.usage.wait(t, 1); len(got) != 1 || len(got[0].Labels) != 0 {
		t.Errorf("an unmarked provider gets no label: %+v", got)
	}
}

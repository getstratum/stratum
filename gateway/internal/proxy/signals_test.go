package proxy

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

// withSignals replaces the env's provider signals, as a sync does.
func withSignals(t *testing.T, e *env, signals string) {
	t.Helper()
	var resp snapshot.SyncResponse
	if err := json.Unmarshal([]byte(`{"current_version":7,"provider_signals":`+signals+`}`), &resp); err != nil {
		t.Fatal(err)
	}
	st, err := e.h.Holder.State().Apply(&resp, false)
	if err != nil {
		t.Fatal(err)
	}
	e.h.Holder.Store(st, snapshot.Build(st, time.Now()))
}

func signal(id, config, model, state string, until time.Time) string {
	return fmt.Sprintf(`{"id":%q,"config":%q,"model":%q,"state":%q,"until":%q,"reason":"incident","source":"manual"}`,
		id, config, model, state, until.UTC().Format(time.RFC3339))
}

func TestProviderSignalsReorderARoute(t *testing.T) {
	e := newEnv(t, allowAll, time.Minute)
	second := withConfigs(t, e, regiones) // stratum/regiones: oa, then oa-2
	later := time.Now().Add(time.Hour)
	ask := func(body string) (*http.Response, bool) {
		second.body = nil
		res := e.post("/v1/chat/completions", devKey, body)
		return res, second.body != nil
	}
	fresh := `{"model":"stratum/regiones","messages":[{"role":"user","content":"hola"}]}`
	ongoing := `{"model":"stratum/regiones","messages":[{"role":"user","content":"hola"},{"role":"assistant","content":"hola"},{"role":"user","content":"y?"}]}`

	// No signals: the route's order.
	if _, toSecond := ask(fresh); toSecond {
		t.Fatal("no signal, yet the second answered")
	}
	// "out" on the first: the second answers, labelled.
	withSignals(t, e, `[`+signal("s1", "oa", "", "out", later)+`]`)
	if res, toSecond := ask(ongoing); res.StatusCode != 200 || !toSecond {
		t.Errorf("out: %d, second %v", res.StatusCode, toSecond)
	}
	got := e.usage.wait(t, 2)
	if !strings.Contains(strings.Join(got[1].Labels, ","), "routed_signal") || strings.Contains(strings.Join(got[0].Labels, ","), "routed_signal") {
		t.Errorf("labels %v / %v", got[0].Labels, got[1].Labels)
	}
	// "avoid" on the first, for its model: a new conversation goes to the
	// second, one in progress stays.
	withSignals(t, e, `[`+signal("s2", "oa", "gpt-4o", "avoid", later)+`]`)
	if _, toSecond := ask(fresh); !toSecond {
		t.Error("avoid: a new conversation stayed on the first")
	}
	if _, toSecond := ask(ongoing); toSecond {
		t.Error("avoid: a conversation in progress moved")
	}
	// A signal for another model, or one that ended, changes nothing.
	withSignals(t, e, `[`+signal("s3", "oa", "gpt-4o-mini", "out", later)+`,`+signal("s4", "oa", "", "out", time.Now().Add(-time.Minute))+`]`)
	if _, toSecond := ask(fresh); toSecond {
		t.Error("another model's signal, or an ended one, moved the route")
	}
	// Every target out: the route's own order, never no service.
	withSignals(t, e, `[`+signal("s5", "oa", "", "out", later)+`,`+signal("s6", "oa-2", "", "out", later)+`]`)
	if res, toSecond := ask(fresh); res.StatusCode != 200 || toSecond {
		t.Errorf("all out: %d, second %v", res.StatusCode, toSecond)
	}
	// A request straight to the provider has nowhere else to go.
	withSignals(t, e, `[`+signal("s7", "oa", "", "out", later)+`]`)
	if res := e.post("/v1/chat/completions", devKey, `{"model":"openai/gpt-4o","messages":[]}`); res.StatusCode != 200 {
		t.Errorf("direct: %d", res.StatusCode)
	}
	// An empty list clears them.
	withSignals(t, e, `[]`)
	if _, toSecond := ask(fresh); toSecond {
		t.Error("signals cleared, yet the second answered")
	}
}

func TestOngoingConversation(t *testing.T) {
	for body, want := range map[string]bool{
		`{"messages":[{"role":"user","content":"a"}]}`:                                    false,
		`{"messages":[{"role":"user","content":"a"},{"role":"assistant","content":"b"}]}`: true,
		`{"input":"hola"}`: false,
		`{"input":[{"role":"assistant","content":"b"}]}`:                    true,
		`{"input":"x","previous_response_id":"resp_1"}`:                     true,
		`{"input":"x","previous_response_id":null}`:                         false,
		`{"messages":[{"role":"user","content":"\"role\":\"assistant\""}]}`: false,
	} {
		b, err := decodeObject([]byte(body))
		if err != nil {
			t.Fatal(err)
		}
		if got := ongoingConversation(b); got != want {
			t.Errorf("%s: %v", body, got)
		}
	}
}

type snapshotOrg = snapshot.WireOrganization

func storeState(e *env, st *snapshot.State) { e.h.Holder.Store(st, snapshot.Build(st, time.Now())) }

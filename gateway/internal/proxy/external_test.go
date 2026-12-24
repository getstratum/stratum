package proxy

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestExternalSignalsAnswer(t *testing.T) {
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	x := &ExternalSignals{}
	err := x.accept([]byte(`{"signals":[
	  {"id":"p1","provider":"azure","state":"avoid","ttl_s":60,"reason":"SLA at risk | 92%"},
	  {"config":"pc_br","model":"gpt-4o","state":"out","until":"2026-12-24T12:30:00Z"},
	  {"provider":"groq","state":"ok","ttl_s":60},
	  {"state":"out","ttl_s":60},
	  {"provider":"openai","state":"out","until":"2026-12-24T11:00:00Z"},
	  {"provider":"together","state":"avoid","until":"2027-02-01T00:00:00Z"}]}`), now)
	if err != nil {
		t.Fatal(err)
	}
	if len(x.signals) != 3 {
		t.Fatalf("kept %d: %+v", len(x.signals), x.signals)
	}
	if s, ok := x.SignalFor("pc_us", "azure", "gpt-4o", now); !ok || s.State != "avoid" || s.ID != "ext-p1" || s.Config != "pc_us" || strings.Contains(s.Reason, "|") {
		t.Errorf("by provider: %+v %v", s, ok)
	}
	if s, ok := x.SignalFor("pc_br", "azure", "gpt-4o", now); !ok || s.State != "out" {
		t.Errorf("by config, out over avoid: %+v", s)
	}
	if s, ok := x.SignalFor("pc_br", "azure", "gpt-4o", now.Add(2*time.Minute)); !ok || s.State != "out" {
		t.Errorf("the provider's avoid ended, the config's out goes on: %+v", s)
	}
	if _, ok := x.SignalFor("pc_br", "azure", "gpt-4o", now.Add(31*time.Minute)); ok {
		t.Error("both ended")
	}
	if s, ok := x.SignalFor("pc_t", "together", "m", now); !ok || s.Until.Sub(now) != maxExternalHold {
		t.Errorf("a day at most: %v", s.Until)
	}
	if _, ok := x.SignalFor("pc_g", "groq", "m", now); ok {
		t.Error("ok is no signal")
	}
	// An answer that does not read changes nothing.
	if err := x.accept([]byte(`{"signals":`), now); err == nil || len(x.signals) != 3 {
		t.Errorf("bad answer: %v, %d kept", err, len(x.signals))
	}
}

// Poll: the source gets this replica's route targets with what it saw,
// never content; its answer reorders a route; when it fails, the last
// answer stays until each signal ends; an empty answer clears them.
func TestExternalSignalsPoll(t *testing.T) {
	e := newEnv(t, allowAll, time.Minute, func(h *Handler) { h.Latency = NewLatencySignals(); h.Latency.RuleOff = true })
	second := withConfigs(t, e, regiones)
	var (
		mu     sync.Mutex
		got    map[string]any
		auth   string
		answer = `{"signals":[{"config":"oa","state":"out","ttl_s":120,"reason":"predicted SLA breach"}]}`
		status = http.StatusOK
	)
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		auth = r.Header.Get("Authorization")
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.WriteHeader(status)
		io.WriteString(w, answer)
	}))
	defer src.Close()
	x := &ExternalSignals{URL: src.URL, Token: "tok", Interval: time.Second, Timeout: time.Second, Client: src.Client(),
		Host: "gw-1", Log: slog.New(slog.NewTextHandler(io.Discard, nil)), Targets: e.h.SignalTargets}
	e.h.External = x

	// A request first, so the source sees something of the first target.
	fresh := `{"model":"stratum/regiones","messages":[{"role":"user","content":"secreto"}]}`
	if res := e.post("/v1/chat/completions", devKey, fresh); res.StatusCode != 200 {
		t.Fatal(res.StatusCode)
	}
	x.pollOnce(context.Background())
	mu.Lock()
	body, _ := json.Marshal(got)
	mu.Unlock()
	if auth != "Bearer tok" || strings.Contains(string(body), "secreto") || !strings.Contains(string(body), `"routes":["apagada","regiones"]`) ||
		!strings.Contains(string(body), `"config":"oa",`) || !strings.Contains(string(body), `"requests_5m":1`) {
		t.Fatalf("sent %s (auth %q)", body, auth)
	}
	second.body = nil
	if res := e.post("/v1/chat/completions", devKey, fresh); res.StatusCode != 200 || second.body == nil {
		t.Fatalf("%d: out, yet the first answered", res.StatusCode)
	}
	if h := e.h.OwnSignalsHeader("gw-1", time.Now()); !strings.Contains(h, "|oa||out|") || !strings.HasSuffix(h, "|predicted SLA breach|external") {
		t.Errorf("header %q", h)
	}
	// Failing: the last answer stays.
	mu.Lock()
	status = http.StatusInternalServerError
	mu.Unlock()
	x.pollOnce(context.Background())
	second.body = nil
	if e.post("/v1/chat/completions", devKey, fresh); second.body == nil {
		t.Error("the source failed and its signal was dropped")
	}
	// An empty answer clears them.
	mu.Lock()
	status, answer = http.StatusOK, `{"signals":[]}`
	mu.Unlock()
	x.pollOnce(context.Background())
	second.body = nil
	if e.post("/v1/chat/completions", devKey, fresh); second.body != nil {
		t.Error("cleared, yet the second answered")
	}
}

func TestExternalSignalsPush(t *testing.T) {
	x := &ExternalSignals{Token: "tok"}
	put := func(auth, body string) int {
		r := httptest.NewRequest(http.MethodPut, "/v1/stratum/signals", strings.NewReader(body))
		if auth != "" {
			r.Header.Set("Authorization", auth)
		}
		w := httptest.NewRecorder()
		x.Push(w, r)
		return w.Code
	}
	ok := `{"signals":[{"provider":"azure","state":"out","ttl_s":60}]}`
	if put("", ok) != 401 || put("Bearer nope", ok) != 401 || put("Bearer tok", `{`) != 400 {
		t.Error("refusals")
	}
	if put("Bearer tok", ok) != 204 || !x.Active(time.Now()) {
		t.Error("push")
	}
	none := &ExternalSignals{}
	if w := httptest.NewRecorder(); func() int { none.Push(w, httptest.NewRequest(http.MethodPut, "/", nil)); return w.Code }() != 404 {
		t.Error("no token: nobody pushes")
	}
}

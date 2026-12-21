package proxy

import (
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"
)

var serverTimingRe = regexp.MustCompile(`stratum;dur=([0-9.]+);desc="gateway".*upstream;dur=([0-9.]+);desc="provider"`)

func TestOverheadIsTheGatewaysOwnTime(t *testing.T) {
	e := newEnv(t, allowAll, time.Minute)
	// A slow provider: its time is not the gateway's.
	e.up.handler = func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(60 * time.Millisecond)
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"id":"x","choices":[],"usage":{"prompt_tokens":5,"completion_tokens":3}}`)
	}
	res := e.post("/v1/chat/completions", devKey, `{"model":"openai/gpt-4o-mini","messages":[{"role":"user","content":"hola"}]}`)
	if res.StatusCode != 200 {
		t.Fatalf("status %d", res.StatusCode)
	}
	m := serverTimingRe.FindStringSubmatch(res.Header.Get("Server-Timing"))
	if m == nil {
		t.Fatalf("Server-Timing %q", res.Header.Get("Server-Timing"))
	}
	own, _ := strconv.ParseFloat(m[1], 64)
	up, _ := strconv.ParseFloat(m[2], 64)
	if up < 60 || own >= 60 {
		t.Errorf("gateway %.3f ms, provider %.3f ms: the provider's wait counted as the gateway's", own, up)
	}
	got := e.usage.wait(t, 1)
	if len(got) != 1 || got[0].OverheadUs <= 0 || got[0].OverheadUs >= 60_000 {
		t.Errorf("usage overhead_us %d", got[0].OverheadUs)
	}
	var b strings.Builder
	e.m.WriteTo(&b, time.Now())
	for _, want := range []string{"stratum_gateway_overhead_seconds_count 1\n", `stratum_gateway_phase_seconds_count{phase="checks"} 1`, `stratum_gateway_phase_seconds_count{phase="read"} 1`} {
		if !strings.Contains(b.String(), want) {
			t.Errorf("metrics lack %q", want)
		}
	}
	if strings.Contains(b.String(), `phase="decision"`) {
		t.Errorf("a decision phase without decision services")
	}
}

func TestOverheadNotForRequestsThatDidNotReachTheProvider(t *testing.T) {
	onlyGroq := `{"id":"p","team_id":"t1","version":1,"allow_all_models":true,"allowed_providers":["groq"]}`
	e := newEnv(t, onlyGroq, time.Minute)
	res := e.post("/v1/chat/completions", devKey, `{"model":"openai/gpt-4o-mini","messages":[]}`)
	if res.StatusCode != 403 || res.Header.Get("Server-Timing") != "" {
		t.Fatalf("status %d, Server-Timing %q", res.StatusCode, res.Header.Get("Server-Timing"))
	}
	if got := e.usage.wait(t, 1); len(got) != 1 || got[0].OverheadUs != 0 {
		t.Errorf("a refused request has overhead_us %d", got[0].OverheadUs)
	}
}

func TestOverheadStreamed(t *testing.T) {
	e := newEnv(t, allowAll, time.Minute)
	e.up.handler = func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"ho\"}}]}\n\n")
		w.(http.Flusher).Flush()
		time.Sleep(30 * time.Millisecond)
		io.WriteString(w, "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":3}}\n\ndata: [DONE]\n\n")
	}
	res := e.post("/v1/chat/completions", devKey, `{"model":"openai/gpt-4o-mini","stream":true,"messages":[]}`)
	io.ReadAll(res.Body)
	if res.StatusCode != 200 || serverTimingRe.FindString(res.Header.Get("Server-Timing")) == "" {
		t.Fatalf("status %d, Server-Timing %q", res.StatusCode, res.Header.Get("Server-Timing"))
	}
	// The stream's length is the provider's: the gateway's time stays small.
	if got := e.usage.wait(t, 1); len(got) != 1 || got[0].OverheadUs <= 0 || got[0].OverheadUs >= 30_000 {
		t.Errorf("overhead_us %d", got[0].OverheadUs)
	}
}

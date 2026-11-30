package otlpmetrics

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/getstratum/stratum/gateway/internal/metrics"
)

// A real exposition: the metrics package's own, with GenAI histograms.
func source() func(io.Writer, time.Time) {
	m := metrics.New()
	m.Request(200, "openai", "ok")
	m.Request(200, "openai", "ok")
	m.Request(429, "openai", "quota")
	m.Inflight.Store(3)
	m.GenAI(metrics.GenAIOp{Operation: "chat", Provider: "openai", Model: "gpt-4o-mini", Seconds: 0.5, TokensIn: 100, TokensOut: 20})
	m.GenAI(metrics.GenAIOp{Operation: "chat", Provider: "openai", Model: "gpt-4o-mini", Seconds: 3, TokensIn: 5000, TokensOut: 300})
	m.GenAI(metrics.GenAIOp{Operation: "chat", Provider: "openai", Model: "gpt-4o", ErrorType: "429", Seconds: 0.1})
	return m.WriteTo
}

type otlpBody struct {
	ResourceMetrics []struct {
		Resource struct {
			Attributes []map[string]any `json:"attributes"`
		} `json:"resource"`
		ScopeMetrics []struct {
			Scope   map[string]any   `json:"scope"`
			Metrics []map[string]any `json:"metrics"`
		} `json:"scopeMetrics"`
	} `json:"resourceMetrics"`
}

func decode(t *testing.T, b []byte) map[string]map[string]any {
	t.Helper()
	var body otlpBody
	if err := json.Unmarshal(b, &body); err != nil {
		t.Fatal(err)
	}
	out := map[string]map[string]any{}
	for _, m := range body.ResourceMetrics[0].ScopeMetrics[0].Metrics {
		out[m["name"].(string)] = m
	}
	return out
}

func attrsOf(dp map[string]any) map[string]string {
	out := map[string]string{}
	for _, a := range dp["attributes"].([]any) {
		kv := a.(map[string]any)
		out[kv["key"].(string)] = kv["value"].(map[string]any)["stringValue"].(string)
	}
	return out
}

func TestBodyIsOTLP(t *testing.T) {
	e := NewExporter(Options{Source: source(), Resource: [][2]string{{"service.name", "stratum-gateway"}}, ScopeVersion: "1.2.3"})
	b, err := e.Body(time.Now())
	if err != nil {
		t.Fatal(err)
	}
	ms := decode(t, b)

	// A counter: a cumulative monotonic sum, without _total, integers as strings.
	req, ok := ms["stratum_requests"]
	if !ok {
		t.Fatalf("no stratum_requests in %v", keys(ms))
	}
	sum := req["sum"].(map[string]any)
	if sum["isMonotonic"] != true || sum["aggregationTemporality"] != float64(2) {
		t.Fatalf("not a cumulative monotonic sum: %v", sum)
	}
	found := false
	for _, dp := range sum["dataPoints"].([]any) {
		d := dp.(map[string]any)
		a := attrsOf(d)
		if a["code"] == "200" && a["provider"] == "openai" && a["reason"] == "ok" {
			found = true
			if d["asInt"] != "2" || d["startTimeUnixNano"] == nil {
				t.Fatalf("point: %v", d)
			}
		}
	}
	if !found {
		t.Fatal("no point for code 200")
	}

	// A gauge.
	g := ms["stratum_inflight_requests"]["gauge"].(map[string]any)["dataPoints"].([]any)[0].(map[string]any)
	if g["asInt"] != "3" {
		t.Fatalf("inflight: %v", g)
	}

	// The GenAI histograms, as the semantic conventions name them.
	d, ok := ms["gen_ai.client.operation.duration"]
	if !ok || d["unit"] != "s" {
		t.Fatalf("duration: %v (have %v)", d, keys(ms))
	}
	var ok200, err429 bool
	for _, dp := range d["histogram"].(map[string]any)["dataPoints"].([]any) {
		p := dp.(map[string]any)
		a := attrsOf(p)
		if a["gen_ai.request.model"] == "gpt-4o-mini" && a["gen_ai.provider.name"] == "openai" && a["gen_ai.operation.name"] == "chat" {
			ok200 = true
			if p["count"] != "2" || p["sum"] != 3.5 {
				t.Fatalf("count and sum: %v", p)
			}
			bounds := p["explicitBounds"].([]any)
			counts := p["bucketCounts"].([]any)
			if len(counts) != len(bounds)+1 {
				t.Fatalf("%d counts for %d bounds", len(counts), len(bounds))
			}
			total := 0
			for _, c := range counts {
				n := 0
				if err := json.Unmarshal([]byte(c.(string)), &n); err != nil {
					t.Fatal(err)
				}
				total += n
			}
			if total != 2 {
				t.Fatalf("buckets are per bucket, not cumulative: %v", counts)
			}
		}
		if a["error.type"] == "429" {
			err429 = true
		}
	}
	if !ok200 || !err429 {
		t.Fatal("missing points")
	}
	if tok := ms["gen_ai.client.token.usage"]; tok == nil || tok["unit"] != "{token}" {
		t.Fatalf("token usage: %v", tok)
	}
	if _, ok := ms["stratum_snapshot_age_seconds"]["unit"]; !ok {
		t.Fatal("seconds have a unit")
	}
}

func keys(m map[string]map[string]any) []string {
	out := []string{}
	for k := range m {
		out = append(out, k)
	}
	return out
}

func TestLabelValuesAreUnquoted(t *testing.T) {
	ms, err := parse("# TYPE x gauge\nx{a=\"q\\\"u\\\\o\",b=\"é\"} 1.5\n")
	if err != nil {
		t.Fatal(err)
	}
	p := ms[0].points[0]
	if p.attrs[0][1] != `q"u\o` || p.attrs[1][1] != "é" || p.value != 1.5 {
		t.Fatalf("%+v", p)
	}
	if _, err := parse("x 1\n"); err == nil {
		t.Fatal("a sample without TYPE is refused")
	}
}

func TestExportHeadersAndFailures(t *testing.T) {
	var got atomic.Int64
	fail := atomic.Bool{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Content-Type") != "application/json" || r.Header.Get("Api-Key") != "secret" || r.URL.Path != "/v1/metrics" {
			t.Errorf("request: %s %v", r.URL.Path, r.Header)
		}
		b, _ := io.ReadAll(r.Body)
		if !strings.Contains(string(b), "stratum_requests") {
			t.Errorf("body: %s", b)
		}
		got.Add(1)
		if fail.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
	}))
	defer srv.Close()
	e := NewExporter(Options{Endpoint: srv.URL + "/v1/metrics", Headers: map[string]string{"Api-Key": "secret"},
		Source: source(), Interval: 20 * time.Millisecond, Timeout: time.Second, HTTP: srv.Client(), Log: nil})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { e.Run(ctx); close(done) }()
	time.Sleep(70 * time.Millisecond)
	fail.Store(true)
	time.Sleep(50 * time.Millisecond)
	cancel()
	<-done
	if e.Exports.Load() < 2 || e.Failures.Load() < 1 {
		t.Fatalf("exports %d, failures %d", e.Exports.Load(), e.Failures.Load())
	}
	// Every push the collector took reached it; one cut short by the
	// shutdown may not have.
	if got.Load() < e.Exports.Load() || got.Load() > e.Exports.Load()+e.Failures.Load() {
		t.Fatalf("%d requests for %d+%d", got.Load(), e.Exports.Load(), e.Failures.Load())
	}
}

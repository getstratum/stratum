package server

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/getstratum/stratum/gateway/internal/health"
	"github.com/getstratum/stratum/gateway/internal/metrics"
	"github.com/getstratum/stratum/gateway/internal/resources"
	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

func opts(proxy http.Handler, holder *snapshot.Holder) Options {
	return Options{
		Proxy:          proxy,
		Health:         &health.Health{Holder: holder, Version: "test"},
		Metrics:        metrics.New(),
		Log:            slog.New(slog.NewTextHandler(io.Discard, nil)),
		MaxInflight:    1,
		AllowedOrigins: []string{"http://localhost:3000"},
	}
}

func TestReadinessIgnoresDependenciesButHonoursDraining(t *testing.T) {
	holder := &snapshot.Holder{}
	o := opts(http.NotFoundHandler(), holder)
	srv := httptest.NewServer(Public(o))
	defer srv.Close()

	get := func(p string) int {
		res, err := http.Get(srv.URL + p)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	if get("/livez") != 200 {
		t.Fatal("liveness must not depend on configuration")
	}
	if get("/readyz") != 503 {
		t.Fatal("not ready before the first snapshot")
	}
	st := snapshot.NewState()
	holder.Store(st, snapshot.Build(st, time.Now().Add(-48*time.Hour)))
	if get("/readyz") != 200 {
		t.Fatal("a 48h-old snapshot is still a valid snapshot: readiness must pass")
	}
	o.Health.SetDraining()
	if get("/readyz") != 503 || get("/livez") != 200 {
		t.Fatal("draining fails readiness only")
	}
}

func TestLimiterShedsLoad(t *testing.T) {
	entered := make(chan struct{})
	release := make(chan struct{})
	slow := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		<-release
	})
	o := opts(slow, &snapshot.Holder{})
	srv := httptest.NewServer(Public(o))
	defer srv.Close()

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		res, err := http.Post(srv.URL+"/v1/chat/completions", "application/json", strings.NewReader("{}"))
		if err == nil {
			res.Body.Close()
		}
	}()
	<-entered

	res, err := http.Post(srv.URL+"/v1/chat/completions", "application/json", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 503 || res.Header.Get("Retry-After") == "" {
		t.Fatalf("second request must be shed, got %d", res.StatusCode)
	}
	if o.Metrics.Overloaded.Load() != 1 {
		t.Fatal("shed request not counted")
	}
	// Probes bypass the limiter even at capacity.
	if r2, _ := http.Get(srv.URL + "/livez"); r2.StatusCode != 200 {
		t.Fatal("probes must bypass the limiter")
	}
	close(release)
	wg.Wait()
}

func TestRequestIDAndCORS(t *testing.T) {
	o := opts(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, RequestID(r.Context()))
	}), &snapshot.Holder{})
	srv := httptest.NewServer(Public(o))
	defer srv.Close()

	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/x", nil)
	req.Header.Set("X-Request-Id", "abc-123")
	req.Header.Set("Origin", "http://localhost:3000")
	res, _ := http.DefaultClient.Do(req)
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if string(body) != "abc-123" || res.Header.Get("X-Stratum-Request-Id") != "abc-123" {
		t.Fatalf("request id not propagated: %q", body)
	}
	if res.Header.Get("Access-Control-Allow-Origin") != "http://localhost:3000" {
		t.Fatal("allowed origin not echoed")
	}

	req, _ = http.NewRequest(http.MethodPost, srv.URL+"/v1/x", nil)
	req.Header.Set("X-Request-Id", "bad id with spaces")
	req.Header.Set("Origin", "https://evil.example")
	res, _ = http.DefaultClient.Do(req)
	res.Body.Close()
	if res.Header.Get("X-Stratum-Request-Id") == "bad id with spaces" {
		t.Fatal("unsafe request id must be replaced")
	}
	if res.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Fatal("unknown origin must not get CORS headers")
	}
}

func TestAdmitTurnsAwayOverTheLimitPerSecond(t *testing.T) {
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {})
	o := opts(ok, &snapshot.Holder{})
	o.MaxInflight, o.Rate, o.MaxRPS = 100, resources.NewRate(), 3
	srv := httptest.NewServer(Public(o))
	defer srv.Close()
	codes := map[int]int{}
	for i := 0; i < 5; i++ {
		res, err := http.Post(srv.URL+"/v1/chat/completions", "application/json", strings.NewReader("{}"))
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		codes[res.StatusCode]++
		if res.StatusCode == 503 && res.Header.Get("Retry-After") != "1" {
			t.Errorf("no Retry-After")
		}
	}
	// Five in one second, a limit of three; a second boundary in between
	// can let one or two more through.
	if codes[200] < 3 || codes[503] == 0 || o.Metrics.OverCapacity.Load() != int64(codes[503]) {
		t.Errorf("codes %v, counted %d", codes, o.Metrics.OverCapacity.Load())
	}
	// Without a limit it only counts.
	o2 := opts(ok, &snapshot.Holder{})
	o2.MaxInflight, o2.Rate = 100, resources.NewRate()
	srv2 := httptest.NewServer(Public(o2))
	defer srv2.Close()
	for i := 0; i < 5; i++ {
		res, _ := http.Post(srv2.URL+"/v1/chat/completions", "application/json", strings.NewReader("{}"))
		res.Body.Close()
		if res.StatusCode != 200 {
			t.Fatalf("no limit: %d", res.StatusCode)
		}
	}
}

// An outside source's push goes to the admin listener only (ADR-0033).
func TestAdminTakesSignals(t *testing.T) {
	o := opts(http.NotFoundHandler(), &snapshot.Holder{})
	got := 0
	o.Signals = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { got++; w.WriteHeader(http.StatusNoContent) })
	w := httptest.NewRecorder()
	Admin(o).ServeHTTP(w, httptest.NewRequest(http.MethodPut, "/v1/stratum/signals", strings.NewReader(`{}`)))
	if w.Code != http.StatusNoContent || got != 1 {
		t.Fatalf("admin: %d", w.Code)
	}
	w = httptest.NewRecorder()
	Public(o).ServeHTTP(w, httptest.NewRequest(http.MethodPut, "/v1/stratum/signals", strings.NewReader(`{}`)))
	if got != 1 {
		t.Fatal("the public listener took a push")
	}
}

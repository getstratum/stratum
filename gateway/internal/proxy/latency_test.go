package proxy

import (
	"strings"
	"testing"
	"time"
)

// slowAt feeds l a target's hour: n answers in each of the 55 minutes
// before now-5m at base, then recent answers at slow over the last 5.
func slowAt(l *LatencySignals, config, model string, now time.Time, base, slow time.Duration, n, recent int) {
	for m := 59; m >= 5; m-- {
		at := now.Add(-time.Duration(m) * time.Minute)
		for i := 0; i < n; i++ {
			l.Observe(config, model, base, at)
		}
	}
	for i := 0; i < recent; i++ {
		l.Observe(config, model, slow, now.Add(-time.Duration(recent-i)*time.Second))
	}
	l.Observe(config, model, slow, now.Add(time.Minute)) // past latencyEvalEvery: the rule runs
}

func TestLatencySignalRule(t *testing.T) {
	now := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	l := NewLatencySignals()
	slowAt(l, "oa", "gpt-4o", now, time.Second, 6*time.Second, 1, 25)
	sig, ok := l.SignalFor("oa", "gpt-4o", now.Add(time.Minute))
	if !ok || sig.State != "avoid" || sig.Source != "latency" || !strings.Contains(sig.Reason, "p95") {
		t.Fatalf("signal %+v %v", sig, ok)
	}
	if _, ok := l.SignalFor("oa", "gpt-4o-mini", now.Add(time.Minute)); ok {
		t.Error("another model")
	}
	h := l.Header("gw-1", now.Add(time.Minute))
	if !strings.HasPrefix(h, "host=gw-1;s=lat-") || !strings.Contains(h, "|oa|gpt-4o|avoid|") || !strings.HasSuffix(h, "|latency") {
		t.Errorf("header %q", h)
	}
	if _, ok := l.SignalFor("oa", "gpt-4o", now.Add(time.Minute+LatencyHold+time.Second)); ok {
		t.Error("it lasts Hold, unless renewed")
	}

	// Twice as slow but under the margin; slow but too few answers; no
	// hour to compare with: nothing.
	for name, feed := range map[string]func(*LatencySignals){
		"margin":   func(l *LatencySignals) { slowAt(l, "c", "m", now, 100*time.Millisecond, 900*time.Millisecond, 1, 25) },
		"few":      func(l *LatencySignals) { slowAt(l, "c", "m", now, time.Second, 9*time.Second, 1, 10) },
		"baseline": func(l *LatencySignals) { slowAt(l, "c", "m", now, time.Second, 9*time.Second, 0, 25) },
	} {
		l := NewLatencySignals()
		feed(l)
		if _, ok := l.SignalFor("c", "m", now.Add(time.Minute)); ok || l.Header("h", now.Add(time.Minute)) != "" {
			t.Errorf("%s: a signal", name)
		}
	}
	var none *LatencySignals
	none.Observe("c", "m", time.Second, now) // off: a no-op
	if none.Active(now) || none.Header("h", now) != "" {
		t.Error("nil")
	}
}

// Through the gateway: a target slow against its own hour goes last in its
// routes; an organization that turned the signal off keeps the order.
func TestLatencySignalReordersARoute(t *testing.T) {
	e := newEnv(t, allowAll, time.Minute, func(h *Handler) { h.Latency = NewLatencySignals() })
	second := withConfigs(t, e, regiones)
	slowAt(e.h.Latency, "oa", "gpt-4o", time.Now().Add(-time.Minute), time.Second, 6*time.Second, 1, 25)
	fresh := `{"model":"stratum/regiones","messages":[{"role":"user","content":"hola"}]}`
	second.body = nil
	if res := e.post("/v1/chat/completions", devKey, fresh); res.StatusCode != 200 || second.body == nil {
		t.Fatalf("%d: the slow first still went first", res.StatusCode)
	}
	if got := e.usage.wait(t, 1); !strings.Contains(strings.Join(got[0].Labels, ","), "routed_signal") {
		t.Errorf("labels %v", got[0].Labels)
	}
	off := false
	st := e.h.Holder.State()
	st.Org = &snapshotOrg{Status: "active", LatencySignals: &off}
	storeState(e, st)
	second.body = nil
	if res := e.post("/v1/chat/completions", devKey, fresh); res.StatusCode != 200 || second.body != nil {
		t.Errorf("%d: turned off, yet the order changed", res.StatusCode)
	}
}

package proxy

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"math"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

// The gateway's own provider signal (ADR-0033): a route's target that
// answers much slower than usual goes to the end of its routes for a while.
// Each replica measures its own traffic; nothing is shared.
//
// What is measured: the time from sending a request to the provider's
// response headers, for answers that succeeded (200). For a stream that is
// how long the provider takes to start; for a whole answer, how long it
// takes to write it, so a target is compared only with itself.
//
// The rule: over the last 5 minutes, with at least MinRecent requests, its
// p95 is more than Factor times its p95 over the 55 minutes before (with
// at least MinRecent requests too) and above it by Margin or more. Then the
// target is to "avoid" for Hold, renewed while it stays slow.
const (
	latencyRecent    = 5  // minutes
	latencyBaseline  = 55 // minutes before them
	latencySlots     = latencyRecent + latencyBaseline
	latencyEvalEvery = 15 * time.Second
	// MaxLatencySignals bounds what one replica reports in a sync.
	MaxLatencySignals = 20
)

var (
	LatencyFactor    = 2.0
	LatencyMargin    = 3 * time.Second
	LatencyMinRecent = 20
	LatencyHold      = 10 * time.Minute
)

// Buckets of a target's histogram, in milliseconds: 25 ms up, 25 % apart,
// to past 10 minutes. One more for anything longer.
var latencyBounds = func() []float64 {
	var b []float64
	for v := 25.0; v < 700_000; v *= 1.25 {
		b = append(b, v)
	}
	return b
}()

type latencySlot struct {
	minute int64
	counts []uint32
	n      int // answers timed (200)
	// Every attempt, and the ones that failed or were rate limited: what an
	// outside signal source gets (external.go).
	reqs, errs, limited int
}

type latencyTarget struct {
	config, model string
	slots         [latencySlots]latencySlot
}

// LatencySignals measures each target and keeps the signals its rule set.
// The zero value is not usable: NewLatencySignals.
type LatencySignals struct {
	// RuleOff: measure (for an outside source, external.go) without setting
	// signals (STRATUM_PROVIDER_SIGNALS=false).
	RuleOff bool

	mu       sync.Mutex
	targets  map[string]*latencyTarget
	active   map[string]snapshot.Signal
	lastEval time.Time
	prefix   string // for the signals' ids: this replica, this run
	seq      int
}

func NewLatencySignals() *LatencySignals {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return &LatencySignals{targets: map[string]*latencyTarget{}, active: map[string]snapshot.Signal{}, prefix: "lat-" + hex.EncodeToString(b)}
}

func latencyKey(config, model string) string { return config + "\x00" + model }

// Observe records one answer of a target, and every latencyEvalEvery
// applies the rule to every target.
func (l *LatencySignals) Observe(config, model string, d time.Duration, now time.Time) {
	if l == nil || config == "" {
		return
	}
	ms := float64(d) / float64(time.Millisecond)
	b := sort.SearchFloat64s(latencyBounds, ms) // len(latencyBounds): longer than all
	l.mu.Lock()
	defer l.mu.Unlock()
	s := l.slotLocked(config, model, now)
	s.counts[b]++
	s.n++
	l.maybeEvaluateLocked(now)
}

// Outcome counts one attempt at a target: failed (no answer, or 5xx) or
// rate limited (429). For an outside source's metrics.
func (l *LatencySignals) Outcome(config, model string, status int, failed bool, now time.Time) {
	if l == nil || config == "" {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	s := l.slotLocked(config, model, now)
	s.reqs++
	switch {
	case status == 429:
		s.limited++
	case failed || status >= 500:
		s.errs++
	}
}

// slotLocked is this minute's slot of a target, new or emptied.
func (l *LatencySignals) slotLocked(config, model string, now time.Time) *latencySlot {
	minute := now.Unix() / 60
	k := latencyKey(config, model)
	t := l.targets[k]
	if t == nil {
		if len(l.targets) >= 10_000 {
			l.pruneLocked(minute)
		}
		t = &latencyTarget{config: config, model: model}
		l.targets[k] = t
	}
	s := &t.slots[minute%latencySlots]
	if s.minute != minute || s.counts == nil {
		s.minute, s.n, s.reqs, s.errs, s.limited = minute, 0, 0, 0, 0
		if s.counts == nil {
			s.counts = make([]uint32, len(latencyBounds)+1)
		} else {
			clear(s.counts)
		}
	}
	return s
}

func (l *LatencySignals) maybeEvaluateLocked(now time.Time) {
	if now.Sub(l.lastEval) >= latencyEvalEvery {
		l.lastEval = now
		l.evaluateLocked(now)
	}
}

// pruneLocked drops targets with no answer in the last hour.
func (l *LatencySignals) pruneLocked(minute int64) {
	for k, t := range l.targets {
		recent := false
		for _, s := range t.slots {
			if (s.n > 0 || s.reqs > 0) && minute-s.minute < latencySlots {
				recent = true
				break
			}
		}
		if !recent {
			delete(l.targets, k)
		}
	}
}

// p95 over the minutes [from, to] (as minute numbers), in ms, and how many.
func (t *latencyTarget) p95(from, to int64) (float64, int) {
	merged := make([]uint32, len(latencyBounds)+1)
	n := 0
	for _, s := range t.slots {
		if s.n == 0 || s.minute < from || s.minute > to {
			continue
		}
		for i, c := range s.counts {
			merged[i] += c
		}
		n += s.n
	}
	if n == 0 {
		return 0, 0
	}
	want := int(math.Ceil(0.95 * float64(n)))
	seen := 0
	for i, c := range merged {
		seen += int(c)
		if seen >= want {
			if i == len(latencyBounds) {
				return latencyBounds[i-1] * 1.25, n
			}
			return latencyBounds[i], n
		}
	}
	return latencyBounds[len(latencyBounds)-1], n
}

func (l *LatencySignals) evaluateLocked(now time.Time) {
	minute := now.Unix() / 60
	for k, sig := range l.active {
		if !sig.Until.After(now) {
			delete(l.active, k)
		}
	}
	if l.RuleOff {
		return
	}
	for k, t := range l.targets {
		recent, rn := t.p95(minute-latencyRecent+1, minute)
		base, bn := t.p95(minute-latencySlots+1, minute-latencyRecent)
		if rn < LatencyMinRecent || bn < LatencyMinRecent {
			continue
		}
		if recent <= LatencyFactor*base || time.Duration((recent-base)*float64(time.Millisecond)) < LatencyMargin {
			continue
		}
		sig, ok := l.active[k]
		if !ok {
			l.seq++
			sig = snapshot.Signal{ID: fmt.Sprintf("%s-%d", l.prefix, l.seq), Config: t.config, Model: t.model,
				State: snapshot.SignalAvoid, Source: "latency"}
		}
		sig.Until = now.Add(LatencyHold)
		sig.Reason = fmt.Sprintf("p95 %.0f ms in 5 min, %.0f ms the hour before", recent, base)
		l.active[k] = sig
	}
}

// SignalFor is the signal in force for a target, if its rule set one.
func (l *LatencySignals) SignalFor(config, model string, now time.Time) (snapshot.Signal, bool) {
	if l == nil {
		return snapshot.Signal{}, false
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	sig, ok := l.active[latencyKey(config, model)]
	if !ok || !sig.Until.After(now) {
		return snapshot.Signal{}, false
	}
	return sig, true
}

// Active says whether some signal is in force (a cheap check per request).
func (l *LatencySignals) Active(now time.Time) bool {
	if l == nil {
		return false
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, s := range l.active {
		if s.Until.After(now) {
			return true
		}
	}
	return false
}

// entries are the signals the rule set that are in force.
func (l *LatencySignals) entries(now time.Time) []snapshot.Signal {
	if l == nil {
		return nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	var out []snapshot.Signal
	for _, s := range l.active {
		if s.Until.After(now) {
			out = append(out, s)
		}
	}
	return out
}

// signalsHeader is X-Stratum-Signals for the next sync: a replica's own
// signals in force, "host=<host>;s=<id>|<config>|<model>|<state>|<until
// unix>|<reason>|<source>", at most MaxLatencySignals, so Proveedores shows
// them. Empty when there are none.
func signalsHeader(host string, sigs []snapshot.Signal) string {
	var parts []string
	clean := strings.NewReplacer("|", " ", ";", " ")
	for _, s := range sigs {
		parts = append(parts, "s="+strings.Join([]string{s.ID, s.Config, s.Model, s.State,
			fmt.Sprint(s.Until.Unix()), clean.Replace(s.Reason), s.Source}, "|"))
	}
	if len(parts) == 0 {
		return ""
	}
	sort.Strings(parts)
	if len(parts) > MaxLatencySignals {
		parts = parts[:MaxLatencySignals]
	}
	return "host=" + host + ";" + strings.Join(parts, ";")
}

// Header is signalsHeader of the rule's signals alone.
func (l *LatencySignals) Header(host string, now time.Time) string {
	return signalsHeader(host, l.entries(now))
}

// TargetStats is what this replica saw of a target over the last 5
// minutes, and its p95 over the hour before: for an outside signal source.
type TargetStats struct {
	Requests, Errors, RateLimited int
	P95Ms5m, P95Ms1h              float64
}

// Stats of a target at now; the zero value when it saw nothing.
func (l *LatencySignals) Stats(config, model string, now time.Time) TargetStats {
	if l == nil {
		return TargetStats{}
	}
	minute := now.Unix() / 60
	l.mu.Lock()
	defer l.mu.Unlock()
	t := l.targets[latencyKey(config, model)]
	if t == nil {
		return TargetStats{}
	}
	var st TargetStats
	for _, s := range t.slots {
		if s.minute > minute-latencyRecent && s.minute <= minute {
			st.Requests += s.reqs
			st.Errors += s.errs
			st.RateLimited += s.limited
		}
	}
	st.P95Ms5m, _ = t.p95(minute-latencyRecent+1, minute)
	st.P95Ms1h, _ = t.p95(minute-latencySlots+1, minute-latencyRecent)
	return st
}

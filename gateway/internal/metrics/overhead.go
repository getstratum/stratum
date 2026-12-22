package metrics

import (
	"fmt"
	"strconv"
	"strings"
	"sync"
)

// What the gateway itself adds to a request, apart from the provider and
// the services it calls:
//
//	stratum_gateway_overhead_seconds        the gateway's own time: from the
//	    request read to it going to the provider, and from the provider's
//	    headers to the client's; decision services, guardrails and reading
//	    the client's body are left out (they are the services' and the
//	    client's time, and have their own phase).
//	stratum_gateway_phase_seconds{phase}    each part: checks (the gateway's
//	    own, before the provider), response (after it), read (the client's
//	    body), decision, guardrail.
//
// One observation per request that went to a provider. The buckets go from
// 50 µs: the gateway's own work is expected well under a millisecond.

// Fine between 1 and 5 ms: that is where the target is (p99 under 3 ms)
// and where an agent's long requests land; a quantile read from buckets
// is only as good as the bucket around it.
var overheadBuckets = []float64{0.00005, 0.0001, 0.00025, 0.0005, 0.00075, 0.001, 0.0015, 0.002, 0.0025, 0.003, 0.004, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1}

// Phases of a request, in the order they happen.
var Phases = []string{"read", "checks", "guardrail", "decision", "response"}

// Overhead is one request's times, in seconds; a phase it did not have is 0.
type Overhead struct {
	Read, Checks, Guardrail, Decision, Response float64
}

// Own is the gateway's own time: checks and response.
func (o Overhead) Own() float64 { return o.Checks + o.Response }

type overhead struct {
	mu     sync.Mutex
	own    histogram
	phases map[string]*histogram
}

// Overhead records one request's times.
func (m *Metrics) Overhead(o Overhead) {
	g := &m.overhead
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.phases == nil {
		g.phases = map[string]*histogram{}
	}
	g.own.observe(overheadBuckets, o.Own())
	for phase, v := range map[string]float64{"read": o.Read, "checks": o.Checks, "guardrail": o.Guardrail, "decision": o.Decision, "response": o.Response} {
		// Every request has checks and a response; the rest only when they
		// happened, so their counts say how many requests had them.
		if v == 0 && phase != "checks" && phase != "response" {
			continue
		}
		h, ok := g.phases[phase]
		if !ok {
			h = &histogram{}
			g.phases[phase] = h
		}
		h.observe(overheadBuckets, v)
	}
}

func (g *overhead) write(b *strings.Builder) {
	g.mu.Lock()
	defer g.mu.Unlock()
	b.WriteString("# HELP stratum_gateway_overhead_seconds The gateway's own time per request sent to a provider: its checks before and its handling of the answer after, without the provider, decision services, guardrails or reading the client's body.\n")
	b.WriteString("# TYPE stratum_gateway_overhead_seconds histogram\n")
	writeOne(b, "stratum_gateway_overhead_seconds", "", &g.own)
	b.WriteString("# HELP stratum_gateway_phase_seconds Each part of a request sent to a provider: read (the client's body), checks (the gateway's own, before the provider), guardrail and decision (external services), response (the gateway's own, after the provider's headers).\n")
	b.WriteString("# TYPE stratum_gateway_phase_seconds histogram\n")
	for _, phase := range Phases {
		if h, ok := g.phases[phase]; ok {
			writeOne(b, "stratum_gateway_phase_seconds", fmt.Sprintf("phase=%q", phase), h)
		}
	}
}

// writeOne writes one histogram's series; labels without braces, or "".
func writeOne(b *strings.Builder, name, labels string, h *histogram) {
	sep := ""
	if labels != "" {
		sep = ","
	}
	var cum uint64
	for i, bound := range overheadBuckets {
		if h.counts != nil {
			cum += h.counts[i]
		}
		fmt.Fprintf(b, "%s_bucket{%s%sle=%q} %d\n", name, labels, sep, strconv.FormatFloat(bound, 'g', -1, 64), cum)
	}
	fmt.Fprintf(b, "%s_bucket{%s%sle=\"+Inf\"} %d\n", name, labels, sep, h.n)
	sum := strconv.FormatFloat(h.sum, 'g', -1, 64)
	if labels == "" {
		fmt.Fprintf(b, "%s_sum %s\n%s_count %d\n", name, sum, name, h.n)
	} else {
		fmt.Fprintf(b, "%s_sum{%s} %s\n%s_count{%s} %d\n", name, labels, sum, name, labels, h.n)
	}
}

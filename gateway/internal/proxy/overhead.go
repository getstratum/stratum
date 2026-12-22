package proxy

import (
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/getstratum/stratum/gateway/internal/metrics"
)

// What the gateway itself adds to a request, so that "close to 0 ms" can be
// checked rather than claimed (decided 2026-12-21: p50 under 1 ms and p99
// under 3 ms for the gateway's own work). Measured per request that went to
// a provider:
//
//   - checks: from the request's arrival to it going to the provider, less
//     reading the client's body (the client's network), the input
//     guardrails and the decision services (external services, with their
//     own phase);
//   - response: from the provider's headers to the client's.
//
// The provider's time, retries and a route's fallbacks included, is not
// the gateway's. With guardrails on the answer, the time they take is in
// guardrail, not response. The client sees the same parts in
// Server-Timing, and Requests shows the sum.

// serverTiming says in the response what each part took (Server-Timing, a
// header browsers and HTTP tools show), right before its headers go: the
// response part is known by then.
func (h *Handler) serverTiming(w http.ResponseWriter, rec *record) {
	if rec.upHeaders.IsZero() {
		return
	}
	rec.respDur, rec.respDone = time.Since(rec.upHeaders), true
	ov, _ := rec.overhead()
	parts := []string{fmt.Sprintf("stratum;dur=%.3f;desc=\"gateway\"", ov.Own()*1000)}
	if ov.Guardrail > 0 {
		parts = append(parts, fmt.Sprintf("guardrail;dur=%.3f", ov.Guardrail*1000))
	}
	if ov.Decision > 0 {
		parts = append(parts, fmt.Sprintf("decision;dur=%.3f", ov.Decision*1000))
	}
	parts = append(parts, fmt.Sprintf("upstream;dur=%.3f;desc=\"provider\"", rec.upHeaders.Sub(rec.upStart).Seconds()*1000))
	w.Header().Add("Server-Timing", strings.Join(parts, ", "))
}

// overhead is rec's times, and whether they were measured: only for a
// request that reached the provider and got its headers.
func (rec *record) overhead() (metrics.Overhead, bool) {
	if !rec.sent || rec.upHeaders.IsZero() || rec.upStart.IsZero() {
		return metrics.Overhead{}, false
	}
	var dec time.Duration
	if !rec.decStart.IsZero() && !rec.decEnd.IsZero() {
		dec = rec.decEnd.Sub(rec.decStart)
	}
	checks := rec.upStart.Sub(rec.start) - rec.readDur - rec.guardDur - dec
	if checks < 0 {
		checks = 0
	}
	resp := rec.respDur
	if !rec.respDone {
		resp = 0 // the answer went through the output guardrails
	}
	return metrics.Overhead{
		Read: rec.readDur.Seconds(), Checks: checks.Seconds(), Guardrail: rec.guardDur.Seconds(),
		Decision: dec.Seconds(), Response: resp.Seconds(),
	}, true
}

// overheadUs is the gateway's own time in microseconds, for the usage
// record; 0 (left out) when not measured.
func overheadUs(ov metrics.Overhead, measured bool) int64 {
	if !measured {
		return 0
	}
	us := int64(ov.Own() * 1e6)
	if us < 1 {
		us = 1 // measured: say so, even under a microsecond
	}
	return us
}

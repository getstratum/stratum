package proxy

import (
	"encoding/json"
	"time"

	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

// Provider signals (ADR-0033): what the organization (or, later, the
// gateway itself) says about a route's targets ahead of a failure. A signal
// only reorders or leaves out targets the route and the team's policy
// already allow: it never adds a provider nor passes over ZDR or "no
// training", since aliasRoutes chose these routes first.
//
//   - "out": the target is left out;
//   - "avoid": it goes after the others, for a new conversation only. One
//     in progress stays where it was (its prompt cache is there) unless the
//     target is out or fails;
//   - every target out: the route's own order, as if there were no
//     signals. A signal never leaves a route without service.
//
// A direct request to a provider is not affected: it has nowhere else to go.

// signalLookup is the signal in force for a target at now: the
// organization's (synced), this gateway's by latency unless the
// organization turned that off, and the outside source's (external.go);
// "out" over "avoid". nil when there is none anywhere, so a request
// without signals looks at nothing.
func (h *Handler) signalLookup(snap *snapshot.Snapshot, now time.Time) func(config, provider, model string) (snapshot.Signal, bool) {
	own := h.Latency != nil && !snap.LatencySignalsOff() && h.Latency.Active(now)
	ext := h.External.Active(now)
	if !snap.HasSignals() && !own && !ext {
		return nil
	}
	return func(config, provider, model string) (snapshot.Signal, bool) {
		best, found := snap.SignalFor(config, model, now)
		pick := func(s snapshot.Signal, ok bool) {
			if ok && (!found || s.State == snapshot.SignalOut && best.State != snapshot.SignalOut) {
				best, found = s, true
			}
		}
		if own {
			pick(h.Latency.SignalFor(config, model, now))
		}
		if ext {
			pick(h.External.SignalFor(config, provider, model, now))
		}
		return best, found
	}
}

// applySignals reorders routes by the signals lookup finds (nil: none).
// ongoing says whether the request continues a conversation; it is asked
// only when a target is to avoid. moved reports a change of order; by
// names the signals that made it, for the log.
func applySignals(lookup func(config, provider, model string) (snapshot.Signal, bool), routes []route, ongoing func() bool) (next []route, moved bool, by []string) {
	if lookup == nil {
		return routes, false, nil
	}
	states := make([]string, len(routes))
	any := false
	for i, rt := range routes {
		if sig, ok := lookup(rt.prov.ID, rt.slug, rt.model); ok {
			states[i] = sig.State
			by = append(by, sig.ID)
			any = true
		}
	}
	if !any {
		return routes, false, nil
	}
	cont, asked := false, false
	var keep, last []route
	for i, rt := range routes {
		switch states[i] {
		case snapshot.SignalOut:
			continue
		case snapshot.SignalAvoid:
			if !asked {
				cont, asked = ongoing(), true
			}
			if cont {
				keep = append(keep, rt)
			} else {
				last = append(last, rt)
			}
		default:
			keep = append(keep, rt)
		}
	}
	next = append(keep, last...)
	if len(next) == 0 {
		return routes, false, by // every target out: the route's own order
	}
	if len(next) != len(routes) {
		return next, true, by
	}
	for i := range next {
		if next[i].prov.ID != routes[i].prov.ID || next[i].model != routes[i].model {
			return next, true, by
		}
	}
	return routes, false, by
}

// ongoingConversation: the request carries an answer of the model already
// (an assistant turn in Messages or Chat Completions, Responses' input or
// previous_response_id). Only the roles are read.
func ongoingConversation(body map[string]any) bool {
	if body == nil {
		return false
	}
	if v, ok := body["previous_response_id"]; ok && v != nil {
		if raw, isRaw := v.(json.RawMessage); !isRaw || string(raw) != "null" {
			return true
		}
	}
	for _, k := range []string{"messages", "input"} {
		var turns []struct {
			Role string `json:"role"`
		}
		switch v := body[k].(type) {
		case json.RawMessage:
			if json.Unmarshal(v, &turns) != nil {
				continue
			}
		case []any:
			for _, t := range v {
				if m, ok := t.(map[string]any); ok {
					r, _ := m["role"].(string)
					turns = append(turns, struct {
						Role string `json:"role"`
					}{r})
				}
			}
		default:
			continue
		}
		for _, t := range turns {
			if t.Role == "assistant" {
				return true
			}
		}
	}
	return false
}

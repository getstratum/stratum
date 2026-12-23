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

// applySignals reorders routes by the signals in force at now. ongoing says
// whether the request continues a conversation; it is asked only when a
// target is to avoid. moved reports a change of order; by names the
// signals that made it, for the log.
func applySignals(snap *snapshot.Snapshot, routes []route, now time.Time, ongoing func() bool) (next []route, moved bool, by []string) {
	if !snap.HasSignals() {
		return routes, false, nil
	}
	states := make([]string, len(routes))
	any := false
	for i, rt := range routes {
		if sig, ok := snap.SignalFor(rt.prov.ID, rt.model, now); ok {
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

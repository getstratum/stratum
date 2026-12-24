package proxy

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

// An outside source of provider signals (ADR-0033): a service the operator
// runs or buys (an SLA predictor, a status page, a tool of its own) that
// says which route targets to avoid or leave out, ahead of a failure. The
// gateway talks to it directly, near real time and without the console:
//
//   - poll: every Interval it POSTs this replica's route targets and what it
//     saw of each over the last 5 minutes (requests, errors, 429, p95), and
//     the answer is the whole set of signals in force. Never a request's
//     content, nor a hash of it;
//   - push: the service PUTs the same answer to the admin listener
//     (PUT /v1/stratum/signals), with the same token, when it cannot wait.
//
// The set lives in memory and replaces the last one. When the service does
// not answer, the last set stays until each signal's end (fail-static,
// ADR-0005). Signals here follow the rules of every signal (signals.go):
// they only reorder what a route allows, and with every target out the
// route keeps its order. The replica reports them to the console with its
// own (X-Stratum-Signals), so they stay on record.
//
// The contract is open (docs/gateway/provider-signals.md):
//
//	POST <url>  {"gateway": {...}, "at": "...", "targets": [{"provider", "config", "model",
//	             "routes", "requests_5m", "errors_5m", "rate_limited_5m", "p95_ms_5m", "p95_ms_1h"}]}
//	200         {"signals": [{"id"?, "provider"?, "config"?, "model"?, "state": "avoid"|"out"|"ok",
//	             "until"? | "ttl_s"?, "reason"?}]}

// ExternalTarget is one route target, as the outside source sees it.
type ExternalTarget struct {
	Provider      string   `json:"provider"`
	Config        string   `json:"config"`
	Model         string   `json:"model"`
	Routes        []string `json:"routes"`
	Requests5m    int      `json:"requests_5m"`
	Errors5m      int      `json:"errors_5m"`
	RateLimited5m int      `json:"rate_limited_5m"`
	P95Ms5m       float64  `json:"p95_ms_5m"`
	P95Ms1h       float64  `json:"p95_ms_1h"`
}

const (
	maxExternalSignals = 500
	maxExternalHold    = 24 * time.Hour
	maxExternalBody    = 1 << 20
)

type externalSignal struct {
	snapshot.Signal
	Provider string // when it names a provider rather than a config
}

// ExternalSignals polls the outside source and keeps what it says.
type ExternalSignals struct {
	URL      string // empty: push only
	Token    string // sent as a bearer token; push must carry it
	Interval time.Duration
	Timeout  time.Duration
	Client   *http.Client
	Host     string
	Version  string
	Log      *slog.Logger
	// Targets lists this replica's route targets with what it saw of them.
	Targets func(now time.Time) []ExternalTarget

	mu      sync.Mutex
	signals []externalSignal
	failing bool
}

// Run polls until ctx ends.
func (x *ExternalSignals) Run(ctx context.Context) {
	if x == nil || x.URL == "" {
		return
	}
	t := time.NewTicker(x.Interval)
	defer t.Stop()
	for {
		x.pollOnce(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (x *ExternalSignals) pollOnce(ctx context.Context) {
	now := time.Now()
	var targets []ExternalTarget
	if x.Targets != nil {
		targets = x.Targets(now)
	}
	if targets == nil {
		targets = []ExternalTarget{}
	}
	body, _ := json.Marshal(map[string]any{
		"gateway": map[string]string{"host": x.Host, "version": x.Version},
		"at":      now.UTC().Format(time.RFC3339), "targets": targets,
	})
	ctx, cancel := context.WithTimeout(ctx, x.Timeout)
	defer cancel()
	err := func() error {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, x.URL, bytes.NewReader(body))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "application/json")
		if x.Token != "" {
			req.Header.Set("Authorization", "Bearer "+x.Token)
		}
		res, err := x.Client.Do(req)
		if err != nil {
			return err
		}
		defer res.Body.Close()
		raw, err := io.ReadAll(io.LimitReader(res.Body, maxExternalBody+1))
		if err != nil {
			return err
		}
		if res.StatusCode != http.StatusOK {
			return fmt.Errorf("answered %d", res.StatusCode)
		}
		return x.accept(raw, time.Now())
	}()
	x.mu.Lock()
	was := x.failing
	x.failing = err != nil
	x.mu.Unlock()
	if err != nil && !was {
		x.Log.Warn("provider signal source failing; keeping its last signals until they end", "url", x.URL, "error", err.Error())
	} else if err == nil && was {
		x.Log.Info("provider signal source answering again", "url", x.URL)
	}
}

// accept takes a whole answer: it replaces the set, or changes nothing if
// the answer does not read.
func (x *ExternalSignals) accept(raw []byte, now time.Time) error {
	if len(raw) > maxExternalBody {
		return errors.New("answer too large")
	}
	var ans struct {
		Signals []struct {
			ID       string `json:"id"`
			Provider string `json:"provider"`
			Config   string `json:"config"`
			Model    string `json:"model"`
			State    string `json:"state"`
			Until    string `json:"until"`
			TTL      int64  `json:"ttl_s"`
			Reason   string `json:"reason"`
		} `json:"signals"`
	}
	if err := json.Unmarshal(raw, &ans); err != nil {
		return fmt.Errorf("answer does not read: %w", err)
	}
	var next []externalSignal
	for _, s := range ans.Signals {
		if len(next) == maxExternalSignals {
			break
		}
		state := strings.ToLower(strings.TrimSpace(s.State))
		if state != snapshot.SignalAvoid && state != snapshot.SignalOut { // "ok" or anything else: nothing to do
			continue
		}
		provider, config := strings.TrimSpace(s.Provider), strings.TrimSpace(s.Config)
		if provider == "" && config == "" {
			continue
		}
		var until time.Time
		if s.TTL > 0 {
			until = now.Add(time.Duration(s.TTL) * time.Second)
		} else if t, err := time.Parse(time.RFC3339, s.Until); err == nil {
			until = t
		}
		if !until.After(now) {
			continue
		}
		if until.Sub(now) > maxExternalHold {
			until = now.Add(maxExternalHold)
		}
		id := s.ID
		if id == "" || len(id) > 48 || strings.ContainsAny(id, "|; ") {
			h := sha256.Sum256([]byte(provider + "\x00" + config + "\x00" + s.Model + "\x00" + state))
			id = hex.EncodeToString(h[:6])
		}
		reason := strings.NewReplacer("|", " ", ";", " ", "\n", " ").Replace(s.Reason)
		if len(reason) > 200 {
			reason = reason[:200]
		}
		next = append(next, externalSignal{Provider: provider, Signal: snapshot.Signal{ID: "ext-" + id, Config: config,
			Model: strings.TrimSpace(s.Model), State: state, Until: until, Reason: reason, Source: "external"}})
	}
	x.mu.Lock()
	x.signals = next
	x.mu.Unlock()
	return nil
}

// SignalFor is the source's signal in force for a target: "out" over
// "avoid", one naming the config over one naming its provider.
func (x *ExternalSignals) SignalFor(config, provider, model string, now time.Time) (snapshot.Signal, bool) {
	if x == nil {
		return snapshot.Signal{}, false
	}
	x.mu.Lock()
	defer x.mu.Unlock()
	var best snapshot.Signal
	found, bestByConfig := false, false
	for _, s := range x.signals {
		byConfig := s.Config != "" && s.Config == config
		if !s.Until.After(now) || (!byConfig && (s.Config != "" || s.Provider != provider)) || (s.Model != "" && s.Model != model) {
			continue
		}
		better := !found || (s.State == snapshot.SignalOut && best.State != snapshot.SignalOut) ||
			(s.State == best.State && byConfig && !bestByConfig)
		if better {
			best, found, bestByConfig = s.Signal, true, byConfig
			if best.Config == "" {
				best.Config = config
			}
		}
	}
	return best, found
}

// Active says whether a signal is in force.
func (x *ExternalSignals) Active(now time.Time) bool {
	if x == nil {
		return false
	}
	x.mu.Lock()
	defer x.mu.Unlock()
	for _, s := range x.signals {
		if s.Until.After(now) {
			return true
		}
	}
	return false
}

// entries are the signals in force for the report to the console, each on
// the configs it reaches (configs lists this replica's, by provider).
func (x *ExternalSignals) entries(now time.Time, configs map[string][]string) []snapshot.Signal {
	if x == nil {
		return nil
	}
	x.mu.Lock()
	defer x.mu.Unlock()
	var out []snapshot.Signal
	for _, s := range x.signals {
		if !s.Until.After(now) {
			continue
		}
		if s.Config != "" {
			out = append(out, s.Signal)
			continue
		}
		for _, c := range configs[s.Provider] {
			e := s.Signal
			e.Config = c
			out = append(out, e)
		}
	}
	return out
}

// Push is PUT /v1/stratum/signals on the admin listener: the source sends
// its answer instead of waiting for the next poll. 404 when no token is
// set: without one nobody may push.
func (x *ExternalSignals) Push(w http.ResponseWriter, r *http.Request) {
	if x == nil || x.Token == "" {
		http.NotFound(w, r)
		return
	}
	got := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if subtle.ConstantTimeCompare([]byte(got), []byte(x.Token)) != 1 {
		http.Error(w, `{"error":{"code":"unauthorized"}}`, http.StatusUnauthorized)
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxExternalBody+1))
	if err == nil {
		err = x.accept(raw, time.Now())
	}
	if err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "invalid_signals", "message": err.Error()}})
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// SignalTargets are the route targets of this replica's snapshot, with
// what it saw of each, for the outside source.
func (h *Handler) SignalTargets(now time.Time) []ExternalTarget {
	snap := h.Holder.Load()
	if snap == nil {
		return nil
	}
	byKey := map[string]*ExternalTarget{}
	for _, name := range snap.AliasNames() {
		targets, _ := snap.Alias(name)
		for _, t := range targets {
			prov, ok := aliasProvider(snap, t)
			if !ok {
				continue
			}
			k := latencyKey(prov.ID, t.Model)
			e := byKey[k]
			if e == nil {
				st := h.Latency.Stats(prov.ID, t.Model, now)
				e = &ExternalTarget{Provider: t.Provider, Config: prov.ID, Model: t.Model, Requests5m: st.Requests,
					Errors5m: st.Errors, RateLimited5m: st.RateLimited, P95Ms5m: st.P95Ms5m, P95Ms1h: st.P95Ms1h}
				byKey[k] = e
			}
			e.Routes = append(e.Routes, name)
		}
	}
	out := make([]ExternalTarget, 0, len(byKey))
	for _, e := range byKey {
		out = append(out, *e)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Config+out[i].Model < out[j].Config+out[j].Model })
	return out
}

// OwnSignalsHeader is X-Stratum-Signals: this replica's own signals in
// force, by latency and from the outside source, for the console's record.
func (h *Handler) OwnSignalsHeader(host string, now time.Time) string {
	var all []snapshot.Signal
	if h.Latency != nil {
		all = append(all, h.Latency.entries(now)...)
	}
	if h.External != nil {
		configs := map[string][]string{}
		if snap := h.Holder.Load(); snap != nil {
			for _, slug := range snap.ProviderSlugs() {
				if p, ok := snap.Provider(slug); ok {
					configs[slug] = append(configs[slug], p.ID)
				}
			}
		}
		all = append(all, h.External.entries(now, configs)...)
	}
	return signalsHeader(host, all)
}

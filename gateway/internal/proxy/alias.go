package proxy

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"strconv"
	"strings"
	"syscall"

	"github.com/getstratum/stratum/gateway/internal/policy"
	"github.com/getstratum/stratum/gateway/internal/provider"
	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

// AliasPrefix names a model alias in a request: "model": "stratum/<name>"
// (ADR-0015). It is never a provider.
const AliasPrefix = "stratum"

// route is one place a request can go: a provider configuration, a model
// and the body prepared for them.
type route struct {
	slug, model string
	prov        snapshot.Provider
	base        string
	kind        provider.Kind // the API format the body is in (wireKind)
	path        string        // the upstream path
	final       []byte        // the body for this route (prepare)
	ctype       string        // its Content-Type: JSON, or a form's (ADR-0018)
}

// wireKind is the API format of a request to slug on path: its provider's,
// except an OpenAI-format request to Anthropic (anything but Messages), which
// goes to Anthropic's OpenAI SDK compatibility endpoint and comes back as
// OpenAI's would. Usage, the output-token limit, instructions and errors in
// a stream follow it; authentication follows the provider.
func wireKind(slug, path string) provider.Kind {
	k := provider.KindOf(slug)
	if k == provider.KindAnthropic && !strings.HasPrefix(strings.TrimPrefix(path, "/"), "v1/messages") {
		return provider.KindOpenAI
	}
	return k
}

// aliasName is the alias a request names: in its model, or as the fixed
// model of its agent (provider "stratum"). Never on /proxy/{provider}/.
func aliasName(explicit bool, key snapshot.Key, model string) string {
	if explicit {
		return ""
	}
	if key.Model != "" {
		if key.Provider == AliasPrefix {
			return strings.ToLower(key.Model)
		}
		return "" // an agent's fixed model wins over what the request asks
	}
	if pfx, rest, cut := strings.Cut(model, "/"); cut && strings.EqualFold(pfx, AliasPrefix) {
		return strings.ToLower(rest)
	}
	return ""
}

// aliasRoutes are the alias's targets this request may use, in order: the
// ones the team's policy allows, of configured providers, that take the
// request's API format. A Messages request goes only to Anthropic; an
// OpenAI-format one to any, Anthropic through its OpenAI SDK compatibility
// endpoint (wireKind), as an agent's fixed model does. A target that names
// a config (migration 077) goes to that one, route-only or not; otherwise
// to the one that serves its provider. With none, the reason the first one
// was left out.
func aliasRoutes(snap *snapshot.Snapshot, pol snapshot.Policy, polFound bool, name, upstreamPath string, anthropicFormat bool) ([]route, *policy.Violation) {
	targets, ok := snap.Alias(name)
	if !ok {
		return nil, &policy.Violation{Status: http.StatusBadRequest, Code: "unknown_alias",
			Message: "model alias " + strconv.Quote(name) + " is not defined for this organization; GET /v1/models lists the ones this key can use"}
	}
	var out []route
	var first *policy.Violation
	note := func(v *policy.Violation) {
		if first == nil {
			first = v
		}
	}
	for _, t := range targets {
		kind := provider.KindOf(t.Provider)
		// Claude on Google Cloud takes Messages only (ADR-0032).
		if anthropicFormat && kind != provider.KindAnthropic || !anthropicFormat && provider.MessagesOnly(t.Provider) {
			note(&policy.Violation{Status: http.StatusBadRequest, Code: "alias_format_mismatch",
				Message: "model alias " + strconv.Quote(name) + " goes to models that take a different API format than this request"})
			continue
		}
		if v := policy.Check(pol, polFound, t.Provider, t.Model); v != nil {
			note(v)
			continue
		}
		prov, ok := aliasProvider(snap, t)
		if !ok {
			note(&policy.Violation{Status: http.StatusBadRequest, Code: "provider_not_configured",
				Message: "provider " + t.Provider + " is not configured for this organization"})
			continue
		}
		if v := policy.CheckDataTerms(pol, prov); v != nil {
			note(v)
			continue
		}
		base, ok := provider.BaseURL(prov)
		if !ok {
			note(&policy.Violation{Status: http.StatusBadGateway, Code: "provider_misconfigured",
				Message: "provider " + t.Provider + " has no base_url"})
			continue
		}
		out = append(out, route{slug: t.Provider, model: t.Model, prov: prov, base: base, kind: wireKind(t.Provider, upstreamPath), path: upstreamPath})
	}
	if len(out) == 0 {
		return nil, first
	}
	return out, nil
}

// aliasProvider is the config a target goes to: the one it names, if this
// gateway has it enabled and it is of the target's provider (a config id
// is never trusted to change the provider the policy checked), or the one
// that serves the provider.
func aliasProvider(snap *snapshot.Snapshot, t snapshot.AliasTarget) (snapshot.Provider, bool) {
	if t.Config == "" {
		return snap.Provider(t.Provider)
	}
	p, ok := snap.ProviderConfig(t.Config)
	if !ok || p.Slug != t.Provider {
		return snapshot.Provider{}, false
	}
	return p, true
}

// prepare makes rt's body: its model, usage in streams, the policy's
// maximum output tokens and the team's instructions in the fields its API
// uses, then the policy's PII and DLP rules. body is the request as
// decoded; nil decodes it again from rec, for a later route.
func (h *Handler) prepare(w http.ResponseWriter, rec *record, body map[string]any, rt *route, pol snapshot.Policy, polFound bool) *policy.Violation {
	if rec.form != nil {
		return h.prepareForm(rec, rt, pol, polFound)
	}
	if body == nil {
		b, err := decodeObject(rec.raw)
		if err != nil {
			return &policy.Violation{Status: http.StatusInternalServerError, Code: "internal", Message: "could not decode request"}
		}
		body = b
	}
	// decodeObject keeps members as the client's bytes; each step decodes
	// what it reads (materialize).
	materialize(body, "stream_options")
	if rt.model != "" {
		body["model"] = rt.model
	}
	if rec.stream && rt.kind != provider.KindAnthropic && completionsPath(rt.path) {
		// Ask OpenAI-compatible providers to report usage in the last chunk,
		// also when the client sent stream_options of its own: without it
		// the request counts no tokens against quotas and budgets. Responses
		// reports it in response.completed and takes no include_usage.
		switch opts := body["stream_options"].(type) {
		case map[string]any:
			opts["include_usage"] = true
		default:
			body["stream_options"] = map[string]any{"include_usage": true}
		}
	}
	// The policy's maximum output tokens per request (from 0.3).
	if polFound && pol.MaxTokensPerRequest != nil && *pol.MaxTokensPerRequest > 0 {
		if capOutputTokens(body, rt.path, rt.slug, rt.kind, *pol.MaxTokensPerRequest) {
			w.Header().Set("X-Stratum-Max-Tokens", strconv.FormatInt(*pol.MaxTokensPerRequest, 10))
		}
	}
	// The team's instructions, only for a person (see instructions.go).
	if rec.userID != "" && polFound && pol.PeopleInstructions != "" {
		if addInstructions(body, rt.path, rt.kind, pol.PeopleInstructions) {
			w.Header().Set("X-Stratum-Instructions", instructionsID(pol.PeopleInstructions))
		}
	}
	// The provider's prompt cache, when the request does not ask for it
	// (cache.go).
	if h.PromptCache {
		notePromptCache(w, rec, askPromptCache(body, rec.raw, rt, rec))
	}
	// Vertex AI: the model in the URL, anthropic_version in the body.
	provider.Adapt(rt.slug, rt.path, body)
	final, err := encodeBody(body)
	if err != nil {
		return &policy.Violation{Status: http.StatusInternalServerError, Code: "internal", Message: "could not encode request"}
	}
	// ── PII / DLP ───────────────────────────────────────────────────────
	// On the encoded body, in place (pii.ApplyRaw): the members the
	// gateway did not touch are still the client's bytes.
	if h.PIIEnabled && polFound {
		var found []string
		var v *policy.Violation
		if final, found, v = applyContentRulesRaw(final, pol); v != nil {
			rec.piiTypes = found
			return v
		}
		if rec.piiTypes == nil {
			rec.piiTypes = found
		}
	}
	rt.final, rt.ctype = final, "application/json"
	return nil
}

// prepareForm makes rt's body for a transcription: the form again, with
// rt's model and, under the policy's PII and DLP rules, its prompt field
// (the audio itself is not scanned).
func (h *Handler) prepareForm(rec *record, rt *route, pol snapshot.Policy, polFound bool) *policy.Violation {
	fields := map[string]string{}
	if rt.model != "" {
		fields["model"] = rt.model
	}
	if prompt, _ := rec.formFields["prompt"].(string); prompt != "" && h.PIIEnabled && polFound {
		js, _ := json.Marshal(map[string]any{"prompt": prompt})
		out, found, v := applyContentRules(js, pol)
		if rec.piiTypes == nil {
			rec.piiTypes = found
		}
		if v != nil {
			rec.piiTypes = found
			return v
		}
		var back struct{ Prompt string }
		if json.Unmarshal(out, &back) == nil {
			fields["prompt"] = back.Prompt
		}
	}
	final, ctype, err := rec.form.encode(fields)
	if err != nil {
		return &policy.Violation{Status: http.StatusInternalServerError, Code: "internal", Message: "could not encode the form"}
	}
	rt.final, rt.ctype = final, ctype
	return nil
}

// fallsOver: what the alias's next model is tried after (ADR-0015). The
// provider's breaker is open, the request could not reach it, or it said
// "not now" or failed, after its own retries. Never when the provider may
// have run the request without answering (a timeout, a connection that
// broke after the request was written): a generation costs money, as in
// ADR-0010. Nor when the client left, nor on answers the request itself may
// cause. A 404 does: the model is not at the provider any more (retired, or
// never there), and nothing was generated.
func fallsOver(res *http.Response, err error) bool {
	if err != nil {
		var (
			paused  *breakerOpenError
			noCred  *provider.CredentialError
			badPath *provider.PathError
		)
		// No credential, or a config that lacks its address: nothing was
		// sent, and the next model may have what this one lacks. A request
		// this provider does not take is the client's, not the provider's.
		if errors.As(err, &noCred) || errors.As(err, &badPath) && badPath.Code == "provider_misconfigured" {
			return true
		}
		return errors.As(err, &paused) || (!errors.Is(err, context.Canceled) && notSent(err))
	}
	switch res.StatusCode {
	case http.StatusNotFound, http.StatusTooManyRequests, http.StatusInternalServerError, http.StatusBadGateway,
		http.StatusServiceUnavailable, http.StatusGatewayTimeout, 529: // 529: Anthropic overloaded
		return true
	}
	return false
}

// fallbackReason says, for the log, why a route was left for the next: the
// provider's status, "paused" (its breaker is open), or what failed while
// connecting, so a slow or failing hop can be told apart without a trace.
func fallbackReason(res *http.Response, err error) string {
	if res != nil {
		return strconv.Itoa(res.StatusCode)
	}
	if errors.As(err, new(*breakerOpenError)) {
		return "paused"
	}
	var dns *net.DNSError
	switch {
	case errors.As(err, &dns) && dns.IsTimeout:
		return "dns_timeout"
	case errors.As(err, &dns):
		return "dns_error"
	case isTimeout(err):
		return "connect_timeout"
	case errors.Is(err, syscall.ECONNREFUSED):
		return "connection_refused"
	}
	return "connect_error"
}

// completionsPath: an OpenAI-compatible chat/completions or completions path.
func completionsPath(p string) bool {
	p = strings.TrimSuffix(p, "/")
	return strings.HasSuffix(p, "chat/completions") || strings.HasSuffix(p, "/completions") || p == "completions" || p == "v1/completions"
}

// sameModelRoutes: the same model and version as provider/model at the
// organization's other providers, by the catalog's same_model (ADR-0034),
// that the request may go to: the policy allows the model and the
// provider's terms (ZDR, no training), the provider takes the request's
// API format and has a base URL. One per provider, by provider, at most
// MaxAliasTargets-1 so the request is never tried on more than a route's.
func sameModelRoutes(snap *snapshot.Snapshot, pol snapshot.Policy, slug, model, upstreamPath string, anthropicFormat bool) []route {
	var out []route
	for _, t := range snap.SameModel(slug, model) {
		if len(out)+1 >= snapshot.MaxAliasTargets {
			break
		}
		kind := provider.KindOf(t.Provider)
		if anthropicFormat && kind != provider.KindAnthropic || !anthropicFormat && provider.MessagesOnly(t.Provider) {
			continue
		}
		if policy.Check(pol, true, t.Provider, t.Model) != nil {
			continue
		}
		prov, ok := snap.Provider(t.Provider)
		if !ok || policy.CheckDataTerms(pol, prov) != nil {
			continue
		}
		base, ok := provider.BaseURL(prov)
		if !ok {
			continue
		}
		out = append(out, route{slug: t.Provider, model: t.Model, prov: prov, base: base, kind: wireKind(t.Provider, upstreamPath), path: upstreamPath})
	}
	return out
}

package snapshot

import (
	"context"
	"errors"
	"maps"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/getstratum/stratum/gateway/internal/awscred"
	"github.com/getstratum/stratum/gateway/internal/ghapp"
	"github.com/getstratum/stratum/gateway/internal/gsa"
	"github.com/getstratum/stratum/gateway/internal/guardrail"
	"github.com/getstratum/stratum/gateway/internal/pii"
)

// Key is an active developer API key.
type Key struct {
	ID     string
	TeamID string
	Label  string
	// Fixed model of an agent key: every request goes there, whatever model
	// it asks for. Empty Model means the caller chooses (within the policy).
	Provider string
	Model    string
	// Delegates: the key may act for a person of the directory
	// (X-Stratum-User); see Snapshot.Person.
	Delegates bool
}

// Policy is a team policy, pre-indexed for O(1) checks.
type Policy struct {
	ID     string
	TeamID string
	// Version is the policy's own version in the control plane: which rules
	// decided a request, recorded with it (its console keeps every version).
	Version           int64
	AllowAllModels    bool
	AllowedModels     map[string]struct{}
	AllowedProviders  map[string]struct{} // empty = any provider
	DeniedModels      map[string]struct{} // turned off for the organization; wins over the allowlist
	MonthlyTokenQuota *int64
	MonthlyBudgetUSD  *float64
	// MaxTokensPerRequest caps the output tokens a request may ask for
	// (nil: no cap). Requests above it are lowered; see proxy.capOutputTokens.
	MaxTokensPerRequest *int64
	// PeopleInstructions goes first in the system instruction of requests an
	// application makes for a person, never an agent's or a key's own; see
	// proxy.addInstructions. Empty: none.
	PeopleInstructions string
	// DefaultModel is the policy's default, "provider/model" or
	// "stratum/<route>" (empty: none): what GET /v1/models marks and where a
	// request without a model goes.
	DefaultModel string
	// MCPTools are the MCP tools its teams may call: "server/*" or
	// "server/tool" (ADR-0016); see MCPAllowed.
	MCPTools map[string]struct{}
	// Guardrails it uses (ADR-0024), in the console's order: only those of
	// the organization's guardrails that are on and check that stage.
	Guardrails []GuardrailUse
	PIIAction  string // off | log | redact | block
	// PIITypes: the action of a kind of personal data that differs from
	// PIIAction (normalized; only kinds the gateway detects).
	PIITypes  map[string]string
	DLPAction string // off | log | redact | block
	// RequireZDR and RequireNoTraining limit the team to providers marked
	// so; see policy.CheckDataTerms.
	RequireZDR        bool
	RequireNoTraining bool
	// FallbackSameModel: a direct request goes on to the same model at
	// another provider when its own fails before the first byte (ADR-0034).
	FallbackSameModel bool
	Revoked           bool
}

// AliasTarget is one model a model alias may go to (ADR-0015).
type AliasTarget struct {
	Provider string
	Model    string
	// Config is one config of the provider, by id (migration 077); empty,
	// the one that serves the provider's requests.
	Config string
}

// MaxAliasTargets bounds how many models one request may be tried on.
const MaxAliasTargets = 4

var aliasNameRE = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,49}$`)

// Provider is an enabled upstream provider configuration.
type Provider struct {
	ID          string
	Slug        string // openai, anthropic, groq, gemini, azure, ollama, ...
	DisplayName string
	APIKey      string
	BaseURL     string
	Extra       map[string]any
	// ZDR and NoTraining: the organization's marks for its agreement with
	// the provider: no data kept, no training on it.
	ZDR        bool
	NoTraining bool
	// RoutesOnly: only route targets that name it reach it (migration 077).
	RoutesOnly bool
	// Claude on Google Cloud (ADR-0032): the service account of its key
	// (APIKey), read once per snapshot; nil, the metadata server's.
	// GoogleErr says why the key could not be read.
	Google    *gsa.Account
	GoogleErr string
	// Claude in Amazon Bedrock (ADR-0035): an access key stored as JSON
	// (APIKey), read once per snapshot, signed with SigV4; nil with a
	// Bedrock API key (sent as is) or with none (the gateway's own AWS
	// identity). AWSErr says why the access key could not be read.
	AWS    *awscred.Creds
	AWSErr string
}

// Bedrock: Claude in Amazon Bedrock, through the Messages API of its
// bedrock-mantle endpoint (ADR-0035).
func Bedrock(slug string) bool { return slug == "bedrock" }

// GoogleCloudScope is what a token for Claude on Google Cloud asks for.
const GoogleCloudScope = "https://www.googleapis.com/auth/cloud-platform"

// GoogleCloud: the providers that are Claude on Google Cloud (ADR-0032),
// authenticated with a Google access token: vertex (Google managed, Vertex
// AI) and anthropic-gcp (Anthropic managed, claude.googleapis.com).
func GoogleCloud(slug string) bool { return slug == "vertex" || slug == "anthropic-gcp" }

// Snapshot is an immutable, fully indexed view of a State.
type Snapshot struct {
	Version  int64
	SyncedAt time.Time // last time the source confirmed this configuration

	keysByHash      map[string]Key
	policiesByTeam  map[string]Policy
	providersBySlug map[string][]Provider    // the configs that serve requests to the provider by name
	providersByID   map[string]Provider      // every enabled config, route-only ones too
	people          map[string]string        // person id → team id; active people only
	emails          map[string]string        // person id → email, for Google service accounts (ADR-0026)
	models          []WireModel              // the organization's, sorted by provider and id
	sameKey         map[string]string        // "provider/model or alias" → the catalog's same_model (ADR-0034)
	sameModels      map[string][]AliasTarget // same_model → its models, one per provider, by provider
	aliases         map[string][]AliasTarget
	signals         map[string][]Signal // by provider config (ADR-0033)
	latencyOff      bool                // the organization turned off the signal by latency
	aliasNames      []string            // sorted
	mcp             map[string]MCPServer
	guardrails      map[string]guardrail.Config
	activeKeys      int
	suspended       bool // the organization is suspended: every request is refused
	orgLimits       Policy
	hasOrgLimits    bool // the organization's plan caps its monthly tokens or spend
}

// GuardrailUse is a guardrail a policy uses: on the input or the output,
// to block or to log (ADR-0024).
type GuardrailUse struct {
	Name, Stage string
	Block       bool
}

// Guardrail is one of the organization's guardrails, by name.
func (s *Snapshot) Guardrail(name string) (guardrail.Config, bool) {
	g, ok := s.guardrails[name]
	return g, ok
}

// MCPServer is an MCP server agents reach at /mcp/<name> (ADR-0016).
type MCPServer struct {
	Name        string
	URL         string
	Headers     map[string]string
	Description string
	// GitHubApp, when its credential is a GitHub App (ADR-0025); AppProblem
	// says why the App the console sent could not be used.
	GitHubApp  *ghapp.App
	AppProblem string
	// Google, when its credential is a Google service account with
	// domain-wide delegation (ADR-0026): it acts for the person of each
	// request; GoogleSubject is the mailbox it acts for when an agent calls
	// without one (empty: such calls are refused).
	Google        *gsa.Account
	GoogleSubject string
	// AlwaysOn: applications offer it without the person choosing it.
	AlwaysOn bool
	// PersonScopes, when its credential is each person's own account
	// (ADR-0027): the gateway asks the console for the token of the person
	// of each call (package persontoken), not Credentials.
	PersonScopes []string
}

// PersonAccount says the server's credential is each person's own account.
func (m MCPServer) PersonAccount() bool { return len(m.PersonScopes) > 0 }

// ActsForPeople says the server's credential is a person's: a call needs
// whom it is for (Credentials' subject).
func (m MCPServer) ActsForPeople() bool { return m.Google != nil }

// Credentials are the headers that go to the server: its own; with a
// GitHub App, the installation token as Authorization: Bearer; with a
// Google service account, subject's access token (an email of the
// Workspace), or nothing more without one (Google lists tools without it).
func (m MCPServer) Credentials(ctx context.Context, subject string) (map[string]string, error) {
	if m.AppProblem != "" {
		return nil, errors.New(m.AppProblem)
	}
	var tok string
	var err error
	switch {
	case m.Google != nil:
		if subject == "" {
			return m.Headers, nil
		}
		tok, err = m.Google.Token(ctx, subject)
	case m.GitHubApp != nil:
		tok, err = m.GitHubApp.Token(ctx)
	default:
		return m.Headers, nil
	}
	if err != nil {
		return nil, err
	}
	h := maps.Clone(m.Headers)
	if h == nil {
		h = map[string]string{}
	}
	h["Authorization"] = "Bearer " + tok
	return h, nil
}

// Build indexes a State into a Snapshot. Revoked keys and disabled or
// revoked providers are left out; revoked policies are kept so the gateway
// can answer "team disabled" instead of "no policy".
func Build(st *State, syncedAt time.Time) *Snapshot {
	s := &Snapshot{
		Version:         st.Version,
		SyncedAt:        syncedAt,
		keysByHash:      make(map[string]Key, len(st.APIKeys)),
		policiesByTeam:  make(map[string]Policy, len(st.Policies)),
		providersBySlug: map[string][]Provider{},
		providersByID:   map[string]Provider{},
		people:          make(map[string]string, len(st.People)),
	}

	for _, k := range st.APIKeys {
		if k.Revoked || k.KeyHash == "" {
			continue
		}
		s.keysByHash[strings.ToLower(k.KeyHash)] = Key{ID: k.ID, TeamID: k.TeamID, Label: k.Label,
			Provider: strings.ToLower(strings.TrimSpace(k.DefaultProvider)), Model: strings.TrimSpace(k.DefaultModel),
			Delegates: k.Delegates}
	}
	s.activeKeys = len(s.keysByHash)
	s.suspended = st.Org != nil && strings.EqualFold(strings.TrimSpace(st.Org.Status), "suspended")
	s.latencyOff = st.Org != nil && st.Org.LatencySignals != nil && !*st.Org.LatencySignals
	if st.Org != nil {
		if q := st.Org.MonthlyTokenQuota; q != nil {
			v := int64(*q)
			s.orgLimits.MonthlyTokenQuota = &v
		}
		if b := st.Org.MonthlyBudgetUSD; b != nil {
			v := float64(*b)
			s.orgLimits.MonthlyBudgetUSD = &v
		}
		s.hasOrgLimits = s.orgLimits.MonthlyTokenQuota != nil || s.orgLimits.MonthlyBudgetUSD != nil
	}

	for _, m := range st.Models {
		if m.Provider = strings.ToLower(strings.TrimSpace(m.Provider)); m.Provider != "" && strings.TrimSpace(m.ID) != "" {
			s.models = append(s.models, m)
		}
	}
	slices.SortFunc(s.models, func(a, b WireModel) int {
		return strings.Compare(a.Provider+"/"+a.ID, b.Provider+"/"+b.ID)
	})
	s.models = slices.CompactFunc(s.models, func(a, b WireModel) bool { return a.Provider == b.Provider && a.ID == b.ID })
	s.indexSameModels()

	s.mcp = make(map[string]MCPServer, len(st.MCP))
	for _, m := range st.MCP {
		name := strings.ToLower(strings.TrimSpace(m.Name))
		if name == "" || !strings.HasPrefix(m.URL, "http") {
			continue
		}
		srv := MCPServer{Name: name, URL: strings.TrimSpace(m.URL), Headers: maps.Clone(m.Headers), Description: m.Description, AlwaysOn: m.AlwaysOn}
		if g := m.GitHubApp; g != nil {
			app, err := ghapp.New(g.AppID, g.InstallationID, g.PrivateKey, g.APIURL)
			if err != nil {
				srv.AppProblem = "the MCP server's GitHub App: " + err.Error()
			} else {
				srv.GitHubApp = app
			}
		}
		if g := m.GoogleServiceAccount; g != nil {
			acc, err := gsa.New(g.Key, g.Scopes)
			if err != nil {
				srv.AppProblem = "the MCP server's Google service account: " + err.Error()
			} else {
				srv.Google = acc
				srv.GoogleSubject = strings.ToLower(strings.TrimSpace(g.Subject))
			}
		}
		if p := m.PersonAccount; p != nil {
			if len(p.Scopes) == 0 {
				srv.AppProblem = "the MCP server's credential is each person's own account, with no scopes"
			} else {
				srv.PersonScopes = slices.Clone(p.Scopes)
			}
		}
		s.mcp[name] = srv
	}

	s.guardrails = make(map[string]guardrail.Config, len(st.Guard))
	for _, g := range st.Guard {
		name := strings.TrimSpace(g.Name)
		if name == "" || !guardrail.Supports(g.Kind, guardrail.StageInput) && !guardrail.Supports(g.Kind, guardrail.StageOutput) {
			continue
		}
		timeout := 2 * time.Second
		if g.TimeoutMs > 0 {
			timeout = min(time.Duration(g.TimeoutMs)*time.Millisecond, 30*time.Second)
		}
		s.guardrails[name] = guardrail.Config{Name: name, Kind: g.Kind, URL: strings.TrimSpace(g.URL), Secret: g.Secret,
			Settings: maps.Clone(g.Settings), Timeout: timeout, FailClosed: g.FailClosed}
	}

	for _, a := range st.Aliases {
		name := strings.ToLower(strings.TrimSpace(a.Name))
		if !aliasNameRE.MatchString(name) {
			continue
		}
		var targets []AliasTarget
		for _, t := range a.Targets {
			p, m := strings.ToLower(strings.TrimSpace(t.Provider)), strings.TrimSpace(t.Model)
			if p == "" || m == "" || p == "stratum" || len(targets) == MaxAliasTargets {
				continue
			}
			targets = append(targets, AliasTarget{Provider: p, Model: m, Config: strings.TrimSpace(t.Config)})
		}
		if len(targets) == 0 {
			continue
		}
		if s.aliases == nil {
			s.aliases = map[string][]AliasTarget{}
		}
		if _, dup := s.aliases[name]; !dup {
			s.aliasNames = append(s.aliasNames, name)
		}
		s.aliases[name] = targets
	}
	slices.Sort(s.aliasNames)

	for _, w := range st.Signals {
		state := strings.ToLower(strings.TrimSpace(w.State))
		if w.Config == "" || (state != SignalAvoid && state != SignalOut) || w.Until.IsZero() {
			continue
		}
		if s.signals == nil {
			s.signals = map[string][]Signal{}
		}
		s.signals[w.Config] = append(s.signals[w.Config], Signal{ID: w.ID, Config: w.Config, Model: strings.TrimSpace(w.Model),
			State: state, Until: w.Until, Reason: w.Reason, Source: w.Source})
	}

	for id, p := range st.People {
		if !p.Revoked && p.TeamID != "" {
			s.people[id] = p.TeamID
			if e := strings.ToLower(strings.TrimSpace(p.Email)); e != "" {
				if s.emails == nil {
					s.emails = map[string]string{}
				}
				s.emails[id] = e
			}
		}
	}

	for teamID, p := range st.Policies {
		pol := Policy{
			ID:                 p.ID,
			Version:            int64(p.Version),
			TeamID:             teamID,
			AllowAllModels:     p.AllowAllModels,
			AllowedModels:      toSet(p.AllowedModels),
			AllowedProviders:   toSet(p.AllowedProviders),
			DeniedModels:       toSet(p.DeniedModels),
			PeopleInstructions: strings.TrimSpace(p.PeopleInstructions),
			DefaultModel:       strings.TrimSpace(p.DefaultModel),
			MCPTools:           toSet(p.MCPTools),
			Guardrails:         guardrailUses(p.Guardrails, s.guardrails),
			PIIAction:          normalizeAction(p.PIIAction),
			PIITypes:           piiTypes(p.PIITypes),
			DLPAction:          normalizeAction(p.DLPAction),
			RequireZDR:         p.RequireZDR,
			RequireNoTraining:  p.RequireNoTraining,
			FallbackSameModel:  p.FallbackSameModel,
			Revoked:            p.Revoked,
		}
		if p.MonthlyTokenQuota != nil {
			v := int64(*p.MonthlyTokenQuota)
			pol.MonthlyTokenQuota = &v
		}
		if p.MonthlyBudgetUSD != nil {
			v := float64(*p.MonthlyBudgetUSD)
			pol.MonthlyBudgetUSD = &v
		}
		if p.MaxTokensPerRequest != nil && *p.MaxTokensPerRequest > 0 {
			v := int64(*p.MaxTokensPerRequest)
			pol.MaxTokensPerRequest = &v
		}
		s.policiesByTeam[teamID] = pol
	}

	for _, pc := range st.Providers {
		if !pc.Enabled || pc.Revoked {
			continue
		}
		p := Provider{
			ID:          pc.ID,
			Slug:        strings.ToLower(pc.Provider),
			DisplayName: pc.DisplayName,
			Extra:       pc.ExtraConfig,
			ZDR:         pc.ZDR,
			NoTraining:  pc.NoTraining,
			RoutesOnly:  pc.RoutesOnly,
		}
		if pc.APIKey != nil {
			p.APIKey = *pc.APIKey
		}
		if pc.BaseURL != nil {
			p.BaseURL = strings.TrimRight(*pc.BaseURL, "/")
		}
		if Bedrock(p.Slug) && strings.HasPrefix(strings.TrimSpace(p.APIKey), "{") {
			if c, err := awscred.ParseKey(p.APIKey); err != nil {
				p.AWSErr = err.Error()
			} else {
				p.AWS = c
			}
		}
		if GoogleCloud(p.Slug) && strings.TrimSpace(p.APIKey) != "" {
			if acc, err := gsa.New(p.APIKey, []string{GoogleCloudScope}); err != nil {
				p.GoogleErr = err.Error()
			} else {
				p.Google = acc
			}
		}
		s.providersByID[p.ID] = p
		if p.RoutesOnly {
			continue // reached only by a route target that names it
		}
		s.providersBySlug[p.Slug] = append(s.providersBySlug[p.Slug], p)
	}
	// Deterministic choice when several configs exist for one provider.
	for slug := range s.providersBySlug {
		slices.SortFunc(s.providersBySlug[slug], func(a, b Provider) int { return strings.Compare(a.ID, b.ID) })
	}
	return s
}

// KeyByHash looks up an active API key by its SHA-256 hex digest.
func (s *Snapshot) KeyByHash(hash string) (Key, bool) {
	k, ok := s.keysByHash[hash]
	return k, ok
}

// Person returns the team of a person a delegating key may act for. People
// deactivated, without a team or without access to applications are not
// found.
func (s *Snapshot) Person(id string) (teamID string, ok bool) {
	teamID, ok = s.people[id]
	return teamID, ok
}

// PersonEmail returns the email of a person of the directory, sent only for
// a Google service account to act for them (ADR-0026).
func (s *Snapshot) PersonEmail(id string) (string, bool) {
	e, ok := s.emails[id]
	return e, ok
}

// indexSameModels groups the models the catalog says are the same model
// and version (same_model), keeping groups of two providers or more: one
// model per provider, the first by id.
func (s *Snapshot) indexSameModels() {
	groups := map[string][]AliasTarget{}
	names := map[string][]string{}
	for _, m := range s.models {
		key := strings.TrimSpace(m.SameModel)
		if key == "" || slices.ContainsFunc(groups[key], func(t AliasTarget) bool { return t.Provider == m.Provider }) {
			continue
		}
		groups[key] = append(groups[key], AliasTarget{Provider: m.Provider, Model: m.ID})
		for _, n := range append([]string{m.ID}, m.Aliases...) {
			if n = strings.TrimSpace(n); n != "" {
				names[key] = append(names[key], m.Provider+"/"+n)
			}
		}
	}
	for key, g := range groups {
		if len(g) < 2 {
			continue
		}
		if s.sameModels == nil {
			s.sameModels, s.sameKey = map[string][]AliasTarget{}, map[string]string{}
		}
		slices.SortFunc(g, func(a, b AliasTarget) int { return strings.Compare(a.Provider, b.Provider) })
		s.sameModels[key] = g
		for _, n := range names[key] {
			if _, taken := s.sameKey[n]; !taken {
				s.sameKey[n] = key
			}
		}
	}
}

// SameModel returns the same model and version at the organization's other
// providers (ADR-0034), by the catalog's same_model, for a model the
// request names by its id or an alias. Nil when the catalog gives none.
func (s *Snapshot) SameModel(provider, model string) []AliasTarget {
	key, ok := s.sameKey[strings.ToLower(provider)+"/"+model]
	if !ok {
		return nil
	}
	var out []AliasTarget
	for _, t := range s.sameModels[key] {
		if t.Provider != strings.ToLower(provider) {
			out = append(out, t)
		}
	}
	return out
}

// Models returns the models the organization can use, sorted. Nil when the
// control plane sent no list (before 0.4, or a standalone config file
// without one). Callers must not modify it.
func (s *Snapshot) Models() []WireModel { return s.models }

// Alias returns a model alias's targets, in order (ADR-0015). Callers must
// not modify them.
// MCPNames: the MCP servers' names, sorted.
func (s *Snapshot) MCPNames() []string {
	out := make([]string, 0, len(s.mcp))
	for n := range s.mcp {
		out = append(out, n)
	}
	slices.Sort(out)
	return out
}

// MCP returns the MCP server agents reach at /mcp/<name>.
func (s *Snapshot) MCP(name string) (MCPServer, bool) {
	m, ok := s.mcp[strings.ToLower(name)]
	return m, ok
}

// Suspended reports whether the organization is suspended: the gateway
// then refuses every request with 403 org_suspended (ADR-0020).
func (s *Snapshot) Suspended() bool { return s.suspended }

// OrgLimits is the organization's plan ceilings for the month (only
// MonthlyTokenQuota and MonthlyBudgetUSD are set), and whether it has any.
// A request passes only if it fits both its team's and these (ADR-0020).
func (s *Snapshot) OrgLimits() (Policy, bool) { return s.orgLimits, s.hasOrgLimits }

// MCPServers is every MCP server, by name.
func (s *Snapshot) MCPServers() []MCPServer {
	out := make([]MCPServer, 0, len(s.mcp))
	for _, m := range s.mcp {
		out = append(out, m)
	}
	slices.SortFunc(out, func(a, b MCPServer) int { return strings.Compare(a.Name, b.Name) })
	return out
}

// MCPAllowed says whether the policy lets its teams use server at all
// (tool ""), or call one of its tools.
func (p Policy) MCPAllowed(server, tool string) bool {
	if _, ok := p.MCPTools[server+"/*"]; ok {
		return true
	}
	if tool != "" {
		_, ok := p.MCPTools[server+"/"+tool]
		return ok
	}
	for t := range p.MCPTools {
		if strings.HasPrefix(t, server+"/") {
			return true
		}
	}
	return false
}

// Signal states (ADR-0033).
const (
	SignalAvoid = "avoid" // the target goes after the route's others
	SignalOut   = "out"   // the route leaves the target out
)

// Signal is a provider signal: for a config, and one of its models or all
// (Model empty), a state until a time.
type Signal struct {
	ID, Config, Model, State string
	Until                    time.Time
	Reason, Source           string
}

// SignalFor is the signal in force at now for config and model: "out" over
// "avoid", and of two alike the one that lasts longer.
func (s *Snapshot) SignalFor(config, model string, now time.Time) (Signal, bool) {
	var best Signal
	found := false
	for _, g := range s.signals[config] {
		if !g.Until.After(now) || (g.Model != "" && g.Model != model) {
			continue
		}
		if !found || (g.State == SignalOut && best.State != SignalOut) || (g.State == best.State && g.Until.After(best.Until)) {
			best, found = g, true
		}
	}
	return best, found
}

// LatencySignalsOff: the organization turned off the gateway's own signal
// by latency (ADR-0033).
func (s *Snapshot) LatencySignalsOff() bool { return s.latencyOff }

// HasSignals says whether any signal was received (a cheap check before
// looking at a route's targets).
func (s *Snapshot) HasSignals() bool { return len(s.signals) > 0 }

func (s *Snapshot) Alias(name string) ([]AliasTarget, bool) {
	t, ok := s.aliases[strings.ToLower(name)]
	return t, ok
}

// AliasNames lists the aliases, sorted.
func (s *Snapshot) AliasNames() []string { return s.aliasNames }

// PolicyForTeam returns the team's policy.
func (s *Snapshot) PolicyForTeam(teamID string) (Policy, bool) {
	p, ok := s.policiesByTeam[teamID]
	return p, ok
}

// Provider returns the preferred enabled configuration for a provider slug.
func (s *Snapshot) Provider(slug string) (Provider, bool) {
	list := s.providersBySlug[strings.ToLower(slug)]
	if len(list) == 0 {
		return Provider{}, false
	}
	return list[0], true
}

// ProviderConfig returns an enabled configuration by id, route-only ones
// included (migration 077).
func (s *Snapshot) ProviderConfig(id string) (Provider, bool) {
	p, ok := s.providersByID[id]
	return p, ok
}

// ProviderSlugs lists every provider with at least one enabled config
// that serves requests to it by name (not only routes).
func (s *Snapshot) ProviderSlugs() []string {
	out := make([]string, 0, len(s.providersBySlug))
	for slug := range s.providersBySlug {
		out = append(out, slug)
	}
	slices.Sort(out)
	return out
}

// ActiveKeys is the number of usable API keys.
func (s *Snapshot) ActiveKeys() int { return s.activeKeys }

// Age is how long ago the source last confirmed this configuration.
func (s *Snapshot) Age(now time.Time) time.Duration { return now.Sub(s.SyncedAt) }

func toSet(list []string) map[string]struct{} {
	m := make(map[string]struct{}, len(list))
	for _, v := range list {
		if v = strings.TrimSpace(v); v != "" {
			m[v] = struct{}{}
		}
	}
	return m
}

// piiTypes keeps the kinds of personal data the gateway detects, with
// their actions normalized; nil when none.
func piiTypes(m map[string]string) map[string]string {
	var out map[string]string
	for _, t := range pii.PersonalTypes {
		if a, ok := m[t]; ok {
			if out == nil {
				out = map[string]string{}
			}
			out[t] = normalizeAction(a)
		}
	}
	return out
}

func normalizeAction(a string) string {
	switch a = strings.ToLower(strings.TrimSpace(a)); a {
	case "log", "redact", "block":
		return a
	default:
		return "off"
	}
}

// Holder publishes the current State and Snapshot to concurrent readers.
// There is a single writer (the config source); readers never block.
type Holder struct {
	cur atomic.Pointer[entry]
}

type entry struct {
	state *State
	snap  *Snapshot
}

// Load returns the current snapshot, or nil before the first one exists.
func (h *Holder) Load() *Snapshot {
	if e := h.cur.Load(); e != nil {
		return e.snap
	}
	return nil
}

// State returns the state behind the current snapshot, or nil.
func (h *Holder) State() *State {
	if e := h.cur.Load(); e != nil {
		return e.state
	}
	return nil
}

// Store atomically replaces the current configuration.
func (h *Holder) Store(st *State, snap *Snapshot) {
	h.cur.Store(&entry{state: st, snap: snap})
}

// Replace stores st only if the current state is still old (nil = none
// yet). It reports whether it did. A fallback source uses it so that it can
// never overwrite a configuration the primary source stored meanwhile.
func (h *Holder) Replace(old, st *State, snap *Snapshot) bool {
	cur := h.cur.Load()
	if (cur == nil && old != nil) || (cur != nil && cur.state != old) {
		return false
	}
	return h.cur.CompareAndSwap(cur, &entry{state: st, snap: snap})
}

// guardrailUses: the policy's guardrails that exist, are on and check the
// stage named; the first of each name and stage.
func guardrailUses(in []WireGuardrailUse, have map[string]guardrail.Config) []GuardrailUse {
	var out []GuardrailUse
	seen := map[string]bool{}
	for _, u := range in {
		g, ok := have[strings.TrimSpace(u.Name)]
		if !ok || !guardrail.Supports(g.Kind, u.Stage) || seen[g.Name+"/"+u.Stage] {
			continue
		}
		seen[g.Name+"/"+u.Stage] = true
		out = append(out, GuardrailUse{Name: g.Name, Stage: u.Stage, Block: u.Action == "block"})
	}
	return out
}

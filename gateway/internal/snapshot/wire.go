// Package snapshot holds the gateway's view of its configuration: API keys,
// team policies and provider credentials. A Snapshot is immutable once built;
// the gateway swaps whole snapshots atomically and never mutates one in place.
//
// Nothing in the request path talks to the control plane, a database or Redis.
// Everything a request needs is a map lookup in the current Snapshot.
package snapshot

import (
	"bytes"
	"fmt"
	"strconv"
	"time"
)

// The types in this file mirror the sync protocol v2 wire format, defined in
// api/sync/v2/sync-response.schema.json at the repository root.

// Int64 decodes a JSON number or a numeric string. The control plane is a
// Node.js service backed by PostgreSQL, and node-postgres serialises BIGINT
// columns as strings, so both shapes show up on the wire.
type Int64 int64

func (i *Int64) UnmarshalJSON(b []byte) error {
	s := string(bytes.Trim(bytes.TrimSpace(b), `"`))
	if s == "" || s == "null" {
		*i = 0
		return nil
	}
	if v, err := strconv.ParseInt(s, 10, 64); err == nil {
		*i = Int64(v)
		return nil
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return fmt.Errorf("snapshot: %q is not an integer", s)
	}
	*i = Int64(f)
	return nil
}

// Float64 decodes a JSON number or a numeric string (PostgreSQL DECIMAL
// columns arrive as strings, e.g. "100.00").
type Float64 float64

func (f *Float64) UnmarshalJSON(b []byte) error {
	s := string(bytes.Trim(bytes.TrimSpace(b), `"`))
	if s == "" || s == "null" {
		*f = 0
		return nil
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return fmt.Errorf("snapshot: %q is not a number", s)
	}
	*f = Float64(v)
	return nil
}

// SyncResponse is the body of GET /api/internal/sync on the control plane,
// and also the format of the standalone config file.
type SyncResponse struct {
	CurrentVersion    Int64                `json:"current_version"`
	NextSyncInSeconds Int64                `json:"next_sync_in_seconds"`
	Policies          []WirePolicy         `json:"policies"`
	APIKeys           []WireAPIKey         `json:"api_keys"`
	ProviderConfigs   []WireProviderConfig `json:"provider_configs"`
	// MonthUsage is each team's usage this month as the control plane
	// counted it. Sent with every sync, full or delta, since it is not
	// versioned; absent from control planes before 0.3.
	MonthUsage *WireMonthUsage `json:"month_usage,omitempty"`
	// People is the directory of people a delegating key may act for
	// (X-Stratum-User). Versioned like keys; absent from control planes
	// before 0.4, and then nobody can be acted for.
	People []WirePerson `json:"people,omitempty"`
	// Models the organization can use, for GET /v1/models: catalog models
	// it has not turned off, of providers it configured. Not versioned:
	// sent with every sync, full or delta, and replaces what the gateway
	// had. Absent from control planes before 0.4.
	Models []WireModel `json:"models,omitempty"`
	// ModelAliases are the organization's model aliases (ADR-0015): a
	// request for "stratum/<name>" goes to the first target its policy
	// allows, and on to the next while a provider fails. Not versioned:
	// sent with every sync, and replaces what the gateway had. Absent from
	// control planes before 0.5.
	ModelAliases []WireAlias `json:"model_aliases,omitempty"`
	// ProviderSignals are the organization's provider signals in force
	// (ADR-0033): a route's target to avoid (last) or to leave out, until a
	// time, and why. Not versioned: a response that carries the list
	// replaces it. Absent from control planes before 1.4.
	ProviderSignals []WireSignal `json:"provider_signals,omitempty"`
	// MCPServers are the organization's MCP servers that are turned on
	// (ADR-0016), served at /mcp/<name>. Not versioned: a response that
	// carries the list replaces it. Absent from control planes before 0.7.
	MCPServers []WireMCPServer `json:"mcp_servers,omitempty"`
	// Guardrails are the organization's external guardrails that are turned
	// on (ADR-0024), with their credentials; each policy says which it uses.
	// Not versioned: a response that carries the list replaces it. Absent
	// from control planes before 1.0.
	Guardrails []WireGuardrail `json:"guardrails,omitempty"`
	// Organization is the organization's state: a suspended one is refused
	// everything (403 org_suspended). Not versioned: sent with every sync,
	// full or delta. Absent from control planes before 1.0, and then the
	// organization is active.
	Organization *WireOrganization `json:"organization,omitempty"`
}

// WireOrganization is what the gateway needs to know of its organization.
type WireOrganization struct {
	// Status is "active" or "suspended" (ADR-0020).
	Status string `json:"status"`
	// The plan's ceilings for the whole organization this month, on top of
	// each team's (nil: none). Absent from control planes before 1.0.
	MonthlyTokenQuota *Int64   `json:"monthly_token_quota,omitempty"`
	MonthlyBudgetUSD  *Float64 `json:"monthly_budget_usd,omitempty"`
	// LatencySignals false: the organization turned off the gateway's own
	// signal by latency (ADR-0033). Absent: on. From 1.4.
	LatencySignals *bool `json:"latency_signals,omitempty"`
}

// WireAlias is a model alias: a name and its targets, in order.
type WireAlias struct {
	Name    string            `json:"name"`
	Targets []WireAliasTarget `json:"targets"`
}

// WireMCPServer is an MCP server agents reach through the gateway at
// /mcp/<name>. Headers (its credential among them) are added to every
// request to it; agents never see them.
type WireMCPServer struct {
	Name    string            `json:"name"`
	URL     string            `json:"url"`
	Headers map[string]string `json:"headers,omitempty"`
	// Description: what it is for, as the console has it (from 0.8).
	Description string `json:"description,omitempty"`
	// GitHubApp: the server's credential is a GitHub App's installation
	// token, which the gateway asks GitHub for (ADR-0025, from 1.1).
	GitHubApp *WireGitHubApp `json:"github_app,omitempty"`
	// GoogleServiceAccount: the server's credential is a Google service
	// account with domain-wide delegation, acting for the person of each
	// request (ADR-0026, from 1.3).
	GoogleServiceAccount *WireGoogleServiceAccount `json:"google_service_account,omitempty"`
	// AlwaysOn: applications offer it without the person choosing it
	// (GET /v1/stratum/mcp says so; from 1.3).
	AlwaysOn bool `json:"always_on,omitempty"`
	// PersonAccount: the server's credential is each person's own account,
	// granted when they signed in with the organization's SSO (ADR-0027,
	// from 1.4): the gateway asks the console for the person's token.
	PersonAccount *WirePersonAccount `json:"person_account,omitempty"`
}

// WirePersonAccount: the scopes the server needs from each person's
// account. The console checks them against what the person granted.
type WirePersonAccount struct {
	Scopes []string `json:"scopes"`
}

// WireGoogleServiceAccount is a Google service account's JSON key, the
// scopes the Workspace administrator delegated to it, and the mailbox it
// acts for when an agent calls without a person (empty: such calls are
// refused). The gateway signs a JWT for the person and asks Google for an
// access token that goes as Authorization: Bearer to the MCP server.
type WireGoogleServiceAccount struct {
	Key     string   `json:"key"`
	Scopes  []string `json:"scopes"`
	Subject string   `json:"subject,omitempty"`
}

// WireGitHubApp is a GitHub App installation, with the App's private key:
// the gateway signs a JWT with it and asks GitHub for an installation token
// that goes as Authorization: Bearer to the MCP server.
type WireGitHubApp struct {
	AppID          string `json:"app_id"`
	InstallationID string `json:"installation_id"`
	PrivateKey     string `json:"private_key"`
	// APIURL: GitHub Enterprise Server's API (https://<host>/api/v3);
	// empty, github.com.
	APIURL string `json:"api_url,omitempty"`
}

// WireGuardrail is an external guardrail (ADR-0024): a service the gateway
// asks about what goes to a model or comes back from it.
type WireGuardrail struct {
	Name string `json:"name"`
	// Kind: azure_prompt_shields, azure_content_safety, aws_bedrock,
	// lakera, openai_moderation or llama_guard.
	Kind     string            `json:"kind"`
	URL      string            `json:"url,omitempty"`
	Secret   string            `json:"secret,omitempty"`
	Settings map[string]string `json:"settings,omitempty"`
	// TimeoutMs: how long the gateway waits for it (default 2000).
	TimeoutMs int `json:"timeout_ms,omitempty"`
	// FailClosed: a request it did not answer about is refused (503);
	// otherwise it goes, labeled guardrail_skipped.
	FailClosed bool `json:"fail_closed,omitempty"`
}

// WireGuardrailUse is a guardrail a policy uses: on what goes to the model
// (stage "input") or what comes back ("output"), and whether a flagged one
// is refused ("block") or only recorded ("log").
type WireGuardrailUse struct {
	Name   string `json:"name"`
	Stage  string `json:"stage"`
	Action string `json:"action"`
}

// WireAliasTarget is one model an alias may go to.
// WireSignal is a provider signal (ADR-0033): for one provider config, and
// one of its models or all, "avoid" (the target goes after the others of a
// route) or "out" (the route leaves it out) until Until.
type WireSignal struct {
	ID     string    `json:"id"`
	Config string    `json:"config"`
	Model  string    `json:"model,omitempty"`
	State  string    `json:"state"`
	Until  time.Time `json:"until"`
	Reason string    `json:"reason,omitempty"`
	Source string    `json:"source,omitempty"` // manual (the console); the gateway's own are not synced
}

type WireAliasTarget struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
	// Config: one config of the provider, by id (from 1.4).
	Config string `json:"config,omitempty"`
}

// WireModel is one model the organization can use. Each policy shows the
// ones it allows, as the gateway decides it for a request.
type WireModel struct {
	Provider string `json:"provider"`
	ID       string `json:"id"`
	Name     string `json:"name,omitempty"`
	// Kind is what the model is for: chat, embedding, image, transcription,
	// speech, moderation or other. Control planes before 0.6 do not send it.
	Kind string `json:"kind,omitempty"`
	// Capabilities: what a chat model can do besides text, "tools" and
	// "vision" (it reads images). Control planes before 0.8 do not send them.
	Capabilities []string `json:"capabilities,omitempty"`
	// SameModel: the catalog's key for one model and version that several
	// providers serve (ADR-0034), and Aliases, the other names a request
	// may use for it. Control planes before 1.4 send neither.
	SameModel string   `json:"same_model,omitempty"`
	Aliases   []string `json:"aliases,omitempty"`
}

// WirePerson is one entry of the people directory: an id the control plane
// knows and the team whose policy applies to requests made for them.
type WirePerson struct {
	ID      string `json:"id"`
	TeamID  string `json:"team_id"`
	Version Int64  `json:"version"`
	Revoked bool   `json:"revoked"`
	// Email: only for an organization with a Google service account (ADR-0026),
	// and only of someone its identity provider vouched for (from 1.3).
	Email string `json:"email,omitempty"`
}

// WireMonthUsage is the organization's usage in the current UTC month, per
// team, from every gateway's usage reports. Teams without usage are left out.
type WireMonthUsage struct {
	Month string          `json:"month"` // "2006-01", UTC
	Teams []WireTeamUsage `json:"teams"`
}

// WireTeamUsage is one team's usage this month: tokens in and out, and the
// cost the control plane computed with the organization's prices.
type WireTeamUsage struct {
	TeamID  string  `json:"team_id"`
	Tokens  Int64   `json:"tokens"`
	CostUSD Float64 `json:"cost_usd"`
}

// WirePolicy is a team policy. One row per team: the control plane joins
// policies to teams, so a policy shared by two teams arrives twice.
type WirePolicy struct {
	ID               string   `json:"id"`
	TeamID           string   `json:"team_id"`
	Version          Int64    `json:"version"`
	AllowedModels    []string `json:"allowed_models"`
	AllowAllModels   bool     `json:"allow_all_models"`
	AllowedProviders []string `json:"allowed_providers,omitempty"`
	// Models the organization turned off, with every ID and "provider/ID"
	// form: refused even when the policy allows every model.
	DeniedModels      []string `json:"denied_models,omitempty"`
	MonthlyTokenQuota *Int64   `json:"monthly_token_quota"`
	MonthlyBudgetUSD  *Float64 `json:"monthly_budget_usd"`
	// MaxTokensPerRequest caps the output tokens of each request; absent
	// from control planes before 0.3.
	MaxTokensPerRequest *Int64 `json:"max_tokens_per_request,omitempty"`
	// PeopleInstructions is a system instruction added to the requests an
	// application makes for a person (X-Stratum-User); absent before 0.3.
	PeopleInstructions string `json:"people_instructions,omitempty"`
	// DefaultModel is "provider/model" or a route, "stratum/<name>": marked
	// in GET /v1/models, and where requests that name no model go. Absent
	// from control planes before 0.6.
	DefaultModel string `json:"default_model,omitempty"`
	// MCPTools are the MCP tools the policy's teams may call: "server/*" or
	// "server/tool" (ADR-0016). Empty: none.
	MCPTools []string `json:"mcp_tools,omitempty"`
	// Guardrails the policy uses (ADR-0024), in order. Absent before 1.0.
	Guardrails []WireGuardrailUse `json:"guardrails,omitempty"`
	PIIAction  string             `json:"pii_action,omitempty"`
	DLPAction  string             `json:"dlp_action,omitempty"`
	// PIITypes: an action per kind of personal data (email, phone,
	// credit_card, ssn, ci_uy, ip_address) that differs from PIIAction:
	// mail addresses only logged while documents are blocked, say. Absent
	// before 1.4: PIIAction for every kind. pii_type_actions, as the
	// console sends it and the schema names it (not pii_types: that is a
	// column of migration 010 nothing reads).
	PIITypes map[string]string `json:"pii_type_actions,omitempty"`
	// RequireZDR and RequireNoTraining: only providers the organization
	// marked as keeping no data (zero data retention) or not training on
	// it. Absent before 1.4: any provider.
	RequireZDR        bool `json:"require_zdr,omitempty"`
	RequireNoTraining bool `json:"require_no_training,omitempty"`
	// FallbackSameModel: when a provider fails before anything reached the
	// client, a direct request goes on to the same model at another
	// provider (ADR-0034). Absent before 1.4: no fallback.
	FallbackSameModel bool `json:"fallback_same_model,omitempty"`
	Revoked           bool `json:"revoked"`
}

// WireAPIKey is a developer API key. Only the SHA-256 hex digest travels;
// the raw key never leaves the control plane.
type WireAPIKey struct {
	ID      string `json:"id"`
	KeyHash string `json:"key_hash"`
	TeamID  string `json:"team_id"`
	Label   string `json:"label,omitempty"`
	Version Int64  `json:"version"`
	Revoked bool   `json:"revoked"`
	// Agent keys only: every request of the key goes to this model.
	DefaultProvider string `json:"default_provider,omitempty"`
	DefaultModel    string `json:"default_model,omitempty"`
	// Delegates lets the key send X-Stratum-User: the request then follows
	// that person's team policy and its usage is reported as theirs.
	Delegates bool `json:"delegates,omitempty"`
}

// WireProviderConfig carries the customer's own provider credentials.
// APIKey is plaintext on the wire (TLS + sync token) and is encrypted
// whenever the gateway writes a snapshot to disk.
type WireProviderConfig struct {
	ID          string         `json:"id"`
	Provider    string         `json:"provider"`
	DisplayName string         `json:"display_name,omitempty"`
	APIKey      *string        `json:"api_key"`
	BaseURL     *string        `json:"base_url"`
	ExtraConfig map[string]any `json:"extra_config,omitempty"`
	Enabled     bool           `json:"enabled"`
	Version     Int64          `json:"version"`
	Revoked     bool           `json:"revoked"`
	// ZDR and NoTraining: what the organization says its agreement with the
	// provider promises (the gateway cannot verify it). Absent before 1.4.
	ZDR        bool `json:"zdr,omitempty"`
	NoTraining bool `json:"no_training,omitempty"`
	// RoutesOnly: the config serves only route targets that name it, not
	// requests to its provider by name (from 1.4).
	RoutesOnly bool `json:"routes_only,omitempty"`
}

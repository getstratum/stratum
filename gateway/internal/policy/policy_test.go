package policy

import (
	"testing"

	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

func set(v ...string) map[string]struct{} {
	m := map[string]struct{}{}
	for _, s := range v {
		m[s] = struct{}{}
	}
	return m
}

func TestCheck(t *testing.T) {
	base := snapshot.Policy{AllowedModels: set("gpt-4o", "anthropic/claude-sonnet-4")}

	cases := []struct {
		name     string
		pol      snapshot.Policy
		found    bool
		provider string
		model    string
		code     string
	}{
		{"no policy fails closed", base, false, "openai", "gpt-4o", "no_policy"},
		{"revoked team", snapshot.Policy{Revoked: true, AllowAllModels: true}, true, "openai", "gpt-4o", "team_disabled"},
		{"bare model allowed", base, true, "openai", "gpt-4o", ""},
		{"qualified entry matches", base, true, "anthropic", "claude-sonnet-4", ""},
		{"model not allowed", base, true, "openai", "gpt-4.1", "model_not_allowed"},
		{"empty allowlist denies", snapshot.Policy{}, true, "openai", "gpt-4o", "model_not_allowed"},
		{"allow all", snapshot.Policy{AllowAllModels: true}, true, "groq", "anything", ""},
		{"provider restriction", snapshot.Policy{AllowAllModels: true, AllowedProviders: set("openai")}, true, "groq", "x", "provider_not_allowed"},
		{"missing model", snapshot.Policy{AllowAllModels: true}, true, "openai", "", "missing_model"},
		{"turned off beats allow all", snapshot.Policy{AllowAllModels: true, DeniedModels: set("o3")}, true, "openai", "o3", "model_disabled"},
		{"turned off, qualified form", snapshot.Policy{AllowAllModels: true, DeniedModels: set("openai/o3")}, true, "openai", "o3", "model_disabled"},
		{"turned off beats the allowlist", snapshot.Policy{AllowedModels: set("gpt-4o"), DeniedModels: set("gpt-4o")}, true, "openai", "gpt-4o", "model_disabled"},
		{"another provider's model of that name", snapshot.Policy{AllowAllModels: true, DeniedModels: set("openai/o3")}, true, "azure", "o3", ""},
		{"provider check first", snapshot.Policy{AllowAllModels: true, AllowedProviders: set("openai"), DeniedModels: set("x")}, true, "groq", "x", "provider_not_allowed"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			v := Check(tc.pol, tc.found, tc.provider, tc.model)
			got := ""
			if v != nil {
				got = v.Code
			}
			if got != tc.code {
				t.Fatalf("got %q, want %q", got, tc.code)
			}
		})
	}
}

func TestCheckDataTerms(t *testing.T) {
	marked := snapshot.Provider{Slug: "groq", ZDR: true, NoTraining: true}
	plain := snapshot.Provider{Slug: "openai"}
	cases := []struct {
		name string
		pol  snapshot.Policy
		prov snapshot.Provider
		code string
	}{
		{"no rule, any provider", snapshot.Policy{}, plain, ""},
		{"zdr required, marked", snapshot.Policy{RequireZDR: true}, marked, ""},
		{"zdr required, not marked", snapshot.Policy{RequireZDR: true}, plain, "provider_not_zdr"},
		{"no training required, not marked", snapshot.Policy{RequireNoTraining: true}, plain, "provider_may_train"},
		{"no training required, only zdr", snapshot.Policy{RequireNoTraining: true}, snapshot.Provider{Slug: "x", ZDR: true}, "provider_may_train"},
		{"both required, both marked", snapshot.Policy{RequireZDR: true, RequireNoTraining: true}, marked, ""},
	}
	for _, c := range cases {
		v := CheckDataTerms(c.pol, c.prov)
		got := ""
		if v != nil {
			got = v.Code
		}
		if got != c.code {
			t.Errorf("%s: got %q, want %q", c.name, got, c.code)
		}
	}
}

package snapshot

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func mustDecode(t *testing.T, js string) *SyncResponse {
	t.Helper()
	var r SyncResponse
	if err := json.Unmarshal([]byte(js), &r); err != nil {
		t.Fatalf("decode: %v", err)
	}
	return &r
}

// node-postgres sends BIGINT and DECIMAL as strings; both must decode.
func TestDecodeAcceptsNumericStrings(t *testing.T) {
	r := mustDecode(t, `{
	  "current_version": "42",
	  "next_sync_in_seconds": 30,
	  "policies": [{"id":"pol_1","team_id":"t1","version":"35","allowed_models":["gpt-4o"],
	                "allow_all_models":false,"monthly_token_quota":"1000000","monthly_budget_usd":"100.00",
	                "pii_action":"redact","revoked":false}],
	  "api_keys": [{"id":"u1","key_hash":"ABC","team_id":"t1","version":28,"revoked":false}],
	  "provider_configs": []
	}`)
	if r.CurrentVersion != 42 || r.Policies[0].Version != 35 {
		t.Fatalf("versions: %+v", r)
	}
	if *r.Policies[0].MonthlyTokenQuota != 1000000 || *r.Policies[0].MonthlyBudgetUSD != 100 {
		t.Fatalf("quota/budget: %+v", r.Policies[0])
	}
}

func TestApplyDeltaKeepsHigherVersion(t *testing.T) {
	base, err := (*State)(nil).Apply(mustDecode(t, `{"current_version":10,
	  "api_keys":[{"id":"u1","key_hash":"h1","team_id":"t1","version":10,"revoked":false}]}`), true)
	if err != nil {
		t.Fatal(err)
	}
	// An older copy arriving late must not overwrite the newer one.
	next, err := base.Apply(mustDecode(t, `{"current_version":10,
	  "api_keys":[{"id":"u1","key_hash":"OLD","team_id":"t1","version":3,"revoked":false}]}`), false)
	if err != nil {
		t.Fatal(err)
	}
	if next.APIKeys["u1"].KeyHash != "h1" {
		t.Fatalf("stale delta overwrote newer key: %+v", next.APIKeys["u1"])
	}
	if base.APIKeys["u1"].KeyHash != "h1" {
		t.Fatal("Apply mutated its receiver")
	}
}

func TestBuildIndexesAndSkipsRevoked(t *testing.T) {
	st, _ := (*State)(nil).Apply(mustDecode(t, `{"current_version":5,
	  "policies":[{"id":"p","team_id":"t1","version":1,"allowed_models":["gpt-4o"],"pii_action":"BLOCK"}],
	  "api_keys":[
	    {"id":"u1","key_hash":"AAAA","team_id":"t1","version":1,"revoked":false},
	    {"id":"u2","key_hash":"bbbb","team_id":"t1","version":2,"revoked":true}],
	  "provider_configs":[
	    {"id":"pc_b","provider":"openai","api_key":"sk-b","enabled":true,"version":3,"revoked":false},
	    {"id":"pc_a","provider":"OpenAI","api_key":"sk-a","base_url":"https://x/","enabled":true,"version":4,"revoked":false},
	    {"id":"pc_c","provider":"groq","api_key":"g","enabled":false,"version":5,"revoked":false}]}`), true)
	s := Build(st, time.Now())

	if _, ok := s.KeyByHash("aaaa"); !ok {
		t.Fatal("key hash lookup must be case-insensitive on the stored side")
	}
	if _, ok := s.KeyByHash("bbbb"); ok {
		t.Fatal("revoked key must not resolve")
	}
	if s.ActiveKeys() != 1 {
		t.Fatalf("active keys = %d", s.ActiveKeys())
	}
	p, _ := s.PolicyForTeam("t1")
	if p.PIIAction != "block" || p.DLPAction != "off" {
		t.Fatalf("actions not normalized: %+v", p)
	}
	prov, ok := s.Provider("openai")
	if !ok || prov.ID != "pc_a" || prov.BaseURL != "https://x" {
		t.Fatalf("provider choice not deterministic or base url not trimmed: %+v", prov)
	}
	if _, ok := s.Provider("groq"); ok {
		t.Fatal("disabled provider must not resolve")
	}
}

func TestGuard(t *testing.T) {
	keys := func(n int, revokedFrom int) *SyncResponse {
		r := &SyncResponse{CurrentVersion: 1}
		for i := 0; i < n; i++ {
			r.APIKeys = append(r.APIKeys, WireAPIKey{
				ID: "u" + string(rune('a'+i)), KeyHash: "h" + string(rune('a'+i)), TeamID: "t", Version: 1,
				Revoked: i >= revokedFrom,
			})
		}
		return r
	}
	prev, _ := (*State)(nil).Apply(keys(20, 20), true)

	vanished, _ := (*State)(nil).Apply(keys(5, 5), true)
	if err := Guard(prev, vanished, 0.5, 10); !errors.Is(err, ErrSuspiciousChange) {
		t.Fatalf("15/20 keys vanishing must be rejected, got %v", err)
	}

	// Same outcome reached through explicit revocations is an operator's
	// decision (e.g. incident response) and must pass.
	revoked, _ := (*State)(nil).Apply(keys(20, 2), true)
	if err := Guard(prev, revoked, 0.5, 10); err != nil {
		t.Fatalf("explicit mass revocation must pass, got %v", err)
	}

	small, _ := (*State)(nil).Apply(keys(4, 4), true)
	tiny, _ := (*State)(nil).Apply(keys(0, 0), true)
	if err := Guard(small, tiny, 0.5, 10); err != nil {
		t.Fatalf("installations below minKeys skip the ratio check, got %v", err)
	}
}

func TestPersistRoundTrip(t *testing.T) {
	key := []byte(strings.Repeat("k", 32))
	path := filepath.Join(t.TempDir(), "sub", "snapshot.bin")
	secret := "sk-very-secret"
	st, _ := (*State)(nil).Apply(&SyncResponse{CurrentVersion: 7, ProviderConfigs: []WireProviderConfig{
		{ID: "pc", Provider: "openai", APIKey: &secret, Enabled: true, Version: 7},
	}}, true)

	if err := Save(path, key, st); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(path)
	if strings.Contains(string(raw), secret) {
		t.Fatal("provider key written to disk in plaintext")
	}
	if fi, _ := os.Stat(path); fi.Mode().Perm() != 0o600 {
		t.Fatalf("snapshot file mode = %v", fi.Mode().Perm())
	}

	got, err := Load(path, key)
	if err != nil {
		t.Fatal(err)
	}
	if got.Version != 7 || *got.Providers["pc"].APIKey != secret {
		t.Fatalf("round trip lost data: %+v", got)
	}

	if _, err := Load(path, []byte(strings.Repeat("x", 32))); err == nil {
		t.Fatal("wrong key must fail")
	}
	if _, err := Load(filepath.Join(t.TempDir(), "missing"), key); !errors.Is(err, ErrNoSnapshot) {
		t.Fatalf("missing file: %v", err)
	}
}

func TestHolderConcurrentReads(t *testing.T) {
	var h Holder
	if h.Load() != nil {
		t.Fatal("empty holder must return nil")
	}
	done := make(chan struct{})
	go func() {
		for i := 0; i < 1000; i++ {
			st := NewState()
			st.Version = int64(i)
			h.Store(st, Build(st, time.Now()))
		}
		close(done)
	}()
	for {
		select {
		case <-done:
			if h.Load().Version != 999 {
				t.Fatalf("final version %d", h.Load().Version)
			}
			return
		default:
			if s := h.Load(); s != nil && s.Version < 0 {
				t.Fatal("impossible")
			}
		}
	}
}

func TestSealDetectsTampering(t *testing.T) {
	key := []byte(strings.Repeat("k", 32))
	st, _ := (*State)(nil).Apply(&SyncResponse{CurrentVersion: 3}, true)
	sealed, err := Seal(key, st)
	if err != nil {
		t.Fatal(err)
	}
	got, err := Open(key, sealed)
	if err != nil || got.Version != 3 {
		t.Fatalf("open: %v %+v", err, got)
	}
	bad := append([]byte(nil), sealed...)
	bad[len(bad)-1] ^= 1
	if _, err := Open(key, bad); err == nil {
		t.Fatal("a modified blob must not open")
	}
	if _, err := Open(key, []byte("not a snapshot")); err == nil {
		t.Fatal("garbage must not open")
	}
}

func TestHolderReplace(t *testing.T) {
	var h Holder
	a, _ := (*State)(nil).Apply(&SyncResponse{CurrentVersion: 1}, true)
	b, _ := (*State)(nil).Apply(&SyncResponse{CurrentVersion: 2}, true)
	c, _ := (*State)(nil).Apply(&SyncResponse{CurrentVersion: 3}, true)

	if h.Replace(a, b, Build(b, time.Time{})) {
		t.Fatal("replace must fail when the holder does not hold old")
	}
	if !h.Replace(nil, a, Build(a, time.Time{})) || h.State() != a {
		t.Fatal("replace on an empty holder with old=nil must succeed")
	}
	if h.Replace(nil, b, Build(b, time.Time{})) {
		t.Fatal("replace with old=nil must fail once the holder is not empty")
	}
	h.Store(c, Build(c, time.Time{})) // the primary source wins meanwhile
	if h.Replace(a, b, Build(b, time.Time{})) || h.State() != c {
		t.Fatal("replace must not overwrite what the primary source stored")
	}
}

func TestModelAliases(t *testing.T) {
	resp := &SyncResponse{CurrentVersion: 1, ModelAliases: []WireAlias{
		{Name: " Rapido ", Targets: []WireAliasTarget{{Provider: "OpenAI", Model: " gpt-4o-mini "}, {Provider: "stratum", Model: "loop"}, {Provider: "", Model: "x"},
			{Provider: "groq", Model: "a"}, {Provider: "groq", Model: "b"}, {Provider: "groq", Model: "c"}, {Provider: "groq", Model: "d"}}},
		{Name: "bad name!", Targets: []WireAliasTarget{{Provider: "openai", Model: "gpt-4o"}}},
		{Name: "vacio", Targets: nil},
		{Name: "claude", Targets: []WireAliasTarget{{Provider: "anthropic", Model: "claude-haiku-4-5"}}},
	}}
	st, err := (*State)(nil).Apply(resp, true)
	if err != nil {
		t.Fatal(err)
	}
	s := Build(st, time.Now())
	got, ok := s.Alias("RAPIDO")
	want := []AliasTarget{{Provider: "openai", Model: "gpt-4o-mini"}, {Provider: "groq", Model: "a"}, {Provider: "groq", Model: "b"}, {Provider: "groq", Model: "c"}}
	if !ok || !slices.Equal(got, want) {
		t.Errorf("rapido = %v (at most %d targets, never stratum, lowercase providers)", got, MaxAliasTargets)
	}
	if names := s.AliasNames(); !slices.Equal(names, []string{"claude", "rapido"}) {
		t.Errorf("names %v", names)
	}

	// A delta without the list keeps it; a list replaces it, an empty one too.
	st2, _ := st.Apply(&SyncResponse{CurrentVersion: 2}, false)
	if _, ok := Build(st2, time.Now()).Alias("rapido"); !ok {
		t.Error("a delta without aliases dropped them")
	}
	st3, _ := st2.Apply(&SyncResponse{CurrentVersion: 3, ModelAliases: []WireAlias{}}, false)
	if _, ok := Build(st3, time.Now()).Alias("rapido"); ok {
		t.Error("an empty list kept them")
	}
}

func TestMCPServerWithAGitHubApp(t *testing.T) {
	k, _ := rsa.GenerateKey(rand.Reader, 2048)
	key := string(pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(k)}))
	st := &State{MCP: []WireMCPServer{
		{Name: "github", URL: "https://api.githubcopilot.com/mcp/", GitHubApp: &WireGitHubApp{AppID: "7", InstallationID: "42", PrivateKey: key}},
		{Name: "mal", URL: "https://api.githubcopilot.com/mcp/", GitHubApp: &WireGitHubApp{AppID: "7", InstallationID: "42", PrivateKey: "no"}},
		{Name: "tickets", URL: "https://mcp.tickets/mcp", Headers: map[string]string{"X-API-Key": "k"}},
	}}
	s := Build(st, time.Now())
	gh, _ := s.MCP("github")
	if gh.GitHubApp == nil || gh.GitHubApp.API != "https://api.github.com" || gh.AppProblem != "" {
		t.Fatalf("github: %+v", gh)
	}
	bad, _ := s.MCP("mal")
	if _, err := bad.Credentials(context.Background(), ""); err == nil || !strings.Contains(err.Error(), "private key") {
		t.Fatalf("mal: %v", err)
	}
	tk, _ := s.MCP("tickets")
	if h, err := tk.Credentials(context.Background(), ""); err != nil || h["X-API-Key"] != "k" {
		t.Fatalf("tickets: %v %v", h, err)
	}
}

func TestMCPServerWithEachPersonsOwnAccount(t *testing.T) {
	st := &State{MCP: []WireMCPServer{
		{Name: "gmail", URL: "https://gmailmcp.googleapis.com/mcp/v1", PersonAccount: &WirePersonAccount{Scopes: []string{"https://www.googleapis.com/auth/gmail.compose"}}},
		{Name: "mal", URL: "https://gmailmcp.googleapis.com/mcp/v1", PersonAccount: &WirePersonAccount{}},
	}}
	s := Build(st, time.Now())
	g, _ := s.MCP("gmail")
	if !g.PersonAccount() || g.ActsForPeople() || g.AppProblem != "" {
		t.Fatalf("gmail: %+v", g)
	}
	// Its own headers only: the person's token comes from the console, per call.
	if h, err := g.Credentials(context.Background(), ""); err != nil || h["Authorization"] != "" {
		t.Fatalf("gmail credentials: %v %v", h, err)
	}
	bad, _ := s.MCP("mal")
	if _, err := bad.Credentials(context.Background(), ""); err == nil || bad.PersonAccount() {
		t.Fatalf("mal: %v", err)
	}
}

func TestMCPServerWithAGoogleServiceAccountAndPeopleEmails(t *testing.T) {
	k, _ := rsa.GenerateKey(rand.Reader, 2048)
	der, _ := x509.MarshalPKCS8PrivateKey(k)
	key, _ := json.Marshal(map[string]string{"type": "service_account", "client_email": "sa@p.iam.gserviceaccount.com",
		"private_key": string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))})
	scopes := []string{"https://www.googleapis.com/auth/gmail.readonly"}
	st := &State{
		MCP: []WireMCPServer{
			{Name: "gmail", URL: "https://gmailmcp.googleapis.com/mcp/v1", Headers: map[string]string{"X-Goog-User-Project": "p"},
				GoogleServiceAccount: &WireGoogleServiceAccount{Key: string(key), Scopes: scopes, Subject: " Buzon@Acme.com "}},
			{Name: "mal", URL: "https://drivemcp.googleapis.com/mcp/v1", GoogleServiceAccount: &WireGoogleServiceAccount{Key: "{}", Scopes: scopes}},
		},
		People: map[string]WirePerson{
			"ana":   {ID: "ana", TeamID: "t1", Email: "Ana@Acme.com"},
			"bruno": {ID: "bruno", TeamID: "t1"},
			"carla": {ID: "carla", TeamID: "t1", Email: "carla@acme.com", Revoked: true},
		},
	}
	s := Build(st, time.Now())
	g, _ := s.MCP("gmail")
	if g.Google == nil || g.GoogleSubject != "buzon@acme.com" || !g.ActsForPeople() || g.AppProblem != "" {
		t.Fatalf("gmail: %+v", g)
	}
	// Without a person, its own headers and no token (Google lists tools without one).
	if h, err := g.Credentials(context.Background(), ""); err != nil || h["Authorization"] != "" || h["X-Goog-User-Project"] != "p" {
		t.Fatalf("no subject: %v %v", h, err)
	}
	bad, _ := s.MCP("mal")
	if _, err := bad.Credentials(context.Background(), "ana@acme.com"); err == nil || !strings.Contains(err.Error(), "service account") {
		t.Fatalf("mal: %v", err)
	}
	if e, ok := s.PersonEmail("ana"); !ok || e != "ana@acme.com" {
		t.Fatalf("ana: %q", e)
	}
	for _, id := range []string{"bruno", "carla", "nadie"} {
		if _, ok := s.PersonEmail(id); ok {
			t.Fatalf("%s has an email", id)
		}
	}
}

// A route-only config (migration 077) is reached by its id, never as the
// config of its provider; a target keeps the config it names.
func TestRouteOnlyConfigs(t *testing.T) {
	resp := &SyncResponse{CurrentVersion: 1,
		ProviderConfigs: []WireProviderConfig{
			{ID: "b", Provider: "azure", Enabled: true, Version: 1},
			{ID: "a", Provider: "azure", Enabled: true, Version: 1, RoutesOnly: true},
			{ID: "c", Provider: "groq", Enabled: true, Version: 1, RoutesOnly: true},
		},
		ModelAliases: []WireAlias{{Name: "dos", Targets: []WireAliasTarget{{Provider: "azure", Model: "gpt", Config: " a "}, {Provider: "azure", Model: "gpt"}}}},
	}
	st, err := (*State)(nil).Apply(resp, true)
	if err != nil {
		t.Fatal(err)
	}
	s := Build(st, time.Now())
	if p, ok := s.Provider("azure"); !ok || p.ID != "b" {
		t.Errorf("azure by name = %+v (the route-only config sorts first and must not win)", p)
	}
	if _, ok := s.Provider("groq"); ok {
		t.Error("a provider with only a route-only config serves requests by name")
	}
	if p, ok := s.ProviderConfig("a"); !ok || !p.RoutesOnly || p.Slug != "azure" {
		t.Errorf("config a = %+v", p)
	}
	if got := s.ProviderSlugs(); !slices.Equal(got, []string{"azure"}) {
		t.Errorf("slugs %v", got)
	}
	if got, _ := s.Alias("dos"); len(got) != 2 || got[0].Config != "a" || got[1].Config != "" {
		t.Errorf("targets %+v", got)
	}
}

package provider

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/getstratum/stratum/gateway/internal/awscred"
	"github.com/getstratum/stratum/gateway/internal/gsa"
	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

func TestTargetURL(t *testing.T) {
	cases := []struct {
		p     snapshot.Provider
		path  string
		query string
		want  string
	}{
		{snapshot.Provider{Slug: "openai"}, "v1/chat/completions", "", "https://api.openai.com/v1/chat/completions"},
		{snapshot.Provider{Slug: "groq"}, "/v1/chat/completions", "", "https://api.groq.com/openai/v1/chat/completions"},
		{snapshot.Provider{Slug: "gemini"}, "v1/chat/completions", "", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"},
		{snapshot.Provider{Slug: "anthropic"}, "v1/messages", "beta=true", "https://api.anthropic.com/v1/messages?beta=true"},
		{snapshot.Provider{Slug: "azure", BaseURL: "https://r.openai.azure.com/openai/deployments/gpt4o",
			Extra: map[string]any{"api_version": "2024-10-21"}}, "v1/chat/completions", "",
			"https://r.openai.azure.com/openai/deployments/gpt4o/chat/completions?api-version=2024-10-21"},
	}
	for _, tc := range cases {
		base, ok := BaseURL(tc.p)
		if !ok {
			t.Fatalf("no base url for %s", tc.p.Slug)
		}
		if got := TargetURL(tc.p, base, tc.path, tc.query); got != tc.want {
			t.Errorf("%s: got %s, want %s", tc.p.Slug, got, tc.want)
		}
	}
	if _, ok := BaseURL(snapshot.Provider{Slug: "azure"}); ok {
		t.Error("azure has no default base url")
	}
}

func TestSetAuth(t *testing.T) {
	h := http.Header{}
	SetAuth(h, snapshot.Provider{Slug: "anthropic", APIKey: "k"})
	if h.Get("x-api-key") != "k" || h.Get("anthropic-version") == "" || h.Get("Authorization") != "" {
		t.Fatalf("anthropic headers: %v", h)
	}
	h = http.Header{}
	SetAuth(h, snapshot.Provider{Slug: "groq", APIKey: "g"})
	if h.Get("Authorization") != "Bearer g" {
		t.Fatalf("openai-compatible headers: %v", h)
	}
	h = http.Header{}
	SetAuth(h, snapshot.Provider{Slug: "ollama"})
	if h.Get("Authorization") != "" {
		t.Fatal("no credential means no Authorization header")
	}
}

// Claude on Google Cloud (ADR-0032): Vertex AI's address by location, the
// model in the URL, a stream at :streamRawPredict, token counting, nothing
// else; the Anthropic-managed API under its workspace.
func TestGoogleCloudTargets(t *testing.T) {
	vx := func(loc string) snapshot.Provider {
		return snapshot.Provider{Slug: "vertex", Extra: map[string]any{"project_id": "mi-proy", "location": loc}}
	}
	cases := []struct {
		p      snapshot.Provider
		path   string
		model  string
		stream bool
		want   string
	}{
		{vx("global"), "v1/messages", "claude-opus-5-6", false, "https://aiplatform.googleapis.com/v1/projects/mi-proy/locations/global/publishers/anthropic/models/claude-opus-5-6:rawPredict"},
		{vx(""), "/v1/messages", "claude-haiku-4-5@20251001", true, "https://aiplatform.googleapis.com/v1/projects/mi-proy/locations/global/publishers/anthropic/models/claude-haiku-4-5@20251001:streamRawPredict"},
		{vx("eu"), "v1/messages", "claude-sonnet-5-6", false, "https://aiplatform.eu.rep.googleapis.com/v1/projects/mi-proy/locations/eu/publishers/anthropic/models/claude-sonnet-5-6:rawPredict"},
		{vx("us-east5"), "v1/messages/count_tokens", "claude-sonnet-4-6", false, "https://us-east5-aiplatform.googleapis.com/v1/projects/mi-proy/locations/us-east5/publishers/anthropic/models/count-tokens:rawPredict"},
		{snapshot.Provider{Slug: "vertex", BaseURL: "https://psc.example", Extra: map[string]any{"project_id": "p"}}, "v1/messages", "m", false,
			"https://psc.example/v1/projects/p/locations/global/publishers/anthropic/models/m:rawPredict"},
		{snapshot.Provider{Slug: "anthropic-gcp", Extra: map[string]any{"project_id": "p", "workspace_id": "wrkspc_01"}}, "v1/messages", "claude-opus-5-6", true,
			"https://claude.googleapis.com/v1/projects/p/locations/global/workspaces/wrkspc_01/invoke/v1/messages?beta=true"},
	}
	for _, tc := range cases {
		base, _ := BaseURL(tc.p)
		got, err := Target(tc.p, base, tc.path, tc.model, tc.stream, "beta=true")
		if err != nil || got != tc.want {
			t.Errorf("%s %s: got %s (%v), want %s", tc.p.Slug, tc.path, got, err, tc.want)
		}
	}
	for _, bad := range []struct {
		p    snapshot.Provider
		path string
		code string
	}{
		{snapshot.Provider{Slug: "vertex"}, "v1/messages", "provider_misconfigured"},
		{snapshot.Provider{Slug: "anthropic-gcp", Extra: map[string]any{"project_id": "p"}}, "v1/messages", "provider_misconfigured"},
		{vx("global"), "v1/messages/batches", "unsupported_path"},
		{vx("global"), "v1/chat/completions", "unsupported_path"},
	} {
		base, _ := BaseURL(bad.p)
		_, err := Target(bad.p, base, bad.path, "m", false, "")
		if pe, ok := err.(*PathError); !ok || pe.Code != bad.code {
			t.Errorf("%s %s: %v", bad.p.Slug, bad.path, err)
		}
	}
	if !MessagesOnly("vertex") || !MessagesOnly("anthropic-gcp") || MessagesOnly("anthropic") || KindOf("vertex") != KindAnthropic {
		t.Error("kinds")
	}
}

func TestAdaptForVertex(t *testing.T) {
	b := map[string]any{"model": "claude-opus-5-6", "max_tokens": 5}
	if !Adapt("vertex", "v1/messages", b) || b["model"] != nil || b["anthropic_version"] != VertexVersion {
		t.Errorf("messages: %v", b)
	}
	b = map[string]any{"model": "m", "anthropic_version": "2026-10-21"}
	Adapt("vertex", "v1/messages/count_tokens", b)
	if b["model"] != "m" || b["anthropic_version"] != "2026-10-21" {
		t.Errorf("count_tokens keeps the model, and the client's version: %v", b)
	}
	b = map[string]any{"model": "m"}
	if Adapt("anthropic-gcp", "v1/messages", b) || b["model"] != "m" || b["anthropic_version"] != nil {
		t.Errorf("anthropic-gcp is the Claude API's body: %v", b)
	}
}

func TestAuthorizeGoogleCloud(t *testing.T) {
	if err := Authorize(context.Background(), http.Header{}, snapshot.Provider{Slug: "vertex", GoogleErr: "not JSON"}); err == nil {
		t.Fatal("a key that could not be read")
	} else if _, ok := err.(*CredentialError); !ok {
		t.Fatalf("%T", err)
	}
	t.Setenv("GCE_METADATA_HOST", "127.0.0.1:1")
	gsa.Forget()
	h := http.Header{}
	if err := Authorize(context.Background(), h, snapshot.Provider{Slug: "anthropic-gcp"}); err == nil || h.Get("Authorization") != "" {
		t.Fatalf("no metadata server: %v %v", err, h)
	}
	h = http.Header{"X-Api-Key": {"leftover"}}
	if err := Authorize(context.Background(), h, snapshot.Provider{Slug: "groq", APIKey: "g"}); err != nil || h.Get("Authorization") != "Bearer g" {
		t.Fatalf("others: %v", h)
	}
}

// Claude in Amazon Bedrock (ADR-0035): the region's bedrock-mantle
// endpoint, Messages and token counting only; an API key as x-api-key,
// otherwise a SigV4 signature.
func TestBedrock(t *testing.T) {
	p := snapshot.Provider{Slug: "bedrock", Extra: map[string]any{"region": "eu-west-1"}}
	base, ok := BaseURL(p)
	if !ok || base != "https://bedrock-mantle.eu-west-1.api.aws/anthropic" {
		t.Fatalf("base %s", base)
	}
	if b, _ := BaseURL(snapshot.Provider{Slug: "bedrock"}); b != "https://bedrock-mantle.us-east-1.api.aws/anthropic" {
		t.Fatalf("default region: %s", b)
	}
	if got, err := Target(p, base, "/v1/messages", "anthropic.claude-opus-5-5", true, "beta=true"); err != nil || got != base+"/v1/messages?beta=true" {
		t.Fatalf("%s %v", got, err)
	}
	if got, _ := Target(p, base, "v1/messages/count_tokens", "m", false, ""); got != base+"/v1/messages/count_tokens" {
		t.Fatal(got)
	}
	for _, path := range []string{"v1/messages/batches", "v1/files", "v1/models", "v1/chat/completions"} {
		if _, err := Target(p, base, path, "m", false, ""); err == nil {
			t.Errorf("%s: served", path)
		}
	}
	if !MessagesOnly("bedrock") || KindOf("bedrock") != KindAnthropic {
		t.Error("kinds")
	}

	// A Bedrock API key: as Anthropic's, and nothing to sign.
	h := http.Header{}
	key := snapshot.Provider{Slug: "bedrock", APIKey: "ABSKexample"}
	if err := Authorize(context.Background(), h, key); err != nil || h.Get("x-api-key") != "ABSKexample" || h.Get("anthropic-version") == "" {
		t.Fatalf("api key: %v %v", err, h)
	}
	req, _ := http.NewRequest(http.MethodPost, base+"/v1/messages", nil)
	if err := Sign(context.Background(), req, []byte("{}"), key); err != nil || req.Header.Get("Authorization") != "" {
		t.Fatalf("api key signed: %v", req.Header)
	}

	// An access key: no x-api-key (the client's own is dropped), signed.
	ak := snapshot.Provider{Slug: "bedrock", APIKey: `{"access_key_id":"AKIA1","secret_access_key":"s"}`, AWS: &awscred.Creds{AccessKeyID: "AKIA1", Secret: "s"}, Extra: map[string]any{"region": "eu-west-1"}}
	h = http.Header{"X-Api-Key": {"client"}}
	if err := Authorize(context.Background(), h, ak); err != nil || h.Get("x-api-key") != "" {
		t.Fatalf("access key: %v %v", err, h)
	}
	req, _ = http.NewRequest(http.MethodPost, base+"/v1/messages", nil)
	if err := Sign(context.Background(), req, []byte("{}"), ak); err != nil ||
		!strings.HasPrefix(req.Header.Get("Authorization"), "AWS4-HMAC-SHA256 Credential=AKIA1/") ||
		!strings.Contains(req.Header.Get("Authorization"), "/eu-west-1/bedrock-mantle/aws4_request") {
		t.Fatalf("signed: %v %v", err, req.Header)
	}

	// An access key that could not be read; no credential and no identity.
	if err := Authorize(context.Background(), http.Header{}, snapshot.Provider{Slug: "bedrock", AWSErr: "not JSON"}); err == nil {
		t.Fatal("bad access key")
	} else if _, ok := err.(*CredentialError); !ok {
		t.Fatalf("%T", err)
	}
	old := awscred.Default
	awscred.Default = &awscred.Chain{Getenv: func(string) string { return "" }}
	defer func() { awscred.Default = old }()
	req, _ = http.NewRequest(http.MethodPost, base+"/v1/messages", nil)
	if err := Sign(context.Background(), req, nil, snapshot.Provider{Slug: "bedrock"}); err == nil {
		t.Fatal("no identity")
	} else if _, ok := err.(*CredentialError); !ok {
		t.Fatalf("%T", err)
	}
	// Other providers: nothing.
	req, _ = http.NewRequest(http.MethodPost, "https://api.anthropic.com/v1/messages", nil)
	if Sign(context.Background(), req, nil, snapshot.Provider{Slug: "anthropic"}) != nil || req.Header.Get("Authorization") != "" {
		t.Fatal("anthropic signed")
	}
}

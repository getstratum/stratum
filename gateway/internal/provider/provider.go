// Package provider knows how to address each upstream LLM provider:
// default base URLs, how to build the target URL and how to authenticate.
package provider

import (
	"context"
	"errors"
	"github.com/getstratum/stratum/gateway/internal/awscred"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/getstratum/stratum/gateway/internal/gsa"
	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

// Kind groups providers by wire protocol.
type Kind string

const (
	KindOpenAI    Kind = "openai"    // OpenAI-compatible chat/completions
	KindAnthropic Kind = "anthropic" // Anthropic Messages API, also Claude on Google Cloud
	KindAzure     Kind = "azure"     // Azure OpenAI (api-key header, deployment URLs)
)

// defaultBaseURLs is used when a provider config has no base_url.
// Paths from clients keep their "v1/..." prefix; see TargetURL.
var defaultBaseURLs = map[string]string{
	"openai":     "https://api.openai.com",
	"anthropic":  "https://api.anthropic.com",
	"groq":       "https://api.groq.com/openai",
	"gemini":     "https://generativelanguage.googleapis.com/v1beta/openai",
	"mistral":    "https://api.mistral.ai",
	"deepseek":   "https://api.deepseek.com",
	"together":   "https://api.together.xyz",
	"openrouter": "https://openrouter.ai/api",
	"xai":        "https://api.x.ai",
	"ollama":     "http://localhost:11434",
}

// KindOf returns the wire protocol for a provider slug. Claude on Google
// Cloud (ADR-0032) takes Anthropic's Messages API: its requests and answers
// are Messages', only the address, the credential and two body fields
// change (Target, Authorize, Adapt).
func KindOf(slug string) Kind {
	switch slug {
	case "anthropic", "vertex", "anthropic-gcp", "bedrock":
		return KindAnthropic
	case "azure":
		return KindAzure
	default:
		return KindOpenAI
	}
}

// MessagesOnly: providers that take only Anthropic's Messages API, with no
// OpenAI SDK compatibility endpoint for the gateway to send OpenAI's format
// to (wireKind): Claude on Google Cloud.
func MessagesOnly(slug string) bool { return snapshot.GoogleCloud(slug) || snapshot.Bedrock(slug) }

// BaseURL returns the configured base URL or the provider's default. Vertex
// AI's host follows its location (ADR-0032): the global endpoint, a
// multi-region one ("us", "eu"), or a region's.
func BaseURL(p snapshot.Provider) (string, bool) {
	if p.BaseURL != "" {
		return p.BaseURL, true
	}
	switch p.Slug {
	case "vertex":
		return "https://" + vertexHost(extra(p, "location", "global")), true
	case "anthropic-gcp":
		return "https://claude.googleapis.com", true
	case "bedrock":
		// Claude in Amazon Bedrock (ADR-0035): Anthropic's Messages API under
		// /anthropic of the region's bedrock-mantle endpoint.
		return "https://bedrock-mantle." + BedrockRegion(p) + ".api.aws/anthropic", true
	}
	u, ok := defaultBaseURLs[p.Slug]
	return u, ok
}

func vertexHost(location string) string {
	switch location {
	case "global":
		return "aiplatform.googleapis.com"
	case "us", "eu":
		return "aiplatform." + location + ".rep.googleapis.com"
	}
	return location + "-aiplatform.googleapis.com"
}

// BedrockRegion: the AWS region of a Bedrock configuration, us-east-1 if
// it names none.
func BedrockRegion(p snapshot.Provider) string { return extra(p, "region", "us-east-1") }

// extra is a text field of the provider's extra_config, or def.
func extra(p snapshot.Provider, name, def string) string {
	if v, ok := p.Extra[name].(string); ok && strings.TrimSpace(v) != "" {
		return strings.TrimSpace(v)
	}
	return def
}

// PathError: a request Claude on Google Cloud cannot take, or a provider
// config that lacks what its address needs. The gateway answers it as the
// client's or the configuration's mistake, never the provider's failure.
type PathError struct {
	Status  int
	Code    string
	Message string
}

func (e *PathError) Error() string { return e.Message }

// Target is where a request goes: TargetURL, except for Claude on Google
// Cloud (ADR-0032).
//   - vertex: the model is in the URL, ".../publishers/anthropic/models/
//     {model}:rawPredict", or ":streamRawPredict" for a stream; token
//     counting is ".../models/count-tokens:rawPredict". Nothing else: Vertex
//     AI serves only those. The client's query (Claude Code's ?beta=true)
//     is not Vertex's and is dropped.
//   - anthropic-gcp: the Claude API's paths under the project's workspace,
//     ".../workspaces/{workspace}/invoke/v1/messages".
func Target(p snapshot.Provider, base, path, model string, stream bool, rawQuery string) (string, error) {
	if snapshot.Bedrock(p.Slug) {
		// bedrock-mantle has the Messages API and token counting; no
		// batches, Files API or model list (ADR-0035).
		switch strings.TrimSuffix(strings.TrimPrefix(path, "/"), "/") {
		case "v1/messages", "v1/messages/count_tokens":
			return TargetURL(p, base, path, rawQuery), nil
		}
		return "", &PathError{Status: http.StatusNotFound, Code: "unsupported_path",
			Message: "Claude in Amazon Bedrock serves only /v1/messages and /v1/messages/count_tokens"}
	}
	if !snapshot.GoogleCloud(p.Slug) {
		return TargetURL(p, base, path, rawQuery), nil
	}
	project := extra(p, "project_id", "")
	if project == "" {
		return "", &PathError{Status: http.StatusBadGateway, Code: "provider_misconfigured",
			Message: "provider " + p.Slug + " has no Google Cloud project (project_id)"}
	}
	base = strings.TrimRight(base, "/")
	path = strings.TrimSuffix(strings.TrimPrefix(path, "/"), "/")
	if p.Slug == "anthropic-gcp" {
		ws := extra(p, "workspace_id", "")
		if ws == "" {
			return "", &PathError{Status: http.StatusBadGateway, Code: "provider_misconfigured",
				Message: "provider anthropic-gcp has no Claude workspace (workspace_id)"}
		}
		// Not TargetURL: the base has a version segment, and the Claude
		// API's path keeps its own "v1/".
		target := base + "/v1/projects/" + url.PathEscape(project) + "/locations/global/workspaces/" + url.PathEscape(ws) + "/invoke/" + path
		if q, _ := url.ParseQuery(rawQuery); len(q) > 0 {
			target += "?" + q.Encode()
		}
		return target, nil
	}
	models := base + "/v1/projects/" + url.PathEscape(project) + "/locations/" + url.PathEscape(extra(p, "location", "global")) + "/publishers/anthropic/models/"
	switch path {
	case "v1/messages":
		if model == "" {
			return "", &PathError{Status: http.StatusBadRequest, Code: "missing_model", Message: "Vertex AI needs a model"}
		}
		if stream {
			return models + url.PathEscape(model) + ":streamRawPredict", nil
		}
		return models + url.PathEscape(model) + ":rawPredict", nil
	case "v1/messages/count_tokens":
		return models + "count-tokens:rawPredict", nil
	}
	return "", &PathError{Status: http.StatusNotFound, Code: "unsupported_path",
		Message: "Claude on Vertex AI takes only /v1/messages and /v1/messages/count_tokens"}
}

// VertexVersion is the anthropic_version Vertex AI takes in the body when
// the client does not send one.
const VertexVersion = "vertex-2023-10-16"

// Adapt changes a Messages body for its provider: Vertex AI takes the model
// in the URL, not the body (count_tokens keeps it), and anthropic_version in
// the body instead of a header. body is the decoded request; it reports
// whether it changed it.
func Adapt(slug, path string, body map[string]any) bool {
	if slug != "vertex" {
		return false
	}
	if strings.TrimSuffix(strings.TrimPrefix(path, "/"), "/") == "v1/messages" {
		delete(body, "model")
	}
	if _, ok := body["anthropic_version"]; !ok {
		body["anthropic_version"] = VertexVersion
	}
	return true
}

// CredentialError: the gateway could not get the credential to send the
// request with (a Google access token). Nothing reached the provider.
type CredentialError struct{ Err error }

func (e *CredentialError) Error() string { return e.Err.Error() }
func (e *CredentialError) Unwrap() error { return e.Err }

// Authorize adds the provider credential to an upstream request: the API
// key (SetAuth), or for Claude on Google Cloud a Google access token, of the
// key's service account or, with no key, of the workload the gateway runs as
// (the metadata server: GKE Workload Identity, Cloud Run, Compute Engine).
func Authorize(ctx context.Context, h http.Header, p snapshot.Provider) error {
	if snapshot.Bedrock(p.Slug) {
		return authorizeBedrock(h, p)
	}
	if !snapshot.GoogleCloud(p.Slug) {
		SetAuth(h, p)
		return nil
	}
	if p.GoogleErr != "" {
		return &CredentialError{errors.New("provider " + p.Slug + ": its service account key: " + p.GoogleErr)}
	}
	var tok string
	var err error
	if p.Google != nil {
		tok, err = p.Google.OwnToken(ctx)
	} else {
		tok, err = gsa.MetadataToken(ctx)
	}
	if err != nil {
		return &CredentialError{err}
	}
	h.Del("x-api-key")
	h.Set("Authorization", "Bearer "+tok)
	if p.Slug == "vertex" {
		h.Del("Anthropic-Version") // in the body (Adapt)
	} else if h.Get("anthropic-version") == "" {
		h.Set("anthropic-version", "2023-06-01")
	}
	return nil
}

// authorizeBedrock: a Bedrock API key goes as x-api-key, as Anthropic's
// does; an access key, or none, is a SigV4 signature, which Sign adds once
// the request is final.
func authorizeBedrock(h http.Header, p snapshot.Provider) error {
	if p.AWSErr != "" {
		return &CredentialError{errors.New("provider bedrock: its access key: " + p.AWSErr)}
	}
	if p.AWS == nil && strings.TrimSpace(p.APIKey) != "" {
		SetAuth(h, p)
		return nil
	}
	h.Del("x-api-key")
	if h.Get("anthropic-version") == "" {
		h.Set("anthropic-version", "2023-06-01")
	}
	return nil
}

// BedrockService is the SigV4 service name of bedrock-mantle.
const BedrockService = "bedrock-mantle"

// Sign signs a request to Claude in Amazon Bedrock with SigV4 when its
// configuration has an access key, or no credential (the gateway's own AWS
// identity, awscred.Default); with a Bedrock API key, or for any other
// provider, it does nothing. body is what req sends.
func Sign(ctx context.Context, req *http.Request, body []byte, p snapshot.Provider) error {
	if !snapshot.Bedrock(p.Slug) || (p.AWS == nil && strings.TrimSpace(p.APIKey) != "") {
		return nil
	}
	var c awscred.Creds
	if p.AWS != nil {
		c = *p.AWS
	} else {
		var err error
		if c, err = awscred.Default.Get(ctx); err != nil {
			return &CredentialError{err}
		}
	}
	awscred.Sign(req, body, c, BedrockRegion(p), BedrockService, time.Now())
	return nil
}

var versionedPathRe = regexp.MustCompile(`/v\d+[a-z]*(/|$)`)

// TargetURL joins a base URL with the client's request path. When the base
// URL already carries a version segment (Gemini's .../v1beta/openai) or the
// provider is Azure, the client's leading "v1/" is dropped so it is not
// duplicated.
func TargetURL(p snapshot.Provider, base, path, rawQuery string) string {
	path = strings.TrimPrefix(path, "/")
	if KindOf(p.Slug) == KindAzure || versionedPathRe.MatchString(base) {
		path = strings.TrimPrefix(path, "v1/")
	}
	target := strings.TrimRight(base, "/") + "/" + path

	q, _ := url.ParseQuery(rawQuery)
	if KindOf(p.Slug) == KindAzure {
		if v, ok := p.Extra["api_version"].(string); ok && v != "" && q.Get("api-version") == "" {
			q.Set("api-version", v)
		}
	}
	if enc := q.Encode(); enc != "" {
		target += "?" + enc
	}
	return target
}

// SetAuth adds the provider credential to an upstream request.
func SetAuth(h http.Header, p snapshot.Provider) {
	switch KindOf(p.Slug) {
	case KindAnthropic:
		h.Set("x-api-key", p.APIKey)
		if h.Get("anthropic-version") == "" {
			h.Set("anthropic-version", "2023-06-01")
		}
	case KindAzure:
		h.Set("api-key", p.APIKey)
	default:
		if p.APIKey != "" {
			h.Set("Authorization", "Bearer "+p.APIKey)
		}
	}
}

package proxy

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/getstratum/stratum/gateway/internal/awscred"
	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

// bedrock adds Claude in Amazon Bedrock to an env (ADR-0035): "ak", a
// configuration with an access key, at an upstream that checks every SigV4
// signature it gets against the credentials it expects.
func bedrock(t *testing.T, e *env) (*upstream, string, *[]string) {
	t.Helper()
	var bad []string
	up := &upstream{}
	up.handler = func(w http.ResponseWriter, r *http.Request) {
		if auth := r.Header.Get("Authorization"); strings.HasPrefix(auth, "AWS4-HMAC-SHA256") {
			at, _ := time.Parse("20060102T150405Z", r.Header.Get("X-Amz-Date"))
			again, _ := http.NewRequest(r.Method, "http://"+r.Host+r.URL.RequestURI(), nil)
			again.Header.Set("Content-Type", r.Header.Get("Content-Type"))
			c := awscred.Creds{AccessKeyID: "AKIAEXAMPLE", Secret: "secreto"}
			if strings.Contains(auth, "ASIAROLE") {
				c = awscred.Creds{AccessKeyID: "ASIAROLE", Secret: "s-role", Token: r.Header.Get("X-Amz-Security-Token")}
			}
			up.mu.Lock()
			awscred.Sign(again, up.raw, c, "eu-west-1", "bedrock-mantle", at)
			if again.Header.Get("Authorization") != auth {
				bad = append(bad, auth)
			}
			up.mu.Unlock()
		}
		if strings.HasSuffix(r.URL.Path, "/count_tokens") {
			io.WriteString(w, `{"input_tokens":4}`)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"id":"m","type":"message","model":"anthropic.claude-opus-5-5","content":[],"usage":{"input_tokens":5,"output_tokens":2}}`)
	}
	srv := httptest.NewServer(up)
	t.Cleanup(srv.Close)
	extra := map[string]any{"region": "eu-west-1"}
	cfgs, _ := json.Marshal([]map[string]any{
		{"id": "ak", "provider": "bedrock", "api_key": `{"access_key_id":"AKIAEXAMPLE","secret_access_key":"secreto"}`, "base_url": srv.URL + "/anthropic",
			"enabled": true, "version": 5, "revoked": false, "extra_config": extra},
	})
	var resp snapshot.SyncResponse
	if err := json.Unmarshal([]byte(`{"current_version":5,"provider_configs":`+string(cfgs)+`,"model_aliases":[]}`), &resp); err != nil {
		t.Fatal(err)
	}
	st, err := e.h.Holder.State().Apply(&resp, false)
	if err != nil {
		t.Fatal(err)
	}
	e.h.Holder.Store(st, snapshot.Build(st, time.Now()))
	return up, srv.URL, &bad
}

// useBedrockKey swaps the Bedrock configuration's credential.
func useBedrockKey(t *testing.T, e *env, up string, key string) {
	t.Helper()
	cfgs, _ := json.Marshal([]map[string]any{
		{"id": "ak", "provider": "bedrock", "api_key": key, "base_url": up + "/anthropic",
			"enabled": true, "version": 6, "revoked": false, "extra_config": map[string]any{"region": "eu-west-1"}},
	})
	var resp snapshot.SyncResponse
	json.Unmarshal([]byte(`{"current_version":6,"provider_configs":`+string(cfgs)+`,"model_aliases":[]}`), &resp)
	st, err := e.h.Holder.State().Apply(&resp, false)
	if err != nil {
		t.Fatal(err)
	}
	e.h.Holder.Store(st, snapshot.Build(st, time.Now()))
}

func TestClaudeInAmazonBedrock(t *testing.T) {
	e := newEnv(t, allowAll, time.Minute)
	e.h.PromptCache = true // not asked of Bedrock: it documents breakpoints, not the top-level cache_control
	up, srvURL, bad := bedrock(t, e)

	// An access key: signed with SigV4 for bedrock-mantle in its region,
	// the client's x-api-key not passed on.
	req, _ := http.NewRequest(http.MethodPost, e.gw.URL+"/v1/messages?beta=true",
		strings.NewReader(`{"model":"bedrock/anthropic.claude-opus-5-5","max_tokens":10,"messages":[{"role":"user","content":"hola"}]}`))
	req.Header.Set("Authorization", "Bearer "+devKey)
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil || res.StatusCode != 200 {
		t.Fatalf("status %v %v", res, err)
	}
	if up.path != "/anthropic/v1/messages?beta=true" {
		t.Errorf("path %s", up.path)
	}
	h := up.header
	if !strings.HasPrefix(h.Get("Authorization"), "AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/") || h.Get("X-Amz-Date") == "" ||
		h.Get("X-Amz-Content-Sha256") == "" || h.Get("X-Api-Key") != "" || h.Get("Anthropic-Version") != "2023-06-01" {
		t.Errorf("headers %v", h)
	}
	if _, has := up.body["cache_control"]; has || res.Header.Get("X-Stratum-Prompt-Cache") != "" || up.body["model"] != "anthropic.claude-opus-5-5" {
		t.Errorf("body %v", up.body)
	}
	if got := e.usage.wait(t, 1); got[0].Provider != "bedrock" || got[0].TokensIn != 5 || got[0].ProviderConfig != "ak" {
		t.Errorf("usage %+v", got[0])
	}
	if res := e.post("/v1/messages/count_tokens", devKey, `{"model":"bedrock/anthropic.claude-opus-5-5","messages":[]}`); res.StatusCode != 200 ||
		up.path != "/anthropic/v1/messages/count_tokens" {
		t.Errorf("count_tokens: %d %s", res.StatusCode, up.path)
	}
	if len(*bad) > 0 {
		t.Fatalf("signatures that do not match: %v", *bad)
	}

	// Batches are not there: refused before anything is sent.
	up.body = nil
	if res := e.post("/v1/messages/batches", devKey, `{"requests":[{"custom_id":"a","params":{"model":"bedrock/anthropic.claude-opus-5-5","max_tokens":1,"messages":[]}}]}`); res.StatusCode < 400 || up.body != nil {
		t.Errorf("batches: %d", res.StatusCode)
	}

	// A Bedrock API key: as x-api-key, not signed.
	useBedrockKey(t, e, srvURL, "ABSKclave")
	if res := e.post("/v1/messages", devKey, `{"model":"bedrock/anthropic.claude-opus-5-5","max_tokens":10,"messages":[]}`); res.StatusCode != 200 ||
		up.header.Get("X-Api-Key") != "ABSKclave" || up.header.Get("Authorization") != "" || up.header.Get("X-Amz-Date") != "" {
		t.Errorf("api key: %d %v", res.StatusCode, up.header)
	}

	// Neither: the gateway's own identity, with its session token.
	old := awscred.Default
	t.Cleanup(func() { awscred.Default = old })
	awscred.Default = &awscred.Chain{Getenv: func(k string) string {
		return map[string]string{"AWS_ACCESS_KEY_ID": "ASIAROLE", "AWS_SECRET_ACCESS_KEY": "s-role", "AWS_SESSION_TOKEN": "tok"}[k]
	}}
	useBedrockKey(t, e, srvURL, "")
	if res := e.post("/v1/messages", devKey, `{"model":"bedrock/anthropic.claude-opus-5-5","max_tokens":10,"messages":[]}`); res.StatusCode != 200 ||
		!strings.HasPrefix(up.header.Get("Authorization"), "AWS4-HMAC-SHA256 Credential=ASIAROLE/") || up.header.Get("X-Amz-Security-Token") != "tok" {
		t.Errorf("identity: %d %v", res.StatusCode, up.header)
	}
	if len(*bad) > 0 {
		t.Fatalf("signatures that do not match: %v", *bad)
	}

	// No identity at all: the provider's credential failed, nothing sent.
	awscred.Default = &awscred.Chain{Getenv: func(string) string { return "" }}
	up.body = nil
	if res := e.post("/v1/messages", devKey, `{"model":"bedrock/anthropic.claude-opus-5-5","max_tokens":10,"messages":[]}`); res.StatusCode != 502 ||
		errCode(t, res) != "provider_credential_failed" || up.body != nil {
		t.Errorf("no identity: %d", res.StatusCode)
	}
}

package proxy

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/getstratum/stratum/gateway/internal/gsa"
	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

// googleCloud adds Claude on Google Cloud to an env (ADR-0032): "vx", a
// Vertex AI config with a service account key whose token Google's (fake)
// endpoint makes, at its own upstream; "ag", an Anthropic-managed config
// with no key, whose token the (fake) metadata server gives; and aliases.
// It returns the Vertex upstream and the Anthropic-managed one.
func googleCloud(t *testing.T, e *env, aliases string) (vx, ag *upstream) {
	t.Helper()
	gsa.Forget()
	t.Cleanup(gsa.Forget)
	token := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"access_token":"ya29.key","expires_in":3599}`)
	}))
	t.Cleanup(token.Close)
	old := gsa.Client
	gsa.Client = token.Client()
	t.Cleanup(func() { gsa.Client = old })
	meta := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Metadata-Flavor") != "Google" {
			http.Error(w, "no", http.StatusForbidden)
			return
		}
		io.WriteString(w, `{"access_token":"ya29.meta","expires_in":3599}`)
	}))
	t.Cleanup(meta.Close)
	t.Setenv("GCE_METADATA_HOST", strings.TrimPrefix(meta.URL, "http://"))

	k, _ := rsa.GenerateKey(rand.Reader, 2048)
	der, _ := x509.MarshalPKCS8PrivateKey(k)
	key, _ := json.Marshal(map[string]string{"type": "service_account", "client_email": "stratum@p.iam.gserviceaccount.com",
		"private_key": string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})), "token_uri": token.URL + "/token"})

	answer := func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "streamRawPredict") {
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"m\",\"model\":\"claude-opus-5-6\",\"usage\":{\"input_tokens\":7,\"output_tokens\":1}}}\n\n"+
				"event: message_delta\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":3}}\n\n"+
				"event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"id":"m","type":"message","model":"claude-opus-5-6","content":[],"usage":{"input_tokens":5,"output_tokens":2}}`)
	}
	vx, ag = &upstream{handler: answer}, &upstream{handler: answer}
	vs, as := httptest.NewServer(vx), httptest.NewServer(ag)
	t.Cleanup(vs.Close)
	t.Cleanup(as.Close)
	cfgs, _ := json.Marshal([]map[string]any{
		{"id": "vx", "provider": "vertex", "api_key": string(key), "base_url": vs.URL, "enabled": true, "version": 5, "revoked": false,
			"extra_config": map[string]any{"project_id": "mi-proy", "location": "us-east5"}},
		{"id": "ag", "provider": "anthropic-gcp", "base_url": as.URL, "enabled": true, "version": 5, "revoked": false,
			"extra_config": map[string]any{"project_id": "mi-proy", "workspace_id": "wrkspc_01"}},
	})
	var resp snapshot.SyncResponse
	if err := json.Unmarshal([]byte(`{"current_version":5,"provider_configs":`+string(cfgs)+`,"model_aliases":`+aliases+`}`), &resp); err != nil {
		t.Fatal(err)
	}
	st, err := e.h.Holder.State().Apply(&resp, false)
	if err != nil {
		t.Fatal(err)
	}
	e.h.Holder.Store(st, snapshot.Build(st, time.Now()))
	return vx, ag
}

func TestClaudeOnVertexAI(t *testing.T) {
	e := newEnv(t, allowAll, time.Minute)
	vx, _ := googleCloud(t, e, `[]`)

	res := e.post("/v1/messages?beta=true", devKey, `{"model":"vertex/claude-opus-5-6","max_tokens":10,"messages":[{"role":"user","content":"hola"}]}`)
	if res.StatusCode != 200 {
		t.Fatalf("status %d", res.StatusCode)
	}
	if vx.path != "/v1/projects/mi-proy/locations/us-east5/publishers/anthropic/models/claude-opus-5-6:rawPredict" {
		t.Errorf("path %s", vx.path)
	}
	if vx.header.Get("Authorization") != "Bearer ya29.key" || vx.header.Get("X-Api-Key") != "" || vx.header.Get("Anthropic-Version") != "" {
		t.Errorf("headers %v", vx.header)
	}
	if _, has := vx.body["model"]; has || vx.body["anthropic_version"] != "vertex-2023-10-16" || vx.body["max_tokens"] != float64(10) {
		t.Errorf("body %v", vx.body)
	}
	got := e.usage.wait(t, 1)
	if got[0].Provider != "vertex" || got[0].Model != "claude-opus-5-6" || got[0].TokensIn != 5 || got[0].ProviderConfig != "vx" {
		t.Errorf("usage %+v", got[0])
	}

	// A stream goes to :streamRawPredict and is read as Anthropic's.
	res = e.post("/v1/messages", devKey, `{"model":"vertex/claude-opus-5-6","max_tokens":10,"stream":true,"messages":[]}`)
	body, _ := io.ReadAll(res.Body)
	if res.StatusCode != 200 || !strings.HasSuffix(vx.path, "/claude-opus-5-6:streamRawPredict") || !strings.Contains(string(body), "message_stop") {
		t.Errorf("stream: %d %s", res.StatusCode, vx.path)
	}
	if got := e.usage.wait(t, 2); got[1].TokensIn != 7 || got[1].TokensOut != 3 {
		t.Errorf("stream usage %+v", got[1])
	}

	// Token counting keeps its model in the body.
	if res := e.post("/v1/messages/count_tokens", devKey, `{"model":"vertex/claude-opus-5-6","messages":[]}`); res.StatusCode != 200 ||
		!strings.HasSuffix(vx.path, "/models/count-tokens:rawPredict") || vx.body["model"] != "claude-opus-5-6" {
		t.Errorf("count_tokens: %d %s %v", res.StatusCode, vx.path, vx.body)
	}

	// No OpenAI SDK compatibility endpoint: refused before anything is sent.
	vx.body = nil
	if res := e.post("/v1/chat/completions", devKey, `{"model":"vertex/claude-opus-5-6","messages":[]}`); res.StatusCode != 400 ||
		errCode(t, res) != "provider_format_mismatch" || vx.body != nil {
		t.Errorf("chat/completions: %d", res.StatusCode)
	}
}

func TestClaudeOnGoogleCloudAnthropicManaged(t *testing.T) {
	e := newEnv(t, allowAll, time.Minute)
	_, ag := googleCloud(t, e, `[]`)
	res := e.post("/v1/messages?beta=true", devKey, `{"model":"anthropic-gcp/claude-opus-5-6","max_tokens":10,"messages":[]}`)
	if res.StatusCode != 200 {
		t.Fatalf("status %d", res.StatusCode)
	}
	if ag.path != "/v1/projects/mi-proy/locations/global/workspaces/wrkspc_01/invoke/v1/messages?beta=true" {
		t.Errorf("path %s", ag.path)
	}
	// No key: the workload's token, from the metadata server.
	if ag.header.Get("Authorization") != "Bearer ya29.meta" || ag.header.Get("Anthropic-Version") == "" || ag.body["model"] != "claude-opus-5-6" {
		t.Errorf("headers %v body %v", ag.header, ag.body)
	}
}

// A route from Anthropic to Claude on Vertex AI: Messages falls back to
// Google's when Anthropic fails; an OpenAI-format request leaves Vertex out.
func TestRouteFromAnthropicToVertex(t *testing.T) {
	e := newEnv(t, allowAll, time.Minute)
	vx, _ := googleCloud(t, e, `[{"name":"claude","targets":[{"provider":"anthropic","model":"claude-opus-5-6"},{"provider":"vertex","model":"claude-opus-5-6"}]}]`)
	e.up.handler = func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(529) }
	res := e.post("/v1/messages", devKey, `{"model":"stratum/claude","max_tokens":10,"messages":[]}`)
	if res.StatusCode != 200 || res.Header.Get("X-Stratum-Routed-To") != "vertex/claude-opus-5-6" || vx.body == nil {
		t.Fatalf("status %d routed %q", res.StatusCode, res.Header.Get("X-Stratum-Routed-To"))
	}
	if _, has := vx.body["model"]; has {
		t.Errorf("the next route's body is its own: %v", vx.body)
	}
	vx.body = nil
	if res := e.post("/v1/chat/completions", devKey, `{"model":"stratum/claude","messages":[]}`); vx.body != nil || res.Header.Get("X-Stratum-Routed-To") == "vertex/claude-opus-5-6" {
		t.Errorf("chat/completions reached Vertex: %d", res.StatusCode)
	}
}

// A key that is not a service account's: refused without reaching Google
// or the provider, and the route goes on to the next model.
func TestGoogleCloudCredentialFails(t *testing.T) {
	e := newEnv(t, allowAll, time.Minute)
	vx, _ := googleCloud(t, e, `[{"name":"claude","targets":[{"provider":"vertex","model":"claude-opus-5-6"},{"provider":"anthropic","model":"claude-opus-5-6"}]}]`)
	var resp snapshot.SyncResponse
	_ = json.Unmarshal([]byte(`{"current_version":6,"provider_configs":[{"id":"vx","provider":"vertex","api_key":"not json","enabled":true,"version":6,"revoked":false,"extra_config":{"project_id":"p"}}]}`), &resp)
	st, err := e.h.Holder.State().Apply(&resp, false)
	if err != nil {
		t.Fatal(err)
	}
	e.h.Holder.Store(st, snapshot.Build(st, time.Now()))
	if res := e.post("/v1/messages", devKey, `{"model":"vertex/claude-opus-5-6","max_tokens":5,"messages":[]}`); res.StatusCode != 502 || errCode(t, res) != "provider_credential_failed" {
		t.Errorf("direct: %d", res.StatusCode)
	}
	e.up.handler = func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"id":"m","type":"message","content":[]}`)
	}
	if res := e.post("/v1/messages", devKey, `{"model":"stratum/claude","max_tokens":5,"messages":[]}`); res.StatusCode != 200 || res.Header.Get("X-Stratum-Routed-To") != "anthropic/claude-opus-5-6" || vx.body != nil {
		t.Errorf("route: %d %q", res.StatusCode, res.Header.Get("X-Stratum-Routed-To"))
	}
}

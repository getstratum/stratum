package proxy

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/getstratum/stratum/gateway/internal/auth"
	"github.com/getstratum/stratum/gateway/internal/gsa"
	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

// An MCP server whose credential is a Google service account with
// domain-wide delegation (ADR-0026): each call goes with the access token
// of the person it is for; an agent alone, the server's mailbox or nothing;
// a person without an email in Stratum, nothing.
func TestMCPWithAGoogleServiceAccount(t *testing.T) {
	gsa.Forget()
	k, _ := rsa.GenerateKey(rand.Reader, 2048)
	der, _ := x509.MarshalPKCS8PrivateKey(k)
	google := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		parts := strings.Split(r.Form.Get("assertion"), ".")
		var c struct{ Sub string }
		if len(parts) == 3 {
			b, _ := base64.RawURLEncoding.DecodeString(parts[1])
			_ = json.Unmarshal(b, &c)
		}
		fmt.Fprintf(w, `{"access_token":"ya29.%s","expires_in":3599}`, c.Sub)
	}))
	defer google.Close()
	old := gsa.Client
	gsa.Client = google.Client()
	defer func() { gsa.Client = old }()
	keyJSON, _ := json.Marshal(map[string]string{"type": "service_account", "client_email": "stratum@p.iam.gserviceaccount.com",
		"private_key": string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})), "token_uri": google.URL + "/token"})

	up := &mcpUpstream{}
	upSrv := httptest.NewServer(up)
	defer upSrv.Close()
	e := newEnv(t, allowAll, time.Minute, func(h *Handler) {
		sync := fmt.Sprintf(`{
		  "current_version": 9,
		  "policies": [
		    {"id":"p1","team_id":"t1","version":1,"allow_all_models":true,"mcp_tools":["gmail/*","drive/*"]},
		    {"id":"p2","team_id":"apps","version":1,"allow_all_models":true,"mcp_tools":["gmail/*","drive/*"]}
		  ],
		  "api_keys": [
		    {"id":"u1","key_hash":%q,"team_id":"t1","version":1,"revoked":false},
		    {"id":"agent:a1","key_hash":%q,"team_id":"t1","version":1,"revoked":false},
		    {"id":"agent:portal","key_hash":%q,"team_id":"apps","version":2,"revoked":false,"delegates":true}
		  ],
		  "people": [
		    {"id":"u1","team_id":"t1","version":3,"revoked":false,"email":"u1@acme.com"},
		    {"id":"ana","team_id":"t1","version":3,"revoked":false,"email":"Ana@Acme.com"},
		    {"id":"bruno","team_id":"t1","version":4,"revoked":false}
		  ],
		  "provider_configs": []}`, auth.HashKey(devKey), auth.HashKey(agentKey), auth.HashKey(portalKey))
		var resp snapshot.SyncResponse
		if err := json.Unmarshal([]byte(sync), &resp); err != nil {
			t.Fatal(err)
		}
		sa := func(subject string) *snapshot.WireGoogleServiceAccount {
			return &snapshot.WireGoogleServiceAccount{Key: string(keyJSON), Scopes: []string{"https://www.googleapis.com/auth/gmail.readonly"}, Subject: subject}
		}
		resp.MCPServers = []snapshot.WireMCPServer{
			{Name: "gmail", URL: upSrv.URL + "/mcp", GoogleServiceAccount: sa("buzon@acme.com")},
			{Name: "drive", URL: upSrv.URL + "/mcp", GoogleServiceAccount: sa("")},
		}
		st, err := (*snapshot.State)(nil).Apply(&resp, true)
		if err != nil {
			t.Fatal(err)
		}
		h.Holder = &snapshot.Holder{}
		h.Holder.Store(st, snapshot.Build(st, time.Now()))
	})
	gw := httptest.NewServer(http.HandlerFunc(e.h.MCP))
	defer gw.Close()

	call := `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_threads","arguments":{}}}`
	bearer := func(want string) {
		t.Helper()
		if _, h := up.seen(); h.Get("Authorization") != want {
			t.Fatalf("the server got Authorization %q, want %q", h.Get("Authorization"), want)
		}
	}
	// The portal, for Ana: her token.
	if res, _ := mcpCall(t, gw, "/mcp/gmail", portalKey, call, "X-Stratum-User", "ana"); res.StatusCode != 200 {
		t.Fatalf("ana: %d", res.StatusCode)
	}
	bearer("Bearer ya29.ana@acme.com")
	// A person with their own key: theirs.
	if res, _ := mcpCall(t, gw, "/mcp/gmail", devKey, call); res.StatusCode != 200 {
		t.Fatalf("u1: %d", res.StatusCode)
	}
	bearer("Bearer ya29.u1@acme.com")
	// An agent alone: the server's mailbox.
	if res, _ := mcpCall(t, gw, "/mcp/gmail", agentKey, call); res.StatusCode != 200 {
		t.Fatalf("agent: %d", res.StatusCode)
	}
	bearer("Bearer ya29.buzon@acme.com")
	// Listing tools needs nobody (Google lists them without a token).
	if res, _ := mcpCall(t, gw, "/mcp/drive", agentKey, `{"jsonrpc":"2.0","id":2,"method":"tools/list"}`); res.StatusCode != 200 {
		t.Fatalf("list: %d", res.StatusCode)
	}
	bearer("")

	// Refused, and nothing reaches the server: a person without an email
	// (never their mailbox's stand-in), and an agent alone on a server
	// without a mailbox.
	before, _ := up.seen()
	for _, c := range []struct{ path, key, person string }{{"/mcp/gmail", portalKey, "bruno"}, {"/mcp/drive", agentKey, ""}} {
		var hs []string
		if c.person != "" {
			hs = []string{"X-Stratum-User", c.person}
		}
		if res, _ := mcpCall(t, gw, c.path, c.key, call, hs...); res.StatusCode != http.StatusBadGateway {
			t.Fatalf("%+v: %d", c, res.StatusCode)
		}
	}
	if after, _ := up.seen(); len(after) != len(before) {
		t.Fatal("a refused call reached the server")
	}
	got := e.usage.wait(t, 6)
	refused := 0
	for _, r := range got {
		if r.Reason == "mcp_credential_unavailable" {
			refused++
		}
	}
	if refused != 2 {
		t.Fatalf("usage: %+v", got)
	}
}

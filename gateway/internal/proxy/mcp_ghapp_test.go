package proxy

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/getstratum/stratum/gateway/internal/ghapp"
	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

// An MCP server whose credential is a GitHub App (ADR-0025): the gateway
// asks GitHub for the installation token and the server gets it as Bearer;
// when GitHub does not give one, nothing reaches the server.
func TestMCPWithAGitHubApp(t *testing.T) {
	ghapp.Forget()
	k, _ := rsa.GenerateKey(rand.Reader, 2048)
	keyPEM := string(pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(k)}))
	gh := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/app/installations/43/access_tokens" {
			w.WriteHeader(http.StatusNotFound)
			fmt.Fprint(w, `{"message":"Not Found"}`)
			return
		}
		if r.URL.Path != "/app/installations/42/access_tokens" || !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ey") {
			http.Error(w, "unexpected", http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusCreated)
		fmt.Fprintf(w, `{"token":"ghs_from_github","expires_at":%q}`, time.Now().Add(time.Hour).UTC().Format(time.RFC3339))
	}))
	defer gh.Close()
	old := ghapp.Client
	ghapp.Client = gh.Client()
	defer func() { ghapp.Client = old }()

	e := newEnv(t, `{"id":"p","team_id":"t1","version":1,"allow_all_models":true,"mcp_tools":["github/*","otro/*"]}`, time.Minute)
	up := &mcpUpstream{}
	upSrv := httptest.NewServer(up)
	defer upSrv.Close()
	app := func(inst string) *snapshot.WireGitHubApp {
		return &snapshot.WireGitHubApp{AppID: "7", InstallationID: inst, PrivateKey: keyPEM, APIURL: gh.URL}
	}
	st, err := e.h.Holder.State().Apply(&snapshot.SyncResponse{CurrentVersion: 4, MCPServers: []snapshot.WireMCPServer{
		{Name: "github", URL: upSrv.URL + "/mcp", GitHubApp: app("42")},
		{Name: "otro", URL: upSrv.URL + "/mcp", GitHubApp: app("43")},
	}}, false)
	if err != nil {
		t.Fatal(err)
	}
	e.h.Holder.Store(st, snapshot.Build(st, time.Now()))
	gw := httptest.NewServer(http.HandlerFunc(e.h.MCP))
	defer gw.Close()

	res, msg := mcpCall(t, gw, "/mcp/github", devKey, `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`)
	if res.StatusCode != 200 || msg["result"] == nil {
		t.Fatalf("initialize: %d %v", res.StatusCode, msg)
	}
	if _, h := up.seen(); h.Get("Authorization") != "Bearer ghs_from_github" {
		t.Fatalf("the server got Authorization %q", h.Get("Authorization"))
	}

	// GitHub does not know that installation: 502, and the server is not called.
	calls, _ := up.seen()
	res, _ = mcpCall(t, gw, "/mcp/otro", devKey, `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"x","arguments":{}}}`)
	if res.StatusCode != http.StatusBadGateway {
		t.Fatalf("status %d", res.StatusCode)
	}
	if after, _ := up.seen(); len(after) != len(calls) {
		t.Fatal("the call reached the server")
	}
	if got := e.usage.wait(t, 1); len(got) != 1 || got[0].Model != "otro/x" || got[0].Status != http.StatusBadGateway || got[0].Reason != "mcp_credential_unavailable" {
		t.Fatalf("usage: %+v", got)
	}
}

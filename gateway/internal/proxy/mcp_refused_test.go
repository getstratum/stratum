package proxy

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

// A server that refuses to start a session or list its tools (Google, with
// its API not enabled in the project) is recorded as the server, labeled
// with the method, and its answer passes to the application as it came.
func TestMCPServerRefusingASessionIsRecorded(t *testing.T) {
	e := newEnv(t, mcpPolicy, time.Minute)
	google := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		w.Write([]byte(`{"error":{"code":403,"message":"Google Calendar MCP API has not been used in project 123 before or it is disabled.","status":"PERMISSION_DENIED"}}`))
	}))
	defer google.Close()
	st, err := e.h.Holder.State().Apply(&snapshot.SyncResponse{CurrentVersion: 4, MCPServers: []snapshot.WireMCPServer{
		{Name: "demo", URL: google.URL + "/mcp"},
	}}, false)
	if err != nil {
		t.Fatal(err)
	}
	e.h.Holder.Store(st, snapshot.Build(st, time.Now()))
	gw := httptest.NewServer(http.HandlerFunc(e.h.MCP))
	defer gw.Close()

	for _, body := range []string{
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`,
	} {
		res, out := mcpCall(t, gw, "/mcp/demo", devKey, body)
		if res.StatusCode != http.StatusForbidden {
			t.Fatalf("status %d", res.StatusCode)
		}
		if msg, _ := out["error"].(map[string]any)["message"].(string); msg == "" {
			t.Fatalf("the server's answer did not pass: %v", out)
		}
	}
	got := e.usage.wait(t, 2)
	want := map[string]bool{"mcp_initialize": false, "mcp_tools_list": false}
	for _, r := range got {
		if r.Model != "demo" || r.Status != http.StatusForbidden || r.Reason != "upstream_status" {
			t.Fatalf("record: %+v", r)
		}
		for _, l := range r.Labels {
			if _, ok := want[l]; ok {
				want[l] = true
			}
		}
	}
	for l, seen := range want {
		if !seen {
			t.Fatalf("no record labeled %s: %+v", l, got)
		}
	}
}

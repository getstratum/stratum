package proxy

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/getstratum/stratum/gateway/internal/auth"
	"github.com/getstratum/stratum/gateway/internal/persontoken"
	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

// fakePersonTokens: ana granted, bruno did not, carla may not use applications.
type fakePersonTokens struct {
	mu     sync.Mutex
	asked  []string
	forgot []string
}

func (f *fakePersonTokens) Token(_ context.Context, person, server string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked = append(f.asked, person+"/"+server)
	switch person {
	case "ana", "u1":
		return "tok-" + person, nil
	case "carla":
		return "", fmt.Errorf("%w: no", persontoken.ErrNotAllowed)
	case "down":
		return "", fmt.Errorf("the control plane could not be asked")
	}
	return "", fmt.Errorf("%w: never granted", persontoken.ErrConsentRequired)
}

func (f *fakePersonTokens) Forget(person, server string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.forgot = append(f.forgot, person+"/"+server)
}

// An MCP server whose credential is each person's own account (ADR-0027):
// each call goes with the person's token from the console; without a grant
// the call is refused with mcp_consent_required and nothing reaches the
// server; an agent alone cannot call; listing tools goes without a token.
func TestMCPWithEachPersonsOwnAccount(t *testing.T) {
	up := &mcpUpstream{}
	upSrv := httptest.NewServer(up)
	defer upSrv.Close()
	tokens := &fakePersonTokens{}
	e := newEnv(t, allowAll, time.Minute, func(h *Handler) {
		sync := fmt.Sprintf(`{
		  "current_version": 9,
		  "policies": [
		    {"id":"p1","team_id":"t1","version":1,"allow_all_models":true,"mcp_tools":["gmail/*"]},
		    {"id":"p2","team_id":"apps","version":1,"allow_all_models":true,"mcp_tools":["gmail/*"]}
		  ],
		  "api_keys": [
		    {"id":"u1","key_hash":%q,"team_id":"t1","version":1,"revoked":false},
		    {"id":"agent:a1","key_hash":%q,"team_id":"t1","version":1,"revoked":false},
		    {"id":"agent:portal","key_hash":%q,"team_id":"apps","version":2,"revoked":false,"delegates":true}
		  ],
		  "people": [
		    {"id":"u1","team_id":"t1","version":3,"revoked":false},
		    {"id":"ana","team_id":"t1","version":3,"revoked":false},
		    {"id":"bruno","team_id":"t1","version":4,"revoked":false},
		    {"id":"carla","team_id":"t1","version":4,"revoked":false},
		    {"id":"down","team_id":"t1","version":4,"revoked":false}
		  ],
		  "provider_configs": []}`, auth.HashKey(devKey), auth.HashKey(agentKey), auth.HashKey(portalKey))
		var resp snapshot.SyncResponse
		if err := json.Unmarshal([]byte(sync), &resp); err != nil {
			t.Fatal(err)
		}
		resp.MCPServers = []snapshot.WireMCPServer{{Name: "gmail", URL: upSrv.URL + "/mcp",
			PersonAccount: &snapshot.WirePersonAccount{Scopes: []string{"https://www.googleapis.com/auth/gmail.compose"}}}}
		st, err := (*snapshot.State)(nil).Apply(&resp, true)
		if err != nil {
			t.Fatal(err)
		}
		h.Holder = &snapshot.Holder{}
		h.Holder.Store(st, snapshot.Build(st, time.Now()))
		h.PersonTokens = tokens
	})
	gw := httptest.NewServer(http.HandlerFunc(e.h.MCP))
	defer gw.Close()

	call := `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"send_message","arguments":{}}}`
	list := `{"jsonrpc":"2.0","id":2,"method":"tools/list"}`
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
	bearer("Bearer tok-ana")
	// A person with their own key: theirs.
	if res, _ := mcpCall(t, gw, "/mcp/gmail", devKey, call); res.StatusCode != 200 {
		t.Fatalf("u1: %d", res.StatusCode)
	}
	bearer("Bearer tok-u1")
	// Listing tools: an agent alone, and someone who has not granted, go without a token.
	if res, _ := mcpCall(t, gw, "/mcp/gmail", agentKey, list); res.StatusCode != 200 {
		t.Fatalf("list, agent: %d", res.StatusCode)
	}
	bearer("")
	if res, _ := mcpCall(t, gw, "/mcp/gmail", portalKey, list, "X-Stratum-User", "bruno"); res.StatusCode != 200 {
		t.Fatalf("list, bruno: %d", res.StatusCode)
	}
	bearer("")

	// Refused, and nothing reaches the server.
	before, _ := up.seen()
	for _, c := range []struct {
		key, person, code string
		status            int
	}{
		{portalKey, "bruno", "mcp_consent_required", http.StatusForbidden},
		{portalKey, "carla", "mcp_person_not_allowed", http.StatusForbidden},
		{agentKey, "", "mcp_person_required", http.StatusForbidden},
		{portalKey, "down", "mcp_credential_unavailable", http.StatusBadGateway},
	} {
		var hs []string
		if c.person != "" {
			hs = []string{"X-Stratum-User", c.person}
		}
		res, body := mcpCall(t, gw, "/mcp/gmail", c.key, call, hs...)
		if res.StatusCode != c.status || !errorCode(body, c.code) {
			t.Fatalf("%+v: %d %s", c, res.StatusCode, body)
		}
	}
	if after, _ := up.seen(); len(after) != len(before) {
		t.Fatal("a refused call reached the server")
	}
	got := e.usage.wait(t, 8)
	reasons := map[string]int{}
	for _, r := range got {
		reasons[r.Reason]++
	}
	for _, code := range []string{"mcp_consent_required", "mcp_person_not_allowed", "mcp_person_required", "mcp_credential_unavailable"} {
		if reasons[code] != 1 {
			t.Fatalf("usage: %+v", got)
		}
	}
}

func errorCode(body map[string]any, code string) bool {
	e, _ := body["error"].(map[string]any)
	return e != nil && e["code"] == code
}

package proxy

import (
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/getstratum/stratum/gateway/internal/auth"
	"github.com/getstratum/stratum/gateway/internal/metrics"
	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

const (
	listKey   = "aig_sk_models_list_000000000000"
	appKey    = "aig_agt_models_app_000000000000"
	fixedKey  = "aig_agt_models_fixed_0000000000"
	strayKey  = "aig_sk_models_no_policy_0000000"
	zdrKey    = "aig_sk_models_zdr_only_00000000"
	modelsOrg = `[
	  {"provider":"openai","id":"gpt-4o","name":"GPT-4o"},
	  {"provider":"openai","id":"gpt-4o-mini","name":"GPT-4o mini"},
	  {"provider":"openai","id":"o3","name":"o3"},
	  {"provider":"anthropic","id":"claude-haiku-4-5","name":"Claude Haiku 4.5"},
	  {"provider":"mistral","id":"mistral-large","name":"Mistral Large"}
	]`
)

func modelsHandler(t *testing.T, models string) *Handler {
	t.Helper()
	field := ""
	if models != "" {
		field = `"models": ` + models + `,`
	}
	raw := fmt.Sprintf(`{
	  "current_version": 5, %s
	  "policies": [
	    {"id":"p1","team_id":"t1","version":1,"allow_all_models":true,"denied_models":["o3","openai/o3"]},
	    {"id":"p2","team_id":"t2","version":1,"allowed_models":["gpt-4o-mini","openai/gpt-4o-mini","anthropic/claude-haiku-4-5"]},
	    {"id":"p3","team_id":"t3","version":1,"allow_all_models":true,"allowed_providers":["anthropic"]},
	    {"id":"p4","team_id":"t4","version":1,"allow_all_models":true,"require_zdr":true}
	  ],
	  "api_keys": [
	    {"id":"u1","key_hash":%q,"team_id":"t1","version":1,"revoked":false},
	    {"id":"agent:app","key_hash":%q,"team_id":"t3","version":1,"revoked":false,"delegates":true},
	    {"id":"agent:fixed","key_hash":%q,"team_id":"t1","version":1,"revoked":false,"default_provider":"openai","default_model":"gpt-4o-mini"},
	    {"id":"u9","key_hash":%q,"team_id":"t9","version":1,"revoked":false},
	    {"id":"u4","key_hash":%q,"team_id":"t4","version":1,"revoked":false}
	  ],
	  "people": [{"id":"ana","team_id":"t2","version":1,"revoked":false}],
	  "provider_configs": [
	    {"id":"oa","provider":"openai","api_key":"k","base_url":"http://127.0.0.1:1","enabled":true,"version":1,"revoked":false},
	    {"id":"an","provider":"anthropic","api_key":"k","base_url":"http://127.0.0.1:1","enabled":true,"version":1,"revoked":false,"zdr":true}
	  ]}`, field, auth.HashKey(listKey), auth.HashKey(appKey), auth.HashKey(fixedKey), auth.HashKey(strayKey), auth.HashKey(zdrKey))
	var resp snapshot.SyncResponse
	if err := json.Unmarshal([]byte(raw), &resp); err != nil {
		t.Fatal(err)
	}
	st, err := (*snapshot.State)(nil).Apply(&resp, true)
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{Holder: &snapshot.Holder{}, Metrics: metrics.New(), Log: slog.New(slog.NewTextHandler(io.Discard, nil))}
	h.Holder.Store(st, snapshot.Build(st, time.Now()))
	return h
}

func listModels(t *testing.T, h *Handler, key, person string) (int, []string, map[string]string) {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/v1/models", nil)
	req.Header.Set("Authorization", "Bearer "+key)
	if person != "" {
		req.Header.Set("X-Stratum-User", person)
	}
	w := httptest.NewRecorder()
	h.Models(w, req)
	var body struct {
		Object string `json:"object"`
		Data   []struct {
			ID, Object, OwnedBy, Name string
		} `json:"data"`
		Error struct{ Code string } `json:"error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("%s: %v", w.Body, err)
	}
	if w.Code != 200 {
		return w.Code, []string{body.Error.Code}, nil
	}
	if body.Object != "list" {
		t.Fatalf("object = %q", body.Object)
	}
	ids, names := []string{}, map[string]string{}
	for _, m := range body.Data {
		if m.Object != "model" {
			t.Fatalf("entry %+v", m)
		}
		ids = append(ids, m.ID)
		names[m.ID] = m.Name
	}
	return w.Code, ids, names
}

func TestModelsFollowThePolicy(t *testing.T) {
	h := modelsHandler(t, modelsOrg)
	cases := []struct {
		name, key, person string
		want              []string
	}{
		// Every model of a configured provider, minus the one turned off;
		// mistral is in the catalog but not configured.
		{"all models", listKey, "", []string{"anthropic/claude-haiku-4-5", "openai/gpt-4o", "openai/gpt-4o-mini"}},
		{"one provider", appKey, "", []string{"anthropic/claude-haiku-4-5"}},
		{"a person's policy", appKey, "ana", []string{"anthropic/claude-haiku-4-5", "openai/gpt-4o-mini"}},
		{"a fixed model", fixedKey, "", []string{"openai/gpt-4o-mini"}},
		// Held to zero data retention: only the provider marked so.
		{"only marked providers", zdrKey, "", []string{"anthropic/claude-haiku-4-5"}},
	}
	for _, c := range cases {
		code, ids, names := listModels(t, h, c.key, c.person)
		if code != 200 || !slices.Equal(ids, c.want) {
			t.Errorf("%s: %d %v, want %v", c.name, code, ids, c.want)
		}
		if code == 200 && names["openai/gpt-4o-mini"] != "" && names["openai/gpt-4o-mini"] != "GPT-4o mini" {
			t.Errorf("%s: names %v", c.name, names)
		}
	}
}

func TestModelsRefusals(t *testing.T) {
	h := modelsHandler(t, modelsOrg)
	for _, c := range []struct {
		name, key, person string
		status            int
		code              string
	}{
		{"no key", "", "", 401, "missing_api_key"},
		{"bad key", "nope", "", 401, "invalid_api_key"},
		{"no policy", strayKey, "", 403, "no_policy"},
		{"not a delegating key", listKey, "ana", 403, "delegation_not_allowed"},
		{"unknown person", appKey, "bruno", 403, "unknown_user"},
	} {
		code, got, _ := listModels(t, h, c.key, c.person)
		if code != c.status || got[0] != c.code {
			t.Errorf("%s: %d %v", c.name, code, got)
		}
	}
}

func TestModelsWithoutAListFromTheControlPlane(t *testing.T) {
	h := modelsHandler(t, "")
	// Only what the policy names as provider/model: an "all models" policy
	// has nothing to list.
	if _, ids, _ := listModels(t, h, appKey, "ana"); !slices.Equal(ids, []string{"anthropic/claude-haiku-4-5", "openai/gpt-4o-mini"}) {
		t.Errorf("person: %v", ids)
	}
	if _, ids, _ := listModels(t, h, listKey, ""); len(ids) != 0 {
		t.Errorf("all models: %v", ids)
	}
}

func TestModelsListSurvivesDeltasWithoutIt(t *testing.T) {
	h := modelsHandler(t, modelsOrg)
	st, err := h.Holder.State().Apply(&snapshot.SyncResponse{CurrentVersion: 6}, false)
	if err != nil {
		t.Fatal(err)
	}
	h.Holder.Store(st, snapshot.Build(st, time.Now()))
	if _, ids, _ := listModels(t, h, listKey, ""); len(ids) != 3 {
		t.Errorf("after a delta without models: %v", ids)
	}
	st, _ = st.Apply(&snapshot.SyncResponse{CurrentVersion: 7, Models: []snapshot.WireModel{{Provider: "openai", ID: "gpt-4o"}}}, false)
	h.Holder.Store(st, snapshot.Build(st, time.Now()))
	if _, ids, _ := listModels(t, h, listKey, ""); !slices.Equal(ids, []string{"openai/gpt-4o"}) {
		t.Errorf("a new list replaces the old one: %v", ids)
	}
}

func TestModelsSayTheirKind(t *testing.T) {
	h := modelsHandler(t, modelsOrg)
	st, err := h.Holder.State().Apply(&snapshot.SyncResponse{CurrentVersion: 6, Models: []snapshot.WireModel{
		{Provider: "openai", ID: "gpt-4o", Name: "GPT-4o", Kind: "chat"},
		{Provider: "openai", ID: "text-embedding-3-small", Kind: "embedding"},
		{Provider: "openai", ID: "whisper-1", Kind: "transcription"},
		{Provider: "openai", ID: "gpt-4o-mini"}, // a control plane before 0.6: no kind
	}, ModelAliases: []snapshot.WireAlias{
		{Name: "vectores", Targets: []snapshot.WireAliasTarget{{Provider: "openai", Model: "text-embedding-3-small"}}},
	}}, false)
	if err != nil {
		t.Fatal(err)
	}
	h.Holder.Store(st, snapshot.Build(st, time.Now()))

	req := httptest.NewRequest(http.MethodGet, "/v1/models", nil)
	req.Header.Set("Authorization", "Bearer "+listKey)
	w := httptest.NewRecorder()
	h.Models(w, req)
	var body struct {
		Data []map[string]any `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	got := map[string]any{}
	for _, m := range body.Data {
		got[m["id"].(string)] = m["kind"]
	}
	want := map[string]any{
		"stratum/vectores":              "embedding", // an alias: its first model's
		"openai/gpt-4o":                 "chat",
		"openai/text-embedding-3-small": "embedding",
		"openai/whisper-1":              "transcription",
		"openai/gpt-4o-mini":            nil, // not said: left out
	}
	if len(got) != len(want) {
		t.Fatalf("models %v", got)
	}
	for id, k := range want {
		if v, ok := got[id]; !ok || v != k {
			t.Errorf("%s: kind %v, want %v", id, v, k)
		}
	}
}

func TestModelsSayWhatTheyCanDo(t *testing.T) {
	h := modelsHandler(t, modelsOrg)
	st, err := h.Holder.State().Apply(&snapshot.SyncResponse{CurrentVersion: 6, Models: []snapshot.WireModel{
		{Provider: "openai", ID: "gpt-4o", Kind: "chat", Capabilities: []string{"tools", "vision"}},
		{Provider: "openai", ID: "gpt-4o-mini", Kind: "chat", Capabilities: []string{"tools"}},
		{Provider: "openai", ID: "whisper-1", Kind: "transcription"},
	}, ModelAliases: []snapshot.WireAlias{
		// A route says only what every model it may go to can do.
		{Name: "chat", Targets: []snapshot.WireAliasTarget{{Provider: "openai", Model: "gpt-4o"}, {Provider: "openai", Model: "gpt-4o-mini"}}},
		{Name: "vista", Targets: []snapshot.WireAliasTarget{{Provider: "openai", Model: "gpt-4o"}}},
	}}, false)
	if err != nil {
		t.Fatal(err)
	}
	h.Holder.Store(st, snapshot.Build(st, time.Now()))
	req := httptest.NewRequest(http.MethodGet, "/v1/models", nil)
	req.Header.Set("Authorization", "Bearer "+listKey)
	w := httptest.NewRecorder()
	h.Models(w, req)
	var body struct {
		Data []struct {
			ID           string   `json:"id"`
			Capabilities []string `json:"capabilities"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, m := range body.Data {
		got[m.ID] = strings.Join(m.Capabilities, ",")
	}
	want := map[string]string{"openai/gpt-4o": "tools,vision", "openai/gpt-4o-mini": "tools", "openai/whisper-1": "",
		"stratum/chat": "tools", "stratum/vista": "tools,vision"}
	for id, c := range want {
		if v, ok := got[id]; !ok || v != c {
			t.Errorf("%s: %q, want %q (all: %v)", id, v, c, got)
		}
	}
}

func TestModelsListCustomProvidersFromThePolicy(t *testing.T) {
	raw := fmt.Sprintf(`{
	  "current_version": 5,
	  "models": [{"provider":"openai","id":"gpt-4o-mini","name":"GPT-4o mini"}],
	  "policies": [
	    {"id":"p1","team_id":"t1","version":1,"allowed_models":["openai/gpt-4o-mini","custom-verify/mock-model","custom-verify/other","custom-gone/x","mock-model"]},
	    {"id":"p2","team_id":"t2","version":1,"allow_all_models":true}
	  ],
	  "api_keys": [
	    {"id":"u1","key_hash":%q,"team_id":"t1","version":1,"revoked":false},
	    {"id":"u2","key_hash":%q,"team_id":"t2","version":1,"revoked":false}
	  ],
	  "provider_configs": [
	    {"id":"oa","provider":"openai","api_key":"k","base_url":"http://127.0.0.1:1","enabled":true,"version":1,"revoked":false},
	    {"id":"cv","provider":"custom-verify","api_key":"","base_url":"http://127.0.0.1:1","enabled":true,"version":1,"revoked":false}
	  ]}`, auth.HashKey(listKey), auth.HashKey(appKey))
	var resp snapshot.SyncResponse
	if err := json.Unmarshal([]byte(raw), &resp); err != nil {
		t.Fatal(err)
	}
	st, err := (*snapshot.State)(nil).Apply(&resp, true)
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{Holder: &snapshot.Holder{}, Metrics: metrics.New(), Log: slog.New(slog.NewTextHandler(io.Discard, nil))}
	h.Holder.Store(st, snapshot.Build(st, time.Now()))

	// The custom provider's models the policy names, after the list; not a
	// provider that is not configured, nor a bare model name.
	want := []string{"openai/gpt-4o-mini", "custom-verify/mock-model", "custom-verify/other"}
	if _, ids, _ := listModels(t, h, listKey, ""); !slices.Equal(ids, want) {
		t.Errorf("named: %v, want %v", ids, want)
	}
	// "All models" names none, so it lists only what the control plane sent.
	if _, ids, _ := listModels(t, h, appKey, ""); !slices.Equal(ids, []string{"openai/gpt-4o-mini"}) {
		t.Errorf("all models: %v", ids)
	}
}

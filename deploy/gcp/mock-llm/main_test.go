package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTokens(t *testing.T) {
	var req request
	if err := json.Unmarshal([]byte(`{"model":"m","max_tokens":700,
		"messages":[{"role":"user","content":"0123456789012345678901234567890123456789"}]}`), &req); err != nil {
		t.Fatal(err)
	}
	if p, c := (config{}).tokens(req); p != 60 || c != 40 {
		t.Fatalf("fixed: got %d/%d, want 60/40", p, c)
	}
	p, c := config{usageFromReq: true}.tokens(req)
	if c != 700 {
		t.Fatalf("completion: got %d, want max_tokens 700", c)
	}
	if want := len(req.Messages[0])/4 + 1; p != want {
		t.Fatalf("prompt: got %d, want %d", p, want)
	}
	req.MaxTokens, req.MaxCompletionTokens = 0, 300
	if _, c := (config{usageFromReq: true}).tokens(req); c != 300 {
		t.Fatalf("max_completion_tokens: got %d", c)
	}
	req.MaxCompletionTokens = 0
	if _, c := (config{usageFromReq: true}).tokens(req); c != 40 {
		t.Fatalf("no max: got %d", c)
	}
	req.MaxTokens = 8192
	if _, c := (config{usageFromReq: true, maxCompletion: 600}).tokens(req); c != 600 {
		t.Fatalf("MOCK_MAX_COMPLETION_TOKENS: got %d, want 600", c)
	}
	req.MaxTokens = 200
	if _, c := (config{usageFromReq: true, maxCompletion: 600}).tokens(req); c != 200 {
		t.Fatalf("under the limit: got %d, want 200", c)
	}
}

func TestMCP(t *testing.T) {
	t.Setenv("MOCK_MCP_TOKEN", "tok")
	call := func(auth, body string) (int, map[string]any) {
		req := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(body))
		if auth != "" {
			req.Header.Set("Authorization", auth)
		}
		w := httptest.NewRecorder()
		mcp(w, req)
		var out map[string]any
		json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	if code, _ := call("", `{"jsonrpc":"2.0","id":1,"method":"initialize"}`); code != 401 {
		t.Errorf("without the token: %d", code)
	}
	if _, out := call("Bearer tok", `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`); len(out["result"].(map[string]any)["tools"].([]any)) != 3 {
		t.Errorf("tools/list: %v", out)
	}
	_, out := call("Bearer tok", `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"clima","arguments":{"ciudad":"Salto"}}}`)
	text := out["result"].(map[string]any)["content"].([]any)[0].(map[string]any)["text"].(string)
	if !strings.Contains(text, "Salto") {
		t.Errorf("clima: %q", text)
	}
	if code, _ := call("Bearer tok", `{"jsonrpc":"2.0","method":"notifications/initialized"}`); code != 202 {
		t.Errorf("notification: %d", code)
	}
}

func TestToolCalls(t *testing.T) {
	ask := func(body string) map[string]any {
		req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(body))
		w := httptest.NewRecorder()
		config{}.chat(w, req)
		var out map[string]any
		json.Unmarshal(w.Body.Bytes(), &out)
		return out["choices"].([]any)[0].(map[string]any)["message"].(map[string]any)
	}
	fn := func(m map[string]any) string {
		calls, _ := m["tool_calls"].([]any)
		if len(calls) == 0 {
			return ""
		}
		return calls[0].(map[string]any)["function"].(map[string]any)["name"].(string)
	}
	user := `{"role":"user","content":"Probá [usa verify/hora] por favor"}`
	// The server always available, not open yet: open it.
	m := ask(`{"messages":[` + user + `],"tools":[{"type":"function","function":{"name":"stratum__open_app"}}]}`)
	if fn(m) != "stratum__open_app" {
		t.Fatalf("open: %v", m)
	}
	// Open: its tool.
	opened := `{"role":"assistant","tool_calls":[{"id":"c1","type":"function","function":{"name":"stratum__open_app","arguments":"{}"}}]},{"role":"tool","tool_call_id":"c1","content":"verify está abierta"}`
	m = ask(`{"messages":[` + user + `,` + opened + `],"tools":[{"type":"function","function":{"name":"verify__hora"}}]}`)
	if fn(m) != "verify__hora" {
		t.Fatalf("tool: %v", m)
	}
	// Called: the answer says what it returned.
	called := `{"role":"assistant","tool_calls":[{"id":"c2","type":"function","function":{"name":"verify__hora","arguments":"{}"}}]},{"role":"tool","tool_call_id":"c2","content":"Son las 10:00"}`
	m = ask(`{"messages":[` + user + `,` + opened + `,` + called + `],"tools":[{"type":"function","function":{"name":"verify__hora"}}]}`)
	if m["content"] != "Resultado: Son las 10:00" {
		t.Fatalf("answer: %v", m)
	}
	// Without the mark, or without tools: the usual text.
	if m := ask(`{"messages":[{"role":"user","content":"hola"}],"tools":[{"type":"function","function":{"name":"verify__hora"}}]}`); m["content"] != "This is a mock completion." {
		t.Fatalf("no mark: %v", m)
	}
	if m := ask(`{"messages":[` + user + `]}`); m["content"] != "This is a mock completion." {
		t.Fatalf("no tools: %v", m)
	}
	// Streamed: the call comes in a chunk.
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(`{"stream":true,"messages":[`+user+`],"tools":[{"type":"function","function":{"name":"verify__hora"}}]}`))
	w := httptest.NewRecorder()
	config{}.chat(w, req)
	if !strings.Contains(w.Body.String(), `"name":"verify__hora"`) || !strings.Contains(w.Body.String(), `"finish_reason":"tool_calls"`) || !strings.HasSuffix(w.Body.String(), "data: [DONE]\n\n") {
		t.Fatalf("stream: %s", w.Body.String())
	}
}

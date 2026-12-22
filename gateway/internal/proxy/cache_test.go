package proxy

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

// postTask posts with X-Stratum-Task set.
func (e *env) postTask(path, key, task, body string) *http.Response {
	e.t.Helper()
	req, _ := http.NewRequest(http.MethodPost, e.gw.URL+path, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+key)
	if task != "" {
		req.Header.Set("X-Stratum-Task", task)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	e.t.Cleanup(func() { res.Body.Close() })
	return res
}

func cachingEnv(t *testing.T) *env {
	e := newEnv(t, allowAll, time.Minute)
	e.h.PromptCache = true
	return e
}

func TestPromptCacheAnthropicMessages(t *testing.T) {
	e := cachingEnv(t)
	res := e.post("/v1/messages", devKey, `{"model":"anthropic/claude-haiku-5-5","max_tokens":10,"system":"Eres útil.","messages":[{"role":"user","content":"hola"}]}`)
	if res.StatusCode != 200 || res.Header.Get("X-Stratum-Prompt-Cache") != "anthropic" {
		t.Fatalf("status %d, header %q", res.StatusCode, res.Header.Get("X-Stratum-Prompt-Cache"))
	}
	cc, _ := e.up.body["cache_control"].(map[string]any)
	if cc["type"] != "ephemeral" || len(cc) != 1 {
		t.Errorf("top-level cache_control %v", e.up.body["cache_control"])
	}
	got := e.usage.wait(t, 1)
	if len(got) != 1 || strings.Join(got[0].Labels, ",") != promptCacheLabel {
		t.Errorf("usage %+v", got)
	}
}

func TestPromptCacheLeavesTheApplicationsOwnCaching(t *testing.T) {
	cases := map[string]string{
		"a block breakpoint": `{"model":"anthropic/claude-haiku-5-5","max_tokens":10,"system":[{"type":"text","text":"Eres útil.","cache_control":{"type":"ephemeral"}}],"messages":[{"role":"user","content":"hola"}]}`,
		"its own top level":  `{"model":"anthropic/claude-haiku-5-5","max_tokens":10,"cache_control":{"type":"ephemeral","ttl":"1h"},"messages":[{"role":"user","content":"hola"}]}`,
	}
	for name, body := range cases {
		e := cachingEnv(t)
		res := e.post("/v1/messages", devKey, body)
		if res.StatusCode != 200 || res.Header.Get("X-Stratum-Prompt-Cache") != "" {
			t.Errorf("%s: status %d, header %q", name, res.StatusCode, res.Header.Get("X-Stratum-Prompt-Cache"))
		}
		if cc, _ := e.up.body["cache_control"].(map[string]any); name == "its own top level" && cc["ttl"] != "1h" {
			t.Errorf("%s: changed to %v", name, cc)
		} else if name == "a block breakpoint" && e.up.body["cache_control"] != nil {
			t.Errorf("%s: added %v", name, e.up.body["cache_control"])
		}
	}
}

func TestPromptCacheKeyForOpenAI(t *testing.T) {
	e := cachingEnv(t)
	key := func(path, task, body string) string {
		t.Helper()
		res := e.postTask(path, devKey, task, body)
		if res.StatusCode != 200 {
			t.Fatalf("%s: status %d", path, res.StatusCode)
		}
		k, _ := e.up.body["prompt_cache_key"].(string)
		if strings.HasPrefix(k, "stratum-") != (res.Header.Get("X-Stratum-Prompt-Cache") == "key") {
			t.Errorf("%s: header %q", path, res.Header.Get("X-Stratum-Prompt-Cache"))
		}
		return k
	}
	chat := `{"model":"openai/gpt-4o-mini","messages":[{"role":"user","content":"hola"}]}`
	a := key("/v1/chat/completions", "t-1", chat)
	// allowAll blocks credentials (DLP): the key must not look like one.
	if !strings.HasPrefix(a, "stratum-") || len(a) != len("stratum-")+26 {
		t.Fatalf("key %q", a)
	}
	if b := key("/v1/chat/completions", "t-1", chat); b != a {
		t.Errorf("the same key and task: %q then %q", a, b)
	}
	if c := key("/v1/chat/completions", "t-2", chat); c == a {
		t.Errorf("another task got the same key")
	}
	if r := key("/v1/responses", "t-1", `{"model":"openai/gpt-4o-mini","input":"hola"}`); r != a {
		t.Errorf("Responses: %q", r)
	}
	if az := key("/proxy/azure/deployments/gpt-4o/chat/completions", "t-1", `{"messages":[]}`); az != a {
		t.Errorf("Azure: %q", az)
	}
	if own := key("/v1/chat/completions", "t-1", `{"model":"openai/gpt-4o-mini","prompt_cache_key":"mine","messages":[]}`); own != "mine" {
		t.Errorf("the application's own key replaced: %q", own)
	}
}

func TestPromptCacheNotWhereItIsNotDocumented(t *testing.T) {
	e := cachingEnv(t)
	up2 := withAliases(t, e, rapido)
	// Another OpenAI-compatible provider: it might refuse the field.
	res := e.post("/v1/chat/completions", devKey, `{"model":"groq/llama-3.3-70b","messages":[]}`)
	if res.StatusCode != 200 || up2.body["prompt_cache_key"] != nil || res.Header.Get("X-Stratum-Prompt-Cache") != "" {
		t.Errorf("groq: %d %v", res.StatusCode, up2.body)
	}
	// Anthropic through its OpenAI SDK compatibility endpoint.
	res = e.post("/v1/chat/completions", devKey, `{"model":"anthropic/claude-haiku-5-5","messages":[]}`)
	if res.StatusCode != 200 || e.up.body["cache_control"] != nil || e.up.body["prompt_cache_key"] != nil {
		t.Errorf("anthropic in OpenAI format: %d %v", res.StatusCode, e.up.body)
	}
}

func TestPromptCacheOff(t *testing.T) {
	e := newEnv(t, allowAll, time.Minute)
	e.post("/v1/messages", devKey, `{"model":"anthropic/claude-haiku-5-5","max_tokens":10,"messages":[]}`)
	if e.up.body["cache_control"] != nil {
		t.Errorf("STRATUM_PROMPT_CACHE=false still asks: %v", e.up.body)
	}
	e.post("/v1/chat/completions", devKey, `{"model":"openai/gpt-4o-mini","messages":[]}`)
	if e.up.body["prompt_cache_key"] != nil {
		t.Errorf("STRATUM_PROMPT_CACHE=false still sets a key: %v", e.up.body)
	}
}

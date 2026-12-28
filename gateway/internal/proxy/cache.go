package proxy

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"strings"

	"github.com/getstratum/stratum/gateway/internal/provider"
)

// Prompt caching, asked for by the gateway when the application does not
// (always on, decided 2026-12-21; STRATUM_PROMPT_CACHE=false turns it off).
// The provider then bills a repeated prefix at a tenth of the input price:
// agents and chats resend their instructions, tools and history on every
// turn. Requests and its CSV already show the cached part (oss-0125).
//
//   - Anthropic Messages: the top-level cache_control (automatic caching):
//     Anthropic puts the breakpoint on the last block it can cache and
//     moves it as the conversation grows. Only when the request has no
//     cache_control anywhere: an application that places its own
//     breakpoints keeps them, and adding one could hit the limit of four
//     or a different TTL (400). Below the model's minimum it is a no-op,
//     without error or charge. Writing costs 1.25 × the input once; a
//     prefix not read again within five minutes is that much dearer.
//   - OpenAI and Azure OpenAI (Chat Completions, Responses): a
//     prompt_cache_key, which routes requests with the same key to the
//     machine that has their prefix, and keeps one key's cache apart from
//     another's. Per key and task, so one agent's turns share a cache and
//     different agents of the organization do not. Other OpenAI-compatible
//     providers may refuse an unknown field, so only these two.
//   - Not through Anthropic's OpenAI SDK compatibility endpoint (an OpenAI
//     format request to Anthropic): it is not documented there.
//   - Not to Claude in Amazon Bedrock (ADR-0035): Bedrock documents prompt
//     caching with breakpoints, not the top-level cache_control, which it
//     could refuse; an application's own breakpoints pass as they are.

// promptCacheLabel marks in Requests the requests the gateway asked to cache.
const promptCacheLabel = "prompt_cache_auto"

// askPromptCache adds what rt's provider needs to cache the prompt to body,
// unless the request already says. It reports what it added ("" for
// nothing) for the X-Stratum-Prompt-Cache header.
func askPromptCache(body map[string]any, raw []byte, rt *route, rec *record) string {
	path := strings.Trim(rt.path, "/")
	switch {
	case rt.kind == provider.KindAnthropic && path == "v1/messages" && rt.slug != "bedrock":
		// Any cache_control in the request, even inside a text: the
		// application handles caching itself, or might; leave it alone.
		if bytes.Contains(raw, []byte(`"cache_control"`)) {
			return ""
		}
		body["cache_control"] = map[string]any{"type": "ephemeral"}
		return "anthropic"
	case (rt.slug == "openai" || rt.kind == provider.KindAzure) && (completionsPath(path) || strings.HasSuffix(path, "responses")):
		if _, ok := body["prompt_cache_key"]; ok {
			return ""
		}
		body["prompt_cache_key"] = promptCacheKey(rec)
		return "key"
	}
	return ""
}

// promptCacheKey is stable for a key and its task (X-Stratum-Task), and
// says nothing about them: a hash, so the provider never sees Stratum's
// identifiers. A person acting through a delegating key gets their own.
// In groups of eight, like a UUID: the policy's credential rules (DLP)
// scan the body after this, and a single run of 20+ letters and digits
// would look like a secret to them, be refused or hidden.
func promptCacheKey(rec *record) string {
	sum := sha256.Sum256([]byte("stratum-cache\x00" + rec.keyID + "\x00" + rec.userID + "\x00" + rec.task))
	h := hex.EncodeToString(sum[:12])
	return "stratum-" + h[:8] + "-" + h[8:16] + "-" + h[16:]
}

// notePromptCache says in the response and in Requests that the gateway
// asked for the cache.
func notePromptCache(w http.ResponseWriter, rec *record, what string) {
	if what == "" {
		return
	}
	w.Header().Set("X-Stratum-Prompt-Cache", what)
	rec.labels = mergeLabels(rec.labels, []string{promptCacheLabel})
}

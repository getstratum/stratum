package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Claude on Google Cloud, enough for the gateway's end-to-end test
// (ADR-0032): Vertex AI's ".../publishers/anthropic/models/{model}:rawPredict"
// and ":streamRawPredict", the Anthropic-managed ".../invoke/v1/messages",
// both with the token of the metadata server below, and that server.

const mockGoogleToken = "ya29.mock"

// metadataToken is the metadata server's token endpoint (GCE_METADATA_HOST
// pointed here).
func metadataToken(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Metadata-Flavor") != "Google" {
		http.Error(w, "missing Metadata-Flavor", http.StatusForbidden)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	fmt.Fprintf(w, `{"access_token":%q,"expires_in":3599,"token_type":"Bearer"}`, mockGoogleToken)
}

func googleError(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": status, "message": msg}})
}

func (c config) claudeOnGoogle(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authorization") != "Bearer "+mockGoogleToken {
		googleError(w, http.StatusUnauthorized, "missing or wrong access token")
		return
	}
	var body map[string]any
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 10<<20)).Decode(&body); err != nil {
		googleError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	model, stream := "", body["stream"] == true
	switch p := r.URL.Path; {
	case strings.Contains(p, "/publishers/anthropic/models/"):
		action := p[strings.LastIndex(p, "/")+1:]
		name, verb, _ := strings.Cut(action, ":")
		if _, has := body["model"]; has || body["anthropic_version"] == nil {
			googleError(w, http.StatusBadRequest, "Vertex AI takes the model in the URL and anthropic_version in the body")
			return
		}
		if (verb == "streamRawPredict") != stream {
			googleError(w, http.StatusBadRequest, "a stream goes to :streamRawPredict")
			return
		}
		model = name
	case strings.HasSuffix(p, "/invoke/v1/messages"):
		model, _ = body["model"].(string)
	default:
		http.NotFound(w, r)
		return
	}
	c.answerClaude(w, r, model, stream, "Hola desde Claude en Google Cloud.")
}

// claudeOnBedrock is Claude in Amazon Bedrock's bedrock-mantle endpoint
// (ADR-0035): Anthropic's Messages API under /anthropic, signed with SigV4
// for bedrock-mantle (the mock checks the shape and the body's hash, not
// the signature) or with a Bedrock API key in x-api-key.
func (c config) claudeOnBedrock(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 10<<20))
	if err != nil {
		googleError(w, http.StatusBadRequest, "body too large")
		return
	}
	auth := r.Header.Get("Authorization")
	sum := sha256.Sum256(raw)
	signed := strings.HasPrefix(auth, "AWS4-HMAC-SHA256 Credential=") && strings.Contains(auth, "/bedrock-mantle/aws4_request") &&
		r.Header.Get("X-Amz-Date") != "" && r.Header.Get("X-Amz-Content-Sha256") == hex.EncodeToString(sum[:])
	if !signed && r.Header.Get("X-Api-Key") == "" {
		googleError(w, http.StatusForbidden, "missing SigV4 signature or Bedrock API key")
		return
	}
	var body map[string]any
	if err := json.Unmarshal(raw, &body); err != nil {
		googleError(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	model, _ := body["model"].(string)
	if !strings.HasPrefix(model, "anthropic.") {
		googleError(w, http.StatusBadRequest, "Bedrock model IDs start with anthropic.")
		return
	}
	c.answerClaude(w, r, model, body["stream"] == true, "Hola desde Claude en Amazon Bedrock.")
}

// answerClaude answers in Anthropic's Messages format, at once or streamed.
func (c config) answerClaude(w http.ResponseWriter, r *http.Request, model string, stream bool, text string) {
	if !sleep(r.Context(), c.latency) {
		return
	}
	id := "msg_mock_" + fmt.Sprint(time.Now().UnixNano())
	if !stream {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"id": id, "type": "message", "role": "assistant", "model": model, "stop_reason": "end_turn",
			"content": []any{map[string]any{"type": "text", "text": text}},
			"usage":   map[string]int{"input_tokens": 12, "output_tokens": 8},
		})
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	flush := func(event string, data any) {
		b, _ := json.Marshal(data)
		fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, b)
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
	}
	flush("message_start", map[string]any{"type": "message_start", "message": map[string]any{"id": id, "type": "message", "role": "assistant",
		"model": model, "content": []any{}, "usage": map[string]int{"input_tokens": 12, "output_tokens": 1}}})
	flush("content_block_start", map[string]any{"type": "content_block_start", "index": 0, "content_block": map[string]any{"type": "text", "text": ""}})
	flush("content_block_delta", map[string]any{"type": "content_block_delta", "index": 0, "delta": map[string]any{"type": "text_delta", "text": "Hola"}})
	flush("content_block_stop", map[string]any{"type": "content_block_stop", "index": 0})
	flush("message_delta", map[string]any{"type": "message_delta", "delta": map[string]any{"stop_reason": "end_turn"}, "usage": map[string]int{"output_tokens": 8}})
	flush("message_stop", map[string]any{"type": "message_stop"})
}

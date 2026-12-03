package guardrail

import (
	"encoding/json"
	"strings"
)

// FromRequest is the conversation in a request body, in the formats the
// gateway takes: OpenAI chat completions and completions, OpenAI
// Responses, Anthropic Messages, Gemini generateContent. Images, audio and
// files are left out: guardrails here take text.
func FromRequest(body map[string]any) []Message {
	var out []Message
	add := func(role, text string) {
		if strings.TrimSpace(text) != "" {
			out = append(out, Message{Role: role, Text: text})
		}
	}
	// Anthropic's system, the Responses API's instructions.
	for _, k := range []string{"system", "instructions"} {
		add("system", textOf(body[k]))
	}
	if msgs, ok := body["messages"].([]any); ok {
		for _, m := range msgs {
			mm, _ := m.(map[string]any)
			if mm == nil {
				continue
			}
			role := roleOf(mm["role"])
			// Anthropic: what tools returned comes in the user's turn.
			if parts, ok := mm["content"].([]any); ok && role == "user" {
				var user []any
				for _, p := range parts {
					if pm, _ := p.(map[string]any); pm != nil && pm["type"] == "tool_result" {
						add("tool", textOf(pm["content"]))
						continue
					}
					user = append(user, p)
				}
				add("user", textOf(user))
				continue
			}
			add(role, textOf(mm["content"]))
		}
	}
	// Completions: prompt; Responses: input (a string, or items).
	add("user", textOf(body["prompt"]))
	switch in := body["input"].(type) {
	case string:
		add("user", in)
	case []any:
		for _, it := range in {
			im, _ := it.(map[string]any)
			if im == nil {
				add("user", textOf(it))
				continue
			}
			switch im["type"] {
			case "function_call_output", "custom_tool_call_output", "mcp_call":
				add("tool", textOf(im["output"]))
			default:
				if _, has := im["role"]; has {
					add(roleOf(im["role"]), textOf(im["content"]))
				}
			}
		}
	}
	// Gemini: contents[].parts[].text, roles user and model.
	if contents, ok := body["contents"].([]any); ok {
		for _, c := range contents {
			cm, _ := c.(map[string]any)
			if cm == nil {
				continue
			}
			role := roleOf(cm["role"])
			parts, _ := cm["parts"].([]any)
			for _, p := range parts {
				pm, _ := p.(map[string]any)
				if pm == nil {
					continue
				}
				if fr, ok := pm["functionResponse"]; ok {
					add("tool", textOf(fr))
					continue
				}
				add(role, textOf(pm["text"]))
			}
		}
	}
	if si, ok := body["systemInstruction"].(map[string]any); ok {
		add("system", textOf(si["parts"]))
	}
	return out
}

func roleOf(v any) string {
	switch r, _ := v.(string); r {
	case "assistant", "model":
		return "assistant"
	case "system", "developer":
		return "system"
	case "tool", "function":
		return "tool"
	default:
		return "user"
	}
}

// textOf is the text in a value: a string; parts with "text" (or a tool
// result's "content"); a list of them. Not images, audio or files; not
// numbers or keys of anything else.
func textOf(v any) string {
	switch t := v.(type) {
	case string:
		return t
	case []any:
		var parts []string
		for _, p := range t {
			if s := textOf(p); strings.TrimSpace(s) != "" {
				parts = append(parts, s)
			}
		}
		return strings.Join(parts, "\n")
	case map[string]any:
		if s, ok := t["text"].(string); ok {
			return s
		}
		for _, k := range []string{"content", "output", "response", "parts"} {
			if c, ok := t[k]; ok {
				if s := textOf(c); s != "" {
					return s
				}
			}
		}
		// A function's result as an object: its JSON, which is text a
		// model reads.
		if t["type"] == nil && len(t) > 0 {
			if b, err := json.Marshal(t); err == nil {
				return string(b)
			}
		}
	}
	return ""
}

// FromResponse is the text of a model's answer that was not streamed:
// OpenAI chat completions and completions, Responses, Anthropic Messages,
// Gemini. "" when there is none.
func FromResponse(raw []byte) string {
	var r struct {
		Choices []struct {
			Message struct {
				Content any `json:"content"`
			} `json:"message"`
			Text string `json:"text"`
		} `json:"choices"`
		Content    []map[string]any `json:"content"`
		OutputText string           `json:"output_text"`
		Output     []struct {
			Content []map[string]any `json:"content"`
		} `json:"output"`
		Candidates []struct {
			Content struct {
				Parts []map[string]any `json:"parts"`
			} `json:"content"`
		} `json:"candidates"`
	}
	if json.Unmarshal(raw, &r) != nil {
		return ""
	}
	var parts []string
	add := func(s string) {
		if strings.TrimSpace(s) != "" {
			parts = append(parts, s)
		}
	}
	for _, c := range r.Choices {
		add(textOf(c.Message.Content))
		add(c.Text)
	}
	for _, c := range r.Content {
		if c["type"] == "text" {
			add(textOf(c))
		}
	}
	if r.OutputText != "" {
		add(r.OutputText)
	} else {
		for _, o := range r.Output {
			for _, c := range o.Content {
				if c["type"] == "output_text" {
					add(textOf(c))
				}
			}
		}
	}
	for _, c := range r.Candidates {
		for _, p := range c.Content.Parts {
			add(textOf(p["text"]))
		}
	}
	return strings.Join(parts, "\n")
}

// FromStreamEvent is the text a model adds in one server-sent event (its
// "data:" joined): OpenAI chat completions' and completions' deltas, the
// Responses API's output_text deltas, Anthropic's text deltas, Gemini's
// parts. "" for any other event: a role, a tool call, usage, the end.
func FromStreamEvent(data []byte) string {
	var e struct {
		Type    string          `json:"type"`
		Delta   json.RawMessage `json:"delta"`
		Choices []struct {
			Delta struct {
				Content any `json:"content"`
			} `json:"delta"`
			Text string `json:"text"`
		} `json:"choices"`
		Candidates []struct {
			Content struct {
				Parts []map[string]any `json:"parts"`
			} `json:"content"`
		} `json:"candidates"`
	}
	if json.Unmarshal(data, &e) != nil {
		return ""
	}
	switch e.Type {
	case "content_block_delta": // Anthropic
		var d struct {
			Type, Text string
		}
		if json.Unmarshal(e.Delta, &d) == nil && d.Type == "text_delta" {
			return d.Text
		}
		return ""
	case "response.output_text.delta": // OpenAI Responses
		var s string
		json.Unmarshal(e.Delta, &s)
		return s
	}
	var b strings.Builder
	for _, c := range e.Choices {
		b.WriteString(textOf(c.Delta.Content))
		b.WriteString(c.Text)
	}
	for _, c := range e.Candidates {
		for _, p := range c.Content.Parts {
			if s, ok := p["text"].(string); ok {
				b.WriteString(s)
			}
		}
	}
	return b.String()
}

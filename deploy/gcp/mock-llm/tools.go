package main

// Tool calls, for tests of applications that give a model tools (the
// Enterprise portal's chat): a user message that says [usa server/tool]
// makes the model call that tool, opening its server first when the
// request offers stratum__open_app and not the tool (servers always
// available), and then answer with what the tool returned. Without that
// mark, or without tools, the answer is the usual fixed text.

import (
	"encoding/json"
	"regexp"
	"strings"
)

var (
	usaRE   = regexp.MustCompile(`\[usa ([a-z0-9][a-z0-9-]*)/([A-Za-z0-9_.-]+)\]`)
	notFnRE = regexp.MustCompile(`[^A-Za-z0-9_-]`)
)

const openApp = "stratum__open_app"

type wireMessage struct {
	Role      string          `json:"role"`
	Content   json.RawMessage `json:"content"`
	ToolCalls []struct {
		Function struct {
			Name string `json:"name"`
		} `json:"function"`
	} `json:"tool_calls"`
}

// text is a message's content as text: a string, or the text parts of an array.
func (m wireMessage) text() string {
	var s string
	if json.Unmarshal(m.Content, &s) == nil {
		return s
	}
	var parts []struct {
		Type, Text string
	}
	_ = json.Unmarshal(m.Content, &parts)
	var b strings.Builder
	for _, p := range parts {
		if p.Type == "text" {
			b.WriteString(p.Text)
		}
	}
	return b.String()
}

// fnName is how applications name a server's tool for a model: server__tool.
func fnName(server, tool string) string {
	return notFnRE.ReplaceAllString(server+"__"+tool, "_")
}

// toolCall is a call the model makes.
type toolCall struct {
	Name      string
	Arguments string
}

// decide says what the model does with tools: a call, or an answer ("" and
// false: the usual fixed text).
func decide(messages []json.RawMessage, tools []string) (*toolCall, string, bool) {
	if len(tools) == 0 {
		return nil, "", false
	}
	msgs := make([]wireMessage, 0, len(messages))
	for _, raw := range messages {
		var m wireMessage
		_ = json.Unmarshal(raw, &m)
		msgs = append(msgs, m)
	}
	last := -1
	for i, m := range msgs {
		if m.Role == "user" {
			last = i
		}
	}
	if last < 0 {
		return nil, "", false
	}
	mark := usaRE.FindStringSubmatch(msgs[last].text())
	if mark == nil {
		return nil, "", false
	}
	server, target := mark[1], fnName(mark[1], mark[2])
	called := map[string]bool{}
	result := ""
	for _, m := range msgs[last+1:] {
		for _, tc := range m.ToolCalls {
			called[tc.Function.Name] = true
		}
		if m.Role == "tool" {
			result = m.text()
		}
	}
	offered := map[string]bool{}
	for _, t := range tools {
		offered[t] = true
	}
	switch {
	case called[target]:
		if len(result) > 300 {
			result = result[:300]
		}
		return nil, "Resultado: " + strings.TrimSpace(result), true
	case offered[target]:
		return &toolCall{Name: target, Arguments: "{}"}, "", true
	case offered[openApp] && !called[openApp]:
		b, _ := json.Marshal(map[string]string{"app": server})
		return &toolCall{Name: openApp, Arguments: string(b)}, "", true
	default:
		return nil, "No tengo la herramienta " + mark[1] + "/" + mark[2] + ".", true
	}
}

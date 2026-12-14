// Package mcpcatalog tells the control plane which tools each MCP server
// offers (ADR-0016, "What each server offers"): the console and the
// Enterprise portal show them to whoever administers the servers, whatever
// their own team's policy lets them use. The console never calls the
// servers (they are in the gateways' network, and an address an
// administrator types is not one the console should reach); gateways do,
// with the server's credential, as for an agent's request.
//
// Only tools/list: no tool is called. A gateway lists every server of its
// snapshot when that list changes and every Every, and sends the result to
// POST {URL}/api/internal/mcp-catalog with its sync token. Each replica
// does it: the console keeps the last report of each server.
//
// MCP 2026-07-28 first, without a session (ADR-0023); a server that does
// not speak it (an HTTP 400 that is not one of its errors) is listed the
// way it was before, with initialize at 2025-06-18, and the gateway
// remembers to start that way with it.
package mcpcatalog

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/getstratum/stratum/gateway/internal/snapshot"
)

const (
	// MaxTools a server reports; the rest are left out.
	MaxTools = 200
	// maxDescription characters of a tool's description.
	maxDescription = 300
	maxPages       = 5
	maxBody        = 4 << 20
	// protocol is what the gateway speaks with a server that has sessions;
	// stateless, with one that does not.
	protocol  = "2025-06-18"
	stateless = "2026-07-28"
	check     = 30 * time.Second
)

// Tool is one tool as the console stores it.
type Tool struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	ReadOnly    bool   `json:"read_only,omitempty"` // what the server says (readOnlyHint): a hint, not a guarantee
}

// Server is what a gateway saw of one server: its tools, or why not.
type Server struct {
	Name  string `json:"name"`
	Tools []Tool `json:"tools"`
	Error string `json:"error,omitempty"`
}

// Report is the body of POST /api/internal/mcp-catalog.
type Report struct {
	InstanceID string   `json:"instance_id,omitempty"`
	Servers    []Server `json:"servers"`
}

// Reporter lists and reports. Client reaches the MCP servers; CPClient the
// control plane.
type Reporter struct {
	URL, Token, InstanceID, UserAgent string

	Holder   *snapshot.Holder
	Servers  func(*snapshot.Snapshot) []snapshot.MCPServer // default: the snapshot's (tests)
	Client   *http.Client
	CPClient *http.Client
	Every    time.Duration
	Timeout  time.Duration // per server
	Log      *slog.Logger

	now    func() time.Time
	last   string          // the servers last listed (their fingerprint)
	at     time.Time       // when
	legacy map[string]bool // addresses that answered only with sessions
}

// Run lists and reports until ctx ends.
func (r *Reporter) Run(ctx context.Context) {
	t := time.NewTicker(check)
	defer t.Stop()
	for {
		if err := r.Once(ctx); err != nil && ctx.Err() == nil {
			r.Log.Warn("MCP catalog not reported; trying again later", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (r *Reporter) clock() time.Time {
	if r.now != nil {
		return r.now()
	}
	return time.Now()
}

// Once lists and reports when the servers changed or Every passed.
func (r *Reporter) Once(ctx context.Context) error {
	snap := r.Holder.Load()
	if snap == nil {
		return nil
	}
	servers := snap.MCPServers()
	if r.Servers != nil {
		servers = r.Servers(snap)
	}
	fp := fingerprint(servers)
	if fp == r.last && r.clock().Sub(r.at) < r.Every {
		return nil
	}
	rep := Report{InstanceID: r.InstanceID, Servers: make([]Server, 0, len(servers))}
	for _, s := range servers {
		rep.Servers = append(rep.Servers, r.list(ctx, s))
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err := r.send(ctx, rep); err != nil {
		return err
	}
	r.last, r.at = fp, r.clock()
	return nil
}

// fingerprint: what makes a new list worth it (a server added, moved, or a
// new credential).
func fingerprint(servers []snapshot.MCPServer) string {
	h := sha256.New()
	for _, s := range servers {
		fmt.Fprintf(h, "%s\x00%s\x00", s.Name, s.URL)
		keys := make([]string, 0, len(s.Headers))
		for k := range s.Headers {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			fmt.Fprintf(h, "%s=%s\x00", k, s.Headers[k])
		}
		if s.Google != nil {
			fmt.Fprintf(h, "google=%s\x00", s.Google.Fingerprint())
		}
		if s.GitHubApp != nil {
			fmt.Fprintf(h, "app=%s\x00", s.GitHubApp.Fingerprint())
		}
		if s.PersonAccount() {
			fmt.Fprintf(h, "person=%s\x00", strings.Join(s.PersonScopes, " "))
		}
		h.Write([]byte{1})
	}
	return hex.EncodeToString(h.Sum(nil))
}

func (r *Reporter) list(ctx context.Context, s snapshot.MCPServer) Server {
	ctx, cancel := context.WithTimeout(ctx, r.Timeout)
	defer cancel()
	tools, err := r.tools(ctx, s)
	if err != nil {
		return Server{Name: s.Name, Tools: []Tool{}, Error: err.Error()}
	}
	return Server{Name: s.Name, Tools: tools}
}

// errStatus: the server answered with an HTTP error, and the JSON-RPC
// error in its body, if there was one.
type errStatus struct {
	status int
	rpc    *rpcError
}

func (e *errStatus) Error() string {
	if e.rpc != nil && e.rpc.Message != "" {
		return fmt.Sprintf("the server answered %d: %s", e.status, clip(e.rpc.Message))
	}
	return fmt.Sprintf("the server answered %d", e.status)
}

type rpcError struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data"`
}

// The errors only MCP 2026-07-28 defines: a server that answers one of them
// speaks it.
const (
	errHeaderMismatch     = -32020
	errMissingCapability  = -32021
	errUnsupportedVersion = -32022
)

// notStateless: what a server answered to a request of 2026-07-28 says it
// does not speak that version, and initialize may work. A 400 that is not
// one of that version's errors (a server with sessions refuses a request
// without one), or its own "unsupported version" without 2026-07-28 among
// the versions it supports.
func notStateless(err error) bool {
	var e *errStatus
	if !errors.As(err, &e) || e.status != http.StatusBadRequest {
		return false
	}
	if e.rpc == nil {
		return true
	}
	switch e.rpc.Code {
	case errHeaderMismatch, errMissingCapability:
		return false
	case errUnsupportedVersion:
		var d struct {
			Supported []string `json:"supported"`
		}
		json.Unmarshal(e.rpc.Data, &d)
		for _, v := range d.Supported {
			if v == stateless {
				return false
			}
		}
	}
	return true
}

// onlyStateless: what a server answered to initialize says it may speak
// only 2026-07-28 (which has no initialize): worth trying that way.
func onlyStateless(err error) bool {
	var e *errStatus
	return errors.As(err, &e) && e.status >= 400 && e.status < 500 &&
		e.status != http.StatusUnauthorized && e.status != http.StatusForbidden
}

type message struct {
	ID     json.RawMessage `json:"id"`
	Result json.RawMessage `json:"result"`
	Error  *rpcError       `json:"error"`
}

// session is one conversation with a server: its session id, once given;
// none with 2026-07-28 (stateless).
type session struct {
	r         *Reporter
	srv       snapshot.MCPServer
	id        string
	stateless bool
}

var clientInfo = map[string]any{"name": "stratum-gateway", "version": "catalog"}

// tools lists a server's tools: 2026-07-28 first, or with a session first
// if that is how the server answered last time; the other way when what it
// answers says it speaks that one.
func (r *Reporter) tools(ctx context.Context, srv snapshot.MCPServer) ([]Tool, error) {
	if r.legacy == nil {
		r.legacy = map[string]bool{}
	}
	if r.legacy[srv.URL] {
		tools, err := r.toolsWithSession(ctx, srv)
		if err == nil || !onlyStateless(err) {
			return tools, err
		}
		if tools, err2 := r.toolsStateless(ctx, srv); err2 == nil {
			delete(r.legacy, srv.URL)
			return tools, nil
		}
		return nil, err
	}
	tools, err := r.toolsStateless(ctx, srv)
	if err == nil || !notStateless(err) {
		return tools, err
	}
	if tools, err = r.toolsWithSession(ctx, srv); err == nil {
		r.legacy[srv.URL] = true
	}
	return tools, err
}

// toolsStateless: MCP 2026-07-28, no session; each request says its
// version and the gateway's capabilities (none: it only lists).
func (r *Reporter) toolsStateless(ctx context.Context, srv snapshot.MCPServer) ([]Tool, error) {
	ss := &session{r: r, srv: srv, stateless: true}
	return ss.list(ctx, 1)
}

// toolsWithSession: initialize at 2025-06-18, then the list, in a session
// the server may give, closed at the end.
func (r *Reporter) toolsWithSession(ctx context.Context, srv snapshot.MCPServer) ([]Tool, error) {
	ss := &session{r: r, srv: srv}
	defer ss.end()
	if _, err := ss.call(ctx, 1, "initialize", map[string]any{
		"protocolVersion": protocol, "capabilities": map[string]any{}, "clientInfo": clientInfo,
	}); err != nil {
		return nil, fmt.Errorf("initialize: %w", err)
	}
	if err := ss.notify(ctx, "notifications/initialized"); err != nil {
		return nil, fmt.Errorf("initialized: %w", err)
	}
	return ss.list(ctx, 2)
}

// list asks for the tools, page by page; ids from first.
func (ss *session) list(ctx context.Context, first int) ([]Tool, error) {
	out := []Tool{}
	cursor := ""
	for page := 0; page < maxPages && len(out) < MaxTools; page++ {
		params := map[string]any{}
		if cursor != "" {
			params["cursor"] = cursor
		}
		raw, err := ss.call(ctx, first+page, "tools/list", params)
		if err != nil {
			return nil, fmt.Errorf("tools/list: %w", err)
		}
		var res struct {
			Tools []struct {
				Name        string `json:"name"`
				Description string `json:"description"`
				Annotations struct {
					ReadOnlyHint *bool `json:"readOnlyHint"`
				} `json:"annotations"`
			} `json:"tools"`
			NextCursor string `json:"nextCursor"`
		}
		if err := json.Unmarshal(raw, &res); err != nil {
			return nil, errors.New("tools/list: the answer is not a list of tools")
		}
		for _, t := range res.Tools {
			if t.Name == "" || len(t.Name) > 128 || len(out) == MaxTools {
				continue
			}
			out = append(out, Tool{Name: t.Name, Description: clip(t.Description), ReadOnly: t.Annotations.ReadOnlyHint != nil && *t.Annotations.ReadOnlyHint})
		}
		if res.NextCursor == "" {
			break
		}
		cursor = res.NextCursor
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func clip(s string) string {
	s = strings.TrimSpace(s)
	if r := []rune(s); len(r) > maxDescription {
		return string(r[:maxDescription])
	}
	return s
}

// request sends body (a JSON-RPC message of rpcMethod; none for DELETE).
func (ss *session) request(ctx context.Context, method, rpcMethod string, body []byte) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, ss.srv.URL, bytes.NewReader(body))
	if err != nil {
		return nil, errors.New("the server's address is not valid")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if ss.stateless {
		// What the request is, in headers too: the server checks they say
		// what the body says.
		req.Header.Set("Mcp-Protocol-Version", stateless)
		req.Header.Set("Mcp-Method", rpcMethod)
	} else {
		req.Header.Set("Mcp-Protocol-Version", protocol)
	}
	if ss.id != "" {
		req.Header.Set("Mcp-Session-Id", ss.id)
	}
	// A Google service account acts for people: the catalog has none, and
	// Google lists tools without a token (ADR-0026).
	creds, err := ss.srv.Credentials(ctx, "")
	if err != nil {
		return nil, err
	}
	for k, v := range creds {
		req.Header.Set(k, v)
	}
	if ss.r.UserAgent != "" {
		req.Header.Set("User-Agent", ss.r.UserAgent)
	}
	res, err := ss.r.Client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, errors.New("the server did not answer in time")
		}
		return nil, errors.New("the server could not be reached")
	}
	return res, nil
}

func (ss *session) call(ctx context.Context, id int, method string, params map[string]any) (json.RawMessage, error) {
	if ss.stateless {
		// 2026-07-28: the version and the client's capabilities in every
		// request, since there is no initialize.
		params["_meta"] = map[string]any{
			"io.modelcontextprotocol/protocolVersion":    stateless,
			"io.modelcontextprotocol/clientCapabilities": map[string]any{},
			"io.modelcontextprotocol/clientInfo":         clientInfo,
		}
	}
	body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
	res, err := ss.request(ctx, http.MethodPost, method, body)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode >= 400 {
		e := &errStatus{status: res.StatusCode}
		raw, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
		var m message
		if json.Unmarshal(raw, &m) == nil && m.Error != nil {
			e.rpc = m.Error
		}
		return nil, e
	}
	if v := res.Header.Get("Mcp-Session-Id"); v != "" {
		ss.id = v
	}
	want := fmt.Sprint(id)
	pick := func(data []byte) (*message, bool) {
		var m message
		if json.Unmarshal(data, &m) != nil || strings.Trim(string(m.ID), `"`) != want {
			return nil, false
		}
		return &m, true
	}
	var m *message
	if strings.HasPrefix(res.Header.Get("Content-Type"), "text/event-stream") {
		sc := bufio.NewScanner(io.LimitReader(res.Body, maxBody))
		sc.Buffer(make([]byte, 64<<10), maxBody)
		var data []byte
		for sc.Scan() && m == nil {
			line := sc.Bytes()
			switch {
			case bytes.HasPrefix(line, []byte("data:")):
				data = append(data, bytes.TrimSpace(line[5:])...)
			case len(line) == 0 && len(data) > 0:
				m, _ = pick(data)
				data = nil
			}
		}
		if m == nil && len(data) > 0 {
			m, _ = pick(data)
		}
	} else {
		raw, err := io.ReadAll(io.LimitReader(res.Body, maxBody))
		if err != nil {
			return nil, errors.New("the answer could not be read")
		}
		m, _ = pick(raw)
	}
	switch {
	case m == nil:
		return nil, errors.New("no answer to the request")
	case m.Error != nil:
		return nil, fmt.Errorf("the server answered an error: %s", clip(m.Error.Message))
	}
	return m.Result, nil
}

func (ss *session) notify(ctx context.Context, method string) error {
	body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "method": method})
	res, err := ss.request(ctx, http.MethodPost, method, body)
	if err != nil {
		return err
	}
	io.Copy(io.Discard, io.LimitReader(res.Body, 64<<10))
	res.Body.Close()
	if res.StatusCode >= 400 {
		return &errStatus{status: res.StatusCode}
	}
	return nil
}

// end closes the session, if the server gave one; best effort.
func (ss *session) end() {
	if ss.id == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if res, err := ss.request(ctx, http.MethodDelete, "", nil); err == nil {
		res.Body.Close()
	}
}

func (r *Reporter) send(ctx context.Context, rep Report) error {
	body, err := json.Marshal(rep)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, r.URL+"/api/internal/mcp-catalog", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+r.Token)
	req.Header.Set("Content-Type", "application/json")
	if r.UserAgent != "" {
		req.Header.Set("User-Agent", r.UserAgent)
	}
	res, err := r.CPClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	snippet, _ := io.ReadAll(io.LimitReader(res.Body, 4<<10))
	if res.StatusCode == http.StatusNotFound {
		// An older control plane: nothing to tell it; try again at Every.
		r.Log.Debug("control plane has no MCP catalog (before 0.9)")
		return nil
	}
	if res.StatusCode >= 300 {
		return fmt.Errorf("control plane answered %d: %s", res.StatusCode, bytes.TrimSpace(snippet))
	}
	return nil
}

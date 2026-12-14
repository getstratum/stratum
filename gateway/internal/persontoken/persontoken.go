// Package persontoken gets the credential of an MCP server whose credential
// is each person's own account (ADR-0027): the access token of what the
// person granted when they signed in with the organization's SSO.
//
// The console keeps the grant and is the only one that refreshes it, so a
// provider that rotates refresh tokens never sees two refreshes at once;
// refresh tokens never reach the gateway. The gateway asks the console
// (POST {URL}/api/internal/person-token, with its sync token) and keeps the
// token per person and server until Expiring before it expires. While the
// console is down, tokens already kept keep working (ADR-0008); new ones
// cannot be had.
package persontoken

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	// Expiring: a token with less than this left is not handed out; the
	// console refreshes the ones it would hand with less.
	Expiring = 2 * time.Minute
	// After a failure, the console is asked again for that person and
	// server only after this.
	retryAfter = 10 * time.Second
	// maxKept bounds the tokens kept: past it, expired ones are dropped.
	maxKept = 10_000
)

// ErrConsentRequired: the person has no grant that serves the server, or
// the provider refused theirs. They sign in again to grant it.
var ErrConsentRequired = errors.New("the person has not granted access to their account")

// ErrNotAllowed: the console does not let applications act for the person.
var ErrNotAllowed = errors.New("the person may not use applications")

// now is time.Now; tests set it.
var now = time.Now

// Client asks the console for people's tokens and keeps them.
type Client struct {
	URL       string // the console
	SyncToken string // the gateway's sync token
	UserAgent string
	HTTP      *http.Client

	mu sync.Mutex
	m  map[string]*entry
}

type entry struct {
	mu       sync.Mutex // one request to the console at a time, per person and server
	token    string
	expires  time.Time
	failed   error
	failedAt time.Time
}

func (c *Client) entryOf(id string) *entry {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.m == nil {
		c.m = map[string]*entry{}
	}
	e := c.m[id]
	if e == nil {
		if len(c.m) >= maxKept {
			t := now()
			for k, old := range c.m {
				if old.mu.TryLock() {
					if old.expires.Before(t) {
						delete(c.m, k)
					}
					old.mu.Unlock()
				}
			}
		}
		e = &entry{}
		c.m[id] = e
	}
	return e
}

// Token is person's access token for the MCP server named server, with at
// least Expiring left: the kept one, or a new one from the console.
// Errors wrap ErrConsentRequired or ErrNotAllowed when the console says so.
func (c *Client) Token(ctx context.Context, person, server string) (string, error) {
	if person == "" {
		return "", errors.New("the server acts for a person: there is none")
	}
	e := c.entryOf(person + "\x00" + server)
	e.mu.Lock()
	defer e.mu.Unlock()
	t := now()
	if e.token != "" && e.expires.Sub(t) > Expiring {
		return e.token, nil
	}
	if e.failed != nil && t.Sub(e.failedAt) < retryAfter {
		return "", e.failed
	}
	tok, exp, err := c.fetch(ctx, person, server)
	if err != nil {
		e.token, e.failed, e.failedAt = "", err, t
		return "", err
	}
	e.token, e.expires, e.failed = tok, exp, nil
	return tok, nil
}

// Forget drops what is kept for a person and server: the server refused
// the token (401), so the next call asks the console again.
func (c *Client) Forget(person, server string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.m, person+"\x00"+server)
}

func (c *Client) fetch(ctx context.Context, person, server string) (string, time.Time, error) {
	if c.URL == "" {
		return "", time.Time{}, errors.New("a person's own account needs a control plane")
	}
	body, _ := json.Marshal(map[string]string{"person": person, "server": server})
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(c.URL, "/")+"/api/internal/person-token", bytes.NewReader(body))
	if err != nil {
		return "", time.Time{}, err
	}
	req.Header.Set("Authorization", "Bearer "+c.SyncToken)
	req.Header.Set("Content-Type", "application/json")
	if c.UserAgent != "" {
		req.Header.Set("User-Agent", c.UserAgent)
	}
	hc := c.HTTP
	if hc == nil {
		hc = http.DefaultClient
	}
	res, err := hc.Do(req)
	if err != nil {
		return "", time.Time{}, fmt.Errorf("the control plane could not be asked: %w", err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	var out struct {
		AccessToken string `json:"access_token"`
		ExpiresAt   string `json:"expires_at"`
		Error       struct {
			Type    string `json:"type"`
			Message string `json:"message"`
		} `json:"error"`
	}
	_ = json.Unmarshal(raw, &out)
	switch {
	case res.StatusCode == http.StatusOK && out.AccessToken != "":
		exp, err := time.Parse(time.RFC3339Nano, out.ExpiresAt)
		if err != nil {
			return "", time.Time{}, errors.New("the control plane gave a token without a valid expiry")
		}
		return out.AccessToken, exp, nil
	case res.StatusCode == http.StatusForbidden && out.Error.Type == "consent_required":
		return "", time.Time{}, fmt.Errorf("%w: %s", ErrConsentRequired, out.Error.Message)
	case res.StatusCode == http.StatusForbidden && out.Error.Type == "not_allowed":
		return "", time.Time{}, fmt.Errorf("%w: %s", ErrNotAllowed, out.Error.Message)
	case res.StatusCode == http.StatusNotFound && out.Error.Type == "":
		// An older control plane, before 1.4.
		return "", time.Time{}, errors.New("the control plane gives no people's tokens (before 1.4)")
	}
	msg := out.Error.Message
	if msg == "" {
		msg = strings.TrimSpace(string(raw))
	}
	if len(msg) > 300 {
		msg = msg[:300]
	}
	return "", time.Time{}, fmt.Errorf("the control plane answered %d: %s", res.StatusCode, msg)
}

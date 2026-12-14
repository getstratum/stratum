package persontoken

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// A console that hands out tokens: ana's, expiring when told; bruno has
// not granted; carla may not use applications.
type console struct {
	asked   atomic.Int32
	expires atomic.Value // time.Time
	n       atomic.Int32
}

func (c *console) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	c.asked.Add(1)
	if r.URL.Path != "/api/internal/person-token" || r.Header.Get("Authorization") != "Bearer dp_sync_x" {
		http.Error(w, `{"error":{"type":"authentication_error"}}`, http.StatusUnauthorized)
		return
	}
	var b struct{ Person, Server string }
	_ = json.NewDecoder(r.Body).Decode(&b)
	time.Sleep(20 * time.Millisecond)
	switch b.Person {
	case "ana":
		n := c.n.Add(1)
		exp := c.expires.Load().(time.Time)
		json.NewEncoder(w).Encode(map[string]string{"access_token": "tok-" + b.Server + "-" + string(rune('0'+n)), "expires_at": exp.Format(time.RFC3339Nano)})
	case "carla":
		w.WriteHeader(http.StatusForbidden)
		w.Write([]byte(`{"error":{"type":"not_allowed","message":"no"}}`))
	default:
		w.WriteHeader(http.StatusForbidden)
		w.Write([]byte(`{"error":{"type":"consent_required","message":"never granted"}}`))
	}
}

func TestTokensAreKeptAskedOnceAndRefusalsSaySo(t *testing.T) {
	cp := &console{}
	cp.expires.Store(time.Now().Add(time.Hour))
	srv := httptest.NewServer(cp)
	defer srv.Close()
	c := &Client{URL: srv.URL, SyncToken: "dp_sync_x", HTTP: srv.Client()}
	ctx := context.Background()

	// Several calls at once: one question to the console.
	var wg sync.WaitGroup
	got := make([]string, 5)
	for i := range got {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			got[i], _ = c.Token(ctx, "ana", "gmail")
		}(i)
	}
	wg.Wait()
	for _, g := range got {
		if g != "tok-gmail-1" {
			t.Fatalf("tokens: %v", got)
		}
	}
	if cp.asked.Load() != 1 {
		t.Fatalf("asked %d times", cp.asked.Load())
	}
	// Per server.
	if tok, _ := c.Token(ctx, "ana", "drive"); tok != "tok-drive-2" {
		t.Fatalf("drive: %q", tok)
	}

	// About to expire: asked again.
	cp.expires.Store(time.Now().Add(time.Minute))
	c.Forget("ana", "gmail")
	if tok, _ := c.Token(ctx, "ana", "gmail"); tok != "tok-gmail-3" {
		t.Fatalf("after Forget: %q", tok)
	}
	cp.expires.Store(time.Now().Add(time.Hour))
	if tok, _ := c.Token(ctx, "ana", "gmail"); tok != "tok-gmail-4" {
		t.Fatalf("a token with less than Expiring left is not handed out: %q", tok)
	}

	// Refusals: told apart, and not asked again for a while.
	before := cp.asked.Load()
	for i := 0; i < 3; i++ {
		if _, err := c.Token(ctx, "bruno", "gmail"); !errors.Is(err, ErrConsentRequired) {
			t.Fatalf("bruno: %v", err)
		}
	}
	if cp.asked.Load() != before+1 {
		t.Fatalf("a refusal was asked again at once: %d", cp.asked.Load()-before)
	}
	if _, err := c.Token(ctx, "carla", "gmail"); !errors.Is(err, ErrNotAllowed) {
		t.Fatalf("carla: %v", err)
	}
	// After retryAfter, asked again: a person who signed in again gets theirs.
	old := now
	now = func() time.Time { return old().Add(retryAfter + time.Second) }
	defer func() { now = old }()
	if _, err := c.Token(ctx, "bruno", "gmail"); !errors.Is(err, ErrConsentRequired) || cp.asked.Load() != before+3 {
		t.Fatalf("bruno again: %v, asked %d", err, cp.asked.Load()-before)
	}

	// Nobody, a wrong token, an older console.
	if _, err := c.Token(ctx, "", "gmail"); err == nil {
		t.Fatal("no person")
	}
	bad := &Client{URL: srv.URL, SyncToken: "nope", HTTP: srv.Client()}
	if _, err := bad.Token(ctx, "ana", "gmail"); err == nil || errors.Is(err, ErrConsentRequired) {
		t.Fatalf("wrong token: %v", err)
	}
	old14 := httptest.NewServer(http.NotFoundHandler())
	defer old14.Close()
	if _, err := (&Client{URL: old14.URL, SyncToken: "x"}).Token(ctx, "ana", "gmail"); err == nil || errors.Is(err, ErrConsentRequired) {
		t.Fatalf("older console: %v", err)
	}
}

package gsa

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

var scopes = []string{"https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose"}

func keyJSON(t *testing.T, tokenURI string) (*rsa.PrivateKey, string) {
	t.Helper()
	k, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	der, _ := x509.MarshalPKCS8PrivateKey(k)
	b, _ := json.Marshal(map[string]string{
		"type": "service_account", "project_id": "p", "private_key_id": "kid1",
		"private_key":  string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})),
		"client_email": "stratum@p.iam.gserviceaccount.com", "client_id": "123", "token_uri": tokenURI,
	})
	return k, string(b)
}

// google answers like Google's token endpoint: it checks the assertion with
// the account's public key, and refuses mallory (not in the Workspace).
func google(t *testing.T, pub *rsa.PublicKey, ttl *int64, fail *atomic.Bool, calls *atomic.Int32) *httptest.Server {
	var srv *httptest.Server
	srv = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		_ = r.ParseForm()
		if r.Method != http.MethodPost || r.URL.Path != "/token" || r.Form.Get("grant_type") != "urn:ietf:params:oauth:grant-type:jwt-bearer" {
			http.Error(w, "unexpected", http.StatusBadRequest)
			return
		}
		parts := strings.Split(r.Form.Get("assertion"), ".")
		if len(parts) != 3 {
			t.Errorf("not a JWT")
			return
		}
		sig, _ := base64.RawURLEncoding.DecodeString(parts[2])
		sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
		if err := rsa.VerifyPKCS1v15(pub, crypto.SHA256, sum[:], sig); err != nil {
			t.Errorf("signature: %v", err)
		}
		var head struct{ Alg, Kid string }
		hb, _ := base64.RawURLEncoding.DecodeString(parts[0])
		_ = json.Unmarshal(hb, &head)
		var c struct {
			Iss, Sub, Scope, Aud string
			Iat, Exp             int64
		}
		b, _ := base64.RawURLEncoding.DecodeString(parts[1])
		_ = json.Unmarshal(b, &c)
		if head.Alg != "RS256" || head.Kid != "kid1" || c.Iss != "stratum@p.iam.gserviceaccount.com" || c.Aud != srv.URL+"/token" ||
			c.Scope != "https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.readonly" ||
			c.Exp-c.Iat != 3600 || c.Iat != now().Unix()-60 {
			t.Errorf("assertion: %+v %+v", head, c)
		}
		w.Header().Set("Content-Type", "application/json")
		if fail.Load() {
			w.WriteHeader(http.StatusUnauthorized)
			fmt.Fprint(w, `{"error":"unauthorized_client","error_description":"Client is unauthorized to retrieve access tokens using this method, or client not authorized for any of the scopes requested."}`)
			return
		}
		if c.Sub == "mallory@other.example" {
			w.WriteHeader(http.StatusBadRequest)
			fmt.Fprint(w, `{"error":"invalid_grant","error_description":"Invalid email or User ID"}`)
			return
		}
		fmt.Fprintf(w, `{"access_token":"ya29.%s.%d","expires_in":%d,"token_type":"Bearer"}`, c.Sub, calls.Load(), *ttl)
	}))
	return srv
}

func TestNewChecksTheKey(t *testing.T) {
	_, j := keyJSON(t, "")
	a, err := New(j, append(scopes, scopes[0], " "+scopes[1]))
	if err != nil {
		t.Fatal(err)
	}
	if a.TokenURI != DefaultTokenURI || a.Email != "stratum@p.iam.gserviceaccount.com" || len(a.Scopes) != 2 || a.KeyID != "kid1" {
		t.Fatalf("%+v", a)
	}
	b, _ := New(j, []string{scopes[1], scopes[0]})
	if a.Fingerprint() != b.Fingerprint() {
		t.Fatal("the same account and scopes, another fingerprint")
	}
	c, _ := New(j, scopes[:1])
	if a.Fingerprint() == c.Fingerprint() {
		t.Fatal("other scopes, the same fingerprint")
	}
	for name, bad := range map[string]func() (string, []string){
		"not json": func() (string, []string) { return "{", scopes },
		"not an sa": func() (string, []string) {
			return strings.Replace(j, `"service_account"`, `"authorized_user"`, 1), scopes
		},
		"http uri":    func() (string, []string) { _, k := keyJSON(t, "http://oauth2.googleapis.com/token"); return k, scopes },
		"no key":      func() (string, []string) { return strings.Replace(j, "BEGIN PRIVATE KEY", "BEGIN NOTHING", 1), scopes },
		"no scopes":   func() (string, []string) { return j, nil },
		"other scope": func() (string, []string) { return j, []string{"https://evil.example/auth/x"} },
	} {
		if _, err := New(bad()); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestTokensPerPersonKeptAndRenewed(t *testing.T) {
	Forget()
	t0 := time.Now()
	clock := t0
	var mu sync.Mutex
	now = func() time.Time { mu.Lock(); defer mu.Unlock(); return clock }
	defer func() { now = time.Now }()
	advance := func(d time.Duration) { mu.Lock(); clock = clock.Add(d); mu.Unlock() }

	var calls atomic.Int32
	var fail atomic.Bool
	ttl := int64(3599)
	k, _ := rsa.GenerateKey(rand.Reader, 2048)
	srv := google(t, &k.PublicKey, &ttl, &fail, &calls)
	defer srv.Close()
	old := Client
	Client = srv.Client()
	defer func() { Client = old }()
	der, _ := x509.MarshalPKCS8PrivateKey(k)
	b, _ := json.Marshal(map[string]string{"type": "service_account", "private_key_id": "kid1", "client_email": "stratum@p.iam.gserviceaccount.com",
		"private_key": string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})), "token_uri": srv.URL + "/token"})
	a, err := New(string(b), scopes)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()

	// Twenty at once for one person: one request to Google.
	var wg sync.WaitGroup
	for range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if tok, err := a.Token(ctx, "Ana@Acme.com"); err != nil || !strings.HasPrefix(tok, "ya29.ana@acme.com.") {
				t.Errorf("%q %v", tok, err)
			}
		}()
	}
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatalf("calls %d", calls.Load())
	}
	// Another person: their own token.
	if tok, _ := a.Token(ctx, "beto@acme.com"); !strings.HasPrefix(tok, "ya29.beto@acme.com.") || calls.Load() != 2 {
		t.Fatalf("beto: %q, calls %d", tok, calls.Load())
	}
	// Someone Google does not know: its answer, and no token.
	if _, err := a.Token(ctx, "mallory@other.example"); err == nil || !strings.Contains(err.Error(), "invalid_grant") {
		t.Fatalf("mallory: %v", err)
	}
	// Nobody: refused without asking.
	before := calls.Load()
	if _, err := a.Token(ctx, ""); err == nil || calls.Load() != before {
		t.Fatal("a token for nobody")
	}

	// With less than Renew left, the kept token serves and a new one comes in the background.
	advance(time.Duration(ttl)*time.Second - Renew + time.Minute)
	first, _ := a.Token(ctx, "ana@acme.com")
	if first != "ya29.ana@acme.com.1" {
		t.Fatalf("kept: %q", first)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		tok, _ := a.Token(ctx, "ana@acme.com")
		if tok != first {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("not renewed")
		}
		time.Sleep(10 * time.Millisecond)
	}

	// Google refuses (the scopes are not the delegated ones): the error,
	// and Google is not asked again for ten seconds.
	fail.Store(true)
	advance(2 * time.Hour)
	if _, err := a.Token(ctx, "ana@acme.com"); err == nil || !strings.Contains(err.Error(), "unauthorized_client") {
		t.Fatalf("err %v", err)
	}
	n := calls.Load()
	if _, err := a.Token(ctx, "ana@acme.com"); err == nil || calls.Load() != n {
		t.Fatal("asked again at once")
	}
	fail.Store(false)
	advance(11 * time.Second)
	if _, err := a.Token(ctx, "ana@acme.com"); err != nil {
		t.Fatal(err)
	}
}

// The account's own token (Claude on Google Cloud, ADR-0032): no subject in
// the assertion, kept like a person's.
func TestOwnTokenHasNoSubject(t *testing.T) {
	Forget()
	var subs []string
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		parts := strings.Split(r.Form.Get("assertion"), ".")
		b, _ := base64.RawURLEncoding.DecodeString(parts[1])
		var c map[string]any
		_ = json.Unmarshal(b, &c)
		sub, has := c["sub"]
		subs = append(subs, fmt.Sprint(has, sub))
		io.WriteString(w, `{"access_token":"ya29.own","expires_in":3599}`)
	}))
	defer srv.Close()
	old := Client
	Client = srv.Client()
	defer func() { Client = old }()
	_, key := keyJSON(t, srv.URL+"/token")
	a, err := New(key, []string{"https://www.googleapis.com/auth/cloud-platform"})
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if tok, err := a.OwnToken(context.Background()); err != nil || tok != "ya29.own" {
			t.Fatalf("token %q, %v", tok, err)
		}
	}
	if len(subs) != 1 || subs[0] != "false <nil>" {
		t.Errorf("assertions %v", subs)
	}
}

// The workload's token from the metadata server, with the header it asks for.
func TestMetadataToken(t *testing.T) {
	Forget()
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Header.Get("Metadata-Flavor") != "Google" || r.URL.Path != "/computeMetadata/v1/instance/service-accounts/default/token" {
			http.Error(w, "no", http.StatusForbidden)
			return
		}
		io.WriteString(w, `{"access_token":"ya29.meta","expires_in":3599,"token_type":"Bearer"}`)
	}))
	defer srv.Close()
	t.Setenv("GCE_METADATA_HOST", strings.TrimPrefix(srv.URL, "http://"))
	for i := 0; i < 2; i++ {
		if tok, err := MetadataToken(context.Background()); err != nil || tok != "ya29.meta" {
			t.Fatalf("token %q, %v", tok, err)
		}
	}
	if calls != 1 {
		t.Errorf("calls %d", calls)
	}
	Forget()
	t.Setenv("GCE_METADATA_HOST", "127.0.0.1:1")
	if _, err := MetadataToken(context.Background()); err == nil || !strings.Contains(err.Error(), "metadata server") {
		t.Errorf("no server: %v", err)
	}
}

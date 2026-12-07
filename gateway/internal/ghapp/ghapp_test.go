package ghapp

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
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func keyPEM(t *testing.T, pkcs8 bool) (*rsa.PrivateKey, string) {
	t.Helper()
	k, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	if pkcs8 {
		der, _ := x509.MarshalPKCS8PrivateKey(k)
		return k, string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
	}
	return k, string(pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(k)}))
}

// github answers like GitHub: it checks the JWT with the App's public key.
func github(t *testing.T, pub *rsa.PublicKey, ttl *time.Duration, fail *atomic.Bool, calls *atomic.Int32) *httptest.Server {
	return httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Method != http.MethodPost || r.URL.Path != "/app/installations/42/access_tokens" {
			http.NotFound(w, r)
			return
		}
		if fail.Load() {
			w.WriteHeader(http.StatusUnauthorized)
			fmt.Fprint(w, `{"message":"A JSON web token could not be decoded"}`)
			return
		}
		parts := strings.Split(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "), ".")
		if len(parts) != 3 {
			t.Errorf("not a JWT: %q", r.Header.Get("Authorization"))
		}
		sig, _ := base64.RawURLEncoding.DecodeString(parts[2])
		sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
		if err := rsa.VerifyPKCS1v15(pub, crypto.SHA256, sum[:], sig); err != nil {
			t.Errorf("signature: %v", err)
		}
		var claims struct {
			Iat, Exp int64
			Iss      string
		}
		b, _ := base64.RawURLEncoding.DecodeString(parts[1])
		_ = json.Unmarshal(b, &claims)
		if claims.Iss != "7" || claims.Exp-claims.Iat != 600 || claims.Iat != now().Unix()-60 {
			t.Errorf("claims: %+v", claims)
		}
		w.WriteHeader(http.StatusCreated)
		n := calls.Load()
		json.NewEncoder(w).Encode(map[string]string{"token": fmt.Sprintf("ghs_%d", n), "expires_at": now().Add(*ttl).UTC().Format(time.RFC3339)})
	}))
}

func TestNewChecksWhatTheConsoleSent(t *testing.T) {
	_, p1 := keyPEM(t, false)
	_, p8 := keyPEM(t, true)
	for _, p := range []string{p1, p8} {
		a, err := New(" 7 ", "42", p, "")
		if err != nil || a.API != DefaultAPI || a.AppID != "7" {
			t.Fatalf("New: %v %+v", err, a)
		}
	}
	for _, c := range []struct{ app, inst, key, api string }{
		{"x", "42", p1, ""}, {"7", "", p1, ""}, {"7", "42", "not pem", ""}, {"7", "42", p1, "http://ghe/api/v3"},
	} {
		if _, err := New(c.app, c.inst, c.key, c.api); err == nil {
			t.Errorf("accepted %+v", c)
		}
	}
	a, _ := New("7", "42", p1, "https://ghe.acme.com/api/v3/")
	b, _ := New("7", "43", p1, "https://ghe.acme.com/api/v3")
	if a.API != "https://ghe.acme.com/api/v3" || a.Fingerprint() == b.Fingerprint() {
		t.Fatal("api or fingerprint")
	}
}

func TestTokenIsKeptRenewedAndAskedOnce(t *testing.T) {
	Forget()
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	var clock atomic.Int64
	clock.Store(t0.Unix())
	now = func() time.Time { return time.Unix(clock.Load(), 0) }
	defer func() { now = time.Now }()

	k, p := keyPEM(t, false)
	ttl := time.Hour
	var fail atomic.Bool
	var calls atomic.Int32
	srv := github(t, &k.PublicKey, &ttl, &fail, &calls)
	defer srv.Close()
	old := Client
	Client = srv.Client()
	defer func() { Client = old }()
	a, err := New("7", "42", p, srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()

	// Twenty at once: one request to GitHub.
	var wg sync.WaitGroup
	for range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if tok, err := a.Token(ctx); err != nil || tok != "ghs_1" {
				t.Errorf("token %q %v", tok, err)
			}
		}()
	}
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatalf("GitHub asked %d times", calls.Load())
	}
	// Another snapshot of the same App keeps it.
	same, _ := New("7", "42", p, srv.URL)
	if tok, _ := same.Token(ctx); tok != "ghs_1" || calls.Load() != 1 {
		t.Fatal("a rebuilt snapshot asked again")
	}

	// 55 minutes later: the kept one, and a new one in the background.
	clock.Store(t0.Add(55 * time.Minute).Unix())
	if tok, _ := a.Token(ctx); tok != "ghs_1" {
		t.Fatalf("during renewal: %q", tok)
	}
	deadline := time.Now().Add(2 * time.Second)
	for calls.Load() < 2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	time.Sleep(20 * time.Millisecond)
	if tok, _ := a.Token(ctx); tok != "ghs_2" {
		t.Fatalf("renewed: %q", tok)
	}

	// GitHub refuses and the token is too close to expiring: the error, and
	// GitHub is not asked again for a few seconds.
	fail.Store(true)
	clock.Store(t0.Add(55*time.Minute + 59*time.Minute).Unix())
	_, err = a.Token(ctx)
	if err == nil || !strings.Contains(err.Error(), "401") || !strings.Contains(err.Error(), "could not be decoded") {
		t.Fatalf("error: %v", err)
	}
	n := calls.Load()
	if _, err := a.Token(ctx); err == nil || calls.Load() != n {
		t.Fatal("asked again at once after a failure")
	}
	fail.Store(false)
	clock.Store(clock.Load() + 11)
	if tok, err := a.Token(ctx); err != nil || !strings.HasPrefix(tok, "ghs_") {
		t.Fatalf("after the pause: %q %v", tok, err)
	}
}

// Package gsa gets the credential of an MCP server that is a Google
// service account with domain-wide delegation (ADR-0026): an access token
// for one person of the organization's Google Workspace, which Google makes
// for an hour, asked for with a JWT the gateway signs with the account's
// private key, naming that person as its subject.
//
// It also gets the account's own token, with no person (OwnToken), and the
// token of the workload the gateway runs as on Google Cloud, from the
// metadata server (MetadataToken: GKE Workload Identity, Cloud Run, Compute
// Engine), for Claude on Google Cloud (ADR-0032).
//
// The gateway asks for it itself, not the console, as with a GitHub App
// (ADR-0025): Google's MCP servers keep working while the console is down
// (ADR-0008). A token is kept per person until shortly before it expires,
// shared by every snapshot, and renewed in the background when it has less
// than Renew left.
package gsa

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

// DefaultTokenURI is Google's token endpoint, the one its key files name.
const DefaultTokenURI = "https://oauth2.googleapis.com/token"

const (
	// Renew: a token with less than this left is renewed in the background.
	Renew = 10 * time.Minute
	// Expiring: a token with less than this left is not handed out.
	Expiring = 2 * time.Minute
	// After a failure, Google is asked again for that person only after this.
	retryAfter = 10 * time.Second
	// maxKept bounds the tokens kept: past it, expired ones are dropped.
	maxKept = 10_000
)

var (
	// now is time.Now; tests set it.
	now = time.Now
	// Client asks Google; tests replace it.
	Client = &http.Client{Timeout: 15 * time.Second}

	emailRE = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]+$`)
	scopeRE = regexp.MustCompile(`^https://www\.googleapis\.com/auth/[a-z0-9._-]{1,100}$`)
)

// Account is a service account, with its private key and the scopes its
// tokens ask for (the ones the Workspace administrator delegated to it).
type Account struct {
	Email    string // the service account's, client_email
	KeyID    string // private_key_id: Google picks the public key by it
	TokenURI string
	Scopes   []string
	key      *rsa.PrivateKey
	id       string // what the token cache knows it by
}

// New reads a service account's JSON key, as Google Cloud hands it out,
// and the scopes to ask for.
func New(keyJSON string, scopes []string) (*Account, error) {
	var k struct {
		Type         string `json:"type"`
		ClientEmail  string `json:"client_email"`
		PrivateKeyID string `json:"private_key_id"`
		PrivateKey   string `json:"private_key"`
		TokenURI     string `json:"token_uri"`
	}
	if err := json.Unmarshal([]byte(keyJSON), &k); err != nil {
		return nil, errors.New("the service account's key is not JSON")
	}
	if k.Type != "service_account" || !emailRE.MatchString(k.ClientEmail) {
		return nil, errors.New("the key is not a service account's (type service_account, client_email)")
	}
	tokenURI := strings.TrimSpace(k.TokenURI)
	if tokenURI == "" {
		tokenURI = DefaultTokenURI
	}
	if u, err := url.Parse(tokenURI); err != nil || u.Scheme != "https" || u.Host == "" {
		return nil, errors.New("the key's token_uri is not an https URL")
	}
	block, _ := pem.Decode([]byte(k.PrivateKey))
	if block == nil {
		return nil, errors.New("the key's private_key is not PEM")
	}
	var key *rsa.PrivateKey
	if k8, err := x509.ParsePKCS8PrivateKey(block.Bytes); err == nil {
		rk, ok := k8.(*rsa.PrivateKey)
		if !ok {
			return nil, errors.New("the key's private_key is not RSA")
		}
		key = rk
	} else if k1, err1 := x509.ParsePKCS1PrivateKey(block.Bytes); err1 == nil {
		key = k1
	} else {
		return nil, errors.New("the key's private_key could not be read")
	}
	var sc []string
	for _, s := range scopes {
		s = strings.TrimSpace(s)
		if !scopeRE.MatchString(s) {
			return nil, fmt.Errorf("%q is not a Google scope (https://www.googleapis.com/auth/...)", s)
		}
		sc = append(sc, s)
	}
	slices.Sort(sc)
	sc = slices.Compact(sc)
	if len(sc) == 0 {
		return nil, errors.New("no scopes: say which ones were delegated to the service account")
	}
	der := x509.MarshalPKCS1PrivateKey(key)
	sum := sha256.Sum256([]byte(fmt.Sprintf("%s\x00%s\x00%s\x00%x", tokenURI, k.ClientEmail, strings.Join(sc, " "), sha256.Sum256(der))))
	return &Account{Email: k.ClientEmail, KeyID: k.PrivateKeyID, TokenURI: tokenURI, Scopes: sc, key: key, id: hex.EncodeToString(sum[:])}, nil
}

// Fingerprint changes when anything that makes the tokens does: not secret.
func (a *Account) Fingerprint() string { return a.id[:16] }

type entry struct {
	mu       sync.Mutex // one request to Google at a time, per person
	token    string
	expires  time.Time
	renewing bool
	failed   error
	failedAt time.Time
}

var cache = struct {
	sync.Mutex
	m map[string]*entry
}{m: map[string]*entry{}}

func entryOf(id string) *entry {
	cache.Lock()
	defer cache.Unlock()
	e := cache.m[id]
	if e == nil {
		if len(cache.m) >= maxKept {
			prune()
		}
		e = &entry{}
		cache.m[id] = e
	}
	return e
}

// prune drops the tokens that expired (cache held).
func prune() {
	t := now()
	for id, e := range cache.m {
		if e.mu.TryLock() {
			if e.expires.Before(t) && !e.renewing {
				delete(cache.m, id)
			}
			e.mu.Unlock()
		}
	}
}

// Token is an access token for subject (a person's email in the domain)
// with at least Expiring left: the kept one (renewed in the background when
// it has less than Renew left), or a new one from Google.
func (a *Account) Token(ctx context.Context, subject string) (string, error) {
	subject = strings.ToLower(strings.TrimSpace(subject))
	if !emailRE.MatchString(subject) {
		return "", errors.New("the service account acts for a person: there is none")
	}
	return kept(ctx, a.id+"\x00"+subject, func(ctx context.Context) (string, time.Time, error) { return a.fetch(ctx, subject) })
}

// OwnToken is an access token of the account itself, for no person, kept
// and renewed as Token's are.
func (a *Account) OwnToken(ctx context.Context) (string, error) {
	return kept(ctx, a.id+"\x00", func(ctx context.Context) (string, time.Time, error) { return a.fetch(ctx, "") })
}

// kept hands out the token kept under id, renewing it in the background
// when it has less than Renew left, or fetches a new one.
func kept(ctx context.Context, id string, fetch func(context.Context) (string, time.Time, error)) (string, error) {
	e := entryOf(id)
	e.mu.Lock()
	t := now()
	if e.token != "" && e.expires.Sub(t) > Expiring {
		tok := e.token
		if e.expires.Sub(t) < Renew && !e.renewing {
			e.renewing = true
			go renew(e, fetch)
		}
		e.mu.Unlock()
		return tok, nil
	}
	defer e.mu.Unlock()
	if e.failed != nil && t.Sub(e.failedAt) < retryAfter {
		return "", e.failed
	}
	tok, exp, err := fetch(ctx)
	if err != nil {
		e.failed, e.failedAt = err, t
		return "", err
	}
	e.token, e.expires, e.failed = tok, exp, nil
	return tok, nil
}

func renew(e *entry, fetch func(context.Context) (string, time.Time, error)) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	tok, exp, err := fetch(ctx)
	e.mu.Lock()
	defer e.mu.Unlock()
	e.renewing = false
	if err != nil {
		e.failed, e.failedAt = err, now()
		return
	}
	e.token, e.expires, e.failed = tok, exp, nil
}

// JWT is the assertion for subject (RS256): issued a minute in the past,
// for clocks that run behind, and valid for an hour, the most Google takes.
// No subject: the account itself.
func (a *Account) JWT(subject string) (string, error) {
	t := now().Unix()
	enc := func(v any) string {
		b, _ := json.Marshal(v)
		return base64.RawURLEncoding.EncodeToString(b)
	}
	head := map[string]string{"alg": "RS256", "typ": "JWT"}
	if a.KeyID != "" {
		head["kid"] = a.KeyID
	}
	claims := map[string]any{
		"iss": a.Email, "scope": strings.Join(a.Scopes, " "), "aud": a.TokenURI,
		"iat": t - 60, "exp": t + 3540,
	}
	if subject != "" {
		claims["sub"] = subject
	}
	data := enc(head) + "." + enc(claims)
	sum := sha256.Sum256([]byte(data))
	sig, err := rsa.SignPKCS1v15(rand.Reader, a.key, crypto.SHA256, sum[:])
	if err != nil {
		return "", err
	}
	return data + "." + base64.RawURLEncoding.EncodeToString(sig), nil
}

func (a *Account) fetch(ctx context.Context, subject string) (string, time.Time, error) {
	jwt, err := a.JWT(subject)
	if err != nil {
		return "", time.Time{}, fmt.Errorf("service account %s: signing: %w", a.Email, err)
	}
	form := url.Values{"grant_type": {"urn:ietf:params:oauth:grant-type:jwt-bearer"}, "assertion": {jwt}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.TokenURI, strings.NewReader(form.Encode()))
	if err != nil {
		return "", time.Time{}, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	t := now()
	res, err := Client.Do(req)
	if err != nil {
		return "", time.Time{}, fmt.Errorf("service account %s: Google could not be reached", a.Email)
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	var out struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int64  `json:"expires_in"`
		Error       string `json:"error"`
		Description string `json:"error_description"`
	}
	_ = json.Unmarshal(body, &out)
	if res.StatusCode != http.StatusOK {
		msg := strings.TrimSpace(strings.Trim(out.Error+": "+out.Description, ": "))
		if msg == "" {
			msg = http.StatusText(res.StatusCode)
		}
		// unauthorized_client: the scopes asked for are not the ones the
		// Workspace administrator delegated to the account's client ID.
		// invalid_grant: the subject is not a user of that Workspace.
		if subject == "" {
			return "", time.Time{}, fmt.Errorf("service account %s: Google answered %d (%s)", a.Email, res.StatusCode, msg)
		}
		return "", time.Time{}, fmt.Errorf("service account %s, for %s: Google answered %d (%s)", a.Email, subject, res.StatusCode, msg)
	}
	if out.AccessToken == "" || out.ExpiresIn <= 0 {
		return "", time.Time{}, fmt.Errorf("service account %s: Google's answer has no token", a.Email)
	}
	return out.AccessToken, t.Add(time.Duration(out.ExpiresIn) * time.Second), nil
}

// MetadataHost is the metadata server's: GCE_METADATA_HOST, as Google's
// libraries read it, or the one every Google Cloud workload has.
func MetadataHost() string {
	if h := strings.TrimSpace(os.Getenv("GCE_METADATA_HOST")); h != "" {
		return h
	}
	return "metadata.google.internal"
}

// MetadataToken is the access token of the workload the gateway runs as on
// Google Cloud (its GKE Workload Identity, Cloud Run or Compute Engine
// service account), from the metadata server: no key on the gateway. Kept
// and renewed as the others.
func MetadataToken(ctx context.Context) (string, error) {
	host := MetadataHost()
	return kept(ctx, "metadata\x00"+host, func(ctx context.Context) (string, time.Time, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet,
			"http://"+host+"/computeMetadata/v1/instance/service-accounts/default/token", nil)
		if err != nil {
			return "", time.Time{}, err
		}
		req.Header.Set("Metadata-Flavor", "Google")
		t := now()
		res, err := Client.Do(req)
		if err != nil {
			return "", time.Time{}, errors.New("no Google Cloud metadata server: the gateway does not run on Google Cloud, or give the provider a service account key")
		}
		defer res.Body.Close()
		body, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
		var out struct {
			AccessToken string `json:"access_token"`
			ExpiresIn   int64  `json:"expires_in"`
		}
		if res.StatusCode != http.StatusOK || json.Unmarshal(body, &out) != nil || out.AccessToken == "" || out.ExpiresIn <= 0 {
			return "", time.Time{}, fmt.Errorf("the Google Cloud metadata server answered %d without a token", res.StatusCode)
		}
		return out.AccessToken, t.Add(time.Duration(out.ExpiresIn) * time.Second), nil
	})
}

// Forget empties the token cache (tests).
func Forget() {
	cache.Lock()
	cache.m = map[string]*entry{}
	cache.Unlock()
}

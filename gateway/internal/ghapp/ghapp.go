// Package ghapp gets the credential of an MCP server that is a GitHub App
// (ADR-0025): an installation access token, which GitHub makes for an
// hour, asked for with a JWT the gateway signs with the App's private key.
//
// The gateway asks for it itself, not the console: an MCP server keeps
// working while the console is down (ADR-0008), for as long as GitHub
// answers. A token is kept until shortly before it expires, shared by every
// snapshot (a sync that changes nothing keeps it), and renewed in the
// background when it has less than Renew left, so a request waits for
// GitHub only the first time, or after a renewal failed.
package ghapp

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
	"regexp"
	"strings"
	"sync"
	"time"
)

// DefaultAPI is github.com's API; GitHub Enterprise Server's is
// https://<host>/api/v3.
const DefaultAPI = "https://api.github.com"

const (
	// Renew: a token with less than this left is renewed in the background.
	Renew = 10 * time.Minute
	// Expiring: a token with less than this left is not handed out.
	Expiring = 2 * time.Minute
	// After a failure, GitHub is asked again only after this.
	retryAfter = 10 * time.Second
)

var (
	// now is time.Now; tests set it.
	now = time.Now
	// Client asks GitHub; tests replace it.
	Client = &http.Client{Timeout: 15 * time.Second}
	// UserAgent goes with every request to GitHub.
	UserAgent = "stratum-gateway"

	idRE = regexp.MustCompile(`^[0-9]{1,20}$`)
)

// App is one installation of a GitHub App, with the App's private key.
type App struct {
	AppID          string
	InstallationID string
	API            string
	key            *rsa.PrivateKey
	id             string // what the token cache knows it by
}

// New checks what the console sent: the App's and the installation's ids,
// its private key (PEM, PKCS#1 as GitHub hands it, or PKCS#8) and the
// API's address (empty: github.com).
func New(appID, installationID, privateKeyPEM, api string) (*App, error) {
	appID, installationID = strings.TrimSpace(appID), strings.TrimSpace(installationID)
	if !idRE.MatchString(appID) || !idRE.MatchString(installationID) {
		return nil, errors.New("the App's and the installation's ids are numbers")
	}
	api = strings.TrimRight(strings.TrimSpace(api), "/")
	if api == "" {
		api = DefaultAPI
	}
	if u, err := url.Parse(api); err != nil || u.Scheme != "https" || u.Host == "" {
		return nil, errors.New("the GitHub API's address is not an https URL")
	}
	block, _ := pem.Decode([]byte(privateKeyPEM))
	if block == nil {
		return nil, errors.New("the private key is not PEM")
	}
	var key *rsa.PrivateKey
	if k, err := x509.ParsePKCS1PrivateKey(block.Bytes); err == nil {
		key = k
	} else if k8, err8 := x509.ParsePKCS8PrivateKey(block.Bytes); err8 == nil {
		rk, ok := k8.(*rsa.PrivateKey)
		if !ok {
			return nil, errors.New("the private key is not RSA")
		}
		key = rk
	} else {
		return nil, errors.New("the private key could not be read")
	}
	der := x509.MarshalPKCS1PrivateKey(key)
	sum := sha256.Sum256([]byte(fmt.Sprintf("%s\x00%s\x00%s\x00%x", api, appID, installationID, sha256.Sum256(der))))
	return &App{AppID: appID, InstallationID: installationID, API: api, key: key, id: hex.EncodeToString(sum[:])}, nil
}

// Fingerprint changes when anything that makes the token does: not secret.
func (a *App) Fingerprint() string { return a.id[:16] }

type entry struct {
	mu       sync.Mutex // one request to GitHub at a time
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
		e = &entry{}
		cache.m[id] = e
	}
	return e
}

// Token is an installation token with at least Expiring left: the kept one
// (renewed in the background when it has less than Renew left), or a new
// one from GitHub.
func (a *App) Token(ctx context.Context) (string, error) {
	e := entryOf(a.id)
	e.mu.Lock()
	t := now()
	if e.token != "" && e.expires.Sub(t) > Expiring {
		tok := e.token
		if e.expires.Sub(t) < Renew && !e.renewing {
			e.renewing = true
			go a.renew(e)
		}
		e.mu.Unlock()
		return tok, nil
	}
	defer e.mu.Unlock()
	if e.failed != nil && t.Sub(e.failedAt) < retryAfter {
		return "", e.failed
	}
	tok, exp, err := a.fetch(ctx)
	if err != nil {
		e.failed, e.failedAt = err, t
		return "", err
	}
	e.token, e.expires, e.failed = tok, exp, nil
	return tok, nil
}

func (a *App) renew(e *entry) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	tok, exp, err := a.fetch(ctx)
	e.mu.Lock()
	defer e.mu.Unlock()
	e.renewing = false
	if err != nil {
		// The kept token still serves until it is too close to expiring;
		// then a request asks again.
		e.failed, e.failedAt = err, now()
		return
	}
	e.token, e.expires, e.failed = tok, exp, nil
}

// JWT is the App's JSON Web Token (RS256): issued a minute in the past, for
// clocks that run behind, and valid for nine minutes (GitHub takes ten).
func (a *App) JWT() (string, error) {
	t := now().Unix()
	enc := func(v any) string {
		b, _ := json.Marshal(v)
		return base64.RawURLEncoding.EncodeToString(b)
	}
	data := enc(map[string]string{"alg": "RS256", "typ": "JWT"}) + "." +
		enc(map[string]any{"iat": t - 60, "exp": t + 540, "iss": a.AppID})
	sum := sha256.Sum256([]byte(data))
	sig, err := rsa.SignPKCS1v15(rand.Reader, a.key, crypto.SHA256, sum[:])
	if err != nil {
		return "", err
	}
	return data + "." + base64.RawURLEncoding.EncodeToString(sig), nil
}

func (a *App) fetch(ctx context.Context) (string, time.Time, error) {
	jwt, err := a.JWT()
	if err != nil {
		return "", time.Time{}, fmt.Errorf("GitHub App %s: signing: %w", a.AppID, err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.API+"/app/installations/"+a.InstallationID+"/access_tokens", nil)
	if err != nil {
		return "", time.Time{}, err
	}
	req.Header.Set("Authorization", "Bearer "+jwt)
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	req.Header.Set("User-Agent", UserAgent)
	res, err := Client.Do(req)
	if err != nil {
		return "", time.Time{}, fmt.Errorf("GitHub App %s: GitHub could not be reached", a.AppID)
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	var out struct {
		Token     string `json:"token"`
		ExpiresAt string `json:"expires_at"`
		Message   string `json:"message"`
	}
	_ = json.Unmarshal(body, &out)
	if res.StatusCode != http.StatusCreated && res.StatusCode != http.StatusOK {
		msg := strings.TrimSpace(out.Message)
		if msg == "" {
			msg = http.StatusText(res.StatusCode)
		}
		return "", time.Time{}, fmt.Errorf("GitHub App %s, installation %s: GitHub answered %d (%s)", a.AppID, a.InstallationID, res.StatusCode, msg)
	}
	exp, err := time.Parse(time.RFC3339, out.ExpiresAt)
	if out.Token == "" || err != nil {
		return "", time.Time{}, fmt.Errorf("GitHub App %s: GitHub's answer has no token", a.AppID)
	}
	return out.Token, exp, nil
}

// Forget empties the token cache (tests).
func Forget() {
	cache.Lock()
	cache.m = map[string]*entry{}
	cache.Unlock()
}

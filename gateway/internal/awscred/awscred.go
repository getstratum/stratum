// Package awscred signs requests to AWS with Signature Version 4 and finds
// the credentials to sign them with, for Claude in Amazon Bedrock
// (ADR-0035), with the standard library only (ADR-0001).
//
// Credentials, in order:
//   - an access key the organization stored (ParseKey), signed as-is;
//   - otherwise the gateway's own identity, as AWS's SDKs find it: the
//     environment (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY,
//     AWS_SESSION_TOKEN), the container credentials endpoint (ECS task
//     roles, EKS Pod Identity: AWS_CONTAINER_CREDENTIALS_FULL_URI or
//     _RELATIVE_URI), or a web identity token (EKS IAM roles for service
//     accounts: AWS_WEB_IDENTITY_TOKEN_FILE and AWS_ROLE_ARN, exchanged at
//     STS). Temporary credentials are kept until five minutes before they
//     end.
package awscred

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strings"
	"sync"
	"time"
)

// Creds are AWS credentials. Token is the session token of temporary ones;
// Expires, when they end (zero: they do not).
type Creds struct {
	AccessKeyID string
	Secret      string
	Token       string
	Expires     time.Time
}

// ParseKey reads an access key stored as JSON:
// {"access_key_id": "...", "secret_access_key": "...", "session_token": "..."}.
func ParseKey(raw string) (*Creds, error) {
	var k struct {
		ID     string `json:"access_key_id"`
		Secret string `json:"secret_access_key"`
		Token  string `json:"session_token"`
	}
	if err := json.Unmarshal([]byte(raw), &k); err != nil {
		return nil, errors.New("the access key is not JSON")
	}
	if strings.TrimSpace(k.ID) == "" || strings.TrimSpace(k.Secret) == "" {
		return nil, errors.New("the access key has no access_key_id or secret_access_key")
	}
	return &Creds{AccessKeyID: strings.TrimSpace(k.ID), Secret: strings.TrimSpace(k.Secret), Token: strings.TrimSpace(k.Token)}, nil
}

// ── Signature Version 4 ─────────────────────────────────────────────────

const amzDate = "20060102T150405Z"

func sha256Hex(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

func hmacSHA256(key []byte, data string) []byte {
	m := hmac.New(sha256.New, key)
	m.Write([]byte(data))
	return m.Sum(nil)
}

// escape is SigV4's URI encoding: everything but unreserved characters.
func escape(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if 'A' <= c && c <= 'Z' || 'a' <= c && c <= 'z' || '0' <= c && c <= '9' || c == '-' || c == '_' || c == '.' || c == '~' {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

// canonicalPath: each segment encoded twice, as every service but S3 takes it.
func canonicalPath(p string) string {
	if p == "" {
		return "/"
	}
	segs := strings.Split(p, "/")
	for i, s := range segs {
		segs[i] = escape(escape(s))
	}
	return strings.Join(segs, "/")
}

func canonicalQuery(q url.Values) string {
	keys := make([]string, 0, len(q))
	for k := range q {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var parts []string
	for _, k := range keys {
		vs := append([]string(nil), q[k]...)
		sort.Strings(vs)
		for _, v := range vs {
			parts = append(parts, escape(k)+"="+escape(v))
		}
	}
	return strings.Join(parts, "&")
}

// Sign adds X-Amz-Date, X-Amz-Content-Sha256, X-Amz-Security-Token (with
// temporary credentials) and Authorization to req, for body (what req
// sends), at now. It signs the host, those headers and Content-Type.
func Sign(req *http.Request, body []byte, c Creds, region, service string, now time.Time) {
	now = now.UTC()
	stamp := now.Format(amzDate)
	day := stamp[:8]
	hash := sha256Hex(body)
	req.Header.Set("X-Amz-Date", stamp)
	req.Header.Set("X-Amz-Content-Sha256", hash)
	if c.Token != "" {
		req.Header.Set("X-Amz-Security-Token", c.Token)
	} else {
		req.Header.Del("X-Amz-Security-Token")
	}
	host := req.Host
	if host == "" {
		host = req.URL.Host
	}
	headers := map[string]string{"host": host}
	for _, h := range []string{"Content-Type", "X-Amz-Content-Sha256", "X-Amz-Date", "X-Amz-Security-Token"} {
		if v := req.Header.Get(h); v != "" {
			headers[strings.ToLower(h)] = strings.Join(strings.Fields(v), " ")
		}
	}
	names := make([]string, 0, len(headers))
	for k := range headers {
		names = append(names, k)
	}
	sort.Strings(names)
	var ch strings.Builder
	for _, k := range names {
		ch.WriteString(k + ":" + headers[k] + "\n")
	}
	signed := strings.Join(names, ";")
	canonical := strings.Join([]string{req.Method, canonicalPath(req.URL.EscapedPath()), canonicalQuery(req.URL.Query()), ch.String(), signed, hash}, "\n")
	scope := day + "/" + region + "/" + service + "/aws4_request"
	toSign := "AWS4-HMAC-SHA256\n" + stamp + "\n" + scope + "\n" + sha256Hex([]byte(canonical))
	key := hmacSHA256(hmacSHA256(hmacSHA256(hmacSHA256([]byte("AWS4"+c.Secret), day), region), service), "aws4_request")
	sig := hex.EncodeToString(hmacSHA256(key, toSign))
	req.Header.Set("Authorization", "AWS4-HMAC-SHA256 Credential="+c.AccessKeyID+"/"+scope+", SignedHeaders="+signed+", Signature="+sig)
}

// ── The gateway's own identity ──────────────────────────────────────────

// Chain finds the gateway's own credentials and keeps temporary ones until
// shortly before they end. Its fields are for tests: nil Getenv is
// os.Getenv, nil Client http.DefaultClient, empty STS the regional STS.
type Chain struct {
	Getenv   func(string) string
	ReadFile func(string) ([]byte, error)
	Client   *http.Client
	STS      string
	Now      func() time.Time

	mu     sync.Mutex
	cached *Creds
}

// Default is the chain of the process.
var Default = &Chain{}

func (c *Chain) env(k string) string {
	if c.Getenv != nil {
		return c.Getenv(k)
	}
	return os.Getenv(k)
}

func (c *Chain) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

func (c *Chain) read(path string) ([]byte, error) {
	if c.ReadFile != nil {
		return c.ReadFile(path)
	}
	return os.ReadFile(path)
}

func (c *Chain) client() *http.Client {
	if c.Client != nil {
		return c.Client
	}
	return &http.Client{Timeout: 10 * time.Second}
}

// ErrNone: no credentials anywhere the chain looks.
var ErrNone = errors.New("no AWS credentials: store an access key or an API key, or give the gateway an AWS identity (environment, task or pod role, IAM role for its service account)")

// Get returns the credentials to sign with now.
func (c *Chain) Get(ctx context.Context) (Creds, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.cached != nil && (c.cached.Expires.IsZero() || c.now().Add(5*time.Minute).Before(c.cached.Expires)) {
		return *c.cached, nil
	}
	got, err := c.find(ctx)
	if err != nil {
		return Creds{}, err
	}
	c.cached = &got
	return got, nil
}

func (c *Chain) find(ctx context.Context) (Creds, error) {
	if id, secret := c.env("AWS_ACCESS_KEY_ID"), c.env("AWS_SECRET_ACCESS_KEY"); id != "" && secret != "" {
		return Creds{AccessKeyID: id, Secret: secret, Token: c.env("AWS_SESSION_TOKEN")}, nil
	}
	if full, rel := c.env("AWS_CONTAINER_CREDENTIALS_FULL_URI"), c.env("AWS_CONTAINER_CREDENTIALS_RELATIVE_URI"); full != "" || rel != "" {
		return c.container(ctx, full, rel)
	}
	if file, role := c.env("AWS_WEB_IDENTITY_TOKEN_FILE"), c.env("AWS_ROLE_ARN"); file != "" && role != "" {
		return c.webIdentity(ctx, file, role)
	}
	return Creds{}, ErrNone
}

// container: ECS task roles and EKS Pod Identity.
func (c *Chain) container(ctx context.Context, full, rel string) (Creds, error) {
	u := full
	if u == "" {
		u = "http://169.254.170.2" + rel
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return Creds{}, err
	}
	tok := c.env("AWS_CONTAINER_AUTHORIZATION_TOKEN")
	if file := c.env("AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE"); file != "" {
		b, err := c.read(file)
		if err != nil {
			return Creds{}, fmt.Errorf("container credentials: its token file: %w", err)
		}
		tok = strings.TrimSpace(string(b))
	}
	if tok != "" {
		req.Header.Set("Authorization", tok)
	}
	res, err := c.client().Do(req)
	if err != nil {
		return Creds{}, fmt.Errorf("container credentials: %w", err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	if res.StatusCode != http.StatusOK {
		return Creds{}, fmt.Errorf("container credentials: HTTP %d", res.StatusCode)
	}
	var v struct {
		AccessKeyID     string `json:"AccessKeyId"`
		SecretAccessKey string `json:"SecretAccessKey"`
		Token           string `json:"Token"`
		Expiration      string `json:"Expiration"`
	}
	if err := json.Unmarshal(b, &v); err != nil || v.AccessKeyID == "" || v.SecretAccessKey == "" {
		return Creds{}, errors.New("container credentials: an answer without credentials")
	}
	exp, _ := time.Parse(time.RFC3339, v.Expiration)
	return Creds{AccessKeyID: v.AccessKeyID, Secret: v.SecretAccessKey, Token: v.Token, Expires: exp}, nil
}

// webIdentity: EKS IAM roles for service accounts, at STS.
func (c *Chain) webIdentity(ctx context.Context, file, role string) (Creds, error) {
	tok, err := c.read(file)
	if err != nil {
		return Creds{}, fmt.Errorf("web identity: its token file: %w", err)
	}
	endpoint := c.STS
	if endpoint == "" {
		region := c.env("AWS_REGION")
		if region == "" {
			region = c.env("AWS_DEFAULT_REGION")
		}
		if region == "" {
			region = "us-east-1"
		}
		endpoint = "https://sts." + region + ".amazonaws.com/"
	}
	session := c.env("AWS_ROLE_SESSION_NAME")
	if session == "" {
		session = "stratum-gateway"
	}
	q := url.Values{
		"Action": {"AssumeRoleWithWebIdentity"}, "Version": {"2011-06-15"},
		"RoleArn": {role}, "RoleSessionName": {session}, "WebIdentityToken": {strings.TrimSpace(string(tok))},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(q.Encode()))
	if err != nil {
		return Creds{}, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := c.client().Do(req)
	if err != nil {
		return Creds{}, fmt.Errorf("web identity: %w", err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	if res.StatusCode != http.StatusOK {
		return Creds{}, fmt.Errorf("web identity: STS answered HTTP %d", res.StatusCode)
	}
	var v struct {
		Creds struct {
			AccessKeyID     string `xml:"AccessKeyId"`
			SecretAccessKey string `xml:"SecretAccessKey"`
			SessionToken    string `xml:"SessionToken"`
			Expiration      string `xml:"Expiration"`
		} `xml:"AssumeRoleWithWebIdentityResult>Credentials"`
	}
	if err := xml.Unmarshal(b, &v); err != nil || v.Creds.AccessKeyID == "" || v.Creds.SecretAccessKey == "" {
		return Creds{}, errors.New("web identity: STS answered without credentials")
	}
	exp, _ := time.Parse(time.RFC3339, v.Creds.Expiration)
	return Creds{AccessKeyID: v.Creds.AccessKeyID, Secret: v.Creds.SecretAccessKey, Token: v.Creds.SessionToken, Expires: exp}, nil
}

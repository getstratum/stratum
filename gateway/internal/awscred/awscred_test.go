package awscred

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// The signatures botocore 1.45.8 (SigV4Auth) gives for the same request.
func TestSignAsBotocore(t *testing.T) {
	body := []byte(`{"model":"anthropic.claude-haiku-4-5","max_tokens":16,"messages":[{"role":"user","content":"hola"}]}`)
	at := time.Date(2026, 12, 28, 15, 4, 5, 0, time.UTC)
	cases := []struct{ token, want string }{
		{"", "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261228/us-east-1/bedrock-mantle/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=d3fa85f0834d6d8a72dafd21d1d64994255855629f5f4723607d9ce966d39336"},
		{"IQoJb3JpZ2luX2VjEXAMPLE", "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261228/us-east-1/bedrock-mantle/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=203e1520cf921910f9b7beb2045d84757206a408abe8cedc41197ad8d16da501"},
	}
	for _, c := range cases {
		req, _ := http.NewRequest(http.MethodPost, "https://bedrock-mantle.us-east-1.api.aws/anthropic/v1/messages?beta=true", strings.NewReader(string(body)))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Anthropic-Version", "2023-06-01") // not signed: changes nothing
		Sign(req, body, Creds{AccessKeyID: "AKIDEXAMPLE", Secret: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", Token: c.token}, "us-east-1", "bedrock-mantle", at)
		if got := req.Header.Get("Authorization"); got != c.want {
			t.Errorf("token %q:\n got %s\nwant %s", c.token, got, c.want)
		}
		if req.Header.Get("X-Amz-Date") != "20261228T150405Z" || (c.token != "") != (req.Header.Get("X-Amz-Security-Token") != "") {
			t.Errorf("headers %v", req.Header)
		}
	}
}

func TestParseKey(t *testing.T) {
	c, err := ParseKey(`{"access_key_id":" AKIA1 ","secret_access_key":"s","session_token":"t"}`)
	if err != nil || c.AccessKeyID != "AKIA1" || c.Secret != "s" || c.Token != "t" {
		t.Fatalf("%+v %v", c, err)
	}
	for _, bad := range []string{`ABSK-api-key`, `{"access_key_id":"AKIA1"}`, `{}`} {
		if _, err := ParseKey(bad); err == nil {
			t.Errorf("%s: no error", bad)
		}
	}
}

func env(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

func TestChain(t *testing.T) {
	ctx := context.Background()
	// The environment first.
	c := &Chain{Getenv: env(map[string]string{"AWS_ACCESS_KEY_ID": "AKIA2", "AWS_SECRET_ACCESS_KEY": "s2", "AWS_SESSION_TOKEN": "t2"})}
	if got, err := c.Get(ctx); err != nil || got.AccessKeyID != "AKIA2" || got.Token != "t2" {
		t.Fatalf("%+v %v", got, err)
	}
	// Nothing anywhere.
	if _, err := (&Chain{Getenv: env(nil)}).Get(ctx); !errors.Is(err, ErrNone) {
		t.Fatalf("err %v", err)
	}

	// A task or pod role: the container endpoint, with its token file; kept
	// until five minutes before it ends.
	calls := 0
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Header.Get("Authorization") != "pod-token" {
			http.Error(w, "no", http.StatusForbidden)
			return
		}
		io.WriteString(w, `{"AccessKeyId":"ASIA3","SecretAccessKey":"s3","Token":"t3","Expiration":"`+now.Add(time.Hour).Format(time.RFC3339)+`"}`)
	}))
	defer srv.Close()
	c = &Chain{
		Getenv:   env(map[string]string{"AWS_CONTAINER_CREDENTIALS_FULL_URI": srv.URL + "/v1/credentials", "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE": "/var/run/token"}),
		ReadFile: func(string) ([]byte, error) { return []byte("pod-token\n"), nil },
		Now:      func() time.Time { return now },
	}
	for i := 0; i < 3; i++ {
		if got, err := c.Get(ctx); err != nil || got.AccessKeyID != "ASIA3" || got.Token != "t3" {
			t.Fatalf("%+v %v", got, err)
		}
	}
	if calls != 1 {
		t.Errorf("asked %d times", calls)
	}
	now = now.Add(56 * time.Minute)
	c.Get(ctx)
	if calls != 2 {
		t.Errorf("not asked again near the end: %d", calls)
	}

	// IAM roles for service accounts: the token exchanged at STS.
	sts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.ParseForm()
		if r.Form.Get("Action") != "AssumeRoleWithWebIdentity" || r.Form.Get("RoleArn") != "arn:aws:iam::1:role/gw" || r.Form.Get("WebIdentityToken") != "jwt" {
			http.Error(w, "bad", http.StatusBadRequest)
			return
		}
		io.WriteString(w, `<AssumeRoleWithWebIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><AssumeRoleWithWebIdentityResult>
<Credentials><AccessKeyId>ASIA4</AccessKeyId><SecretAccessKey>s4</SecretAccessKey><SessionToken>t4</SessionToken><Expiration>2026-12-28T13:00:00Z</Expiration></Credentials>
</AssumeRoleWithWebIdentityResult></AssumeRoleWithWebIdentityResponse>`)
	}))
	defer sts.Close()
	c = &Chain{
		Getenv:   env(map[string]string{"AWS_WEB_IDENTITY_TOKEN_FILE": "/var/run/eks/token", "AWS_ROLE_ARN": "arn:aws:iam::1:role/gw"}),
		ReadFile: func(string) ([]byte, error) { return []byte("jwt"), nil },
		STS:      sts.URL,
	}
	if got, err := c.Get(ctx); err != nil || got.AccessKeyID != "ASIA4" || got.Token != "t4" || got.Expires.IsZero() {
		t.Fatalf("%+v %v", got, err)
	}
}

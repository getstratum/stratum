package cptls

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"io"
	"log/slog"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type issuer struct {
	cert *x509.Certificate
	key  *ecdsa.PrivateKey
	pem  []byte
}

func newCA(t *testing.T) *issuer {
	t.Helper()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tpl := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "test CA"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(24 * time.Hour),
		IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign,
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	c, _ := x509.ParseCertificate(der)
	return &issuer{cert: c, key: key, pem: pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})}
}

// issue returns a certificate and key in PEM, for a server (127.0.0.1) or a client.
func (ca *issuer) issue(t *testing.T, cn string, server bool, notAfter time.Time) (certPEM, keyPEM []byte) {
	t.Helper()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	serial, _ := rand.Int(rand.Reader, big.NewInt(1<<62))
	tpl := &x509.Certificate{
		SerialNumber: serial, Subject: pkix.Name{CommonName: cn},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: notAfter, KeyUsage: x509.KeyUsageDigitalSignature,
	}
	if server {
		tpl.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}
		tpl.IPAddresses = []net.IP{net.ParseIP("127.0.0.1")}
	} else {
		tpl.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, ca.cert, &key.PublicKey, ca.key)
	if err != nil {
		t.Fatal(err)
	}
	kder, _ := x509.MarshalECPrivateKey(key)
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kder})
}

// mtlsServer answers with the CommonName of the certificate it was shown.
func mtlsServer(t *testing.T, ca *issuer) *httptest.Server {
	t.Helper()
	certPEM, keyPEM := ca.issue(t, "console", true, time.Now().Add(24*time.Hour))
	pair, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(ca.cert)
	s := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, r.TLS.PeerCertificates[0].Subject.CommonName)
	}))
	s.TLS = &tls.Config{Certificates: []tls.Certificate{pair}, ClientAuth: tls.RequireAndVerifyClientCert, ClientCAs: pool}
	s.StartTLS()
	t.Cleanup(s.Close)
	return s
}

func roots(ca *issuer) *x509.CertPool {
	p := x509.NewCertPool()
	p.AddCert(ca.cert)
	return p
}

func write(t *testing.T, path string, data []byte, mod time.Time) {
	t.Helper()
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, mod, mod); err != nil {
		t.Fatal(err)
	}
}

func get(t *testing.T, tr *http.Transport, url string) (string, error) {
	t.Helper()
	tr.DisableKeepAlives = true // a new handshake each time
	res, err := (&http.Client{Transport: tr, Timeout: 5 * time.Second}).Get(url)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return string(b), nil
}

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time      { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) { c.mu.Lock(); c.t = c.t.Add(d); c.mu.Unlock() }

func TestPresentsTheCertificateAndTrustsTheRoots(t *testing.T) {
	ca := newCA(t)
	s := mtlsServer(t, ca)
	dir := t.TempDir()
	c, k := ca.issue(t, "gateway-vm1", false, time.Now().Add(24*time.Hour))
	write(t, filepath.Join(dir, "tls.crt"), c, time.Now())
	write(t, filepath.Join(dir, "tls.key"), k, time.Now())

	var expiry time.Time
	tr, err := NewTransport(Options{CertFile: filepath.Join(dir, "tls.crt"), KeyFile: filepath.Join(dir, "tls.key"), RootCAs: roots(ca),
		OnLoad: func(t time.Time) { expiry = t }})
	if err != nil {
		t.Fatal(err)
	}
	if got, err := get(t, tr, s.URL); err != nil || got != "gateway-vm1" {
		t.Fatalf("got %q, %v; want the gateway's certificate", got, err)
	}
	if expiry.IsZero() {
		t.Fatal("OnLoad was not called with the expiry")
	}
	if tr.Proxy == nil {
		t.Fatal("the transport lost the proxy from the environment")
	}

	// Without a certificate, a console that asks for one refuses.
	plain, err := NewTransport(Options{RootCAs: roots(ca)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := get(t, plain, s.URL); err == nil {
		t.Fatal("a gateway without a certificate got through")
	}
	// And without the roots, the console's certificate is not trusted.
	sys, _ := NewTransport(Options{CertFile: filepath.Join(dir, "tls.crt"), KeyFile: filepath.Join(dir, "tls.key")})
	if _, err := get(t, sys, s.URL); err == nil || !strings.Contains(err.Error(), "certificate") {
		t.Fatalf("err = %v; want an unknown authority", err)
	}
}

func TestReadsARenewedCertificateAndKeepsTheOldOneIfTheNewDoesNotLoad(t *testing.T) {
	ca := newCA(t)
	s := mtlsServer(t, ca)
	dir := t.TempDir()
	cf, kf := filepath.Join(dir, "tls.crt"), filepath.Join(dir, "tls.key")
	t0 := time.Now().Add(-time.Minute)
	c, k := ca.issue(t, "first", false, time.Now().Add(24*time.Hour))
	write(t, cf, c, t0)
	write(t, kf, k, t0)
	clk := &clock{t: time.Now()}
	tr, err := NewTransport(Options{CertFile: cf, KeyFile: kf, RootCAs: roots(ca), Now: clk.now})
	if err != nil {
		t.Fatal(err)
	}

	c, k = ca.issue(t, "renewed", false, time.Now().Add(24*time.Hour))
	write(t, cf, c, t0.Add(time.Second))
	write(t, kf, k, t0.Add(time.Second))
	if got, _ := get(t, tr, s.URL); got != "first" {
		t.Fatalf("got %q before the recheck; want the first", got)
	}
	clk.add(31 * time.Second)
	if got, _ := get(t, tr, s.URL); got != "renewed" {
		t.Fatalf("got %q after the recheck; want the renewed one", got)
	}

	// A file that does not load: the renewed one stays.
	write(t, cf, []byte("not a certificate"), t0.Add(2*time.Second))
	clk.add(31 * time.Second)
	if got, err := get(t, tr, s.URL); err != nil || got != "renewed" {
		t.Fatalf("got %q, %v; want the one that loaded", got, err)
	}
}

func TestRefusesWhatCannotWork(t *testing.T) {
	ca := newCA(t)
	dir := t.TempDir()
	c, _ := ca.issue(t, "a", false, time.Now().Add(time.Hour))
	_, k := ca.issue(t, "b", false, time.Now().Add(time.Hour))
	write(t, filepath.Join(dir, "tls.crt"), c, time.Now())
	write(t, filepath.Join(dir, "tls.key"), k, time.Now())
	if _, err := NewTransport(Options{CertFile: filepath.Join(dir, "tls.crt"), KeyFile: filepath.Join(dir, "tls.key")}); err == nil {
		t.Fatal("a key of another certificate was accepted")
	}
	if _, err := NewTransport(Options{CertFile: filepath.Join(dir, "tls.crt")}); err == nil {
		t.Fatal("a certificate without its key was accepted")
	}
}

func TestWarnsBeforeTheCertificateExpires(t *testing.T) {
	ca := newCA(t)
	dir := t.TempDir()
	c, k := ca.issue(t, "soon", false, time.Now().Add(3*24*time.Hour))
	write(t, filepath.Join(dir, "tls.crt"), c, time.Now())
	write(t, filepath.Join(dir, "tls.key"), k, time.Now())
	var buf bytes.Buffer
	if _, err := NewTransport(Options{CertFile: filepath.Join(dir, "tls.crt"), KeyFile: filepath.Join(dir, "tls.key"),
		Log: slog.New(slog.NewTextHandler(&buf, nil))}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(buf.String(), "expires soon") {
		t.Fatalf("no warning in %q", buf.String())
	}
}

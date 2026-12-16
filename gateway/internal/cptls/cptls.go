// Package cptls is the TLS of the gateway's calls to its control plane
// (ADR-0029): the roots it trusts there and, for mutual TLS, the
// certificate it presents. The certificate is read again from disk when its
// files change, so a renewed one is used without a restart.
package cptls

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"sync"
	"time"
)

// Options says what the transport trusts and presents.
type Options struct {
	CertFile, KeyFile string         // PEM; both or neither
	RootCAs           *x509.CertPool // nil: the system's roots
	Log               *slog.Logger
	// Called with the certificate's expiry whenever one is loaded.
	OnLoad func(notAfter time.Time)
	// How often the files are looked at again; 0 means 30 seconds.
	Recheck time.Duration
	// When to start warning that the certificate expires; 0 means 14 days.
	WarnBefore time.Duration
	Now        func() time.Time
}

// NewTransport is http.DefaultTransport (proxy from the environment
// included) with the control plane's TLS.
func NewTransport(o Options) (*http.Transport, error) {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: o.RootCAs}
	if o.CertFile == "" && o.KeyFile == "" {
		return t, nil
	}
	if o.CertFile == "" || o.KeyFile == "" {
		return nil, errors.New("cptls: a client certificate needs both its certificate and its key")
	}
	k := &keyPair{o: o}
	if k.o.Log == nil {
		k.o.Log = slog.New(slog.DiscardHandler)
	}
	if k.o.Now == nil {
		k.o.Now = time.Now
	}
	if k.o.Recheck <= 0 {
		k.o.Recheck = 30 * time.Second
	}
	if k.o.WarnBefore <= 0 {
		k.o.WarnBefore = 14 * 24 * time.Hour
	}
	if err := k.load(); err != nil {
		return nil, err
	}
	t.TLSClientConfig.GetClientCertificate = k.get
	return t, nil
}

// keyPair is the certificate presented to the control plane, read again
// when its files change. A file that does not load keeps the one in use.
type keyPair struct {
	o Options

	mu               sync.Mutex
	cert             *tls.Certificate
	certMod, keyMod  time.Time
	checked, warned  time.Time
	lastReloadFailed bool
}

func (k *keyPair) get(*tls.CertificateRequestInfo) (*tls.Certificate, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	now := k.o.Now()
	if now.Sub(k.checked) >= k.o.Recheck {
		k.checked = now
		if k.changed() {
			if err := k.loadLocked(); err != nil {
				if !k.lastReloadFailed {
					k.o.Log.Error("the new certificate for the control plane does not load; still presenting the previous one", "err", err)
				}
				k.lastReloadFailed = true
			}
		}
	}
	k.warn(now)
	return k.cert, nil
}

func (k *keyPair) changed() bool {
	c, err1 := os.Stat(k.o.CertFile)
	p, err2 := os.Stat(k.o.KeyFile)
	if err1 != nil || err2 != nil {
		return false // a renewal in the middle of writing; next time
	}
	return !c.ModTime().Equal(k.certMod) || !p.ModTime().Equal(k.keyMod)
}

func (k *keyPair) load() error {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.checked = k.o.Now()
	return k.loadLocked()
}

func (k *keyPair) loadLocked() error {
	c, err := os.Stat(k.o.CertFile)
	if err != nil {
		return fmt.Errorf("cptls: %w", err)
	}
	p, err := os.Stat(k.o.KeyFile)
	if err != nil {
		return fmt.Errorf("cptls: %w", err)
	}
	pair, err := tls.LoadX509KeyPair(k.o.CertFile, k.o.KeyFile)
	if err != nil {
		return fmt.Errorf("cptls: %w", err)
	}
	if pair.Leaf == nil {
		if pair.Leaf, err = x509.ParseCertificate(pair.Certificate[0]); err != nil {
			return fmt.Errorf("cptls: %w", err)
		}
	}
	renewed := k.cert != nil
	k.cert, k.certMod, k.keyMod = &pair, c.ModTime(), p.ModTime()
	k.warned, k.lastReloadFailed = time.Time{}, false
	leaf := pair.Leaf
	if renewed {
		k.o.Log.Info("presenting a renewed certificate to the control plane", "subject", leaf.Subject.String(), "not_after", leaf.NotAfter)
	} else {
		k.o.Log.Info("presenting a certificate to the control plane", "subject", leaf.Subject.String(), "not_after", leaf.NotAfter)
	}
	if k.o.OnLoad != nil {
		k.o.OnLoad(leaf.NotAfter)
	}
	k.warn(k.o.Now())
	return nil
}

// warn says, at most once a day, that the certificate expires soon or did.
func (k *keyPair) warn(now time.Time) {
	left := k.cert.Leaf.NotAfter.Sub(now)
	if left > k.o.WarnBefore || (!k.warned.IsZero() && now.Sub(k.warned) < 24*time.Hour) {
		return
	}
	k.warned = now
	if left <= 0 {
		k.o.Log.Error("the certificate for the control plane expired: it will refuse this gateway; renew it", "not_after", k.cert.Leaf.NotAfter)
		return
	}
	k.o.Log.Warn("the certificate for the control plane expires soon; renew it", "not_after", k.cert.Leaf.NotAfter, "left", left.Round(time.Hour).String())
}

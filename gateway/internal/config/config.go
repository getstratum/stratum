// Package config reads gateway settings from STRATUM_* environment variables
// and validates them up front, so a misconfigured gateway fails at boot
// instead of on the first request.
package config

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/getstratum/stratum/gateway/internal/trace"
	"github.com/getstratum/stratum/gateway/internal/valkey"
)

// Mode is where the gateway gets its configuration from.
type Mode string

const (
	// ModeControlPlane pulls configuration from a Stratum control plane.
	ModeControlPlane Mode = "control-plane"
	// ModeStatic reads configuration from a local file (GitOps, no control plane).
	ModeStatic Mode = "static"
)

type Config struct {
	Mode Mode

	ListenAddr string // public traffic + /livez + /readyz
	AdminAddr  string // /metrics, /livez, /readyz; empty disables

	// Control plane mode
	CPURL              string
	SyncToken          string
	InstanceID         string
	SyncInterval       time.Duration
	FullResyncInterval time.Duration
	// Per-request usage reported to the control plane (ADR-0009).
	UsagePush     bool
	UsageInterval time.Duration
	UsageBuffer   int // records kept while the control plane is unreachable
	// The tools of each MCP server, reported to the control plane
	// (ADR-0016): how often they are listed again; 0 turns it off.
	MCPCatalogInterval time.Duration
	// The control plane's TLS: a certificate the gateway presents (mutual
	// TLS, ADR-0029), and the roots it trusts instead of the system's.
	CPClientCert string // PEM: the certificate, then its chain
	CPClientKey  string // PEM: its private key
	CPCAFile     string
	CPRootCAs    *x509.CertPool

	// Static mode
	ConfigFile string

	// Snapshot persistence (cold start without a control plane)
	SnapshotPath         string
	SnapshotKey          []byte // 32 bytes; persistence is off when nil
	SnapshotMaxDropRatio float64
	SnapshotGuardMinKeys int
	// Shared copy of the snapshot in Valkey (ADR-0008). On when Valkey and
	// the snapshot key are both configured, unless STRATUM_SNAPSHOT_SHARED=false.
	SnapshotShared           bool
	SnapshotBootstrapTimeout time.Duration // wait for the control plane before using the shared copy

	// Request path
	MaxInflight            int
	CapacityPerCPU         float64 // requests per second one CPU takes under target, from the bench (gateway/bench)
	CPURequest             float64 // CPUs the pod asked for (STRATUM_CPU_REQUEST_MILLICORES): its capacity without a CPU limit
	MaxRPS                 int     // admit at most this many requests per second; 0: no limit
	MaxRPSAuto             bool    // the limit is the gateway's capacity: CPUs × CapacityPerCPU
	MaxRequestBytes        int64
	MaxAudioBytes          int64         // a transcription's body (ADR-0018)
	UpstreamHeaderTimeout  time.Duration // time to first byte from the provider
	UpstreamConnectTimeout time.Duration // time to connect to the provider (DNS and TCP)
	StreamIdleTimeout      time.Duration // max silence between upstream chunks
	GuardStreamChars       int           // characters of a streamed answer checked at a time (ADR-0024)
	PIIEnabled             bool
	PromptCache            bool // ask providers to cache the prompt (proxy/cache.go)
	ProviderSignals        bool // the gateway's own signal by latency (proxy/latency.go, ADR-0033)
	PIICacheEntries        int  // strings whose PII/DLP scan is kept, per generation (pii/cache.go); 0: off
	CORSAllowedOrigins     []string

	// Provider failures (ADR-0010)
	UpstreamRetries      int           // retries before the first byte; 0 = off
	UpstreamRetryMaxWait time.Duration // total wait between tries of one request
	RetryBudgetRatio     float64       // retries allowed per request, on average
	BreakerThreshold     int           // failures in a row that open a provider's breaker; 0 = off
	BreakerCooldown      time.Duration // how long it stays open before a probe

	// External decision services (ADR-0014). None: off.
	DecisionURLs       []string
	DecisionToken      string        // bearer token sent to them
	DecisionTimeout    time.Duration // per check, all services at once
	DecisionFailClosed bool          // a service that does not answer refuses the request
	// MCP tool calls: their own wait, and closed unless said otherwise (a
	// tool acts; an approval rule skipped because the guard was slow is no
	// rule).
	DecisionToolTimeout  time.Duration
	DecisionToolFailOpen bool
	// DecisionToolArguments: MCP tool calls go to the services with their
	// arguments, not only their hash (ADR-0017).
	DecisionToolArguments bool

	// Where each request came from, in its usage record: the client's
	// address and User-Agent (STRATUM_RECORD_CLIENT, on by default).
	// X-Forwarded-For is believed only from these proxies
	// (STRATUM_TRUSTED_PROXIES: addresses or CIDRs, comma separated).
	RecordClient   bool
	TrustedProxies []netip.Prefix

	// Agents' reports of a problem (ADR-0021): POST /v1/stratum/incidents
	// goes to {IncidentsURL}/api/internal/incidents (Stratum Enterprise)
	// with IncidentsToken as bearer. Empty: the endpoint answers 404.
	IncidentsURL   string
	IncidentsToken string

	// An outside source of provider signals (proxy/external.go, ADR-0033):
	// polled every SignalInterval at SignalURL with SignalToken as bearer;
	// with a token it may also push to the admin listener. Both empty: none.
	SignalURL      string
	SignalToken    string
	SignalInterval time.Duration
	SignalTimeout  time.Duration

	// Traces (ADR-0013), from the standard OpenTelemetry variables. An empty
	// TracesEndpoint: no spans; the client's traceparent is still passed on
	// to the provider unless TracePropagation is off.
	TracesEndpoint   string
	TracesHeaders    map[string]string
	TracesSampler    trace.Sampler
	TracesResource   []trace.Attr
	TracesTimeout    time.Duration
	TracesQueue      int
	TracesBatch      int
	TracesInterval   time.Duration
	TracePropagation bool

	// Metrics pushed to an OpenTelemetry collector (OTLP/HTTP, JSON), the
	// same /metrics serves (internal/otlpmetrics). Empty MetricsEndpoint:
	// only /metrics, for Prometheus to scrape.
	MetricsEndpoint string
	MetricsHeaders  map[string]string
	MetricsResource [][2]string
	MetricsInterval time.Duration
	MetricsTimeout  time.Duration

	// Shared quota store (optional). Empty ValkeyURL means local counters.
	ValkeyURL         string
	ValkeyPassword    string // overrides the password in ValkeyURL
	ValkeyCAFile      string // PEM bundle trusted for rediss:// instead of the system roots
	ValkeyRootCAs     *x509.CertPool
	ValkeyKeyPrefix   string
	QuotaSyncInterval time.Duration
	QuotaStaleAfter   time.Duration
	QuotaFailClosed   bool

	// Lifecycle
	DrainDelay      time.Duration // readiness fails this long before we stop accepting
	ShutdownTimeout time.Duration // max wait for in-flight requests (streams) to finish

	LogLevel string
}

// FromEnv builds a Config from the process environment.
func FromEnv() (*Config, error) { return Load(os.Getenv) }

// Load builds a Config from an environment lookup function.
func Load(getenv func(string) string) (*Config, error) {
	e := &env{get: getenv}
	c := &Config{
		ListenAddr: e.str("STRATUM_LISTEN_ADDR", ":20128"),
		AdminAddr:  e.str("STRATUM_ADMIN_ADDR", ":9090"),

		CPURL:              strings.TrimRight(e.str("STRATUM_CP_URL", ""), "/"),
		SyncToken:          e.str("STRATUM_SYNC_TOKEN", ""),
		InstanceID:         e.str("STRATUM_INSTANCE_ID", ""),
		SyncInterval:       e.dur("STRATUM_SYNC_INTERVAL", 30*time.Second),
		FullResyncInterval: e.dur("STRATUM_FULL_RESYNC_INTERVAL", 10*time.Minute),
		UsagePush:          e.bool("STRATUM_USAGE_PUSH", true),
		UsageInterval:      e.dur("STRATUM_USAGE_INTERVAL", 10*time.Second),
		UsageBuffer:        e.int("STRATUM_USAGE_BUFFER", 100000),
		MCPCatalogInterval: e.dur("STRATUM_MCP_CATALOG_INTERVAL", 10*time.Minute),
		CPClientCert:       e.str("STRATUM_CP_CLIENT_CERT", ""),
		CPClientKey:        e.str("STRATUM_CP_CLIENT_KEY", ""),
		CPCAFile:           e.str("STRATUM_CP_CA_FILE", ""),

		ConfigFile: e.str("STRATUM_CONFIG_FILE", ""),

		SnapshotPath:             e.str("STRATUM_SNAPSHOT_PATH", "/var/lib/stratum/snapshot.bin"),
		SnapshotMaxDropRatio:     e.float("STRATUM_SNAPSHOT_MAX_DROP_RATIO", 0.5),
		SnapshotGuardMinKeys:     e.int("STRATUM_SNAPSHOT_GUARD_MIN_KEYS", 10),
		SnapshotShared:           e.bool("STRATUM_SNAPSHOT_SHARED", true),
		SnapshotBootstrapTimeout: e.dur("STRATUM_SNAPSHOT_BOOTSTRAP_TIMEOUT", 10*time.Second),

		MaxInflight:            e.int("STRATUM_MAX_INFLIGHT", 1024),
		CapacityPerCPU:         e.float("STRATUM_CAPACITY_RPS_PER_CPU", 1000),
		CPURequest:             float64(e.int("STRATUM_CPU_REQUEST_MILLICORES", 0)) / 1000,
		MaxRequestBytes:        int64(e.int("STRATUM_MAX_REQUEST_BYTES", 10<<20)),
		MaxAudioBytes:          int64(e.int("STRATUM_MAX_AUDIO_BYTES", 25<<20)),
		UpstreamHeaderTimeout:  e.dur("STRATUM_UPSTREAM_HEADER_TIMEOUT", 120*time.Second),
		UpstreamConnectTimeout: e.dur("STRATUM_UPSTREAM_CONNECT_TIMEOUT", 5*time.Second),
		StreamIdleTimeout:      e.dur("STRATUM_STREAM_IDLE_TIMEOUT", 60*time.Second),
		GuardStreamChars:       e.int("STRATUM_GUARDRAIL_STREAM_CHARS", 500),
		PIIEnabled:             e.bool("STRATUM_PII_ENABLED", true),
		PromptCache:            e.bool("STRATUM_PROMPT_CACHE", true),
		ProviderSignals:        e.bool("STRATUM_PROVIDER_SIGNALS", true),
		PIICacheEntries:        e.int("STRATUM_PII_CACHE_ENTRIES", 8192),
		CORSAllowedOrigins:     e.list("STRATUM_CORS_ALLOWED_ORIGINS"),
		UpstreamRetries:        e.int("STRATUM_UPSTREAM_RETRIES", 2),
		UpstreamRetryMaxWait:   e.dur("STRATUM_UPSTREAM_RETRY_MAX_WAIT", 5*time.Second),
		RetryBudgetRatio:       e.float("STRATUM_RETRY_BUDGET_RATIO", 0.2),
		BreakerThreshold:       e.int("STRATUM_BREAKER_THRESHOLD", 5),
		BreakerCooldown:        e.dur("STRATUM_BREAKER_COOLDOWN", 30*time.Second),
		DecisionURLs:           e.list("STRATUM_DECISION_URLS"),
		DecisionToken:          e.str("STRATUM_DECISION_TOKEN", ""),
		DecisionTimeout:        e.dur("STRATUM_DECISION_TIMEOUT", 200*time.Millisecond),
		DecisionToolArguments:  e.bool("STRATUM_DECISION_TOOL_ARGUMENTS", false),
		RecordClient:           e.bool("STRATUM_RECORD_CLIENT", true),
		TrustedProxies:         e.prefixes("STRATUM_TRUSTED_PROXIES"),
		IncidentsURL:           strings.TrimRight(e.str("STRATUM_INCIDENTS_URL", ""), "/"),
		SignalURL:              e.str("STRATUM_SIGNAL_URL", ""),
		SignalToken:            e.str("STRATUM_SIGNAL_TOKEN", ""),
		SignalInterval:         e.dur("STRATUM_SIGNAL_INTERVAL", 5*time.Second),
		SignalTimeout:          e.dur("STRATUM_SIGNAL_TIMEOUT", 2*time.Second),
		IncidentsToken:         e.str("STRATUM_INCIDENTS_TOKEN", ""),
		DecisionToolTimeout:    e.dur("STRATUM_DECISION_TOOL_TIMEOUT", time.Second),

		ValkeyURL:         e.str("STRATUM_VALKEY_URL", ""),
		ValkeyPassword:    e.str("STRATUM_VALKEY_PASSWORD", ""),
		ValkeyCAFile:      e.str("STRATUM_VALKEY_CA_FILE", ""),
		ValkeyKeyPrefix:   e.str("STRATUM_VALKEY_KEY_PREFIX", "stratum"),
		QuotaSyncInterval: e.dur("STRATUM_QUOTA_SYNC_INTERVAL", time.Second),
		QuotaStaleAfter:   e.dur("STRATUM_QUOTA_STALE_AFTER", 30*time.Second),

		DrainDelay:      e.dur("STRATUM_DRAIN_DELAY", 5*time.Second),
		ShutdownTimeout: e.dur("STRATUM_SHUTDOWN_TIMEOUT", 10*time.Minute),

		LogLevel: strings.ToLower(e.str("STRATUM_LOG_LEVEL", "info")),
	}

	if c.UpstreamConnectTimeout < 100*time.Millisecond || c.UpstreamConnectTimeout > time.Minute {
		e.fail("STRATUM_UPSTREAM_CONNECT_TIMEOUT must be between 100ms and 1m")
	}
	if c.IncidentsURL != "" {
		if u, err := url.Parse(c.IncidentsURL); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			e.fail("STRATUM_INCIDENTS_URL must be an http(s) URL (Stratum Enterprise's address)")
		}
	}
	if c.SignalURL != "" {
		if u, err := url.Parse(c.SignalURL); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			e.fail("STRATUM_SIGNAL_URL must be an http(s) URL")
		}
	}
	if c.SignalInterval < time.Second || c.SignalInterval > 10*time.Minute {
		e.fail("STRATUM_SIGNAL_INTERVAL must be between 1s and 10m")
	}
	if c.SignalTimeout < 100*time.Millisecond || c.SignalTimeout > c.SignalInterval {
		e.fail("STRATUM_SIGNAL_TIMEOUT must be between 100ms and STRATUM_SIGNAL_INTERVAL")
	}
	if c.UpstreamRetries < 0 || c.UpstreamRetries > 5 {
		e.fail("STRATUM_UPSTREAM_RETRIES must be between 0 and 5")
	}
	if c.RetryBudgetRatio < 0 || c.RetryBudgetRatio > 1 {
		e.fail("STRATUM_RETRY_BUDGET_RATIO must be between 0 and 1")
	}
	if c.BreakerThreshold < 0 {
		e.fail("STRATUM_BREAKER_THRESHOLD must not be negative (0 turns the breaker off)")
	}
	if c.BreakerCooldown < time.Second {
		e.fail("STRATUM_BREAKER_COOLDOWN must be at least 1s")
	}
	if c.GuardStreamChars < 50 || c.GuardStreamChars > 20000 {
		e.fail("STRATUM_GUARDRAIL_STREAM_CHARS must be between 50 and 20000")
	}
	c.validateDecision(e)
	c.loadTraces(e)
	c.loadMetricsExport(e)

	if k := e.str("STRATUM_SNAPSHOT_KEY", ""); k != "" {
		key, err := hex.DecodeString(k)
		if err != nil || len(key) != 32 {
			e.fail("STRATUM_SNAPSHOT_KEY must be 64 hex characters (32 bytes); generate one with: openssl rand -hex 32")
		} else {
			c.SnapshotKey = key
		}
	}

	switch {
	case c.CPURL != "" && c.ConfigFile != "":
		e.fail("set either STRATUM_CP_URL or STRATUM_CONFIG_FILE, not both")
	case c.CPURL != "":
		c.Mode = ModeControlPlane
		c.validateControlPlane(e)
	case c.ConfigFile != "":
		c.Mode = ModeStatic
		if c.CPClientCert != "" || c.CPClientKey != "" || c.CPCAFile != "" {
			e.fail("STRATUM_CP_CLIENT_CERT, STRATUM_CP_CLIENT_KEY and STRATUM_CP_CA_FILE need STRATUM_CP_URL")
		}
	default:
		e.fail("no configuration source: set STRATUM_CP_URL (control plane) or STRATUM_CONFIG_FILE (standalone)")
	}

	if c.MaxInflight < 1 {
		e.fail("STRATUM_MAX_INFLIGHT must be >= 1")
	}
	if c.MaxRequestBytes < 1024 {
		e.fail("STRATUM_MAX_REQUEST_BYTES must be >= 1024")
	}
	if c.MaxAudioBytes < 1024 || c.MaxAudioBytes > 200<<20 {
		e.fail("STRATUM_MAX_AUDIO_BYTES must be between 1024 and 200 MiB")
	}
	if c.SnapshotMaxDropRatio <= 0 || c.SnapshotMaxDropRatio > 1 {
		e.fail("STRATUM_SNAPSHOT_MAX_DROP_RATIO must be in (0, 1]")
	}
	switch mode := strings.ToLower(e.str("STRATUM_QUOTA_FAIL_MODE", "open")); mode {
	case "open":
	case "closed":
		c.QuotaFailClosed = true
	default:
		e.fail("STRATUM_QUOTA_FAIL_MODE must be open or closed")
	}
	if c.ValkeyURL != "" {
		vo, err := valkey.ParseURL(c.ValkeyURL)
		if err != nil {
			// Never echo the URL: it may carry a password.
			e.fail("STRATUM_VALKEY_URL: " + err.Error())
		}
		if c.ValkeyCAFile != "" {
			if err == nil && vo.TLS == nil {
				e.fail("STRATUM_VALKEY_CA_FILE needs a TLS URL in STRATUM_VALKEY_URL (rediss:// or valkeys://)")
			} else if pool, err := loadCAs(c.ValkeyCAFile); err != nil {
				e.fail("STRATUM_VALKEY_CA_FILE: " + err.Error())
			} else {
				c.ValkeyRootCAs = pool
			}
		}
		if c.QuotaSyncInterval < 100*time.Millisecond || c.QuotaSyncInterval > time.Minute {
			e.fail("STRATUM_QUOTA_SYNC_INTERVAL must be between 100ms and 1m")
		}
		if c.QuotaStaleAfter < 2*c.QuotaSyncInterval {
			e.fail("STRATUM_QUOTA_STALE_AFTER must be at least twice STRATUM_QUOTA_SYNC_INTERVAL")
		}
	} else {
		if c.QuotaFailClosed {
			e.fail("STRATUM_QUOTA_FAIL_MODE=closed needs STRATUM_VALKEY_URL")
		}
		if c.ValkeyCAFile != "" {
			e.fail("STRATUM_VALKEY_CA_FILE needs STRATUM_VALKEY_URL")
		}
	}
	switch c.LogLevel {
	case "debug", "info", "warn", "error":
	default:
		e.fail("STRATUM_LOG_LEVEL must be debug, info, warn or error")
	}

	switch v := strings.TrimSpace(getenv("STRATUM_MAX_RPS")); v {
	case "", "0", "off":
	case "auto":
		c.MaxRPSAuto = true
	default:
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			e.fail("STRATUM_MAX_RPS: a number of requests per second, 0 or auto")
		}
		c.MaxRPS = n
	}
	if c.CapacityPerCPU <= 0 {
		e.fail("STRATUM_CAPACITY_RPS_PER_CPU must be positive")
	}
	if len(e.errs) > 0 {
		return nil, errors.Join(e.errs...)
	}
	return c, nil
}

func (c *Config) validateControlPlane(e *env) {
	u, err := url.Parse(c.CPURL)
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
		e.fail("STRATUM_CP_URL must be an absolute http(s) URL")
		return
	}
	// Provider credentials travel on this channel. Plain HTTP is only for
	// local development and has to be asked for explicitly.
	if u.Scheme == "http" && !e.bool("STRATUM_CP_ALLOW_HTTP", false) {
		e.fail("STRATUM_CP_URL uses plain http; provider keys travel on this channel. Use https, or set STRATUM_CP_ALLOW_HTTP=true for local development")
	}
	if c.SyncToken == "" {
		e.fail("STRATUM_SYNC_TOKEN is required with STRATUM_CP_URL")
	}
	if c.InstanceID == "" {
		e.fail("STRATUM_INSTANCE_ID is required with STRATUM_CP_URL")
	}
	if c.SnapshotBootstrapTimeout < 0 {
		e.fail("STRATUM_SNAPSHOT_BOOTSTRAP_TIMEOUT must not be negative")
	}
	if c.SyncInterval < time.Second {
		e.fail("STRATUM_SYNC_INTERVAL must be >= 1s")
	}
	if c.UsageInterval < time.Second || c.UsageInterval > 5*time.Minute {
		e.fail("STRATUM_USAGE_INTERVAL must be between 1s and 5m")
	}
	if c.UsageBuffer < 1000 {
		e.fail("STRATUM_USAGE_BUFFER must be at least 1000")
	}
	if c.MCPCatalogInterval != 0 && (c.MCPCatalogInterval < time.Minute || c.MCPCatalogInterval > 24*time.Hour) {
		e.fail("STRATUM_MCP_CATALOG_INTERVAL must be 0 (off) or between 1m and 24h")
	}
	c.validateControlPlaneTLS(e, u.Scheme)
}

// validateControlPlaneTLS checks the gateway's certificate for the control
// plane and the roots it trusts there (ADR-0029). Both are read now, so a
// wrong path or a key that does not match fails at boot.
func (c *Config) validateControlPlaneTLS(e *env, scheme string) {
	if (c.CPClientCert == "") != (c.CPClientKey == "") {
		e.fail("STRATUM_CP_CLIENT_CERT and STRATUM_CP_CLIENT_KEY go together: set both or neither")
		return
	}
	if (c.CPClientCert != "" || c.CPCAFile != "") && scheme != "https" {
		e.fail("STRATUM_CP_CLIENT_CERT and STRATUM_CP_CA_FILE need an https STRATUM_CP_URL")
		return
	}
	if c.CPClientCert != "" {
		if _, err := tls.LoadX509KeyPair(c.CPClientCert, c.CPClientKey); err != nil {
			e.fail("STRATUM_CP_CLIENT_CERT / STRATUM_CP_CLIENT_KEY: " + err.Error())
		}
	}
	if c.CPCAFile != "" {
		if pool, err := loadCAs(c.CPCAFile); err != nil {
			e.fail("STRATUM_CP_CA_FILE: " + err.Error())
		} else {
			c.CPRootCAs = pool
		}
	}
}

// UsagePushEnabled reports whether per-request usage is sent to the control
// plane (ADR-0009). Static mode has no control plane to send it to.
func (c *Config) UsagePushEnabled() bool { return c.Mode == ModeControlPlane && c.UsagePush }

// MCPCatalogEnabled reports whether the MCP servers' tools are listed and
// reported to the control plane (ADR-0016).
func (c *Config) MCPCatalogEnabled() bool {
	return c.Mode == ModeControlPlane && c.MCPCatalogInterval > 0
}

// PersistenceEnabled reports whether snapshots are written to disk.
func (c *Config) PersistenceEnabled() bool { return c.SnapshotKey != nil && c.SnapshotPath != "" }

// SharedSnapshotEnabled reports whether gateways keep an encrypted copy of
// the snapshot in Valkey and can start from it (ADR-0008).
func (c *Config) SharedSnapshotEnabled() bool {
	return c.Mode == ModeControlPlane && c.SnapshotShared && c.ValkeyURL != "" && c.SnapshotKey != nil
}

type env struct {
	get  func(string) string
	errs []error
}

// loadCAs reads a PEM bundle of CA certificates, such as the ones a managed
// Valkey service issues per instance (several during a CA rotation).
func loadCAs(path string) (*x509.CertPool, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	pool := x509.NewCertPool()
	n := 0
	for {
		var block *pem.Block
		block, data = pem.Decode(data)
		if block == nil {
			break
		}
		if block.Type != "CERTIFICATE" {
			continue
		}
		cert, err := x509.ParseCertificate(block.Bytes)
		if err != nil {
			return nil, fmt.Errorf("certificate %d: %w", n+1, err)
		}
		pool.AddCert(cert)
		n++
	}
	if n == 0 {
		return nil, errors.New("no PEM certificates in the file")
	}
	return pool, nil
}

func (e *env) fail(msg string) { e.errs = append(e.errs, errors.New(msg)) }

func (e *env) str(k, def string) string {
	if v := strings.TrimSpace(e.get(k)); v != "" {
		return v
	}
	return def
}

func (e *env) int(k string, def int) int {
	v := e.str(k, "")
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		e.fail(fmt.Sprintf("%s: %q is not an integer", k, v))
		return def
	}
	return n
}

func (e *env) float(k string, def float64) float64 {
	v := e.str(k, "")
	if v == "" {
		return def
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil {
		e.fail(fmt.Sprintf("%s: %q is not a number", k, v))
		return def
	}
	return f
}

func (e *env) bool(k string, def bool) bool {
	v := e.str(k, "")
	if v == "" {
		return def
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		e.fail(fmt.Sprintf("%s: %q is not a boolean", k, v))
		return def
	}
	return b
}

// dur accepts Go durations ("30s", "10m") or a bare number of seconds.
func (e *env) dur(k string, def time.Duration) time.Duration {
	v := e.str(k, "")
	if v == "" {
		return def
	}
	if n, err := strconv.Atoi(v); err == nil {
		return time.Duration(n) * time.Second
	}
	d, err := time.ParseDuration(v)
	if err != nil || d < 0 {
		e.fail(fmt.Sprintf("%s: %q is not a duration (e.g. 30s, 5m)", k, v))
		return def
	}
	return d
}

// prefixes takes addresses (a single host) or CIDRs, comma separated.
func (e *env) prefixes(k string) []netip.Prefix {
	var out []netip.Prefix
	for _, v := range e.list(k) {
		if p, err := netip.ParsePrefix(v); err == nil {
			out = append(out, p.Masked())
		} else if a, err := netip.ParseAddr(v); err == nil {
			out = append(out, netip.PrefixFrom(a.Unmap(), a.Unmap().BitLen()))
		} else {
			e.fail(fmt.Sprintf("%s: %q is not an address or a CIDR", k, v))
		}
	}
	return out
}

func (e *env) list(k string) []string {
	var out []string
	for _, p := range strings.Split(e.str(k, ""), ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// validateDecision checks the external decision services (ADR-0014): up to
// four http(s) base URLs, a timeout between 10ms and 5s, and the fail mode;
// for MCP tool calls, their own timeout (up to 10s) and fail mode.
func (c *Config) validateDecision(e *env) {
	switch strings.ToLower(e.str("STRATUM_DECISION_FAIL", "open")) {
	case "open":
	case "closed":
		c.DecisionFailClosed = true
	default:
		e.fail("STRATUM_DECISION_FAIL must be open or closed")
	}
	switch strings.ToLower(e.str("STRATUM_DECISION_TOOL_FAIL", "closed")) {
	case "closed":
	case "open":
		c.DecisionToolFailOpen = true
	default:
		e.fail("STRATUM_DECISION_TOOL_FAIL must be open or closed")
	}
	if len(c.DecisionURLs) > 4 {
		e.fail("STRATUM_DECISION_URLS takes at most 4 services")
	}
	for i, raw := range c.DecisionURLs {
		u, err := url.Parse(raw)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
			e.fail(fmt.Sprintf("STRATUM_DECISION_URLS: %q is not an http(s) base URL", raw))
			continue
		}
		c.DecisionURLs[i] = strings.TrimRight(raw, "/")
	}
	if c.DecisionTimeout < 10*time.Millisecond || c.DecisionTimeout > 5*time.Second {
		e.fail("STRATUM_DECISION_TIMEOUT must be between 10ms and 5s")
	}
	if c.DecisionToolTimeout < 10*time.Millisecond || c.DecisionToolTimeout > 10*time.Second {
		e.fail("STRATUM_DECISION_TOOL_TIMEOUT must be between 10ms and 10s")
	}
}

// loadTraces reads the OpenTelemetry SDK's variables the gateway honours
// (ADR-0013): the OTLP endpoint (http/json only: the gateway has no
// protobuf or gRPC), its headers and timeout, the sampler, the service name
// and resource attributes, and the batch span processor's sizes.
func (c *Config) loadTraces(e *env) {
	c.TracePropagation = e.bool("STRATUM_TRACE_PROPAGATION", true)
	exporter := strings.ToLower(e.str("OTEL_TRACES_EXPORTER", "otlp"))
	if exporter != "otlp" && exporter != "none" {
		e.fail("OTEL_TRACES_EXPORTER must be otlp or none")
	}
	endpoint := e.str("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "")
	if endpoint == "" {
		if base := strings.TrimRight(e.str("OTEL_EXPORTER_OTLP_ENDPOINT", ""), "/"); base != "" {
			endpoint = base + "/v1/traces"
		}
	}
	if exporter == "none" || endpoint == "" {
		return
	}
	if u, err := url.Parse(endpoint); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		e.fail(fmt.Sprintf("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: %q is not an http(s) URL", endpoint))
		return
	}
	proto := strings.ToLower(e.str("OTEL_EXPORTER_OTLP_TRACES_PROTOCOL", e.str("OTEL_EXPORTER_OTLP_PROTOCOL", "http/json")))
	if proto != "http/json" {
		e.fail(fmt.Sprintf("OTEL_EXPORTER_OTLP_PROTOCOL: %q is not supported; the gateway sends http/json (a collector takes it on its OTLP/HTTP port, 4318)", proto))
	}
	c.TracesEndpoint = endpoint
	c.TracesHeaders = map[string]string{}
	for k, v := range pairs(e, "OTEL_EXPORTER_OTLP_HEADERS") {
		c.TracesHeaders[k] = v
	}
	for k, v := range pairs(e, "OTEL_EXPORTER_OTLP_TRACES_HEADERS") {
		c.TracesHeaders[k] = v
	}
	var err error
	if c.TracesSampler, err = trace.ParseSampler(e.str("OTEL_TRACES_SAMPLER", ""), e.str("OTEL_TRACES_SAMPLER_ARG", "")); err != nil {
		e.fail(err.Error())
	}
	for _, kv := range resource(e) {
		c.TracesResource = append(c.TracesResource, trace.Attr{Key: kv[0], Value: kv[1]})
	}
	c.TracesTimeout = e.millis("OTEL_EXPORTER_OTLP_TRACES_TIMEOUT", e.millis("OTEL_EXPORTER_OTLP_TIMEOUT", 10*time.Second))
	c.TracesQueue = e.int("OTEL_BSP_MAX_QUEUE_SIZE", 2048)
	c.TracesBatch = e.int("OTEL_BSP_MAX_EXPORT_BATCH_SIZE", 512)
	c.TracesInterval = e.millis("OTEL_BSP_SCHEDULE_DELAY", 5*time.Second)
	if c.TracesQueue < 1 || c.TracesBatch < 1 || c.TracesBatch > c.TracesQueue {
		e.fail("OTEL_BSP_MAX_EXPORT_BATCH_SIZE must be between 1 and OTEL_BSP_MAX_QUEUE_SIZE")
	}
	if c.TracesTimeout <= 0 || c.TracesInterval <= 0 {
		e.fail("OTEL_EXPORTER_OTLP_TIMEOUT and OTEL_BSP_SCHEDULE_DELAY must be positive (milliseconds)")
	}
}

// resource is OTEL_RESOURCE_ATTRIBUTES with OTEL_SERVICE_NAME (default
// stratum-gateway), sorted by key: the same for traces and metrics.
func resource(e *env) [][2]string {
	res := pairs(e, "OTEL_RESOURCE_ATTRIBUTES")
	if name := e.str("OTEL_SERVICE_NAME", ""); name != "" {
		res["service.name"] = name
	}
	if res["service.name"] == "" {
		res["service.name"] = "stratum-gateway"
	}
	keys := make([]string, 0, len(res))
	for k := range res {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	out := make([][2]string, 0, len(keys))
	for _, k := range keys {
		out = append(out, [2]string{k, res[k]})
	}
	return out
}

// loadMetricsExport reads the OpenTelemetry SDK's variables for metrics.
// Unlike the SDKs, pushing them is asked for: OTEL_EXPORTER_OTLP_METRICS_ENDPOINT,
// or OTEL_METRICS_EXPORTER=otlp with OTEL_EXPORTER_OTLP_ENDPOINT (plus
// /v1/metrics). A collector set up for traces alone would refuse them every
// minute. http/json only; its headers, OTEL_METRIC_EXPORT_INTERVAL (60 s)
// and OTEL_METRIC_EXPORT_TIMEOUT (30 s).
func (c *Config) loadMetricsExport(e *env) {
	exporter := strings.ToLower(e.str("OTEL_METRICS_EXPORTER", ""))
	if exporter != "" && exporter != "otlp" && exporter != "none" && exporter != "prometheus" {
		e.fail("OTEL_METRICS_EXPORTER must be otlp, prometheus or none")
	}
	endpoint := e.str("OTEL_EXPORTER_OTLP_METRICS_ENDPOINT", "")
	if endpoint == "" && exporter == "otlp" {
		if base := strings.TrimRight(e.str("OTEL_EXPORTER_OTLP_ENDPOINT", ""), "/"); base != "" {
			endpoint = base + "/v1/metrics"
		}
	}
	// prometheus or none: only /metrics, which is always there.
	if exporter == "none" || exporter == "prometheus" || endpoint == "" {
		return
	}
	if u, err := url.Parse(endpoint); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		e.fail(fmt.Sprintf("OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: %q is not an http(s) URL", endpoint))
		return
	}
	proto := strings.ToLower(e.str("OTEL_EXPORTER_OTLP_METRICS_PROTOCOL", e.str("OTEL_EXPORTER_OTLP_PROTOCOL", "http/json")))
	if proto != "http/json" {
		e.fail(fmt.Sprintf("OTEL_EXPORTER_OTLP_PROTOCOL: %q is not supported; the gateway sends http/json (a collector takes it on its OTLP/HTTP port, 4318)", proto))
	}
	c.MetricsEndpoint = endpoint
	c.MetricsHeaders = map[string]string{}
	for k, v := range pairs(e, "OTEL_EXPORTER_OTLP_HEADERS") {
		c.MetricsHeaders[k] = v
	}
	for k, v := range pairs(e, "OTEL_EXPORTER_OTLP_METRICS_HEADERS") {
		c.MetricsHeaders[k] = v
	}
	c.MetricsResource = resource(e)
	c.MetricsInterval = e.millis("OTEL_METRIC_EXPORT_INTERVAL", 60*time.Second)
	c.MetricsTimeout = e.millis("OTEL_METRIC_EXPORT_TIMEOUT", e.millis("OTEL_EXPORTER_OTLP_METRICS_TIMEOUT", 30*time.Second))
	if c.MetricsInterval < time.Second || c.MetricsTimeout <= 0 {
		e.fail("OTEL_METRIC_EXPORT_INTERVAL must be at least 1000 (milliseconds) and OTEL_METRIC_EXPORT_TIMEOUT positive")
	}
}

// pairs reads variable k as "k1=v1,k2=v2" with percent-encoded values
// (W3C Baggage style, as OTEL_EXPORTER_OTLP_HEADERS and
// OTEL_RESOURCE_ATTRIBUTES use it). Errors never echo a value: headers
// carry tokens.
func pairs(e *env, k string) map[string]string {
	out := map[string]string{}
	for i, p := range strings.Split(e.str(k, ""), ",") {
		if p = strings.TrimSpace(p); p == "" {
			continue
		}
		name, v, ok := strings.Cut(p, "=")
		name = strings.TrimSpace(name)
		if !ok || name == "" {
			e.fail(fmt.Sprintf("%s: entry %d is not key=value", k, i+1))
			continue
		}
		if dv, err := url.PathUnescape(strings.TrimSpace(v)); err == nil {
			v = dv
		}
		out[name] = strings.TrimSpace(v)
	}
	return out
}

// millis reads a whole number of milliseconds, the unit of the
// OpenTelemetry variables.
func (e *env) millis(k string, def time.Duration) time.Duration {
	v := e.str(k, "")
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 0 {
		e.fail(fmt.Sprintf("%s: %q is not a number of milliseconds", k, v))
		return def
	}
	return time.Duration(n) * time.Millisecond
}

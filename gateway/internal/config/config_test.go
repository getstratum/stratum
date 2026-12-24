package config

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func envOf(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func TestControlPlaneMode(t *testing.T) {
	c, err := Load(envOf(map[string]string{
		"STRATUM_CP_URL":        "https://cp.example.com/",
		"STRATUM_SYNC_TOKEN":    "dp_sync_x",
		"STRATUM_INSTANCE_ID":   "dp_1",
		"STRATUM_SYNC_INTERVAL": "15",
		"STRATUM_SNAPSHOT_KEY":  strings.Repeat("ab", 32),
	}))
	if err != nil {
		t.Fatal(err)
	}
	if c.Mode != ModeControlPlane || c.CPURL != "https://cp.example.com" {
		t.Fatalf("mode/url: %+v", c)
	}
	if c.SyncInterval != 15*time.Second {
		t.Fatalf("bare seconds not accepted: %v", c.SyncInterval)
	}
	if !c.PersistenceEnabled() {
		t.Fatal("persistence should be on with a key")
	}
	if !c.UsagePushEnabled() || c.UsageInterval != 10*time.Second || c.UsageBuffer != 100000 {
		t.Fatalf("usage defaults: push=%v interval=%v buffer=%d", c.UsagePushEnabled(), c.UsageInterval, c.UsageBuffer)
	}
}

func TestUsageSettings(t *testing.T) {
	cp := func(extra map[string]string) map[string]string {
		m := map[string]string{
			"STRATUM_CP_URL": "https://cp.example.com", "STRATUM_SYNC_TOKEN": "dp_sync_x", "STRATUM_INSTANCE_ID": "dp_1",
		}
		for k, v := range extra {
			m[k] = v
		}
		return m
	}
	c, err := Load(envOf(cp(map[string]string{"STRATUM_USAGE_PUSH": "false"})))
	if err != nil || c.UsagePushEnabled() {
		t.Fatalf("STRATUM_USAGE_PUSH=false: err=%v enabled=%v", err, c != nil && c.UsagePushEnabled())
	}
	c, err = Load(envOf(map[string]string{"STRATUM_CONFIG_FILE": "/etc/stratum/stratum.json"}))
	if err != nil || c.UsagePushEnabled() {
		t.Fatalf("static mode has no control plane to report to: err=%v", err)
	}
	for name, env := range map[string]map[string]string{
		"interval too short": {"STRATUM_USAGE_INTERVAL": "100ms"},
		"interval too long":  {"STRATUM_USAGE_INTERVAL": "10m"},
		"buffer too small":   {"STRATUM_USAGE_BUFFER": "10"},
	} {
		if _, err := Load(envOf(cp(env))); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
}

func TestPlainHTTPControlPlaneNeedsOptIn(t *testing.T) {
	base := map[string]string{
		"STRATUM_CP_URL":      "http://cp:3000",
		"STRATUM_SYNC_TOKEN":  "t",
		"STRATUM_INSTANCE_ID": "i",
	}
	if _, err := Load(envOf(base)); err == nil || !strings.Contains(err.Error(), "plain http") {
		t.Fatalf("expected plain-http rejection, got %v", err)
	}
	base["STRATUM_CP_ALLOW_HTTP"] = "true"
	if _, err := Load(envOf(base)); err != nil {
		t.Fatal(err)
	}
}

func TestReportsEveryProblemAtOnce(t *testing.T) {
	_, err := Load(envOf(map[string]string{
		"STRATUM_CP_URL":       "https://cp",
		"STRATUM_SNAPSHOT_KEY": "short",
		"STRATUM_MAX_INFLIGHT": "zero",
	}))
	if err == nil {
		t.Fatal("expected errors")
	}
	for _, want := range []string{"SYNC_TOKEN", "INSTANCE_ID", "SNAPSHOT_KEY", "MAX_INFLIGHT"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("error does not mention %s: %v", want, err)
		}
	}
}

func TestNeedsExactlyOneSource(t *testing.T) {
	if _, err := Load(envOf(nil)); err == nil {
		t.Fatal("no source must fail")
	}
	if _, err := Load(envOf(map[string]string{
		"STRATUM_CP_URL": "https://cp", "STRATUM_CONFIG_FILE": "/etc/stratum.json",
	})); err == nil {
		t.Fatal("two sources must fail")
	}
	c, err := Load(envOf(map[string]string{"STRATUM_CONFIG_FILE": "/etc/stratum.json"}))
	if err != nil || c.Mode != ModeStatic {
		t.Fatalf("static mode: %v %+v", err, c)
	}
	if c.PersistenceEnabled() {
		t.Fatal("persistence must be off without a key")
	}
}

func TestSharedQuotaSettings(t *testing.T) {
	base := func(extra map[string]string) map[string]string {
		m := map[string]string{"STRATUM_CONFIG_FILE": "/etc/stratum/stratum.json"}
		for k, v := range extra {
			m[k] = v
		}
		return m
	}

	c, err := Load(envOf(base(nil)))
	if err != nil || c.ValkeyURL != "" || c.QuotaFailClosed {
		t.Fatalf("default must be local quotas, fail open: %+v %v", c, err)
	}

	c, err = Load(envOf(base(map[string]string{
		"STRATUM_VALKEY_URL":        "rediss://:pw@cache:6380/1",
		"STRATUM_QUOTA_FAIL_MODE":   "closed",
		"STRATUM_QUOTA_STALE_AFTER": "10s",
	})))
	if err != nil {
		t.Fatal(err)
	}
	if !c.QuotaFailClosed || c.QuotaSyncInterval != time.Second || c.QuotaStaleAfter != 10*time.Second {
		t.Fatalf("got %+v", c)
	}

	for name, env := range map[string]map[string]string{
		"bad scheme":            {"STRATUM_VALKEY_URL": "http://user:hunter2@cache"},
		"bad fail mode":         {"STRATUM_VALKEY_URL": "redis://cache", "STRATUM_QUOTA_FAIL_MODE": "maybe"},
		"closed without valkey": {"STRATUM_QUOTA_FAIL_MODE": "closed"},
		"interval too short":    {"STRATUM_VALKEY_URL": "redis://cache", "STRATUM_QUOTA_SYNC_INTERVAL": "10ms"},
		"stale below 2x":        {"STRATUM_VALKEY_URL": "redis://cache", "STRATUM_QUOTA_STALE_AFTER": "1s"},
	} {
		_, err := Load(envOf(base(env)))
		if err == nil {
			t.Errorf("%s: expected an error", name)
			continue
		}
		if strings.Contains(err.Error(), "hunter2") {
			t.Errorf("%s: error leaks the password: %v", name, err)
		}
	}
}

func TestSharedSnapshotSettings(t *testing.T) {
	base := func() map[string]string {
		return map[string]string{
			"STRATUM_CP_URL":       "https://cp.example.com",
			"STRATUM_SYNC_TOKEN":   "t",
			"STRATUM_INSTANCE_ID":  "dp_1",
			"STRATUM_VALKEY_URL":   "redis://valkey:6379/0",
			"STRATUM_SNAPSHOT_KEY": strings.Repeat("ab", 32),
		}
	}
	c, err := Load(envOf(base()))
	if err != nil {
		t.Fatal(err)
	}
	if !c.SharedSnapshotEnabled() || c.SnapshotBootstrapTimeout != 10*time.Second {
		t.Fatalf("Valkey + snapshot key should share the snapshot by default: %+v", c)
	}

	for name, change := range map[string]func(map[string]string){
		"opt-out":   func(m map[string]string) { m["STRATUM_SNAPSHOT_SHARED"] = "false" },
		"no Valkey": func(m map[string]string) { delete(m, "STRATUM_VALKEY_URL") },
		"no key":    func(m map[string]string) { delete(m, "STRATUM_SNAPSHOT_KEY") },
	} {
		m := base()
		change(m)
		c, err := Load(envOf(m))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if c.SharedSnapshotEnabled() {
			t.Fatalf("%s: shared snapshot should be off", name)
		}
	}

	m := base()
	m["STRATUM_SNAPSHOT_BOOTSTRAP_TIMEOUT"] = "-1s"
	if _, err := Load(envOf(m)); err == nil {
		t.Fatal("negative bootstrap timeout must be rejected")
	}
}

func TestValkeyCAFile(t *testing.T) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "test CA"},
		NotBefore: time.Now(), NotAfter: time.Now().Add(time.Hour),
		IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, key.Public(), key)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	write := func(name, content string) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}
	ca := string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
	good := write("ca.pem", ca+ca) // two CAs, as during a rotation
	base := func(extra map[string]string) map[string]string {
		m := map[string]string{"STRATUM_CONFIG_FILE": "/etc/stratum/stratum.json"}
		for k, v := range extra {
			m[k] = v
		}
		return m
	}

	c, err := Load(envOf(base(map[string]string{"STRATUM_VALKEY_URL": "rediss://10.0.0.5:6379/0", "STRATUM_VALKEY_CA_FILE": good})))
	if err != nil || c.ValkeyRootCAs == nil {
		t.Fatalf("CA file not loaded: %v", err)
	}

	for name, env := range map[string]map[string]string{
		"plain URL":     {"STRATUM_VALKEY_URL": "redis://10.0.0.5:6379/0", "STRATUM_VALKEY_CA_FILE": good},
		"no Valkey":     {"STRATUM_VALKEY_CA_FILE": good},
		"missing file":  {"STRATUM_VALKEY_URL": "rediss://h", "STRATUM_VALKEY_CA_FILE": filepath.Join(dir, "nope.pem")},
		"no PEM":        {"STRATUM_VALKEY_URL": "rediss://h", "STRATUM_VALKEY_CA_FILE": write("empty.pem", "not a certificate\n")},
		"broken cert":   {"STRATUM_VALKEY_URL": "rediss://h", "STRATUM_VALKEY_CA_FILE": write("bad.pem", "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n")},
		"password leak": {"STRATUM_VALKEY_URL": "redis://:hunter2@h", "STRATUM_VALKEY_CA_FILE": good},
	} {
		_, err := Load(envOf(base(env)))
		if err == nil {
			t.Errorf("%s: expected an error", name)
			continue
		}
		if strings.Contains(err.Error(), "hunter2") {
			t.Errorf("%s: error leaks the password: %v", name, err)
		}
	}
}

func TestControlPlaneTLS(t *testing.T) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "gateway-vm1"},
		NotBefore: time.Now(), NotAfter: time.Now().Add(time.Hour),
		IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageDigitalSignature,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, key.Public(), key)
	if err != nil {
		t.Fatal(err)
	}
	kder, _ := x509.MarshalECPrivateKey(key)
	other, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	oder, _ := x509.MarshalECPrivateKey(other)
	dir := t.TempDir()
	write := func(name string, b []byte) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, b, 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}
	crt := write("tls.crt", pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
	kf := write("tls.key", pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kder}))
	wrong := write("other.key", pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: oder}))
	cp := func(extra map[string]string) map[string]string {
		m := map[string]string{"STRATUM_CP_URL": "https://sync.example.com", "STRATUM_SYNC_TOKEN": "dp_sync_x", "STRATUM_INSTANCE_ID": "dp_1"}
		for k, v := range extra {
			m[k] = v
		}
		return m
	}

	c, err := Load(envOf(cp(map[string]string{"STRATUM_CP_CLIENT_CERT": crt, "STRATUM_CP_CLIENT_KEY": kf, "STRATUM_CP_CA_FILE": crt})))
	if err != nil {
		t.Fatal(err)
	}
	if c.CPClientCert != crt || c.CPClientKey != kf || c.CPRootCAs == nil {
		t.Fatalf("not read: %+v", c)
	}

	for name, env := range map[string]map[string]string{
		"cert without key": cp(map[string]string{"STRATUM_CP_CLIENT_CERT": crt}),
		"key without cert": cp(map[string]string{"STRATUM_CP_CLIENT_KEY": kf}),
		"another key":      cp(map[string]string{"STRATUM_CP_CLIENT_CERT": crt, "STRATUM_CP_CLIENT_KEY": wrong}),
		"missing file":     cp(map[string]string{"STRATUM_CP_CLIENT_CERT": filepath.Join(dir, "nope"), "STRATUM_CP_CLIENT_KEY": kf}),
		"CA not PEM":       cp(map[string]string{"STRATUM_CP_CA_FILE": kf}),
		"plain http": cp(map[string]string{"STRATUM_CP_URL": "http://cp:3000", "STRATUM_CP_ALLOW_HTTP": "true",
			"STRATUM_CP_CLIENT_CERT": crt, "STRATUM_CP_CLIENT_KEY": kf}),
		"static mode": {"STRATUM_CONFIG_FILE": "/etc/stratum/stratum.json", "STRATUM_CP_CA_FILE": crt},
	} {
		if _, err := Load(envOf(env)); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
}

func TestDecisionServices(t *testing.T) {
	base := map[string]string{"STRATUM_CONFIG_FILE": "/etc/stratum.yaml"}
	with := func(extra map[string]string) map[string]string {
		m := map[string]string{}
		for k, v := range base {
			m[k] = v
		}
		for k, v := range extra {
			m[k] = v
		}
		return m
	}
	c, err := Load(envOf(base))
	if err != nil || len(c.DecisionURLs) != 0 || c.DecisionTimeout != 200*time.Millisecond || c.DecisionFailClosed || c.DecisionToolArguments ||
		c.DecisionToolTimeout != time.Second || c.DecisionToolFailOpen {
		t.Fatalf("defaults: %+v %v", c, err)
	}
	c, err = Load(envOf(with(map[string]string{
		"STRATUM_DECISION_URLS":           "http://127.0.0.1:8090/, https://guard.svc:8443",
		"STRATUM_DECISION_TIMEOUT":        "150ms",
		"STRATUM_DECISION_FAIL":           "closed",
		"STRATUM_DECISION_TOKEN":          "tok",
		"STRATUM_DECISION_TOOL_ARGUMENTS": "true",
		"STRATUM_DECISION_TOOL_TIMEOUT":   "2s",
		"STRATUM_DECISION_TOOL_FAIL":      "open",
	})))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(c.DecisionURLs, " ") != "http://127.0.0.1:8090 https://guard.svc:8443" || c.DecisionTimeout != 150*time.Millisecond ||
		!c.DecisionFailClosed || c.DecisionToken != "tok" || !c.DecisionToolArguments || c.DecisionToolTimeout != 2*time.Second || !c.DecisionToolFailOpen {
		t.Fatalf("parsed: %+v", c)
	}
	for _, bad := range []map[string]string{
		{"STRATUM_DECISION_URLS": "guard:8090"},
		{"STRATUM_DECISION_URLS": "ftp://guard"},
		{"STRATUM_DECISION_URLS": "http://a,http://b,http://c,http://d,http://e"},
		{"STRATUM_DECISION_URLS": "http://a?x=1"},
		{"STRATUM_DECISION_TIMEOUT": "6s"},
		{"STRATUM_DECISION_TIMEOUT": "1ms"},
		{"STRATUM_DECISION_FAIL": "sometimes"},
		{"STRATUM_DECISION_TOOL_FAIL": "maybe"},
		{"STRATUM_DECISION_TOOL_TIMEOUT": "11s"},
	} {
		if _, err := Load(envOf(with(bad))); err == nil {
			t.Errorf("accepted %v", bad)
		}
	}
}

func TestTraces(t *testing.T) {
	base := map[string]string{"STRATUM_CONFIG_FILE": "/etc/stratum.yaml"}
	with := func(extra map[string]string) map[string]string {
		m := map[string]string{}
		for k, v := range base {
			m[k] = v
		}
		for k, v := range extra {
			m[k] = v
		}
		return m
	}
	c, err := Load(envOf(base))
	if err != nil || c.TracesEndpoint != "" || !c.TracePropagation {
		t.Fatalf("defaults: %+v %v", c, err)
	}
	c, err = Load(envOf(with(map[string]string{
		"OTEL_EXPORTER_OTLP_ENDPOINT":    "http://collector:4318/",
		"OTEL_EXPORTER_OTLP_HEADERS":     "Authorization=Bearer%20a+b/c==, x-tenant = acme",
		"OTEL_TRACES_SAMPLER":            "parentbased_traceidratio",
		"OTEL_TRACES_SAMPLER_ARG":        "0.25",
		"OTEL_RESOURCE_ATTRIBUTES":       "deployment.environment=prod,service.name=ignored",
		"OTEL_SERVICE_NAME":              "gw-eu",
		"OTEL_EXPORTER_OTLP_TIMEOUT":     "3000",
		"OTEL_BSP_MAX_QUEUE_SIZE":        "100",
		"OTEL_BSP_MAX_EXPORT_BATCH_SIZE": "10",
		"OTEL_BSP_SCHEDULE_DELAY":        "250",
		"STRATUM_TRACE_PROPAGATION":      "false",
	})))
	if err != nil {
		t.Fatal(err)
	}
	if c.TracesEndpoint != "http://collector:4318/v1/traces" || c.TracesHeaders["Authorization"] != "Bearer a+b/c==" ||
		c.TracesHeaders["x-tenant"] != "acme" || c.TracesSampler.Name != "parentbased_traceidratio" || c.TracesSampler.Ratio != 0.25 ||
		c.TracesTimeout != 3*time.Second || c.TracesQueue != 100 || c.TracesBatch != 10 || c.TracesInterval != 250*time.Millisecond ||
		c.TracePropagation {
		t.Fatalf("parsed: %+v", c)
	}
	if fmt.Sprint(c.TracesResource) != "[{deployment.environment prod} {service.name gw-eu}]" {
		t.Errorf("resource %v", c.TracesResource)
	}
	// The traces endpoint wins over the base one, as is.
	c, _ = Load(envOf(with(map[string]string{"OTEL_EXPORTER_OTLP_ENDPOINT": "http://a:4318", "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT": "https://b/otlp"})))
	if c.TracesEndpoint != "https://b/otlp" || fmt.Sprint(c.TracesResource) != "[{service.name stratum-gateway}]" {
		t.Errorf("traces endpoint %q, resource %v", c.TracesEndpoint, c.TracesResource)
	}
	c, _ = Load(envOf(with(map[string]string{"OTEL_EXPORTER_OTLP_ENDPOINT": "http://a:4318", "OTEL_TRACES_EXPORTER": "none"})))
	if c.TracesEndpoint != "" {
		t.Error("OTEL_TRACES_EXPORTER=none still exports")
	}
	for _, bad := range []map[string]string{
		{"OTEL_EXPORTER_OTLP_ENDPOINT": "collector:4318"},
		{"OTEL_EXPORTER_OTLP_ENDPOINT": "http://c:4318", "OTEL_EXPORTER_OTLP_PROTOCOL": "grpc"},
		{"OTEL_EXPORTER_OTLP_ENDPOINT": "http://c:4318", "OTEL_EXPORTER_OTLP_TRACES_PROTOCOL": "http/protobuf"},
		{"OTEL_EXPORTER_OTLP_ENDPOINT": "http://c:4318", "OTEL_TRACES_SAMPLER": "xray"},
		{"OTEL_EXPORTER_OTLP_ENDPOINT": "http://c:4318", "OTEL_EXPORTER_OTLP_TIMEOUT": "10s"},
		{"OTEL_EXPORTER_OTLP_ENDPOINT": "http://c:4318", "OTEL_BSP_MAX_EXPORT_BATCH_SIZE": "5000"},
		{"OTEL_TRACES_EXPORTER": "zipkin"},
	} {
		if _, err := Load(envOf(with(bad))); err == nil {
			t.Errorf("accepted %v", bad)
		}
	}
	// A malformed header never shows its value.
	_, err = Load(envOf(with(map[string]string{"OTEL_EXPORTER_OTLP_ENDPOINT": "http://c:4318", "OTEL_EXPORTER_OTLP_HEADERS": "Authorization: Bearer s3cr3t"})))
	if err == nil || strings.Contains(err.Error(), "s3cr3t") {
		t.Errorf("error %v", err)
	}
}

func TestUpstreamConnectTimeout(t *testing.T) {
	file := map[string]string{"STRATUM_CONFIG_FILE": "/etc/stratum/stratum.json"}
	c, err := Load(envOf(file))
	if err != nil || c.UpstreamConnectTimeout != 5*time.Second {
		t.Fatalf("default: %v, %v", c, err)
	}
	file["STRATUM_UPSTREAM_CONNECT_TIMEOUT"] = "2s"
	if c, err = Load(envOf(file)); err != nil || c.UpstreamConnectTimeout != 2*time.Second {
		t.Fatalf("2s: %v, %v", c, err)
	}
	for _, v := range []string{"50ms", "2m"} {
		file["STRATUM_UPSTREAM_CONNECT_TIMEOUT"] = v
		if _, err := Load(envOf(file)); err == nil || !strings.Contains(err.Error(), "STRATUM_UPSTREAM_CONNECT_TIMEOUT") {
			t.Errorf("%s: expected an error about it, got %v", v, err)
		}
	}
}

func TestClientOrigin(t *testing.T) {
	base := map[string]string{"STRATUM_CONFIG_FILE": "/etc/stratum/stratum.json"}
	c, err := Load(envOf(base))
	if err != nil || !c.RecordClient || len(c.TrustedProxies) != 0 {
		t.Fatalf("defaults: record=%v proxies=%v err=%v", c.RecordClient, c.TrustedProxies, err)
	}
	m := map[string]string{"STRATUM_CONFIG_FILE": "/etc/stratum/stratum.json", "STRATUM_RECORD_CLIENT": "false",
		"STRATUM_TRUSTED_PROXIES": "10.0.0.0/8, 192.168.1.20, fd00::/8, 10.1.2.3/8"}
	c, err = Load(envOf(m))
	if err != nil || c.RecordClient {
		t.Fatalf("off: %v %v", c.RecordClient, err)
	}
	var got []string
	for _, p := range c.TrustedProxies {
		got = append(got, p.String())
	}
	if strings.Join(got, " ") != "10.0.0.0/8 192.168.1.20/32 fd00::/8 10.0.0.0/8" {
		t.Fatalf("proxies = %v", got)
	}
	m["STRATUM_TRUSTED_PROXIES"] = "ingress.local"
	if _, err := Load(envOf(m)); err == nil || !strings.Contains(err.Error(), "STRATUM_TRUSTED_PROXIES") {
		t.Fatalf("a name instead of an address: %v", err)
	}
}

func TestIncidentService(t *testing.T) {
	m := map[string]string{"STRATUM_CONFIG_FILE": "/etc/stratum/stratum.json", "STRATUM_INCIDENTS_URL": "http://enterprise:3300/", "STRATUM_INCIDENTS_TOKEN": "tok"}
	c, err := Load(envOf(m))
	if err != nil || c.IncidentsURL != "http://enterprise:3300" || c.IncidentsToken != "tok" {
		t.Fatalf("%q %q %v", c.IncidentsURL, c.IncidentsToken, err)
	}
	m["STRATUM_INCIDENTS_URL"] = "enterprise:3300"
	if _, err := Load(envOf(m)); err == nil || !strings.Contains(err.Error(), "STRATUM_INCIDENTS_URL") {
		t.Fatalf("not a URL: %v", err)
	}
}

func TestMetricsExport(t *testing.T) {
	base := func(extra map[string]string) map[string]string {
		m := map[string]string{"STRATUM_CONFIG_FILE": "/etc/stratum.yaml"}
		for k, v := range extra {
			m[k] = v
		}
		return m
	}
	c, err := Load(envOf(base(nil)))
	if err != nil || c.MetricsEndpoint != "" {
		t.Fatalf("off by default: %q %v", c.MetricsEndpoint, err)
	}
	c, _ = Load(envOf(base(map[string]string{"OTEL_EXPORTER_OTLP_ENDPOINT": "http://collector:4318"})))
	if c.MetricsEndpoint != "" {
		t.Fatal("the traces' endpoint alone does not push metrics")
	}
	c, err = Load(envOf(base(map[string]string{
		"OTEL_METRICS_EXPORTER":              "otlp",
		"OTEL_EXPORTER_OTLP_ENDPOINT":        "http://collector:4318/",
		"OTEL_EXPORTER_OTLP_HEADERS":         "api-key=a%20b",
		"OTEL_EXPORTER_OTLP_METRICS_HEADERS": "x-team=gw",
		"OTEL_SERVICE_NAME":                  "gw-eu",
		"OTEL_METRIC_EXPORT_INTERVAL":        "15000",
	})))
	if err != nil {
		t.Fatal(err)
	}
	if c.MetricsEndpoint != "http://collector:4318/v1/metrics" || c.MetricsHeaders["api-key"] != "a b" || c.MetricsHeaders["x-team"] != "gw" {
		t.Fatalf("%q %v", c.MetricsEndpoint, c.MetricsHeaders)
	}
	if c.MetricsInterval != 15*time.Second || c.MetricsTimeout != 30*time.Second {
		t.Fatalf("%v %v", c.MetricsInterval, c.MetricsTimeout)
	}
	if len(c.MetricsResource) == 0 || c.MetricsResource[0] != [2]string{"service.name", "gw-eu"} {
		t.Fatalf("%v", c.MetricsResource)
	}
	c, _ = Load(envOf(base(map[string]string{"OTEL_EXPORTER_OTLP_METRICS_ENDPOINT": "https://otlp.example.com/v1/metrics"})))
	if c.MetricsEndpoint != "https://otlp.example.com/v1/metrics" {
		t.Fatalf("its own endpoint, as is: %q", c.MetricsEndpoint)
	}
	c, _ = Load(envOf(base(map[string]string{"OTEL_EXPORTER_OTLP_METRICS_ENDPOINT": "https://x/v1/metrics", "OTEL_METRICS_EXPORTER": "none"})))
	if c.MetricsEndpoint != "" {
		t.Fatal("none turns it off")
	}
	for _, bad := range []map[string]string{
		{"OTEL_EXPORTER_OTLP_METRICS_ENDPOINT": "collector:4318"},
		{"OTEL_EXPORTER_OTLP_METRICS_ENDPOINT": "http://a:4318/v1/metrics", "OTEL_EXPORTER_OTLP_METRICS_PROTOCOL": "grpc"},
		{"OTEL_EXPORTER_OTLP_METRICS_ENDPOINT": "http://a:4318/v1/metrics", "OTEL_METRIC_EXPORT_INTERVAL": "10"},
		{"OTEL_METRICS_EXPORTER": "console"},
	} {
		if _, err := Load(envOf(base(bad))); err == nil {
			t.Errorf("accepted %v", bad)
		}
	}
}

func TestCapacitySettings(t *testing.T) {
	static := func(extra map[string]string) map[string]string {
		m := map[string]string{"STRATUM_CONFIG_FILE": "/etc/stratum/stratum.json"}
		for k, v := range extra {
			m[k] = v
		}
		return m
	}
	c, err := Load(envOf(static(nil)))
	if err != nil || c.CapacityPerCPU != 1000 || c.MaxRPS != 0 || c.MaxRPSAuto || c.PIICacheEntries != 8192 {
		t.Fatalf("defaults: %v %+v", err, c)
	}
	if c, err = Load(envOf(static(map[string]string{"STRATUM_MAX_RPS": "auto", "STRATUM_CAPACITY_RPS_PER_CPU": "2500"}))); err != nil || !c.MaxRPSAuto || c.CapacityPerCPU != 2500 {
		t.Errorf("auto: %v %+v", err, c)
	}
	if c, err = Load(envOf(static(map[string]string{"STRATUM_CPU_REQUEST_MILLICORES": "250"}))); err != nil || c.CPURequest != 0.25 {
		t.Errorf("the pod's CPU request: %v %+v", err, c)
	}
	if c, err = Load(envOf(static(map[string]string{"STRATUM_MAX_RPS": "300"}))); err != nil || c.MaxRPS != 300 || c.MaxRPSAuto {
		t.Errorf("a number: %v %+v", err, c)
	}
	for _, bad := range []map[string]string{{"STRATUM_MAX_RPS": "lots"}, {"STRATUM_MAX_RPS": "-1"}, {"STRATUM_CAPACITY_RPS_PER_CPU": "0"}} {
		if _, err := Load(envOf(static(bad))); err == nil {
			t.Errorf("%v: expected an error", bad)
		}
	}
}

// An outside source of provider signals (ADR-0033).
func TestSignalSource(t *testing.T) {
	m := map[string]string{"STRATUM_CONFIG_FILE": "/etc/stratum/stratum.json", "STRATUM_SIGNAL_URL": "https://signals.internal/v1", "STRATUM_SIGNAL_TOKEN": "tok"}
	c, err := Load(envOf(m))
	if err != nil || c.SignalURL != "https://signals.internal/v1" || c.SignalToken != "tok" || c.SignalInterval != 5*time.Second || c.SignalTimeout != 2*time.Second {
		t.Fatalf("%+v %v", c, err)
	}
	for k, v := range map[string]string{"STRATUM_SIGNAL_URL": "signals:80", "STRATUM_SIGNAL_INTERVAL": "100ms", "STRATUM_SIGNAL_TIMEOUT": "10s"} {
		bad := map[string]string{"STRATUM_CONFIG_FILE": "/etc/stratum/stratum.json", k: v}
		if _, err := Load(envOf(bad)); err == nil || !strings.Contains(err.Error(), k) {
			t.Errorf("%s=%s: %v", k, v, err)
		}
	}
}

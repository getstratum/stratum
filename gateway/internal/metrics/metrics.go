// Package metrics exposes gateway counters in the Prometheus text format.
// It is deliberately tiny and dependency-free. The GenAI histograms follow
// the OpenTelemetry semantic conventions (genai.go); exporting OTLP is a
// separate concern.
package metrics

import (
	"fmt"
	"io"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/getstratum/stratum/gateway/internal/decision"
	"github.com/getstratum/stratum/gateway/internal/trace"
)

type Metrics struct {
	mu       sync.Mutex
	requests map[reqKey]*atomic.Int64
	genai    genAI    // OpenTelemetry GenAI client metrics (genai.go)
	overhead overhead // the gateway's own time per request (overhead.go)

	// What it runs on and can take (resources.go).
	resources resourcesBox
	// The PII/DLP scan cache's counters (resources.go).
	piiCache piiCacheBox

	Inflight        atomic.Int64
	Overloaded      atomic.Int64 // requests shed by the concurrency limiter
	OverCapacity    atomic.Int64 // requests turned away over STRATUM_MAX_RPS
	SyncSuccess     atomic.Int64
	SyncFailure     atomic.Int64
	GuardRejected   atomic.Int64 // full resyncs rejected by snapshot.Guard
	SnapshotVersion atomic.Int64
	SnapshotSynced  atomic.Int64 // unix seconds of last confirmation from the source
	PersistFailure  atomic.Int64
	UpstreamTokens  atomic.Int64

	// Shared quota store (Valkey). Enabled is 0 when quotas are local only.
	QuotaStoreEnabled  atomic.Int64
	QuotaFlushSuccess  atomic.Int64
	QuotaFlushFailure  atomic.Int64
	QuotaLastSuccess   atomic.Int64 // unix seconds
	QuotaPendingTokens atomic.Int64 // tokens counted locally, not yet confirmed by the store
	// Counters that came back lower than last seen: data loss or a manual reset.
	QuotaStoreRegressions atomic.Int64

	// Shared copy of the snapshot in Valkey (ADR-0008).
	SnapshotSharedEnabled       atomic.Int64
	SnapshotSharedWrites        atomic.Int64 // copies the store accepted (newer version)
	SnapshotSharedWriteFailures atomic.Int64
	SnapshotSharedBootstraps    atomic.Int64 // starts served from the shared copy

	// When the certificate presented to the control plane expires (unix
	// seconds); 0: the gateway presents none (ADR-0029).
	CPClientCertExpiry atomic.Int64

	// Provider failures (ADR-0010).
	UpstreamRetries      atomic.Int64 // retries sent before the first byte
	RetryBudgetExhausted atomic.Int64 // retries not sent: budget empty
	BreakerTrips         atomic.Int64 // breakers that opened
	BreakerRejections    atomic.Int64 // requests refused at once by an open breaker

	// Usage reported to the control plane (ADR-0009).
	UsageEnabled      atomic.Int64
	UsageSent         atomic.Int64 // records the control plane accepted
	UsageDropped      atomic.Int64 // records lost: buffer full, or a batch the control plane refused
	UsageBuffered     atomic.Int64 // records waiting to be sent
	UsagePushFailures atomic.Int64 // sends that failed and will be retried

	// The control plane's count of each team's usage this month, used by
	// quotas and budgets: unix seconds of the last one received.
	MonthUsageReported atomic.Int64

	// External decision services (ADR-0014); nil when there are none.
	Decision        *decision.Counters
	DecisionPending func() int

	// Model aliases (ADR-0015): requests sent on to an alias's next model.
	AliasFallbacks atomic.Int64
	// The same model at another provider (ADR-0034): direct requests sent
	// on to it after their provider failed.
	SameModelFallbacks atomic.Int64

	// External guardrails (ADR-0024): what they were asked, what they
	// flagged, and the times they did not answer.
	GuardrailChecks, GuardrailFlagged, GuardrailErrors atomic.Int64

	// OpenTelemetry traces (ADR-0013); nil when they are off.
	Traces       *trace.Counters
	TracesQueued func() int

	// These metrics pushed to an OpenTelemetry collector
	// (internal/otlpmetrics); nil when off.
	MetricsExported, MetricsExportFailed *atomic.Int64
}

type reqKey struct {
	code     int
	provider string
	reason   string
}

func New() *Metrics { return &Metrics{requests: map[reqKey]*atomic.Int64{}} }

// Request counts one finished request. reason is a short, bounded code
// ("ok", "unauthorized", "policy", "upstream_error", ...), never free text.
func (m *Metrics) Request(code int, provider, reason string) {
	k := reqKey{code: code, provider: provider, reason: reason}
	m.mu.Lock()
	c, ok := m.requests[k]
	if !ok {
		c = &atomic.Int64{}
		m.requests[k] = c
	}
	m.mu.Unlock()
	c.Add(1)
}

// WriteTo renders all metrics in Prometheus exposition format.
func (m *Metrics) WriteTo(w io.Writer, now time.Time) {
	var b strings.Builder

	b.WriteString("# HELP stratum_requests_total Requests handled by the gateway.\n")
	b.WriteString("# TYPE stratum_requests_total counter\n")
	m.mu.Lock()
	keys := make([]reqKey, 0, len(m.requests))
	for k := range m.requests {
		keys = append(keys, k)
	}
	slices.SortFunc(keys, func(a, c reqKey) int {
		if a.provider != c.provider {
			return strings.Compare(a.provider, c.provider)
		}
		if a.code != c.code {
			return a.code - c.code
		}
		return strings.Compare(a.reason, c.reason)
	})
	for _, k := range keys {
		fmt.Fprintf(&b, "stratum_requests_total{code=\"%d\",provider=%q,reason=%q} %d\n",
			k.code, k.provider, k.reason, m.requests[k].Load())
	}
	m.mu.Unlock()

	m.genai.write(&b)
	m.overhead.write(&b)
	m.resources.write(&b)
	m.piiCache.write(&b)

	gauge(&b, "stratum_inflight_requests", "Requests currently being served.", m.Inflight.Load())
	counter(&b, "stratum_overload_rejections_total", "Requests rejected by the concurrency limiter.", m.Overloaded.Load())
	counter(&b, "stratum_capacity_rejections_total", "Model requests turned away over the gateway's limit per second (STRATUM_MAX_RPS).", m.OverCapacity.Load())
	counter(&b, "stratum_sync_success_total", "Successful syncs with the configuration source.", m.SyncSuccess.Load())
	counter(&b, "stratum_sync_failure_total", "Failed syncs with the configuration source.", m.SyncFailure.Load())
	counter(&b, "stratum_snapshot_guard_rejections_total", "Full resyncs rejected as suspicious.", m.GuardRejected.Load())
	counter(&b, "stratum_snapshot_persist_failures_total", "Failed writes of the snapshot to disk.", m.PersistFailure.Load())
	counter(&b, "stratum_upstream_tokens_total", "Tokens reported by upstream providers.", m.UpstreamTokens.Load())
	gauge(&b, "stratum_snapshot_version", "Configuration version currently served.", m.SnapshotVersion.Load())

	age := int64(-1)
	if s := m.SnapshotSynced.Load(); s > 0 {
		age = now.Unix() - s
	}
	gauge(&b, "stratum_snapshot_age_seconds", "Seconds since the source last confirmed the configuration (-1 = never).", age)

	gauge(&b, "stratum_quota_store_enabled", "1 if quotas are enforced against a shared store (Valkey), 0 if local only.", m.QuotaStoreEnabled.Load())
	if m.QuotaStoreEnabled.Load() == 1 {
		counter(&b, "stratum_quota_store_flush_success_total", "Successful flushes to the shared quota store.", m.QuotaFlushSuccess.Load())
		counter(&b, "stratum_quota_store_flush_failure_total", "Failed flushes to the shared quota store.", m.QuotaFlushFailure.Load())
		counter(&b, "stratum_quota_store_regressions_total", "Team counters that came back lower than last seen (store data loss or manual reset).", m.QuotaStoreRegressions.Load())
		gauge(&b, "stratum_quota_pending_tokens", "Tokens counted on this replica and not yet confirmed by the shared quota store.", m.QuotaPendingTokens.Load())
		qage := int64(-1)
		if s := m.QuotaLastSuccess.Load(); s > 0 {
			qage = now.Unix() - s
		}
		gauge(&b, "stratum_quota_store_age_seconds", "Seconds since the last successful flush to the shared quota store (-1 = never).", qage)
	}

	gauge(&b, "stratum_snapshot_shared_enabled", "1 if this gateway keeps a copy of its snapshot in Valkey and can start from it (ADR-0008).", m.SnapshotSharedEnabled.Load())
	if m.SnapshotSharedEnabled.Load() == 1 {
		counter(&b, "stratum_snapshot_shared_writes_total", "Snapshot versions this gateway stored in Valkey.", m.SnapshotSharedWrites.Load())
		counter(&b, "stratum_snapshot_shared_write_failures_total", "Failed writes of the snapshot to Valkey.", m.SnapshotSharedWriteFailures.Load())
		counter(&b, "stratum_snapshot_shared_bootstraps_total", "Starts served from the copy in Valkey because the control plane did not answer in time.", m.SnapshotSharedBootstraps.Load())
	}

	if t := m.CPClientCertExpiry.Load(); t > 0 {
		gauge(&b, "stratum_cp_client_cert_expiry_timestamp_seconds", "When the certificate this gateway presents to the control plane expires (unix seconds).", t)
	}

	counter(&b, "stratum_upstream_retries_total", "Requests to a provider sent again before the first byte reached the client.", m.UpstreamRetries.Load())
	counter(&b, "stratum_upstream_retry_budget_exhausted_total", "Retries not sent because the retry budget was empty.", m.RetryBudgetExhausted.Load())
	counter(&b, "stratum_provider_breaker_trips_total", "Times a provider's circuit breaker opened.", m.BreakerTrips.Load())
	counter(&b, "stratum_provider_breaker_rejections_total", "Requests refused at once (503) because their provider's breaker was open.", m.BreakerRejections.Load())

	gauge(&b, "stratum_usage_enabled", "1 if this gateway reports per-request usage to the control plane (ADR-0009).", m.UsageEnabled.Load())
	if m.UsageEnabled.Load() == 1 {
		counter(&b, "stratum_usage_records_sent_total", "Usage records the control plane accepted.", m.UsageSent.Load())
		counter(&b, "stratum_usage_records_dropped_total", "Usage records lost: buffer full, or a batch the control plane refused.", m.UsageDropped.Load())
		gauge(&b, "stratum_usage_records_buffered", "Usage records waiting to be sent to the control plane.", m.UsageBuffered.Load())
		counter(&b, "stratum_usage_push_failures_total", "Usage sends that failed and will be retried.", m.UsagePushFailures.Load())
	}

	if d := m.Decision; d != nil {
		counter(&b, "stratum_decision_allowed_total", "Requests the decision services let through.", d.Allowed.Load())
		counter(&b, "stratum_decision_denied_total", "Requests a decision service refused (or refused because one did not answer, when failing closed).", d.Denied.Load())
		counter(&b, "stratum_decision_errors_total", "Checks a decision service did not answer in time or answered wrong.", d.Errors.Load())
		counter(&b, "stratum_decision_skipped_total", "Requests let through without every decision service's answer (failing open).", d.Skipped.Load())
		counter(&b, "stratum_decision_reports_sent_total", "Reports of finished requests the decision services took.", d.ReportsSent.Load())
		counter(&b, "stratum_decision_reports_dropped_total", "Reports of finished requests lost: buffer full.", d.ReportsDropped.Load())
		if m.DecisionPending != nil {
			gauge(&b, "stratum_decision_reports_buffered", "Reports waiting to be sent to the decision services.", int64(m.DecisionPending()))
		}
	}

	counter(&b, "stratum_guardrail_checks_total", "Questions to external guardrails (ADR-0024), one per guardrail and stage.", m.GuardrailChecks.Load())
	counter(&b, "stratum_guardrail_flagged_total", "Times an external guardrail flagged a request or an answer.", m.GuardrailFlagged.Load())
	counter(&b, "stratum_guardrail_errors_total", "Times an external guardrail did not answer in time or answered wrong.", m.GuardrailErrors.Load())
	counter(&b, "stratum_alias_fallbacks_total", "Requests sent on to a model alias's next model after the one before failed (ADR-0015).", m.AliasFallbacks.Load())
	counter(&b, "stratum_same_model_fallbacks_total", "Direct requests sent on to the same model at another provider after theirs failed (ADR-0034).", m.SameModelFallbacks.Load())

	if t := m.Traces; t != nil {
		counter(&b, "stratum_trace_spans_exported_total", "Spans the OpenTelemetry collector took.", t.Exported.Load())
		counter(&b, "stratum_trace_spans_dropped_total", "Spans lost: queue full, or a batch the collector did not take.", t.Dropped.Load())
		counter(&b, "stratum_trace_export_failures_total", "Exports of a batch of spans that failed.", t.Failures.Load())
		if m.TracesQueued != nil {
			gauge(&b, "stratum_trace_spans_queued", "Spans waiting to be sent to the collector.", int64(m.TracesQueued()))
		}
	}

	if m.MetricsExported != nil && m.MetricsExportFailed != nil {
		counter(&b, "stratum_metrics_exports_total", "Pushes of these metrics the OpenTelemetry collector took.", m.MetricsExported.Load())
		counter(&b, "stratum_metrics_export_failures_total", "Pushes of these metrics to the OpenTelemetry collector that failed.", m.MetricsExportFailed.Load())
	}

	rage := int64(-1)
	if s := m.MonthUsageReported.Load(); s > 0 {
		rage = now.Unix() - s
	}
	gauge(&b, "stratum_month_usage_age_seconds", "Seconds since the control plane last reported the month's usage per team, which quotas and budgets use (-1 = never; budgets are not enforced until it arrives).", rage)

	io.WriteString(w, b.String())
}

func counter(b *strings.Builder, name, help string, v int64) { metric(b, name, help, "counter", v) }
func gauge(b *strings.Builder, name, help string, v int64)   { metric(b, name, help, "gauge", v) }

func metric(b *strings.Builder, name, help, typ string, v int64) {
	fmt.Fprintf(b, "# HELP %s %s\n# TYPE %s %s\n%s %d\n", name, help, name, typ, name, v)
}

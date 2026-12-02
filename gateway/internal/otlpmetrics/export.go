package otlpmetrics

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"sync/atomic"
	"time"
)

// Options configure an Exporter.
type Options struct {
	Endpoint     string            // the full URL metrics are POSTed to
	Headers      map[string]string // OTEL_EXPORTER_OTLP_HEADERS
	Resource     [][2]string       // service.name and OTEL_RESOURCE_ATTRIBUTES
	ScopeVersion string
	Interval     time.Duration // OTEL_METRIC_EXPORT_INTERVAL
	Timeout      time.Duration // OTEL_METRIC_EXPORT_TIMEOUT
	HTTP         *http.Client
	Log          *slog.Logger
	// Source writes the metrics in the Prometheus text format (metrics.WriteTo).
	Source func(w io.Writer, now time.Time)
}

// Counters say how the exports go, for /metrics.
type Counters struct {
	Exports  atomic.Int64 // batches the collector took
	Failures atomic.Int64 // batches that failed
}

// Exporter sends the metrics every Interval, and once more when it stops.
type Exporter struct {
	Counters
	o        Options
	start    time.Time
	warnedAt time.Time
}

func NewExporter(o Options) *Exporter {
	if o.HTTP == nil {
		o.HTTP = http.DefaultClient
	}
	if o.Log == nil {
		o.Log = slog.Default()
	}
	return &Exporter{o: o, start: time.Now()}
}

// Body is the OTLP/HTTP JSON request for the metrics at `now`.
func (e *Exporter) Body(now time.Time) ([]byte, error) {
	var text bytes.Buffer
	e.o.Source(&text, now)
	ms, err := parse(text.String())
	if err != nil {
		return nil, err
	}
	kept := ms[:0]
	for _, m := range ms {
		if len(m.points) > 0 {
			kept = append(kept, m)
		}
	}
	return json.Marshal(map[string]any{"resourceMetrics": []any{map[string]any{
		"resource": map[string]any{"attributes": attrs(e.o.Resource)},
		"scopeMetrics": []any{map[string]any{
			"scope":   map[string]any{"name": "stratum-gateway", "version": e.o.ScopeVersion},
			"metrics": encode(kept, e.start, now),
		}},
	}}})
}

// Export sends the metrics once.
func (e *Exporter) Export(ctx context.Context) error {
	body, err := e.Body(time.Now())
	if err != nil {
		return fmt.Errorf("reading the metrics: %w", err)
	}
	ctx, cancel := context.WithTimeout(ctx, e.o.Timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, e.o.Endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	for k, v := range e.o.Headers {
		req.Header.Set(k, v)
	}
	res, err := e.o.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	io.Copy(io.Discard, io.LimitReader(res.Body, 64<<10))
	if res.StatusCode/100 != 2 {
		return fmt.Errorf("the collector answered %d", res.StatusCode)
	}
	return nil
}

func (e *Exporter) once(ctx context.Context) {
	if err := e.Export(ctx); err != nil {
		e.Failures.Add(1)
		// A collector that is away would fill the log every interval.
		if time.Since(e.warnedAt) > 10*time.Minute {
			e.warnedAt = time.Now()
			e.o.Log.Warn("metrics export failed", "endpoint", e.o.Endpoint, "err", err)
		}
		return
	}
	e.Exports.Add(1)
}

// Run exports every Interval until ctx is done, then once more (within
// 5 s: a shutdown does not wait on a collector that is away).
func (e *Exporter) Run(ctx context.Context) {
	t := time.NewTicker(e.o.Interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			final, cancel := context.WithTimeout(context.Background(), min(e.o.Timeout, 5*time.Second))
			e.once(final)
			cancel()
			return
		case <-t.C:
			e.once(ctx)
		}
	}
}

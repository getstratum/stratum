// Package otlpmetrics sends the gateway's metrics to an OpenTelemetry
// collector (OTLP/HTTP, JSON), for Datadog, New Relic, Dynatrace, Azure
// Monitor or any backend that takes OTLP without a Prometheus in the middle
// (docs/console/metrics.md). The same metrics /metrics serves: this package
// reads that exposition and sends it as OTLP, so there is one list of
// metrics, not two.
//
// Names follow OpenTelemetry where it has them: the GenAI histograms are
// gen_ai.client.token.usage and gen_ai.client.operation.duration with
// gen_ai.* and error.type attributes; counters lose the _total suffix that
// Prometheus adds back (stratum_requests_total arrives as stratum_requests).
// Counters and histograms are cumulative since the gateway started.
package otlpmetrics

import (
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"
)

// point is one value of a metric with its attributes.
type point struct {
	attrs [][2]string
	value float64
	// histograms
	bounds  []float64
	buckets []uint64 // per bucket, not cumulative; the last is +Inf
	count   uint64
	sum     float64
}

// metric is one metric, ready to be encoded.
type metric struct {
	name, help, typ string
	points          []point
}

var renames = map[string]struct{ name, unit string }{
	"gen_ai_client_token_usage":                {"gen_ai.client.token.usage", "{token}"},
	"gen_ai_client_operation_duration_seconds": {"gen_ai.client.operation.duration", "s"},
}

var attrRenames = map[string]string{
	"gen_ai_operation_name": "gen_ai.operation.name",
	"gen_ai_provider_name":  "gen_ai.provider.name",
	"gen_ai_request_model":  "gen_ai.request.model",
	"gen_ai_token_type":     "gen_ai.token.type",
	"error_type":            "error.type",
}

// parseSample reads `name{k="v",...} value`. Values are quoted as Go's %q
// quotes them.
func parseSample(line string) (name string, labels [][2]string, value float64, err error) {
	i := strings.IndexAny(line, "{ ")
	if i < 0 {
		return "", nil, 0, fmt.Errorf("no value: %q", line)
	}
	name, rest := line[:i], line[i:]
	if strings.HasPrefix(rest, "{") {
		rest = rest[1:]
		for !strings.HasPrefix(rest, "}") {
			eq := strings.IndexByte(rest, '=')
			if eq < 0 {
				return "", nil, 0, fmt.Errorf("bad labels: %q", line)
			}
			key := rest[:eq]
			q, err := strconv.QuotedPrefix(rest[eq+1:])
			if err != nil {
				return "", nil, 0, fmt.Errorf("bad label value: %q", line)
			}
			v, _ := strconv.Unquote(q)
			labels = append(labels, [2]string{key, v})
			rest = strings.TrimPrefix(rest[eq+1+len(q):], ",")
		}
		rest = rest[1:]
	}
	value, err = strconv.ParseFloat(strings.TrimSpace(rest), 64)
	return name, labels, value, err
}

func key(labels [][2]string) string {
	var b strings.Builder
	for _, l := range labels {
		b.WriteString(l[0])
		b.WriteByte(0)
		b.WriteString(l[1])
		b.WriteByte(0)
	}
	return b.String()
}

func rename(labels [][2]string) [][2]string {
	out := make([][2]string, len(labels))
	for i, l := range labels {
		if n, ok := attrRenames[l[0]]; ok {
			l[0] = n
		}
		out[i] = l
	}
	return out
}

// parse reads a Prometheus text exposition, as metrics.WriteTo writes it.
func parse(text string) ([]metric, error) {
	var out []metric
	byName := map[string]int{}
	help := map[string]string{}
	hist := map[string]map[string]*point{} // family → labels without le → point
	histOrder := map[string][]string{}
	for _, line := range strings.Split(text, "\n") {
		switch {
		case line == "":
			continue
		case strings.HasPrefix(line, "# HELP "):
			name, h, _ := strings.Cut(line[len("# HELP "):], " ")
			help[name] = h
			continue
		case strings.HasPrefix(line, "# TYPE "):
			name, typ, _ := strings.Cut(line[len("# TYPE "):], " ")
			byName[name] = len(out)
			out = append(out, metric{name: name, typ: typ, help: help[name]})
			continue
		case strings.HasPrefix(line, "#"):
			continue
		}
		name, labels, value, err := parseSample(line)
		if err != nil {
			return nil, err
		}
		family := name
		for _, s := range []string{"_bucket", "_sum", "_count"} {
			if f := strings.TrimSuffix(name, s); f != name {
				if i, ok := byName[f]; ok && out[i].typ == "histogram" {
					family = f
				}
			}
		}
		i, ok := byName[family]
		if !ok {
			return nil, fmt.Errorf("%s has no TYPE", name)
		}
		if out[i].typ != "histogram" {
			out[i].points = append(out[i].points, point{attrs: labels, value: value})
			continue
		}
		le := ""
		rest := labels[:0:0]
		for _, l := range labels {
			if l[0] == "le" {
				le = l[1]
			} else {
				rest = append(rest, l)
			}
		}
		if hist[family] == nil {
			hist[family] = map[string]*point{}
		}
		k := key(rest)
		p := hist[family][k]
		if p == nil {
			p = &point{attrs: rest}
			hist[family][k] = p
			histOrder[family] = append(histOrder[family], k)
		}
		switch {
		case strings.HasSuffix(name, "_bucket"):
			if le == "+Inf" {
				p.buckets = append(p.buckets, uint64(value))
			} else {
				b, err := strconv.ParseFloat(le, 64)
				if err != nil {
					return nil, fmt.Errorf("bad le in %q", line)
				}
				p.bounds = append(p.bounds, b)
				p.buckets = append(p.buckets, uint64(value))
			}
		case strings.HasSuffix(name, "_sum"):
			p.sum = value
		case strings.HasSuffix(name, "_count"):
			p.count = uint64(value)
		}
	}
	for family, order := range histOrder {
		m := &out[byName[family]]
		for _, k := range order {
			p := hist[family][k]
			// Cumulative (Prometheus) to per bucket (OTLP).
			for j := len(p.buckets) - 1; j > 0; j-- {
				p.buckets[j] -= p.buckets[j-1]
			}
			m.points = append(m.points, *p)
		}
	}
	return out, nil
}

func nanos(t time.Time) string { return strconv.FormatInt(t.UnixNano(), 10) }

func attrs(labels [][2]string) []map[string]any {
	out := make([]map[string]any, 0, len(labels))
	for _, l := range labels {
		out = append(out, map[string]any{"key": l[0], "value": map[string]any{"stringValue": l[1]}})
	}
	return out
}

// number is a data point's value: asInt when it is a whole number.
func number(dp map[string]any, v float64) {
	if v == math.Trunc(v) && math.Abs(v) < 1<<53 {
		dp["asInt"] = strconv.FormatInt(int64(v), 10)
	} else {
		dp["asDouble"] = v
	}
}

// encode turns the metrics into OTLP's JSON metric objects.
func encode(ms []metric, start, now time.Time) []map[string]any {
	out := make([]map[string]any, 0, len(ms))
	for _, m := range ms {
		name, unit := m.name, ""
		if r, ok := renames[name]; ok {
			name, unit = r.name, r.unit
		} else if strings.HasSuffix(name, "_seconds") {
			unit = "s"
		}
		o := map[string]any{"name": name, "description": m.help}
		if unit != "" {
			o["unit"] = unit
		}
		dps := make([]map[string]any, 0, len(m.points))
		for _, p := range m.points {
			dp := map[string]any{"attributes": attrs(rename(p.attrs)), "timeUnixNano": nanos(now)}
			switch m.typ {
			case "counter":
				dp["startTimeUnixNano"] = nanos(start)
				number(dp, p.value)
			case "histogram":
				dp["startTimeUnixNano"] = nanos(start)
				dp["count"] = strconv.FormatUint(p.count, 10)
				dp["sum"] = p.sum
				counts := make([]string, len(p.buckets))
				for i, c := range p.buckets {
					counts[i] = strconv.FormatUint(c, 10)
				}
				dp["bucketCounts"] = counts
				dp["explicitBounds"] = slices.Clone(p.bounds)
			default:
				number(dp, p.value)
			}
			dps = append(dps, dp)
		}
		switch m.typ {
		case "counter":
			o["name"] = strings.TrimSuffix(name, "_total")
			o["sum"] = map[string]any{"aggregationTemporality": 2, "isMonotonic": true, "dataPoints": dps}
		case "histogram":
			o["histogram"] = map[string]any{"aggregationTemporality": 2, "dataPoints": dps}
		default:
			o["gauge"] = map[string]any{"dataPoints": dps}
		}
		out = append(out, o)
	}
	return out
}

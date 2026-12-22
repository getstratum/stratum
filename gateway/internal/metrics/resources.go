package metrics

import (
	"fmt"
	"strings"
	"sync/atomic"
)

// Resources is what the gateway runs on and how much it can take
// (internal/resources), for /metrics and for the sync, which tells the
// console (Gateways).
type Resources struct {
	CPUs        float64 // usable CPUs: the cgroup limit, capped by GOMAXPROCS
	Limited     bool    // CPUs comes from a cgroup limit
	MemoryBytes int64   // the cgroup's memory limit; 0: none
	CapacityRPS int     // CPUs × requests per second per CPU from the bench
	MaxRPS      int     // the admission limit; 0: none
	// PerSecond: model requests per second over the last minute.
	PerSecond func() float64
	// CPUSeconds: the process's CPU time so far.
	CPUSeconds func() float64
}

type resourcesBox struct{ v atomic.Pointer[Resources] }

// SetResources records what the gateway runs on; called once at start.
func (m *Metrics) SetResources(r Resources) { m.resources.v.Store(&r) }

// Resources is what SetResources recorded, or nil.
func (m *Metrics) Resources() *Resources { return m.resources.v.Load() }

func (g *resourcesBox) write(b *strings.Builder) {
	r := g.v.Load()
	if r == nil {
		return
	}
	gauge := func(name, help string, v any) {
		fmt.Fprintf(b, "# HELP %s %s\n# TYPE %s gauge\n%s %v\n", name, help, name, name, v)
	}
	gauge("stratum_gateway_cpu_limit_cores", "CPUs the gateway can use: its cgroup's limit, capped by GOMAXPROCS.", r.CPUs)
	if r.MemoryBytes > 0 {
		gauge("stratum_gateway_memory_limit_bytes", "The cgroup's memory limit.", r.MemoryBytes)
	}
	gauge("stratum_gateway_capacity_rps", "Model requests per second this gateway takes with its own time under target: its CPUs times the capacity bench's number per CPU (STRATUM_CAPACITY_RPS_PER_CPU).", r.CapacityRPS)
	if r.MaxRPS > 0 {
		gauge("stratum_gateway_max_rps", "Model requests per second over which the gateway turns requests away (STRATUM_MAX_RPS).", r.MaxRPS)
	}
	if r.PerSecond != nil {
		gauge("stratum_gateway_requests_per_second", "Model requests per second, over the last minute.", r.PerSecond())
	}
	if r.CPUSeconds != nil {
		fmt.Fprintf(b, "# HELP stratum_gateway_cpu_seconds_total The gateway process's CPU time, user and system.\n# TYPE stratum_gateway_cpu_seconds_total counter\nstratum_gateway_cpu_seconds_total %v\n", r.CPUSeconds())
	}
}

type piiCacheBox struct {
	f atomic.Pointer[func() (hits, misses uint64)]
}

// SetPIICache gives the PII/DLP scan cache's counters (pii.CacheStats).
func (m *Metrics) SetPIICache(f func() (hits, misses uint64)) { m.piiCache.f.Store(&f) }

func (g *piiCacheBox) write(b *strings.Builder) {
	f := g.f.Load()
	if f == nil {
		return
	}
	hits, misses := (*f)()
	fmt.Fprintf(b, "# HELP stratum_pii_cache_hits_total Strings whose PII/DLP scan was answered from the cache (a message seen before, as the history an agent resends).\n# TYPE stratum_pii_cache_hits_total counter\nstratum_pii_cache_hits_total %d\n", hits)
	fmt.Fprintf(b, "# HELP stratum_pii_cache_misses_total Strings of 128 bytes or more scanned for PII/DLP and kept in the cache.\n# TYPE stratum_pii_cache_misses_total counter\nstratum_pii_cache_misses_total %d\n", misses)
}

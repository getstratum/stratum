// Package resources says what the gateway runs on and how much it can take,
// so that the capacity measured by the bench (gateway/bench) turns into a
// number for this gateway: its CPU limit times the requests per second one
// CPU takes with the gateway's own time under target (decided 2026-12-21).
package resources

import (
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Info is what the gateway runs on.
type Info struct {
	// CPUs the gateway can use: its cgroup's CPU limit (a Kubernetes
	// limit, a docker --cpus), capped by GOMAXPROCS; the host's CPUs when
	// there is no limit.
	CPUs float64
	// Limited: CPUs comes from a cgroup limit, not the host.
	Limited bool
	// MemoryBytes is the cgroup's memory limit; 0 when there is none.
	MemoryBytes int64
}

// Read looks at the cgroup under root ("/" in production; a test passes a
// directory of its own): cgroup v2 first, then v1.
func Read(root string) Info {
	info := Info{CPUs: float64(runtime.GOMAXPROCS(0))}
	if cpus, ok := cgroupCPUs(root); ok && cpus < info.CPUs {
		info.CPUs, info.Limited = cpus, true
	}
	info.MemoryBytes = cgroupMemory(root)
	return info
}

func cgroupCPUs(root string) (float64, bool) {
	// v2: "max 100000" (no limit) or "<quota> <period>".
	if raw, err := os.ReadFile(filepath.Join(root, "sys/fs/cgroup/cpu.max")); err == nil {
		f := strings.Fields(string(raw))
		if len(f) == 2 && f[0] != "max" {
			return ratio(f[0], f[1])
		}
		return 0, false
	}
	// v1: quota -1 is no limit.
	q, errQ := os.ReadFile(filepath.Join(root, "sys/fs/cgroup/cpu/cpu.cfs_quota_us"))
	p, errP := os.ReadFile(filepath.Join(root, "sys/fs/cgroup/cpu/cpu.cfs_period_us"))
	if errQ != nil || errP != nil {
		return 0, false
	}
	return ratio(strings.TrimSpace(string(q)), strings.TrimSpace(string(p)))
}

func ratio(quota, period string) (float64, bool) {
	q, err1 := strconv.ParseFloat(quota, 64)
	p, err2 := strconv.ParseFloat(period, 64)
	if err1 != nil || err2 != nil || q <= 0 || p <= 0 {
		return 0, false
	}
	return math.Round(q/p*1000) / 1000, true
}

func cgroupMemory(root string) int64 {
	for _, f := range []string{"sys/fs/cgroup/memory.max", "sys/fs/cgroup/memory/memory.limit_in_bytes"} {
		raw, err := os.ReadFile(filepath.Join(root, f))
		if err != nil {
			continue
		}
		s := strings.TrimSpace(string(raw))
		n, err := strconv.ParseInt(s, 10, 64)
		// v1 says "no limit" with a huge number.
		if err != nil || n <= 0 || n >= 1<<60 {
			return 0
		}
		return n
	}
	return 0
}

// Capacity is how many requests per second this gateway takes with its own
// time under target: perCPU (the bench's number) times its CPUs.
func Capacity(info Info, perCPU float64) int {
	return int(math.Floor(info.CPUs * perCPU))
}

// Rate counts requests per second over a sliding minute, in one-second
// slots: what the gateway reports with each sync and what the admission
// limit (STRATUM_MAX_RPS) checks. Safe for concurrent use; each request
// costs an atomic add.
type Rate struct {
	mu    sync.Mutex
	slots [60]atomic.Int64
	secs  [60]int64
	now   func() time.Time
}

// NewRate starts a counter.
func NewRate() *Rate { return &Rate{now: time.Now} }

func (r *Rate) slot(sec int64) *atomic.Int64 {
	i := sec % 60
	if atomic.LoadInt64(&r.secs[i]) != sec {
		r.mu.Lock()
		if r.secs[i] != sec {
			r.slots[i].Store(0)
			atomic.StoreInt64(&r.secs[i], sec)
		}
		r.mu.Unlock()
	}
	return &r.slots[i]
}

// Add counts one request now and returns how many came in this second.
func (r *Rate) Add() int64 { return r.slot(r.now().Unix()).Add(1) }

// PerSecond is the average over the last full minute.
func (r *Rate) PerSecond() float64 {
	now := r.now().Unix()
	var n int64
	for i := int64(1); i <= 60; i++ {
		sec := now - i
		j := sec % 60
		if atomic.LoadInt64(&r.secs[j]) == sec {
			n += r.slots[j].Load()
		}
	}
	return math.Round(float64(n)/60*10) / 10
}

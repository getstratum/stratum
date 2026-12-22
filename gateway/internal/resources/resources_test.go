package resources

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func write(t *testing.T, root, name, content string) {
	t.Helper()
	p := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestReadCgroups(t *testing.T) {
	host := float64(runtime.GOMAXPROCS(0))
	v2 := t.TempDir()
	write(t, v2, "sys/fs/cgroup/cpu.max", "25000 100000\n")
	write(t, v2, "sys/fs/cgroup/memory.max", "268435456\n")
	if got := Read(v2); got.CPUs != 0.25 || !got.Limited || got.MemoryBytes != 268435456 {
		t.Errorf("v2 limited: %+v", got)
	}
	none := t.TempDir()
	write(t, none, "sys/fs/cgroup/cpu.max", "max 100000\n")
	write(t, none, "sys/fs/cgroup/memory.max", "max\n")
	if got := Read(none); got.CPUs != host || got.Limited || got.MemoryBytes != 0 {
		t.Errorf("v2 without limits: %+v", got)
	}
	v1 := t.TempDir()
	write(t, v1, "sys/fs/cgroup/cpu/cpu.cfs_quota_us", "50000\n")
	write(t, v1, "sys/fs/cgroup/cpu/cpu.cfs_period_us", "100000\n")
	write(t, v1, "sys/fs/cgroup/memory/memory.limit_in_bytes", "9223372036854771712\n")
	if got := Read(v1); got.CPUs != 0.5 || got.MemoryBytes != 0 {
		t.Errorf("v1: %+v", got)
	}
	// A limit above GOMAXPROCS: the gateway cannot use more than that.
	big := t.TempDir()
	write(t, big, "sys/fs/cgroup/cpu.max", "100000000 100000\n")
	if got := Read(big); got.CPUs != host || got.Limited {
		t.Errorf("a limit above GOMAXPROCS: %+v", got)
	}
	if got := Read(t.TempDir()); got.CPUs != host {
		t.Errorf("no cgroup: %+v", got)
	}
	if c := Capacity(Info{CPUs: 0.25}, 1000); c != 250 {
		t.Errorf("capacity %d", c)
	}
}

func TestRate(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	r := &Rate{now: func() time.Time { return now }}
	for i := 0; i < 120; i++ {
		r.Add()
	}
	if got := r.Add(); got != 121 {
		t.Errorf("this second: %d", got)
	}
	now = now.Add(time.Second)
	if got := r.PerSecond(); got != 2 { // 121 in the last minute (one full second)
		t.Errorf("per second %v", got)
	}
	now = now.Add(61 * time.Second)
	if got := r.PerSecond(); got != 0 {
		t.Errorf("after a minute: %v", got)
	}
	if got := r.Add(); got != 1 {
		t.Errorf("a reused slot starts over: %d", got)
	}
}

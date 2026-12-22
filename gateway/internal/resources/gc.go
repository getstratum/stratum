package resources

import "runtime/debug"

// GCPercent is the gateway's GOGC when the operator sets none. An agent's
// request is hundreds of KB and leaves its size in garbage several times
// over (the body read, encoded, redacted); at Go's 100 the collector ran
// often enough to put milliseconds on the gateway's p99 (300 KB, one CPU:
// 7.9 ms at 100, 4.8 ms at 200, 5.6 ms at 400; measured 2026-12-22).
const GCPercent = 200

// GCSettings is what TuneGC decided: 0 where it left Go's own (the
// operator set GOGC or GOMEMLIMIT, or there is no memory limit).
type GCSettings struct {
	Percent     int
	MemoryLimit int64
}

// GCFor decides the settings for a cgroup memory limit of memoryBytes
// (0: none), leaving what the operator set in the environment alone. The
// memory limit, 90% of the container's, keeps the higher GOGC from taking
// the gateway past it: near the limit the collector runs more instead.
func GCFor(memoryBytes int64, getenv func(string) string) GCSettings {
	var s GCSettings
	if getenv("GOGC") == "" {
		s.Percent = GCPercent
	}
	if getenv("GOMEMLIMIT") == "" && memoryBytes > 0 {
		s.MemoryLimit = memoryBytes / 10 * 9
	}
	return s
}

// TuneGC applies GCFor.
func TuneGC(memoryBytes int64, getenv func(string) string) GCSettings {
	s := GCFor(memoryBytes, getenv)
	if s.Percent > 0 {
		debug.SetGCPercent(s.Percent)
	}
	if s.MemoryLimit > 0 {
		debug.SetMemoryLimit(s.MemoryLimit)
	}
	return s
}

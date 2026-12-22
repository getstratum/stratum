package pii

import (
	"crypto/sha256"
	"sync"
	"sync/atomic"
)

// An agent or a chat resends its whole history on every turn: the same
// messages, scanned again each time, cost the gateway milliseconds on long
// conversations (32 KB: 2.4 ms at p50, measured 2026-12-22). So what a scan
// of a string found is kept, keyed by the string's SHA-256 and the types
// scanned, and a string seen again costs its hash (tens of µs for 32 KB)
// instead of its scan. Only the new turn is scanned.
//
// The cache keeps no text: a digest and the detections' types and offsets
// (the matched text is taken from the string at hand). A collision of
// SHA-256 is not a practical concern. Strings under minCached bytes are
// scanned every time: their scan is cheaper than the bookkeeping.
//
// Two generations of up to size entries each: when the current one fills,
// it becomes the old one and the one before is dropped, so what is used
// stays and memory stays bounded (an entry is a few dozen bytes).

const minCached = 128

type cacheKey struct {
	sum   [sha256.Size]byte
	types uint8 // which types were scanned, one bit each (AllTypes order)
	// literal: sum is of the JSON string literal as it came (ApplyRaw), not
	// of the decoded text. after: the types redacted before this scan (the
	// text scanned is the literal's, redacted for those), 0 for none.
	literal bool
	after   uint8
}

type cachedDet struct {
	typ        string
	start, end int
}

type scanCache struct {
	mu        sync.Mutex
	size      int
	cur, prev map[cacheKey][]cachedDet
	hits      atomic.Uint64
	misses    atomic.Uint64
}

var scans = &scanCache{size: 8192}

// SetCacheSize sets how many strings' results each generation keeps; 0
// turns the cache off. Call it once, at start (STRATUM_PII_CACHE_ENTRIES).
func SetCacheSize(n int) {
	scans.mu.Lock()
	defer scans.mu.Unlock()
	scans.size, scans.cur, scans.prev = n, nil, nil
}

// CacheStats is how many scans the cache answered and how many it did not,
// for /metrics.
func CacheStats() (hits, misses uint64) { return scans.hits.Load(), scans.misses.Load() }

func typesMask(enabled map[string]bool) uint8 {
	var m uint8
	for i, t := range AllTypes {
		if enabled[t] {
			m |= 1 << i
		}
	}
	return m
}

// cachedScan is scanWith, answered from the cache when text was scanned
// for the same types before.
func cachedScan(text string, enabled map[string]bool, st map[*class][]stretch) []Detection {
	if !cacheOn() || len(text) < minCached {
		return scanWith(text, enabled, st)
	}
	key := cacheKey{sum: sha256.Sum256([]byte(text)), types: typesMask(enabled)}
	if dets, ok := cacheGet(key); ok {
		return fromCache(text, dets)
	}
	found := scanWith(text, enabled, st)
	cachePut(key, found)
	return found
}

func cacheOn() bool {
	scans.mu.Lock()
	defer scans.mu.Unlock()
	return scans.size > 0
}

func cacheGet(key cacheKey) ([]cachedDet, bool) {
	c := scans
	c.mu.Lock()
	dets, ok := c.cur[key]
	if !ok {
		if dets, ok = c.prev[key]; ok {
			c.put(key, dets) // used again: keep it in the current generation
		}
	}
	c.mu.Unlock()
	if ok {
		c.hits.Add(1)
	} else {
		c.misses.Add(1)
	}
	return dets, ok
}

func cachePut(key cacheKey, found []Detection) {
	keep := make([]cachedDet, len(found))
	for i, d := range found {
		keep[i] = cachedDet{d.Type, d.Start, d.End}
	}
	scans.mu.Lock()
	if scans.size > 0 {
		scans.put(key, keep)
	}
	scans.mu.Unlock()
}

// fromCache gives cached detections their text, from the string at hand.
func fromCache(text string, dets []cachedDet) []Detection {
	if len(dets) == 0 {
		return nil
	}
	out := make([]Detection, len(dets))
	for i, d := range dets {
		out[i] = Detection{Type: d.typ, Start: d.start, End: d.end}
		if text != "" {
			out[i].Value = text[d.start:d.end]
		}
	}
	return out
}

// put stores under c.mu, turning generations over when the current is full.
func (c *scanCache) put(key cacheKey, dets []cachedDet) {
	if c.cur == nil {
		c.cur = make(map[cacheKey][]cachedDet, c.size)
	}
	if len(c.cur) >= c.size {
		c.prev, c.cur = c.cur, make(map[cacheKey][]cachedDet, c.size)
	}
	c.cur[key] = dets
}

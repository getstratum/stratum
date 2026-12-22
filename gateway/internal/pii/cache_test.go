package pii

import (
	"reflect"
	"strings"
	"testing"
)

func TestScanCacheAnswersARepeatedString(t *testing.T) {
	SetCacheSize(8192)
	t.Cleanup(func() { SetCacheSize(8192) })
	text := strings.Repeat("Hola, mi correo es lucia.pereyra@example.com y mi teléfono +598 99 123 456. ", 10)
	all := enabledSet(AllTypes)
	h0, m0 := CacheStats()
	first := scanText(text, all)
	second := scanText(text, all)
	h1, m1 := CacheStats()
	if h1-h0 != 1 || m1-m0 != 1 {
		t.Fatalf("hits %d, misses %d", h1-h0, m1-m0)
	}
	if !reflect.DeepEqual(first, second) || len(first) == 0 || second[0].Value != text[second[0].Start:second[0].End] {
		t.Errorf("from the cache: %v, scanned: %v", second, first)
	}
	// Other types: another entry.
	scanText(text, enabledSet([]string{TypeEmail}))
	if _, m2 := CacheStats(); m2-m1 != 1 {
		t.Errorf("other types answered from the cache")
	}
	// A short string is always scanned.
	scanText("mi correo: lucia@example.com", all)
	scanText("mi correo: lucia@example.com", all)
	if h3, _ := CacheStats(); h3 != h1 {
		t.Errorf("a short string was cached")
	}
}

func TestScanCacheGenerationsAndOff(t *testing.T) {
	t.Cleanup(func() { SetCacheSize(8192) })
	SetCacheSize(2)
	all := enabledSet(AllTypes)
	texts := make([]string, 5)
	for i := range texts {
		texts[i] = strings.Repeat(string(rune('a'+i))+" correo x@example.com ", 40)
		scanText(texts[i], all)
	}
	scans.mu.Lock()
	n := len(scans.cur) + len(scans.prev)
	scans.mu.Unlock()
	if n > 4 {
		t.Errorf("%d entries with a size of 2", n)
	}
	SetCacheSize(0)
	h0, m0 := CacheStats()
	scanText(texts[0], all)
	scanText(texts[0], all)
	if h1, m1 := CacheStats(); h1 != h0 || m1 != m0 {
		t.Errorf("the cache answered while off")
	}
}

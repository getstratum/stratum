package pii

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"sort"

	"github.com/getstratum/stratum/gateway/internal/rawjson"
)

// ApplyRaw is Apply on the body's bytes, without decoding it into a tree or
// encoding it back: it walks the JSON, scans each string where it is, and
// rewrites only the strings it redacts. Agents send hundreds of KB per
// request (their history, again on every turn); building the tree and
// encoding it cost the gateway more than its whole target (decided
// 2026-12-21: p99 under 3 ms).
//
// It skips the same values as the tree walk (opaque, blobKey), deciding by
// the members of each object once it has seen them all, as the decoded map
// would (the last "type" wins). A key given twice is scanned both times: a
// provider may read either. body must be valid JSON (the gateway encodes
// it right before); anything else is an error.
func ApplyRaw(body []byte, block, redact, log []string) (out []byte, blocked, found []string, err error) {
	if len(block)+len(redact)+len(log) == 0 {
		return body, nil, nil, nil
	}
	w := rawWalk{b: body, sets: [3]map[string]bool{enabledSet(block), enabledSet(redact), enabledSet(log)},
		do: [3]bool{len(block) > 0, len(redact) > 0, len(log) > 0}, seen: [3]map[string]bool{{}, {}, {}}}
	for k := range w.sets {
		w.masks[k] = typesMask(w.sets[k])
	}
	end, err := w.value(rawjson.WS(body, 0), 0)
	if err == nil && rawjson.WS(body, end) != len(body) {
		err = errors.New("pii: trailing data after the JSON value")
	}
	if err != nil {
		return body, nil, nil, err
	}
	if len(w.lists[0]) > 0 {
		return body, w.lists[0], nil, nil // refused: nothing else matters
	}
	found = append(w.lists[1], w.lists[2]...)
	if len(w.repl) == 0 {
		return body, nil, found, nil
	}
	sort.Slice(w.repl, func(i, j int) bool { return w.repl[i].start < w.repl[j].start })
	var buf bytes.Buffer
	buf.Grow(len(body) + 64*len(w.repl))
	last := 0
	for _, r := range w.repl {
		buf.Write(body[last:r.start])
		buf.Write(r.with)
		last = r.end
	}
	buf.Write(body[last:])
	return buf.Bytes(), nil, found, nil
}

type replacement struct {
	start, end int // the string literal, quotes included
	with       []byte
}

type rawWalk struct {
	b     []byte
	sets  [3]map[string]bool // block, redact, log
	masks [3]uint8           // the same, as cache keys hold them
	do    [3]bool
	lists [3][]string
	seen  [3]map[string]bool
	repl  []replacement
	// short: what str found in each short literal of this body ("user",
	// "assistant", a tool's name repeat by the thousand in an agent's
	// history). Only for this request: nothing stays once it is answered.
	short map[string]*shortSeen
}

type shortSeen struct {
	dets [3][]Detection
	with []byte // the literal redacted, nil if nothing was
}

var errBadJSON = rawjson.ErrSyntax

// value walks the value at i and returns the index right after it.
func (w *rawWalk) value(i, depth int) (int, error) {
	if i >= len(w.b) {
		return 0, errBadJSON
	}
	switch w.b[i] {
	case '"':
		e, esc, err := rawjson.StringEnd(w.b, i)
		if err != nil {
			return 0, err
		}
		return e, w.str(i, e, esc)
	case '[':
		if depth >= 10000 {
			return 0, errBadJSON
		}
		j := rawjson.WS(w.b, i+1)
		if j < len(w.b) && w.b[j] == ']' {
			return j + 1, nil
		}
		for {
			e, err := w.value(j, depth+1)
			if err != nil {
				return 0, err
			}
			j = rawjson.WS(w.b, e)
			if j >= len(w.b) {
				return 0, errBadJSON
			}
			if w.b[j] == ']' {
				return j + 1, nil
			}
			if w.b[j] != ',' {
				return 0, errBadJSON
			}
			j = rawjson.WS(w.b, j+1)
		}
	case '{':
		if depth >= 10000 {
			return 0, errBadJSON
		}
		return w.object(i, depth)
	default:
		return rawjson.ValueEnd(w.b, i)
	}
}

// What object needs to know of a key; the rest are keyOther.
const (
	keyOther = iota
	keyType
	keyFunction
	keyMime
	// blobKey may skip these, depending on siblings that can come after.
	keyToolCallID
	keyThoughtSignature
	keySignature
	keyEncrypted
	keyID
	keyData
)

// keyKind reads the key from its bytes (switch string(b) does not copy
// them: an agent's history has thousands of keys).
func keyKind(b []byte) int {
	switch string(b) {
	case "type":
		return keyType
	case "function":
		return keyFunction
	case "mime_type", "mimeType", "media_type":
		return keyMime
	case "tool_call_id":
		return keyToolCallID
	case "thought_signature", "thoughtSignature":
		return keyThoughtSignature
	case "signature":
		return keySignature
	case "encrypted_content":
		return keyEncrypted
	case "id":
		return keyID
	case "data":
		return keyData
	}
	return keyOther
}

type deferred struct {
	kind       int
	start, end int
}

// object walks each member once, as it comes, except those blobKey might
// skip: those wait until the object ends and every sibling is known (the
// last "type" wins, as in the decoded map).
func (w *rawWalk) object(i, depth int) (int, error) {
	var later []deferred
	var typ []byte // its "type", as text (compared, never kept)
	var function, mime bool
	j := rawjson.WS(w.b, i+1)
	if j < len(w.b) && w.b[j] == '}' {
		return j + 1, nil
	}
	for {
		ke, esc, err := rawjson.StringEnd(w.b, j)
		if err != nil {
			return 0, err
		}
		kind := keyOther
		if esc {
			key, err := rawjson.String(w.b, j, ke, true)
			if err != nil {
				return 0, err
			}
			kind = keyKind([]byte(key))
		} else {
			kind = keyKind(w.b[j+1 : ke-1])
		}
		j = rawjson.WS(w.b, ke)
		if j >= len(w.b) || w.b[j] != ':' {
			return 0, errBadJSON
		}
		vs := rawjson.WS(w.b, j+1)
		var ve int
		if kind >= keyToolCallID {
			if ve, err = rawjson.ValueEnd(w.b, vs); err != nil {
				return 0, err
			}
			later = append(later, deferred{kind, vs, ve})
		} else {
			if ve, err = w.value(vs, depth+1); err != nil {
				return 0, err
			}
			switch kind {
			case keyType:
				typ = nil
				if w.b[vs] == '"' {
					if _, tesc, _ := rawjson.StringEnd(w.b, vs); tesc {
						t, _ := rawjson.String(w.b, vs, ve, true)
						typ = []byte(t)
					} else {
						typ = w.b[vs+1 : ve-1]
					}
				}
			case keyFunction:
				function = true
			case keyMime:
				mime = true
			}
		}
		j = rawjson.WS(w.b, ve)
		if j >= len(w.b) {
			return 0, errBadJSON
		}
		if w.b[j] == '}' {
			break
		}
		if w.b[j] != ',' {
			return 0, errBadJSON
		}
		j = rawjson.WS(w.b, j+1)
	}
	for _, m := range later {
		if skipMember(m.kind, typ, function, mime) {
			continue
		}
		if _, err := w.value(m.start, depth+1); err != nil {
			return 0, err
		}
	}
	return j + 1, nil
}

// skipMember is blobKey on what object gathered.
func skipMember(k int, typb []byte, function, mime bool) bool {
	switch k { // string(typb) == "…" compares without copying
	case keyToolCallID, keyThoughtSignature:
		return true
	case keySignature:
		return string(typb) == "thinking"
	case keyEncrypted:
		return string(typb) == "reasoning"
	case keyID:
		return function || string(typb) == "tool_use" || string(typb) == "function_call" || string(typb) == "tool_call"
	case keyData:
		return string(typb) == "base64" || mime
	}
	return false
}

// str scans the string literal [s, e) for every action, as ApplyValue does
// for each string, and records its redaction. The cache is keyed by the
// literal's bytes, hashed once for every action, so a string seen before
// with nothing in it is neither decoded nor copied.
func (w *rawWalk) str(s, e int, esc bool) error {
	lit := w.b[s:e]
	if len(lit) < minCached+2 {
		if seen, ok := w.short[string(lit)]; ok {
			w.replay(s, e, seen)
			return nil
		}
		seen, err := w.scanShort(s, e, esc)
		if err != nil {
			return err
		}
		if w.short == nil {
			w.short = map[string]*shortSeen{}
		}
		w.short[string(lit)] = seen
		w.replay(s, e, seen)
		return nil
	}
	var t string
	decoded := false
	decode := func() error {
		if !decoded {
			var err error
			t, err = rawjson.String(w.b, s, e, esc)
			decoded = err == nil
			return err
		}
		return nil
	}
	if esc || bytes.HasPrefix(lit, []byte(`"data:`)) {
		if err := decode(); err != nil {
			return err
		}
		if opaque(t) {
			return nil
		}
	}
	cached := cacheOn()
	var sum [sha256.Size]byte
	if cached {
		sum = sha256.Sum256(lit)
	}
	// text is what the scans read: the literal without its quotes when it
	// has no escapes (offsets in it are offsets in the literal, less one),
	// decoded otherwise. Only a scan the cache does not answer needs it.
	text := func() (string, error) {
		if !esc {
			return string(lit[1 : len(lit)-1]), nil
		}
		return t, nil // decoded above, to check opaque
	}
	// scan is cachedScan for action k on the literal's text, redacted for
	// the types in after (redacted is that text, when after is not 0).
	scan := func(k int, after uint8, redacted string) ([]Detection, error) {
		var key cacheKey
		if cached {
			key = cacheKey{sum: sum, types: w.masks[k], literal: true, after: after}
			if dets, ok := cacheGet(key); ok {
				return fromCache("", dets), nil // their Value is not used here
			}
		}
		in := redacted
		if after == 0 {
			var err error
			if in, err = text(); err != nil {
				return nil, err
			}
		}
		found := scanWith(in, w.sets[k], map[*class][]stretch{})
		if cached {
			cachePut(key, found)
		}
		return found, nil
	}
	if w.do[0] {
		dets, err := scan(0, 0, "")
		if err != nil {
			return err
		}
		w.note(0, dets)
	}
	var after uint8
	var redacted string
	if w.do[1] {
		dets, err := scan(1, 0, "")
		if err != nil {
			return err
		}
		if len(dets) > 0 {
			w.note(1, dets)
			var with []byte
			if !esc {
				with = redactLiteral(lit, dets)
				if w.do[2] {
					redacted = string(with[1 : len(with)-1])
				}
			} else {
				if err := decode(); err != nil {
					return err
				}
				redacted = redactText(t, dets)
				if with, err = json.Marshal(redacted); err != nil {
					return err
				}
			}
			w.repl = append(w.repl, replacement{s, e, with})
			after = w.masks[1]
		}
	}
	if w.do[2] {
		dets, err := scan(2, after, redacted)
		if err != nil {
			return err
		}
		w.note(2, dets)
	}
	return nil
}

// redactLiteral is redactText on a string literal without escapes, done on
// its bytes: the markers need no escaping, so the result is the literal
// with each detection (offsets in its text) replaced.
func redactLiteral(lit []byte, dets []Detection) []byte {
	sortByStart(dets)
	out := bytes.NewBuffer(make([]byte, 0, len(lit)+24*len(dets)))
	last := 0 // the opening quote, then the text up to each detection
	for _, d := range dets {
		out.Write(lit[last : d.Start+1])
		writeMarker(out, d.Type)
		last = d.End + 1
	}
	out.Write(lit[last:])
	return out.Bytes()
}

// scanShort is str for a literal too short for the cache, recording what
// it found instead of noting it.
func (w *rawWalk) scanShort(s, e int, esc bool) (*shortSeen, error) {
	seen := &shortSeen{}
	t, err := rawjson.String(w.b, s, e, esc)
	if err != nil || opaque(t) {
		return seen, err
	}
	st := map[*class][]stretch{}
	if w.do[0] {
		seen.dets[0] = scanWith(t, w.sets[0], st)
	}
	if w.do[1] {
		if dets := scanWith(t, w.sets[1], st); len(dets) > 0 {
			seen.dets[1] = dets
			t = redactText(t, dets)
			if seen.with, err = json.Marshal(t); err != nil {
				return nil, err
			}
			st = map[*class][]stretch{} // the text changed
		}
	}
	if w.do[2] {
		seen.dets[2] = scanWith(t, w.sets[2], st)
	}
	return seen, nil
}

func (w *rawWalk) replay(s, e int, seen *shortSeen) {
	for k := range seen.dets {
		w.note(k, seen.dets[k])
	}
	if seen.with != nil {
		w.repl = append(w.repl, replacement{s, e, seen.with})
	}
}

func (w *rawWalk) note(k int, dets []Detection) {
	for _, d := range dets {
		if !w.seen[k][d.Type] {
			w.seen[k][d.Type] = true
			w.lists[k] = append(w.lists[k], d.Type)
		}
	}
}

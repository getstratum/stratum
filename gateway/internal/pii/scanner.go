package pii

import (
	"bytes"
	"encoding/json"
	"regexp"
	"sort"
	"strings"
)

// Result is what a scan of a full request body produces.
type Result struct {
	Flagged bool
	Types   []string // deduplicated, sorted-by-first-seen list of PII types found
}

// nonDigit strips separators so Luhn/CI checks run against pure digits.
var nonDigit = regexp.MustCompile(`[^\d]`)

// scanText runs every enabled detector against a single string value and
// returns the matches, filtered by their respective validators.
func scanText(text string, enabledTypes map[string]bool) []Detection {
	return cachedScan(text, enabledTypes, map[*class][]stretch{})
}

// scanWith is scanText with the stretches of text found so far (per
// class, regions.go), to share between scans of the same text.
func scanWith(text string, enabledTypes map[string]bool, cache map[*class][]stretch) []Detection {
	var out []Detection

	for _, typ := range AllTypes {
		if !enabledTypes[typ] {
			continue
		}
		re := patterns[typ]
		for _, loc := range findAll(typ, re, text, cache) {
			match := text[loc[0]:loc[1]]

			switch typ {
			case TypeCreditCard:
				if !luhnValid(nonDigit.ReplaceAllString(match, "")) {
					continue
				}
			case TypeCIUY:
				if !ciUYValid(nonDigit.ReplaceAllString(match, "")) {
					continue
				}
			case TypeAPIKey:
				if !secretShaped(match) {
					continue
				}
			case TypePhone:
				// Digits inside an identifier (ap_d90f85987696, a hash, a
				// version) are not a phone: it stands on its own.
				if insideWord(text, loc[0], loc[1]) {
					continue
				}
			}

			out = append(out, Detection{Type: typ, Start: loc[0], End: loc[1], Value: match})
		}
	}
	return disjoint(text, out)
}

// insideWord: the match touches a letter, a digit or _ on either side.
func insideWord(text string, start, end int) bool {
	word := func(c byte) bool {
		return c == '_' || (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
	}
	return (start > 0 && word(text[start-1])) || (end < len(text) && word(text[end]))
}

// rank orders detectors for the same text: the more specific (validated)
// one names it. "4111 1111 1111 1111" is a card, not the phone number the
// loose phone pattern also finds in its first 14 characters.
var rank = map[string]int{
	TypeEmail: 0, TypeCreditCard: 1, TypeSSN: 2, TypeCIUY: 3, TypeAPIKey: 4, TypeIPAddress: 5, TypePhone: 6,
}

// disjoint turns detections that overlap into one, so redaction replaces
// each stretch of text once. Replacing two overlapping matches one after
// the other used offsets the first replacement had shifted, and left part
// of the data in the text ("[REDACTED:CREDIT_CARD]11"). The first match,
// then the longest, then the most specific, names the stretch; a match
// that runs past it extends it.
func disjoint(text string, dets []Detection) []Detection {
	if len(dets) < 2 {
		return dets
	}
	sort.SliceStable(dets, func(i, j int) bool {
		a, b := dets[i], dets[j]
		if a.Start != b.Start {
			return a.Start < b.Start
		}
		if la, lb := a.End-a.Start, b.End-b.Start; la != lb {
			return la > lb
		}
		return rank[a.Type] < rank[b.Type]
	})
	out := dets[:1]
	for _, d := range dets[1:] {
		last := &out[len(out)-1]
		if d.Start >= last.End {
			out = append(out, d)
			continue
		}
		if d.End > last.End {
			last.End = d.End
			last.Value = text[last.Start:last.End]
		}
	}
	return out
}

// redactText replaces each detection with a [REDACTED:TYPE] marker,
// processing right-to-left so earlier byte offsets stay valid. The
// detections must not overlap (scanText makes them disjoint).
func redactText(text string, detections []Detection) string {
	if len(detections) == 0 {
		return text
	}
	sortByStart(detections)
	var b strings.Builder
	b.Grow(len(text) + 24*len(detections))
	last := 0
	for _, d := range detections {
		b.WriteString(text[last:d.Start])
		writeMarker(&b, d.Type)
		last = d.End
	}
	b.WriteString(text[last:])
	return b.String()
}

// sortByStart orders detections (disjoint, few) by where they start.
func sortByStart(ds []Detection) {
	for i := 1; i < len(ds); i++ {
		for j := i; j > 0 && ds[j].Start < ds[j-1].Start; j-- {
			ds[j], ds[j-1] = ds[j-1], ds[j]
		}
	}
}

type byteWriter interface {
	WriteString(string) (int, error)
}

func writeMarker(b byteWriter, typ string) {
	b.WriteString("[REDACTED:")
	b.WriteString(strings.ToUpper(typ))
	b.WriteString("]")
}

func enabledSet(types []string) map[string]bool {
	m := make(map[string]bool, len(types))
	if len(types) == 0 {
		for _, t := range AllTypes {
			m[t] = true // no explicit list → scan for everything
		}
		return m
	}
	for _, t := range types {
		m[t] = true
	}
	return m
}

// ScanJSON walks a raw JSON request body, scanning every string leaf value
// for PII. Structural JSON (keys, punctuation) is never scanned, which
// keeps false positives low and redaction precise.
func ScanJSON(rawBody []byte, types []string) (Result, error) {
	parsed, err := decode(rawBody)
	if err != nil {
		return Result{}, err
	}

	enabled := enabledSet(types)
	seen := map[string]bool{}
	var order []string

	walkStrings(parsed, func(s string) {
		for _, d := range scanText(s, enabled) {
			if !seen[d.Type] {
				seen[d.Type] = true
				order = append(order, d.Type)
			}
		}
	})

	return Result{Flagged: len(order) > 0, Types: order}, nil
}

// RedactJSON returns a copy of the JSON body with every detected PII
// string leaf redacted in place. Used when policy action = "redact".
func RedactJSON(rawBody []byte, types []string) ([]byte, Result, error) {
	parsed, err := decode(rawBody)
	if err != nil {
		return rawBody, Result{}, err
	}

	enabled := enabledSet(types)
	seen := map[string]bool{}
	var order []string

	redacted := transformStrings(parsed, func(s string) string {
		dets := scanText(s, enabled)
		if len(dets) == 0 {
			return s
		}
		for _, d := range dets {
			if !seen[d.Type] {
				seen[d.Type] = true
				order = append(order, d.Type)
			}
		}
		return redactText(s, dets)
	})

	out, err := json.Marshal(redacted)
	return out, Result{Flagged: len(order) > 0, Types: order}, err
}

// Apply is a policy's content rules in one pass over the body: the types
// to block, to redact and to log, each scanned as its own ScanJSON or
// RedactJSON call would (same detections), but decoding the body once and
// finding each string's stretches once. blocked: the block types found
// (the caller refuses the request); found: those redacted and logged.
// out is body itself when nothing was redacted.
func Apply(rawBody []byte, block, redact, log []string) (out []byte, blocked, found []string, err error) {
	if len(block)+len(redact)+len(log) == 0 {
		return rawBody, nil, nil, nil
	}
	parsed, err := decode(rawBody)
	if err != nil {
		return rawBody, nil, nil, err
	}
	result, changed, blocked, found := ApplyValue(parsed, block, redact, log)
	if len(blocked) > 0 || !changed {
		return rawBody, blocked, found, nil
	}
	if out, err = json.Marshal(result); err != nil {
		return rawBody, nil, nil, err
	}
	return out, nil, found, nil
}

// ApplyValue is Apply on a body already decoded (with UseNumber), so the
// gateway does not decode and encode it once more: the cost of a long
// prompt. changed says whether something was redacted (then result is a
// new value; the one given is not modified).
func ApplyValue(parsed any, block, redact, log []string) (result any, changed bool, blocked, found []string) {
	if len(block)+len(redact)+len(log) == 0 {
		return parsed, false, nil, nil
	}
	sets := [3]map[string]bool{enabledSet(block), enabledSet(redact), enabledSet(log)}
	var lists [3][]string
	seen := [3]map[string]bool{{}, {}, {}}
	note := func(k int, dets []Detection) {
		for _, d := range dets {
			if !seen[k][d.Type] {
				seen[k][d.Type] = true
				lists[k] = append(lists[k], d.Type)
			}
		}
	}
	fn := func(s string) string {
		cache := map[*class][]stretch{}
		if len(block) > 0 {
			note(0, cachedScan(s, sets[0], cache))
		}
		if len(redact) > 0 {
			if dets := cachedScan(s, sets[1], cache); len(dets) > 0 {
				note(1, dets)
				s = redactText(s, dets)
				changed = true
				cache = map[*class][]stretch{} // the text changed
			}
		}
		if len(log) > 0 {
			note(2, cachedScan(s, sets[2], cache))
		}
		return s
	}
	if len(redact) > 0 {
		result = transformStrings(parsed, fn)
	} else {
		// Nothing to change: walk without copying the body.
		walkStrings(parsed, func(s string) { fn(s) })
		result = parsed
	}
	if len(lists[0]) > 0 {
		return parsed, false, lists[0], nil // refused: nothing else matters
	}
	if !changed {
		result = parsed
	}
	return result, changed, nil, append(lists[1], lists[2]...)
}

// Images and other files a request carries inline are base64: digits and
// letters that the patterns can mistake for a phone, a card or a key, and
// that redaction would corrupt. They are not text, so they are skipped:
//
//   - a data: URI ("data:image/png;base64,..."), the OpenAI format;
//   - "data" next to "type": "base64" (Anthropic's image and document
//     sources) or next to a MIME type (Gemini's inline_data).
func opaque(s string) bool {
	if !strings.HasPrefix(s, "data:") {
		return false
	}
	head := s
	if len(head) > 200 {
		head = head[:200]
	}
	return strings.Contains(head, ";base64,")
}

// Ids and signatures of tool calls are the provider's own opaque values,
// sent back as they came: Groq's call ids ("fc_" and a UUID) look like a
// key to the API key pattern, and Gemini 3 refuses a step whose
// thought_signature changed. They are skipped too:
//
//   - "tool_call_id" (OpenAI's tool messages);
//   - "id" of a tool call (next to "function", or of type tool_use,
//     function_call or tool_call);
//   - "thought_signature" (Gemini), "signature" of a thinking block
//     (Anthropic) and "encrypted_content" of a reasoning item (OpenAI).
//
// The arguments of a call, and every tool result, are still scanned.
func blobKey(m map[string]any, k string) bool {
	t, _ := m["type"].(string)
	switch k {
	case "tool_call_id", "thought_signature", "thoughtSignature":
		return true
	case "signature":
		return t == "thinking"
	case "encrypted_content":
		return t == "reasoning"
	case "id":
		if _, ok := m["function"]; ok {
			return true
		}
		return t == "tool_use" || t == "function_call" || t == "tool_call"
	}
	if k != "data" {
		return false
	}
	if t, _ := m["type"].(string); t == "base64" {
		return true
	}
	_, mime := m["mime_type"]
	_, mime2 := m["mimeType"]
	_, mime3 := m["media_type"]
	return mime || mime2 || mime3
}

// walkStrings visits every string leaf in a decoded JSON value tree, but
// for inline files (opaque, blobKey).
func walkStrings(v any, fn func(string)) {
	switch val := v.(type) {
	case string:
		if !opaque(val) {
			fn(val)
		}
	case []any:
		for _, item := range val {
			walkStrings(item, fn)
		}
	case map[string]any:
		for k, item := range val {
			if !blobKey(val, k) {
				walkStrings(item, fn)
			}
		}
	}
}

// transformStrings rebuilds a decoded JSON value tree, replacing every
// string leaf with fn(leaf). Used to produce the redacted body.
func transformStrings(v any, fn func(string) string) any {
	switch val := v.(type) {
	case string:
		if opaque(val) {
			return val
		}
		return fn(val)
	case []any:
		out := make([]any, len(val))
		for i, item := range val {
			out[i] = transformStrings(item, fn)
		}
		return out
	case map[string]any:
		out := make(map[string]any, len(val))
		for k, item := range val {
			if blobKey(val, k) {
				out[k] = item
				continue
			}
			out[k] = transformStrings(item, fn)
		}
		return out
	default:
		return v
	}
}

// decode parses JSON keeping numbers as json.Number, so re-encoding a
// redacted body does not turn large integers (seeds, ids) into floats.
func decode(raw []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	return v, nil
}

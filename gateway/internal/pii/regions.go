package pii

import "regexp"

// The detectors' regular expressions are linear but slow on long text
// (Go's regexp: 11 to 41 MB/s for these patterns), and an agent's request
// is tens of KB of prose: scanning it whole cost the gateway milliseconds
// per request (2.6 ms for 8 KB, measured 2026-12-22), over its target of
// p99 3 ms for all of its own work.
//
// Every match of a detector is made only of the characters its pattern
// can match: digits and separators for phone, card, SSN, CI and IP;
// address characters around an @ for email; letters, digits, - and _ for
// keys. So the gateway first finds, with a byte loop, the stretches made
// of those characters that could hold a match (with a digit, with an @,
// 20 or more long), and runs the expression only there, with one byte of
// context on each side so \b sees what it saw in the whole text. A match
// cannot cross a character outside its class, so the matches are the same
// as on the whole text; prose, which has none of these, is skipped.

type class struct {
	in   [256]bool // a character a match can be made of
	need [256]bool // the ones counted to see if a stretch is worth a look
	min  int       // the shortest match possible, in characters
}

// minNeed is, per detector, how many of its class's counted characters
// the shortest match holds: digits for the number detectors, @ for email.
// A stretch with fewer is not looked at by that detector.
var minNeed = map[string]int{
	TypePhone: 6, TypeCreditCard: 13, TypeSSN: 9, TypeCIUY: 8, TypeIPAddress: 4,
	TypeEmail: 1, TypeAPIKey: 0,
}

func newClass(in func(c byte) bool, need func(c byte) bool, min int) *class {
	cl := &class{min: min}
	for c := 0; c < 256; c++ {
		cl.in[c] = in(byte(c))
		cl.need[c] = need != nil && need(byte(c))
	}
	return cl
}

func isDigit(c byte) bool { return c >= '0' && c <= '9' }

func isAlnum(c byte) bool {
	return isDigit(c) || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
}

var (
	// Phone, card, SSN, CI and IP: digits, and the spaces, dots, dashes,
	// parentheses and + between them. The shortest is a phone of six
	// digits ("123456"); an IP has four digits at least.
	numberClass = newClass(func(c byte) bool {
		return isDigit(c) || c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f' || c == '\v' ||
			c == '.' || c == '-' || c == '(' || c == ')' || c == '+'
	}, isDigit, 6)
	// Email: an address, with its @.
	emailClass = newClass(func(c byte) bool {
		return isAlnum(c) || c == '.' || c == '_' || c == '%' || c == '+' || c == '-' || c == '@'
	}, func(c byte) bool { return c == '@' }, 6)
	// Keys: letters, digits, - and _, 20 at least (AKIA and 16).
	keyClass = newClass(func(c byte) bool { return isAlnum(c) || c == '_' || c == '-' }, nil, 20)

	classOf = map[string]*class{
		TypePhone: numberClass, TypeCreditCard: numberClass, TypeSSN: numberClass,
		TypeCIUY: numberClass, TypeIPAddress: numberClass,
		TypeEmail: emailClass, TypeAPIKey: keyClass,
	}
)

// stretch is a run of a class's characters: [start, end), and how many of
// the counted ones it holds.
type stretch struct{ start, end, need int }

// stretches are the runs of cl's characters long enough to hold a match.
func stretches(text string, cl *class) []stretch {
	var out []stretch
	for i := 0; i < len(text); {
		if !cl.in[text[i]] {
			i++
			continue
		}
		s := stretch{start: i}
		for i < len(text) && cl.in[text[i]] {
			if cl.need[text[i]] {
				s.need++
			}
			i++
		}
		s.end = i
		if s.end-s.start >= cl.min {
			out = append(out, s)
		}
	}
	return out
}

// findAll is re.FindAllStringIndex(text, -1), looking only at the stretches
// of text a match of typ can be in.
func findAll(typ string, re *regexp.Regexp, text string, cache map[*class][]stretch) [][]int {
	cl := classOf[typ]
	if cl == nil {
		return re.FindAllStringIndex(text, -1)
	}
	st, ok := cache[cl]
	if !ok {
		st = stretches(text, cl)
		cache[cl] = st
	}
	var out [][]int
	for _, s := range st {
		if s.need < minNeed[typ] {
			continue
		}
		// One byte of context on each side, for \b: a match cannot include
		// it (it is not of the class), but the boundary depends on it.
		lo, hi := s.start, s.end
		if lo > 0 {
			lo--
		}
		if hi < len(text) {
			hi++
		}
		for _, loc := range re.FindAllStringIndex(text[lo:hi], -1) {
			out = append(out, []int{lo + loc[0], lo + loc[1]})
		}
	}
	return out
}

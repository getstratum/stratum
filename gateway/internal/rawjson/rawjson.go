// Package rawjson finds where JSON values start and end in a body without
// decoding them, checking the grammar as strictly as encoding/json.
//
// The gateway passes an agent's request on almost untouched, and those run
// to hundreds of KB (the whole history, again on every turn). encoding/json
// reads every byte through its scanner's state machine, once to validate
// and again to copy or compact; this reads strings with a table lookup per
// byte and skips the rest.
package rawjson

import (
	"encoding/binary"
	"encoding/json"
	"errors"
)

// ErrSyntax is any body that is not one valid JSON value.
var ErrSyntax = errors.New("rawjson: not valid JSON")

// maxDepth is encoding/json's own nesting limit.
const maxDepth = 10000

// Member is one member of an object: its key, decoded, and where its value
// is in the body.
type Member struct {
	Key        string
	Start, End int
}

// WS is the index of the first byte at or after i that is not whitespace.
func WS(b []byte, i int) int {
	for i < len(b) && (b[i] == ' ' || b[i] == '\n' || b[i] == '\r' || b[i] == '\t') {
		i++
	}
	return i
}

// plain marks the bytes a string may hold as they are: not a quote, a
// backslash or a control character.
var plain = func() (t [256]bool) {
	for c := 0x20; c < 256; c++ {
		t[c] = c != '"' && c != '\\'
	}
	return
}()

const ones = 0x0101010101010101

func isHex(c byte) bool {
	return '0' <= c && c <= '9' || 'a' <= c && c <= 'f' || 'A' <= c && c <= 'F'
}

// StringEnd checks the string literal starting at b[i] (its quote) and
// returns the index right after it. escaped says it has a backslash, so
// decoding it needs more than dropping the quotes.
func StringEnd(b []byte, i int) (end int, escaped bool, err error) {
	if i >= len(b) || b[i] != '"' {
		return 0, false, ErrSyntax
	}
	for j := i + 1; j < len(b); {
		// Eight bytes at a time while none is a quote, a backslash or a
		// control character (the usual SWAR tests for a zero byte and for a
		// byte under 0x20).
		for j+8 <= len(b) {
			x := binary.LittleEndian.Uint64(b[j:])
			q, bs := x^(ones*'"'), x^(ones*'\\')
			if ((q-ones)&^q|(bs-ones)&^bs|(x-ones*0x20)&^x)&(ones*0x80) != 0 {
				break
			}
			j += 8
		}
		if j >= len(b) {
			break
		}
		c := b[j]
		if plain[c] {
			j++
			continue
		}
		switch c {
		case '"':
			return j + 1, escaped, nil
		case '\\':
			escaped = true
			if j+1 >= len(b) {
				return 0, false, ErrSyntax
			}
			switch b[j+1] {
			case '"', '\\', '/', 'b', 'f', 'n', 'r', 't':
				j += 2
			case 'u':
				if j+5 >= len(b) || !isHex(b[j+2]) || !isHex(b[j+3]) || !isHex(b[j+4]) || !isHex(b[j+5]) {
					return 0, false, ErrSyntax
				}
				j += 6
			default:
				return 0, false, ErrSyntax
			}
		default: // a control character
			return 0, false, ErrSyntax
		}
	}
	return 0, false, ErrSyntax
}

// String decodes the string literal b[s:e] (quotes included).
func String(b []byte, s, e int, escaped bool) (string, error) {
	if !escaped {
		return string(b[s+1 : e-1]), nil
	}
	var t string
	err := json.Unmarshal(b[s:e], &t)
	return t, err
}

func digits(b []byte, i int) int {
	for i < len(b) && '0' <= b[i] && b[i] <= '9' {
		i++
	}
	return i
}

func numberEnd(b []byte, i int) (int, error) {
	j := i
	if j < len(b) && b[j] == '-' {
		j++
	}
	switch {
	case j < len(b) && b[j] == '0':
		j++
	case j < len(b) && '1' <= b[j] && b[j] <= '9':
		j = digits(b, j)
	default:
		return 0, ErrSyntax
	}
	if j < len(b) && b[j] == '.' {
		k := digits(b, j+1)
		if k == j+1 {
			return 0, ErrSyntax
		}
		j = k
	}
	if j < len(b) && (b[j] == 'e' || b[j] == 'E') {
		j++
		if j < len(b) && (b[j] == '+' || b[j] == '-') {
			j++
		}
		k := digits(b, j)
		if k == j {
			return 0, ErrSyntax
		}
		j = k
	}
	return j, nil
}

func literalEnd(b []byte, i int, lit string) (int, error) {
	if len(b)-i < len(lit) || string(b[i:i+len(lit)]) != lit {
		return 0, ErrSyntax
	}
	return i + len(lit), nil
}

// ValueEnd checks the value starting at b[i] and returns the index right
// after it.
func ValueEnd(b []byte, i int) (int, error) { return valueEnd(b, i, 0) }

func valueEnd(b []byte, i, depth int) (int, error) {
	if i >= len(b) {
		return 0, ErrSyntax
	}
	switch c := b[i]; {
	case c == '"':
		e, _, err := StringEnd(b, i)
		return e, err
	case c == '{' || c == '[':
		if depth >= maxDepth {
			return 0, ErrSyntax
		}
		closer := byte('}')
		if c == '[' {
			closer = ']'
		}
		j := WS(b, i+1)
		if j < len(b) && b[j] == closer {
			return j + 1, nil
		}
		for {
			if c == '{' {
				ke, _, err := StringEnd(b, j)
				if err != nil {
					return 0, err
				}
				j = WS(b, ke)
				if j >= len(b) || b[j] != ':' {
					return 0, ErrSyntax
				}
				j = WS(b, j+1)
			}
			e, err := valueEnd(b, j, depth+1)
			if err != nil {
				return 0, err
			}
			j = WS(b, e)
			if j >= len(b) {
				return 0, ErrSyntax
			}
			if b[j] == closer {
				return j + 1, nil
			}
			if b[j] != ',' {
				return 0, ErrSyntax
			}
			j = WS(b, j+1)
		}
	case c == 't':
		return literalEnd(b, i, "true")
	case c == 'f':
		return literalEnd(b, i, "false")
	case c == 'n':
		return literalEnd(b, i, "null")
	default:
		return numberEnd(b, i)
	}
}

// Valid reports whether b is one JSON value, with only whitespace around.
func Valid(b []byte) bool {
	e, err := ValueEnd(b, WS(b, 0))
	return err == nil && WS(b, e) == len(b)
}

// Object checks that b is one JSON object and returns its members, in the
// order they appear (a key given twice appears twice).
func Object(b []byte) ([]Member, error) {
	i := WS(b, 0)
	if i >= len(b) || b[i] != '{' {
		return nil, ErrSyntax
	}
	var ms []Member
	j := WS(b, i+1)
	if j < len(b) && b[j] == '}' {
		if WS(b, j+1) != len(b) {
			return nil, ErrSyntax
		}
		return ms, nil
	}
	for {
		ke, esc, err := StringEnd(b, j)
		if err != nil {
			return nil, err
		}
		key, err := String(b, j, ke, esc)
		if err != nil {
			return nil, err
		}
		j = WS(b, ke)
		if j >= len(b) || b[j] != ':' {
			return nil, ErrSyntax
		}
		vs := WS(b, j+1)
		ve, err := valueEnd(b, vs, 1)
		if err != nil {
			return nil, err
		}
		ms = append(ms, Member{key, vs, ve})
		j = WS(b, ve)
		if j >= len(b) {
			return nil, ErrSyntax
		}
		if b[j] == '}' {
			if WS(b, j+1) != len(b) {
				return nil, ErrSyntax
			}
			return ms, nil
		}
		if b[j] != ',' {
			return nil, ErrSyntax
		}
		j = WS(b, j+1)
	}
}

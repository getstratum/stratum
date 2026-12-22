package rawjson

import (
	"encoding/json"
	"math/rand"
	"testing"
)

// Valid agrees with encoding/json on valid bodies and on every way to
// break them.
func TestValidAsEncodingJSON(t *testing.T) {
	seeds := []string{
		`{"a":[1,-2.5e+3,0,true,false,null,"x\"y\\z\u00e9\n"],"b":{"c":{}},"d":[],"e":"😀"}`,
		`[{"role":"user","content":[{"type":"text","text":"hola"}]}, 1e9, -0.0]`,
		`"\ud83d\ude00"`, `0`, `-1`, ` {"x" : [ 1 , 2 ] } `,
	}
	bad := []string{``, `{`, `{"a"}`, `{"a":}`, `[1,]`, `{"a":1,}`, `01`, `1.`, `.5`, `1e`, `-`, `+1`,
		`tru`, `nul`, `"a`, "\"a\x01\"", `"\x"`, `"\u12g4"`, `{a:1}`, `[1 2]`, `{"a":1}x`, `{"a":1}{}`, `NaN`}
	for _, s := range append(seeds, bad...) {
		if Valid([]byte(s)) != json.Valid([]byte(s)) {
			t.Errorf("%q: Valid %v, encoding/json %v", s, Valid([]byte(s)), json.Valid([]byte(s)))
		}
	}
	r := rand.New(rand.NewSource(3))
	alphabet := []byte(`{}[]:," \\u0aeE.+-1tfnrulse` + "\x01\n")
	for n := 0; n < 200000; n++ {
		b := []byte(seeds[r.Intn(len(seeds))])
		for k := r.Intn(3) + 1; k > 0; k-- {
			p := r.Intn(len(b))
			switch r.Intn(3) {
			case 0:
				b[p] = alphabet[r.Intn(len(alphabet))]
			case 1:
				b = append(b[:p], b[p+1:]...)
			default:
				b = append(b[:p], append([]byte{alphabet[r.Intn(len(alphabet))]}, b[p:]...)...)
			}
			if len(b) == 0 {
				break
			}
		}
		if Valid(b) != json.Valid(b) {
			t.Fatalf("%q: Valid %v, encoding/json %v", b, Valid(b), json.Valid(b))
		}
	}
}

func TestObject(t *testing.T) {
	b := []byte(` {"model":"m", "a\u0062":[1,{"x":2}] ,"model":"n"} `)
	ms, err := Object(b)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{`model="m"`, `ab=[1,{"x":2}]`, `model="n"`}
	if len(ms) != len(want) {
		t.Fatalf("%v", ms)
	}
	for i, m := range ms {
		if got := m.Key + "=" + string(b[m.Start:m.End]); got != want[i] {
			t.Errorf("%d: %s, want %s", i, got, want[i])
		}
	}
	for _, s := range []string{`[1]`, `"x"`, `{"a":1} 2`, `{"a":1`} {
		if _, err := Object([]byte(s)); err == nil {
			t.Errorf("%q: no error", s)
		}
	}
}

package pii

import (
	"encoding/json"
	"math/rand"
	"reflect"
	"sort"
	"strings"
	"testing"
)

// randomBody builds a request with what real ones carry: messages with
// text or parts, tool calls and their results, inline files, thinking
// blocks, escapes, numbers and literals, keys given twice.
func randomBody(r *rand.Rand) string {
	texts := []string{
		"hola, ¿cómo estás?", "mi correo es lucia@example.com", "llamame al +598 99 123 456",
		"tarjeta 4111 1111 1111 1111", "clave sk-abcdefghijklmnopqrstuvwxyz012345", "CI 1.234.567-2",
		"línea uno\nlínea dos\t\"citada\" \\ barra", "<b>html</b> & más", "nada", "123-45-6789 desde 10.0.0.1",
		"fc_3f2b9c1e-4a5d-4e6f-8a9b-0c1d2e3f4a5b", "data:image/png;base64,iVBORw0KGgo4111111111111111",
		"😀 emoji y \u2028 separador",
	}
	q := func(s string) string { b, _ := json.Marshal(s); return string(b) }
	pick := func() string {
		t := texts[r.Intn(len(texts))]
		if r.Intn(3) == 0 { // long enough for the cache
			t = strings.Repeat(t+" ", 140/len(t)+1) + texts[r.Intn(len(texts))]
		}
		return q(t)
	}
	var part func(depth int) string
	part = func(depth int) string {
		switch r.Intn(9) {
		case 0:
			return `{"type":"text","text":` + pick() + `}`
		case 1:
			return `{"type":"image","source":{"type":"base64","media_type":"image/png","data":` + pick() + `}}`
		case 2:
			return `{"type":"thinking","thinking":` + pick() + `,"signature":` + pick() + `}`
		case 3:
			return `{"type":"tool_use","id":` + pick() + `,"name":"buscar","input":{"q":` + pick() + `}}`
		case 4:
			return `{"id":` + pick() + `,"type":"function","function":{"name":"f","arguments":` + pick() + `}}`
		case 5:
			return `{"inline_data":{"mime_type":"image/png","data":` + pick() + `}}`
		case 6:
			return `{"type":"text","text":` + pick() + `,"type":"base64","data":` + pick() + `}`
		case 7:
			if depth < 3 {
				return `[` + part(depth+1) + `, ` + pick() + ` , 12345678901234567890, true, null]`
			}
			return pick()
		default:
			return pick()
		}
	}
	var msgs []string
	for k := r.Intn(6); k >= 0; k-- {
		content := pick()
		if r.Intn(2) == 0 {
			var ps []string
			for n := r.Intn(4); n >= 0; n-- {
				ps = append(ps, part(0))
			}
			content = "[" + strings.Join(ps, ",") + "]"
		}
		m := `{"role":"user","content":` + content
		if r.Intn(4) == 0 {
			m += `,"tool_call_id":` + pick()
		}
		msgs = append(msgs, m+"}")
	}
	return `{ "model":"m", "temperature":0.25e1, "max_tokens":1024, "messages":[` + strings.Join(msgs, ",\n ") + `], "system":` + pick() + `}`
}

func setOf(xs []string) []string {
	out := append([]string(nil), xs...)
	sort.Strings(out)
	return out
}

// ApplyRaw decides and redacts as Apply on the decoded tree: scanning, and
// answered from the cache (each body twice, the second from it).
func TestApplyRawDecidesAsTheTree(t *testing.T) {
	t.Cleanup(func() { SetCacheSize(8192) })
	for _, size := range []int{0, 8192} {
		SetCacheSize(size)
		applyRawAsTheTree(t, size > 0)
	}
	if hits, _ := CacheStats(); hits == 0 {
		t.Fatal("the cache answered nothing")
	}
}

func applyRawAsTheTree(t *testing.T, twice bool) {
	passes := 1
	if twice {
		passes = 2
	}
	cases := [][3][]string{
		{SecretTypes, PersonalTypes, nil},
		{nil, PersonalTypes, SecretTypes},
		{[]string{TypeEmail}, []string{TypePhone, TypeCreditCard}, []string{TypeIPAddress, TypeAPIKey}},
		{nil, AllTypes, nil},
		{nil, nil, AllTypes},
	}
	r := rand.New(rand.NewSource(7))
	for n := 0; n < 3000; n++ {
		body := randomBody(r)
		if !json.Valid([]byte(body)) {
			t.Fatalf("not JSON: %s", body)
		}
		for _, c := range cases {
			for pass := 0; pass < passes; pass++ {
				wantOut, wantBlocked, wantFound, err := Apply([]byte(body), c[0], c[1], c[2])
				if err != nil {
					t.Fatal(err)
				}
				gotOut, gotBlocked, gotFound, err := ApplyRaw([]byte(body), c[0], c[1], c[2])
				if err != nil {
					t.Fatalf("%v on %s", err, body)
				}
				if !reflect.DeepEqual(setOf(gotBlocked), setOf(wantBlocked)) || !reflect.DeepEqual(setOf(gotFound), setOf(wantFound)) {
					t.Fatalf("%v on %s:\n raw  blocked %v found %v\n tree blocked %v found %v", c, body, gotBlocked, gotFound, wantBlocked, wantFound)
				}
				// The same body once decoded. With a key given twice the tree keeps
				// the last; ApplyRaw keeps both, scanned: compare what a decoder
				// reads, the last.
				var got, want any
				if err := json.Unmarshal(gotOut, &got); err != nil {
					t.Fatalf("ApplyRaw output is not JSON: %v\n%s", err, gotOut)
				}
				json.Unmarshal(wantOut, &want)
				if !reflect.DeepEqual(got, want) {
					t.Fatalf("%v on %s:\n raw  %s\n tree %s", c, body, gotOut, wantOut)
				}
			}
		}
	}
}

func TestApplyRawRefusesWhatIsNotJSON(t *testing.T) {
	for _, bad := range []string{`{"a":`, `{"a":"x}`, `{"a":1} x`, `[1,2`, `{"a" 1}`, ``} {
		if _, _, _, err := ApplyRaw([]byte(bad), nil, PersonalTypes, nil); err == nil {
			t.Errorf("%q: no error", bad)
		}
	}
}

// An agent's request: about 300 KB of history, the same every turn but the
// last, with personal data in many messages. `go test -bench ApplyRaw`.
func BenchmarkApplyRaw300KB(b *testing.B) {
	turns := []string{
		"Hola, hice un pedido y todavía no llegó. Lo pagué con la tarjeta 4111 1111 1111 1111; mi teléfono es +598 99 123 456 y mi correo es lucia.pereyra@example.com.",
		"Gracias por escribir. Revisé el pedido: salió del depósito el martes y está en manos del correo. Normalmente tarda entre tres y cinco días hábiles. ¿Quieres que te avise?",
		"Sí, por favor.\nTambién quería saber si puedo cambiar la dirección de entrega a \"Rivera 2345\", apartamento 3.",
	}
	var msgs []string
	for size, i := 0, 0; size < 300<<10; i++ {
		q, _ := json.Marshal(turns[i%len(turns)])
		msgs = append(msgs, `{"role":"user","content":`+string(q)+`}`)
		size += len(q) + 30
	}
	body := []byte(`{"model":"m","messages":[` + strings.Join(msgs, ",") + `]}`)
	b.SetBytes(int64(len(body)))
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		if _, _, _, err := ApplyRaw(body, SecretTypes, PersonalTypes, nil); err != nil {
			b.Fatal(err)
		}
	}
}

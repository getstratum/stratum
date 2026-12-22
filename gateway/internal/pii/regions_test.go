package pii

import (
	"encoding/json"
	"math/rand"
	"reflect"
	"strings"
	"testing"
)

// The stretches must find exactly what the expressions find on the whole
// text: the same matches, at the same offsets.
func TestStretchesFindWhatTheWholeTextDoes(t *testing.T) {
	pieces := []string{
		"hola ", "Hola, ", "pedido ", "PED-2026-118734", " ", "\n", "\t", ".", "-", "(", ")", "+", "@", "_", "%",
		"lucia.pereyra@example.com", "a@b.cc", "x@", "@y.zz", "+598 99 123 456", "(02) 2900 1234", "099123456", "123456",
		"4111 1111 1111 1111", "4111-1111-1111-1111", "123-45-6789", "1.234.567-2", "12345672", "192.168.0.1", "10.0.0.256",
		"sk-abcdefghijklmnopqrstuvwxyz012345", "aig_sk_ABCDEFGHIJKLMNOPQRSTUV", "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
		"AKIAABCDEFGHIJKLMNOP", "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8", "stratum-demo-enterprise-stratum-gateway-1",
		"ñandú ", "año2026", "x", "7", "42", "é", "Z9", "__", "--",
	}
	r := rand.New(rand.NewSource(42))
	for n := 0; n < 4000; n++ {
		var b strings.Builder
		for k := r.Intn(40); k >= 0; k-- {
			b.WriteString(pieces[r.Intn(len(pieces))])
		}
		text := b.String()
		cache := map[*class][]stretch{}
		for _, typ := range AllTypes {
			want := patterns[typ].FindAllStringIndex(text, -1)
			got := findAll(typ, patterns[typ], text, cache)
			if len(want) == 0 && len(got) == 0 {
				continue
			}
			if !reflect.DeepEqual(want, got) {
				t.Fatalf("%s in %q:\n whole text %v\n stretches  %v", typ, text, want, got)
			}
		}
	}
}

func BenchmarkScanText8KB(b *testing.B) {
	turn := "Hola, hice un pedido la semana pasada y todavía no llegó. El número de pedido es PED-2026-118734 y lo pagué con la tarjeta terminada en 4417. ¿Me pueden decir dónde está? Si necesitan contactarme, mi teléfono es +598 99 123 456 y mi correo es lucia.pereyra@example.com. "
	text := strings.Repeat(turn, 30)
	all := enabledSet(AllTypes)
	b.SetBytes(int64(len(text)))
	for i := 0; i < b.N; i++ {
		scanText(text, all)
	}
}

// Apply decides as ScanJSON and RedactJSON did one after the other.
func TestApplyDecidesAsTheSeparateScans(t *testing.T) {
	texts := []string{
		"mi correo es lucia@example.com y mi teléfono +598 99 123 456",
		"tarjeta 4111 1111 1111 1111, clave sk-abcdefghijklmnopqrstuvwxyz012345",
		"nada que ver aquí", "CI 1.234.567-2 desde 192.168.0.1", "123-45-6789",
	}
	cases := [][3][]string{
		{SecretTypes, PersonalTypes, nil},
		{nil, PersonalTypes, SecretTypes},
		{[]string{TypeEmail}, []string{TypePhone, TypeCreditCard}, []string{TypeIPAddress, TypeAPIKey}},
		{nil, nil, AllTypes},
		{nil, nil, nil},
	}
	for _, text := range texts {
		body := []byte(`{"model":"m","n":12345678901234567890,"messages":[{"role":"user","content":` + strconvQuote(text) + `}]}`)
		for _, c := range cases {
			out, blocked, found, err := Apply(body, c[0], c[1], c[2])
			if err != nil {
				t.Fatal(err)
			}
			var wantBlocked, wantFound []string
			wantOut := body
			if len(c[0]) > 0 {
				if r, _ := ScanJSON(body, c[0]); r.Flagged {
					wantBlocked = r.Types
				}
			}
			if wantBlocked == nil {
				if len(c[1]) > 0 {
					o, r, _ := RedactJSON(body, c[1])
					if r.Flagged {
						wantOut = o
					}
					wantFound = append(wantFound, r.Types...)
				}
				if len(c[2]) > 0 {
					r, _ := ScanJSON(wantOut, c[2])
					wantFound = append(wantFound, r.Types...)
				}
			}
			if !reflect.DeepEqual(blocked, wantBlocked) || string(out) != string(wantOut) || strings.Join(found, ",") != strings.Join(wantFound, ",") {
				t.Errorf("%q %v:\n got  %s %v %v\n want %s %v %v", text, c, out, blocked, found, wantOut, wantBlocked, wantFound)
			}
		}
	}
}

func strconvQuote(s string) string { b, _ := json.Marshal(s); return string(b) }

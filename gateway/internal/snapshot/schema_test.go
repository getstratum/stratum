package snapshot

import (
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
)

// The gateway reads the sync by field name, and a name the control plane
// does not send is silently empty: per-kind personal data actions were
// read as pii_types while the console sent pii_type_actions, and never
// applied. Every field the gateway reads must be one the contract names.
func TestWireFieldsAreInTheSyncSchema(t *testing.T) {
	raw, err := os.ReadFile("../../../api/sync/v2/sync-response.schema.json")
	if err != nil {
		t.Skipf("no sync schema next to the gateway: %v", err)
	}
	var schema struct {
		Properties map[string]json.RawMessage `json:"properties"`
		Defs       map[string]struct {
			Properties map[string]json.RawMessage `json:"properties"`
		} `json:"$defs"`
	}
	if err := json.Unmarshal(raw, &schema); err != nil {
		t.Fatal(err)
	}
	check := func(v any, props map[string]json.RawMessage, def string) {
		rt := reflect.TypeOf(v)
		for i := 0; i < rt.NumField(); i++ {
			name, _, _ := strings.Cut(rt.Field(i).Tag.Get("json"), ",")
			if name == "" || name == "-" {
				continue
			}
			if _, ok := props[name]; !ok {
				t.Errorf("%s.%s reads %q, which the sync schema's %s does not have", rt.Name(), rt.Field(i).Name, name, def)
			}
		}
	}
	check(SyncResponse{}, schema.Properties, "top level")
	for def, v := range map[string]any{
		"policy":         WirePolicy{},
		"apiKey":         WireAPIKey{},
		"providerConfig": WireProviderConfig{},
		"model":          WireModel{},
		"mcpServer":      WireMCPServer{},
		"guardrail":      WireGuardrail{},
		"alias":          WireAlias{},
		"person":         WirePerson{},
	} {
		d, ok := schema.Defs[def]
		if !ok {
			t.Errorf("the sync schema has no $defs.%s", def)
			continue
		}
		check(v, d.Properties, "$defs."+def)
	}
}

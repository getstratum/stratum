package resources

import "testing"

func TestGCFor(t *testing.T) {
	env := func(vars map[string]string) func(string) string {
		return func(k string) string { return vars[k] }
	}
	cases := []struct {
		name string
		mem  int64
		vars map[string]string
		want GCSettings
	}{
		{"a pod with a memory limit", 512 << 20, nil, GCSettings{Percent: 200, MemoryLimit: (512 << 20) / 10 * 9}},
		{"no memory limit", 0, nil, GCSettings{Percent: 200}},
		{"the operator's GOGC", 512 << 20, map[string]string{"GOGC": "100"}, GCSettings{MemoryLimit: (512 << 20) / 10 * 9}},
		{"the operator's GOMEMLIMIT", 512 << 20, map[string]string{"GOMEMLIMIT": "400MiB"}, GCSettings{Percent: 200}},
		{"both set", 512 << 20, map[string]string{"GOGC": "off", "GOMEMLIMIT": "400MiB"}, GCSettings{}},
	}
	for _, c := range cases {
		if got := GCFor(c.mem, env(c.vars)); got != c.want {
			t.Errorf("%s: %+v, want %+v", c.name, got, c.want)
		}
	}
}

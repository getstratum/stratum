// Command stratum-bench measures how many requests per second a gateway
// takes while keeping its own time on each (stratum_gateway_overhead_seconds,
// read from its /metrics) under a target: the capacity bench decided on
// 2026-12-21 (p50 under 1 ms, p99 under 3 ms). It sends an open-loop rate in
// steps, against a gateway whose provider answers at once (the mock LLM with
// MOCK_LATENCY_MS=0), and stops at the first step that misses the target.
//
//	stratum-bench -gateway http://127.0.0.1:20128 -metrics http://127.0.0.1:9090/metrics \
//	  -key aig_sk_... -model ollama/mock -cpus 1 [-baseline bench/baseline.json] [-out result.json]
//
// The gateway's time is read from the gateway, not timed from here: the load
// generator's own delays do not count. With -baseline, it fails (exit 1) when
// the capacity per CPU drops by more than -tolerance against it. See
// gateway/bench/README.md.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type step struct {
	Rate        int     `json:"rate"`
	AchievedRPS float64 `json:"achieved_rps"`
	Requests    int64   `json:"requests"`
	Errors      int64   `json:"errors"`
	Rejected    int64   `json:"rejected"`
	P50us       float64 `json:"p50_us"`
	P99us       float64 `json:"p99_us"`
	// GatewayCPU: the share of its CPUs the gateway used, from its own
	// stratum_gateway_cpu_seconds_total.
	GatewayCPU float64 `json:"gateway_cpu"`
	// ClientP50us and ClientP99us: the whole request as this machine saw
	// it, with the mock (answering at once) and the loopback. It catches
	// what the gateway's own measure cannot: a request waiting for a CPU
	// before the gateway starts on it.
	ClientP50us float64 `json:"client_p50_us"`
	ClientP99us float64 `json:"client_p99_us"`
	Pass        bool    `json:"pass"`
	Why         string  `json:"why,omitempty"`
}

type result struct {
	CPUs              float64 `json:"cpus"`
	TargetP50us       float64 `json:"target_p50_us"`
	TargetP99us       float64 `json:"target_p99_us"`
	CapacityRPS       int     `json:"capacity_rps"`
	CapacityRPSPerCPU float64 `json:"capacity_rps_per_cpu"`
	PromptBytes       int     `json:"prompt_bytes"`
	// LimitedBy: "gateway" when a step missed the target with the gateway
	// busy; "load generator" when this machine could not send more and the
	// gateway had room: the capacity is then at least the number.
	LimitedBy string `json:"limited_by"`
	Steps     []step `json:"steps"`
	Body      string `json:"body"`
	When      string `json:"when"`
}

func main() {
	gateway := flag.String("gateway", "http://127.0.0.1:20128", "gateway base URL")
	metricsURL := flag.String("metrics", "http://127.0.0.1:9090/metrics", "the gateway's /metrics")
	key := flag.String("key", os.Getenv("STRATUM_BENCH_KEY"), "an API key the gateway accepts")
	model := flag.String("model", "ollama/mock", "model to ask for")
	rates := flag.String("rates", "100,200,400,800,1200,1600,2400,3200,3600,4000,4800", "requests per second, in order")
	dur := flag.Duration("step", 10*time.Second, "how long each rate runs")
	warm := flag.Duration("warmup", 3*time.Second, "warm-up at the first rate, not counted")
	cpus := flag.Float64("cpus", 1, "CPUs the gateway has (GOMAXPROCS or its CPU limit)")
	p50 := flag.Duration("p50", time.Millisecond, "target for the gateway's own time, p50")
	p99 := flag.Duration("p99", 3*time.Millisecond, "target for the gateway's own time, p99")
	baseline := flag.String("baseline", "", "a previous result; fail when capacity per CPU drops more than -tolerance")
	// 40 %: the same code took 3200 to 12000 per CPU on GitHub's shared
	// runners in one week of December 2026 (gateway/bench/README.md).
	tolerance := flag.Float64("tolerance", 0.40, "allowed drop against -baseline (shared runners vary)")
	out := flag.String("out", "", "write the result as JSON here")
	promptKB := flag.Int("prompt-kb", 0, "a conversation of about this many KB instead of the short question: an agent with its history, which PII and DLP scan whole")
	flag.Parse()
	if *key == "" {
		fail("no -key (or STRATUM_BENCH_KEY)")
	}

	body := fmt.Sprintf(`{"model":%q,"max_tokens":16,"messages":[{"role":"system","content":"Eres un asistente de soporte. Responde en una oración."},{"role":"user","content":"¿Cómo cambio la contraseña de mi cuenta? Mi correo es persona@example.com."}]}`, *model)
	if *promptKB > 0 {
		body = conversation(*model, *promptKB)
	}
	// Each request ends with a turn of its own, as a conversation does: the
	// history repeats (and the gateway's scan cache answers it), the last
	// message is new.
	var seq atomic.Int64
	client := &http.Client{Transport: &http.Transport{MaxIdleConns: 4096, MaxIdleConnsPerHost: 4096, IdleConnTimeout: time.Minute}, Timeout: 30 * time.Second}
	send := func() (int, error) {
		b := strings.Replace(body, "@@N@@", strconv.FormatInt(seq.Add(1), 10), 1)
		req, _ := http.NewRequest(http.MethodPost, *gateway+"/v1/chat/completions", strings.NewReader(b))
		req.Header.Set("Authorization", "Bearer "+*key)
		req.Header.Set("Content-Type", "application/json")
		res, err := client.Do(req)
		if err != nil {
			return 0, err
		}
		io.Copy(io.Discard, res.Body)
		res.Body.Close()
		return res.StatusCode, nil
	}
	if code, err := send(); err != nil || code != 200 {
		fail(fmt.Sprintf("the gateway does not answer a first request: %d %v", code, err))
	}

	list := parseRates(*rates)
	run(send, list[0], *warm) // connections and caches warm; not counted

	res := result{CPUs: *cpus, PromptBytes: len(body), TargetP50us: float64(p50.Microseconds()), TargetP99us: float64(p99.Microseconds()), When: time.Now().UTC().Format(time.RFC3339)}
	if len(body) < 2048 {
		res.Body = body // a long one would only bloat the result
	}
	for _, rate := range list {
		before, err := scrape(*metricsURL)
		if err != nil {
			fail(err.Error())
		}
		t0 := time.Now()
		s := run(send, rate, *dur)
		elapsed := time.Since(t0).Seconds()
		after, err := scrape(*metricsURL)
		if err != nil {
			fail(err.Error())
		}
		d := after.minus(before)
		s.P50us, s.P99us = d.quantile(0.5)*1e6, d.quantile(0.99)*1e6
		s.GatewayCPU = math.Round((after.cpu-before.cpu)/elapsed / *cpus * 100) / 100
		switch {
		case s.Errors > 0 || s.Rejected > 0:
			s.Why = fmt.Sprintf("%d errors, %d rejected", s.Errors, s.Rejected)
		case s.AchievedRPS < 0.95*float64(rate):
			s.Why = fmt.Sprintf("reached %.0f of %d requests per second", s.AchievedRPS, rate)
			if s.GatewayCPU < 0.85 {
				s.Why += fmt.Sprintf(", with the gateway at %.0f %% of its CPU: the load generator's limit", s.GatewayCPU*100)
				res.LimitedBy = "load generator"
			}
		case s.P50us > res.TargetP50us || s.P99us > res.TargetP99us:
			s.Why = fmt.Sprintf("p50 %.0f µs, p99 %.0f µs: over the target", s.P50us, s.P99us)
		case s.ClientP99us > 2*res.TargetP99us:
			// Twice the target leaves the mock and the loopback their part;
			// above it, requests are queuing for the gateway's CPU.
			s.Why = fmt.Sprintf("p99 seen by the client %.0f µs", s.ClientP99us)
			if s.GatewayCPU < 0.85 {
				// The gateway had room: the queue is this machine's (the
				// load generator or the mock short of CPU).
				s.Why += fmt.Sprintf(", with the gateway at %.0f %% of its CPU: the load generator's limit", s.GatewayCPU*100)
				res.LimitedBy = "load generator"
			} else {
				s.Why += ": requests queue for the gateway"
			}
		default:
			s.Pass = true
			res.CapacityRPS = rate
		}
		res.Steps = append(res.Steps, s)
		fmt.Fprintf(os.Stderr, "%5d rps: %7.1f achieved, gateway CPU %3.0f %%, gateway p50 %5.0f µs p99 %5.0f µs, client p99 %6.0f µs, errors %d, rejected %d %s\n",
			rate, s.AchievedRPS, s.GatewayCPU*100, s.P50us, s.P99us, s.ClientP99us, s.Errors, s.Rejected, s.Why)
		if !s.Pass {
			if res.LimitedBy == "" {
				res.LimitedBy = "gateway"
			}
			break
		}
	}
	if res.LimitedBy == "" {
		res.LimitedBy = "rates" // every step passed: try higher -rates
	}
	res.CapacityRPSPerCPU = math.Round(float64(res.CapacityRPS) / *cpus)
	at := ""
	if res.LimitedBy != "gateway" {
		at = "at least " // the gateway was not what stopped it
	}
	fmt.Fprintf(os.Stderr, "capacity: %s%d requests per second, %.0f per CPU, with the gateway's own time under p50 %v and p99 %v (limited by: %s)\n",
		at, res.CapacityRPS, res.CapacityRPSPerCPU, *p50, *p99, res.LimitedBy)
	if *out != "" {
		raw, _ := json.MarshalIndent(res, "", "  ")
		if err := os.WriteFile(*out, append(raw, '\n'), 0o644); err != nil {
			fail(err.Error())
		}
	}
	if *baseline != "" {
		raw, err := os.ReadFile(*baseline)
		if err != nil {
			fail(err.Error())
		}
		var base result
		if err := json.Unmarshal(raw, &base); err != nil {
			fail(err.Error())
		}
		floor := base.CapacityRPSPerCPU * (1 - *tolerance)
		if res.CapacityRPSPerCPU < floor {
			fail(fmt.Sprintf("capacity per CPU %.0f is under %.0f (%s: %.0f, less %.0f %%)",
				res.CapacityRPSPerCPU, floor, *baseline, base.CapacityRPSPerCPU, *tolerance*100))
		}
		fmt.Fprintf(os.Stderr, "against %s: %.0f per CPU, at least %.0f: ok\n", *baseline, base.CapacityRPSPerCPU, floor)
	}
}

// run sends rate requests per second for d, open loop: a slow answer does
// not slow the sending, as real clients do not wait for each other.
func run(send func() (int, error), rate int, d time.Duration) step {
	var n, errs, rejected atomic.Int64
	var wg sync.WaitGroup
	var mu sync.Mutex
	took := make([]time.Duration, 0, int(d.Seconds()+1)*rate)
	interval := time.Second / time.Duration(rate)
	start := time.Now()
	next := start
	for time.Since(start) < d {
		next = next.Add(interval)
		if wait := time.Until(next); wait > 0 {
			time.Sleep(wait)
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			t := time.Now()
			code, err := send()
			el := time.Since(t)
			mu.Lock()
			took = append(took, el)
			mu.Unlock()
			n.Add(1)
			switch {
			case err != nil:
				errs.Add(1)
			case code == http.StatusServiceUnavailable || code == http.StatusTooManyRequests:
				rejected.Add(1)
			case code != http.StatusOK:
				errs.Add(1)
			}
		}()
	}
	wg.Wait()
	elapsed := time.Since(start).Seconds()
	sort.Slice(took, func(i, j int) bool { return took[i] < took[j] })
	q := func(f float64) float64 {
		if len(took) == 0 {
			return 0
		}
		return float64(took[int(f*float64(len(took)-1))].Microseconds())
	}
	return step{Rate: rate, Requests: n.Load(), Errors: errs.Load(), Rejected: rejected.Load(), AchievedRPS: math.Round(float64(n.Load())/elapsed*10) / 10,
		ClientP50us: q(0.5), ClientP99us: q(0.99)}
}

// hist is the cumulative buckets of stratum_gateway_overhead_seconds.
type hist struct {
	bounds []float64 // +Inf last
	counts []float64
	cpu    float64 // stratum_gateway_cpu_seconds_total
}

func scrape(url string) (hist, error) {
	res, err := http.Get(url)
	if err != nil {
		return hist{}, fmt.Errorf("metrics: %w", err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	var h hist
	sc := bufio.NewScanner(bytes.NewReader(raw))
	type pair struct{ b, c float64 }
	var ps []pair
	for sc.Scan() {
		line := sc.Text()
		if v, ok := strings.CutPrefix(line, "stratum_gateway_cpu_seconds_total "); ok {
			h.cpu, _ = strconv.ParseFloat(v, 64)
			continue
		}
		rest, ok := strings.CutPrefix(line, `stratum_gateway_overhead_seconds_bucket{le="`)
		if !ok {
			continue
		}
		le, count, ok := strings.Cut(rest, `"} `)
		if !ok {
			continue
		}
		b := math.Inf(1)
		if le != "+Inf" {
			b, _ = strconv.ParseFloat(le, 64)
		}
		c, _ := strconv.ParseFloat(count, 64)
		ps = append(ps, pair{b, c})
	}
	if len(ps) == 0 {
		return hist{}, fmt.Errorf("%s has no stratum_gateway_overhead_seconds (a gateway before 1.4?)", url)
	}
	sort.Slice(ps, func(i, j int) bool { return ps[i].b < ps[j].b })
	for _, p := range ps {
		h.bounds = append(h.bounds, p.b)
		h.counts = append(h.counts, p.c)
	}
	return h, nil
}

func (h hist) minus(o hist) hist {
	d := hist{bounds: h.bounds, counts: make([]float64, len(h.counts)), cpu: h.cpu - o.cpu}
	for i := range h.counts {
		d.counts[i] = h.counts[i]
		if i < len(o.counts) {
			d.counts[i] -= o.counts[i]
		}
	}
	return d
}

// quantile interpolates inside the bucket, as Prometheus' histogram_quantile.
func (h hist) quantile(q float64) float64 {
	if len(h.counts) == 0 || h.counts[len(h.counts)-1] == 0 {
		return 0
	}
	rank := q * h.counts[len(h.counts)-1]
	for i, c := range h.counts {
		if c < rank {
			continue
		}
		if math.IsInf(h.bounds[i], 1) {
			return h.bounds[i-1]
		}
		lo, below := 0.0, 0.0
		if i > 0 {
			lo, below = h.bounds[i-1], h.counts[i-1]
		}
		if c == below {
			return h.bounds[i]
		}
		return lo + (h.bounds[i]-lo)*(rank-below)/(c-below)
	}
	return h.bounds[len(h.bounds)-1]
}

// conversation is a support agent's request of about kb KB: instructions,
// then turns of a conversation, with the personal data and identifiers a
// real one has (mail addresses, phone numbers, order ids, a card's last
// digits), so PII and DLP do the work they do in production.
func conversation(model string, kb int) string {
	turns := []string{
		"Hola, hice un pedido la semana pasada y todavía no llegó. El número de pedido es PED-2026-118734 y lo pagué con la tarjeta terminada en 4417. ¿Me pueden decir dónde está? Si necesitan contactarme, mi teléfono es +598 99 123 456 y mi correo es lucia.pereyra@example.com.",
		"Gracias por escribir. Revisé el pedido PED-2026-118734: salió del depósito el martes y está en manos del correo, con el código de seguimiento UY884213907. Normalmente tarda entre tres y cinco días hábiles. ¿Quieres que te avise por correo cuando cambie el estado del envío?",
		"Sí, por favor. También quería saber si puedo cambiar la dirección de entrega, porque esta semana voy a estar en la casa de mis padres, en la calle Rivera 2345, apartamento 3. ¿Eso genera algún costo extra o demora?",
		"Puedo pedirle al correo que redirija el envío. No tiene costo, pero suma uno o dos días. Para hacerlo necesito confirmar tu identidad: ¿me dices la fecha de nacimiento que figura en la cuenta y los últimos cuatro dígitos de tu documento?",
	}
	msgs := []map[string]string{{"role": "system", "content": "Eres el asistente de soporte de una tienda en línea. Respondes en español, con frases cortas, y nunca pides datos de tarjetas completos. Antes de cambiar una dirección confirmas la identidad. Si no sabes algo, derivas a una persona y lo dices."}}
	for size, i := 0, 0; size < kb*1024; i++ {
		role := "user"
		if i%2 == 1 {
			role = "assistant"
		}
		t := turns[i%len(turns)]
		msgs = append(msgs, map[string]string{"role": role, "content": t})
		size += len(t)
	}
	if msgs[len(msgs)-1]["role"] == "user" {
		msgs = msgs[:len(msgs)-1]
	}
	msgs = append(msgs, map[string]string{"role": "user", "content": "Consulta @@N@@: " + turns[0]})
	raw, _ := json.Marshal(map[string]any{"model": model, "max_tokens": 16, "messages": msgs})
	return string(raw)
}

func parseRates(s string) []int {
	var out []int
	for _, f := range strings.Split(s, ",") {
		n, err := strconv.Atoi(strings.TrimSpace(f))
		if err != nil || n <= 0 {
			fail("bad -rates: " + s)
		}
		out = append(out, n)
	}
	return out
}

func fail(msg string) {
	fmt.Fprintln(os.Stderr, "stratum-bench:", msg)
	os.Exit(1)
}

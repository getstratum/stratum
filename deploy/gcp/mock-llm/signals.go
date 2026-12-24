package main

import (
	"io"
	"net/http"
	"sync"
)

// An outside source of provider signals (ADR-0033), for the end-to-end
// test: the gateway polls POST /signal-source (STRATUM_SIGNAL_URL) and
// gets whatever the test last PUT at /signal-source/answer.

var signalAnswer = struct {
	sync.Mutex
	body string
	auth string // the last poll's Authorization
}{body: `{"signals":[]}`}

func signalSource(w http.ResponseWriter, r *http.Request) {
	io.Copy(io.Discard, io.LimitReader(r.Body, 1<<20))
	signalAnswer.Lock()
	signalAnswer.auth = r.Header.Get("Authorization")
	body := signalAnswer.body
	signalAnswer.Unlock()
	w.Header().Set("Content-Type", "application/json")
	io.WriteString(w, body)
}

func setSignalAnswer(w http.ResponseWriter, r *http.Request) {
	b, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	signalAnswer.Lock()
	signalAnswer.body = string(b)
	auth := signalAnswer.auth
	signalAnswer.Unlock()
	w.Header().Set("X-Last-Authorization", auth)
	w.WriteHeader(http.StatusNoContent)
}

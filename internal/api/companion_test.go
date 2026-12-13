package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestCompanionAPI(t *testing.T) {
	var probes, calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == companionPrefix+"status" {
			probes.Add(1)
			time.Sleep(8 * time.Millisecond)
			writePrivateJSON(w, 200, map[string]any{"llm_enabled": true})
			return
		}
		calls.Add(1)
		if r.Header.Get("X-Request-ID") == "" {
			t.Error("missing request ID")
		}
		var b map[string]any
		if err := json.NewDecoder(r.Body).Decode(&b); err != nil {
			t.Error(err)
			return
		}
		switch r.URL.Path {
		case companionPrefix + "hint-check":
			if _, ok := b["error_output"]; ok {
				t.Error("unexpected error text in pre-consent request")
			}
			writePrivateJSON(w, 200, map[string]bool{"should_prompt": true})
		case companionPrefix + "history-analyze":
			writePrivateJSON(w, 200, map[string]any{"summary": map[string]any{"total_submissions": 1}, "recommendations": []string{}})
		case companionPrefix + "chat", companionPrefix + "hint-reveal":
			if ctx, ok := b["problem_context"].(map[string]any); ok && ctx["points"] != nil {
				t.Error("solution context in a low-level hint")
			}
			switch b["problem_id"] {
			case "42":
				writePrivateJSON(w, 200, map[string]any{})
			case "64":
				writePrivateJSON(w, 200, map[string]any{"source": "companion_fast", "hint": "boilerplate"})
			case "94":
				writePrivateJSON(w, 200, map[string]any{"hint_level": "L4", "hint": "wrong level"})
			default:
				writePrivateJSON(w, 200, map[string]any{"engine": "llm", "hint": "One thing to check", "hint_level": b["hint_level"]})
			}
		default:
			t.Errorf("unknown endpoint %s", r.URL.Path)
		}
	}))
	defer upstream.Close()
	const origin = "http://localhost:3000"
	const secret = "local-tests-only-companion-secret"
	srv := NewServer(Config{SiteOrigins: []string{origin}, SessionSecret: secret, CompanionURL: upstream.URL, CompanionToken: "fixture"}, nil, nil, nil)
	call := func(method, ep, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "http://api.local/api/companion/"+ep, strings.NewReader(body))
		req.Header.Set("Origin", origin)
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Header().Get("Access-Control-Allow-Origin") != origin {
			t.Error("missing CORS response")
		}
		return rr
	}
	var wg sync.WaitGroup
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res := call("GET", "status", "")
			var st map[string]any
			if json.Unmarshal(res.Body.Bytes(), &st) != nil || st["llmEnabled"] != true || st["authenticated"] != false || st["available"] != true {
				t.Errorf("status %s", res.Body)
			}
		}()
	}
	wg.Wait()
	if probes.Load() != 1 {
		t.Fatalf("expected one capability probe, got %d", probes.Load())
	}
	for _, test := range []struct {
		ep, body string
		status   int
		match    string
	}{
		{"chat", `{"consent_mode":"off","user_consented":true}`, 403, "error"},
		{"chat", `{"consent_mode":"on_demand"}`, 403, "error"},
		{"history-analyze", `{"user_consented":true}`, 401, "error"},
		{"hint-reveal", `{"user_consented":true,"problem_id":"0062","locale":"en","hint_level":"L1"}`, 200, "destination"},
		{"hint-check", `{"attempt_count":2,"error_output":"sample text"}`, 200, "should_prompt"},
		{"chat", `{"user_consented":true,"question":"Can you explain?","hint_level":"L2","problem_context":{"points":[{}]}}`, 200, "response_id"},
		{"hint-reveal", `{"user_consented":true,"hint_level":"L2"}`, 200, "One thing"},
		{"chat", `{"user_consented":true,"problem_id":"42"}`, 502, "invalid_response"},
		{"chat", `{"user_consented":true,"problem_id":"64"}`, 503, "upstream_template"},
		{"chat", `{"user_consented":true,"problem_id":"94"}`, 502, "level_mismatch"},
	} {
		r := call("POST", test.ep, test.body)
		if r.Code != test.status || !strings.Contains(r.Body.String(), test.match) {
			t.Errorf("%s expected %d and %q, got %d %s", test.ep, test.status, test.match, r.Code, r.Body)
		}
	}
	if calls.Load() != 6 {
		t.Errorf("unexpected upstream calls: %d", calls.Load())
	}
	metrics := srv.Metrics.PrometheusText()
	if !strings.Contains(metrics, "cd_companion_replies_total") || !strings.Contains(metrics, "upstream_template") || strings.Contains(metrics, "Can you explain") {
		t.Errorf("unexpected metric fields")
	}
}

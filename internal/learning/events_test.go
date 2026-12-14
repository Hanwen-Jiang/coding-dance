package learning

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

type captureWriter struct{ data string }

func (w *captureWriter) ExecContext(_ context.Context, _ string, args ...any) (sql.Result, error) {
	w.data = args[1].(string)
	return nil, nil
}

func TestEventContract(t *testing.T) {
	t.Parallel()
	for _, fixture := range []struct{ raw, outcome string }{{"通过", "passed"}, {"答案错误", "wrong"}, {"超时", "timeout"}, {"运行出错", "runtime"}} {
		event := Practice(1, "full", fixture.raw, 50, time.Unix(1, 0))
		if !event.Valid() || event.Outcome != fixture.outcome {
			t.Fatal(event)
		}
		w := &captureWriter{}
		if err := Enqueue(t.Context(), w, event); err != nil {
			t.Fatal(err)
		}
		var obj map[string]any
		if err := json.Unmarshal([]byte(w.data), &obj); err != nil {
			t.Fatal(err)
		}
		for k := range obj {
			switch k {
			case "v", "event_id", "kind", "at", "problem_id", "scope", "outcome", "duration_ms":
			default:
				t.Fatal("unexpected event field", k)
			}
		}
		if len(obj) != 8 {
			t.Fatal(obj)
		}
	}
	for _, reason := range []string{"upstream_template", "timeout", "invalid_response", "network", "not_configured", "rate_limited", "budget_exhausted", "level_mismatch", "unavailable"} {
		event := Reply("synthetic-request", "chat", "none", reason, 12)
		if !event.Valid() || event.Outcome != reason {
			t.Fatal(event)
		}
	}
	if Reply("synthetic-request", "chat", "none", "raw error text", 12).Valid() {
		t.Fatal("arbitrary error strings must not become dimensions")
	}
	e := Practice(1, "custom", "答案错误", 0, time.Now())
	e.Version = 2
	if err := Enqueue(t.Context(), &captureWriter{}, e); err == nil {
		t.Fatal("unknown schema accepted")
	}
	e.Version = 1
	e.ID = strings.Repeat("x", 65)
	if e.Valid() {
		t.Fatal("oversized id")
	}
	for _, d := range []int{-1, 0, 91} {
		if _, err := ReadReport(t.Context(), nil, d); err == nil {
			t.Fatal("unbounded report range")
		}
	}
}

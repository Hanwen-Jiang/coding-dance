// Package learning implements the transactional outbox and idempotent daily projection.
// Kafka is an optional transport. The request-serving binary has no Kafka client.
package learning

import (
	"context"
	"crypto/rand"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"
)

//go:embed schema.sql
var Schema string

const DefaultTopic = "codingdance.learning.v1"

type Event struct {
	Version  int       `json:"v"`
	ID       string    `json:"event_id"`
	Kind     string    `json:"kind"`
	At       time.Time `json:"at"`
	Problem  int       `json:"problem_id"`
	Scope    string    `json:"scope"`
	Outcome  string    `json:"outcome"`
	Duration int64     `json:"duration_ms"`
}

func Practice(problem int, scope, result string, ms int, at time.Time) Event {
	if scope == "" {
		scope = "full"
	}
	outcome := map[string]string{"通过": "passed", "答案错误": "wrong", "运行出错": "runtime", "超时": "timeout"}[result]
	return Event{Version: 1, ID: rand.Text(), Kind: "practice.run", At: at.UTC(), Problem: problem, Scope: scope, Outcome: outcome, Duration: int64(max(ms, 0))}
}

func Reply(id, endpoint, engine, reason string, ms int64) Event {
	outcome := engine
	if reason != "none" {
		outcome = reason
	}
	return Event{Version: 1, ID: id, Kind: "coach.reply", At: time.Now().UTC(), Scope: endpoint, Outcome: outcome, Duration: ms}
}

func (e Event) Valid() bool {
	if e.Version != 1 || len(e.ID) < 8 || len(e.ID) > 64 || e.At.IsZero() || e.Duration < 0 {
		return false
	}
	switch e.Kind {
	case "practice.run":
		return e.Problem > 0 && e.Problem <= 9999 && slices.Contains([]string{"full", "quick", "sample", "custom"}, e.Scope) && slices.Contains([]string{"passed", "wrong", "runtime", "timeout"}, e.Outcome)
	case "coach.reply":
		return e.Problem == 0 && (e.Scope == "chat" || e.Scope == "hint-reveal") && slices.Contains([]string{"llm", "context_coach", "curriculum", "upstream", "timeout", "not_configured", "network", "rate_limited", "budget_exhausted", "unavailable", "invalid_response", "upstream_template", "level_mismatch", "locale_mismatch", "unsupported_claim", "invalid_request", "service_auth"}, e.Outcome)
	}
	return false
}

type Writer interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

// Insert using the caller's transaction for practice attempts, or a plain DB for optional coach telemetry.
func Enqueue(ctx context.Context, w Writer, e Event) error {
	if !e.Valid() {
		return errors.New("invalid learning event")
	}
	data, err := json.Marshal(e)
	if err != nil {
		return err
	}
	_, err = w.ExecContext(ctx, "INSERT INTO learning_outbox (event_id, payload) VALUES ($1, $2::jsonb) ON CONFLICT DO NOTHING", e.ID, string(data))
	return err
}

type Message struct {
	Event    Event
	Lease    string
	Attempts int
}

// Claim only the next record. No database transaction stays open while waiting for a Kafka ack.
func Claim(ctx context.Context, db *sql.DB) (Message, bool, error) {
	m := Message{Lease: rand.Text()}
	var data []byte
	err := db.QueryRowContext(ctx, `
    WITH picked AS (
      SELECT event_id FROM learning_outbox
      WHERE sent_at IS NULL AND available_at <= NOW()
      ORDER BY available_at, created_at, event_id FOR UPDATE SKIP LOCKED LIMIT 1
    )
    UPDATE learning_outbox o SET lease_id = $1, attempts = attempts+1,
      available_at = NOW() + INTERVAL '30 seconds'
    FROM picked WHERE o.event_id=picked.event_id
    RETURNING o.payload, o.attempts`, m.Lease).Scan(&data, &m.Attempts)
	if errors.Is(err, sql.ErrNoRows) {
		return m, false, nil
	}
	if err != nil {
		return m, false, err
	}
	if err = json.Unmarshal(data, &m.Event); err != nil || !m.Event.Valid() {
		return m, false, errors.New("invalid event in learning outbox")
	}
	return m, true, nil
}

var ErrLeaseLost = errors.New("learning outbox lease lost")

func Finish(ctx context.Context, db *sql.DB, m Message, success bool) error {
	delay := min(300, 1<<min(m.Attempts-1, 9))
	res, err := db.ExecContext(ctx, `
    UPDATE learning_outbox SET lease_id=NULL,
      sent_at=CASE WHEN $3 THEN NOW() ELSE NULL END,
      available_at=NOW()+make_interval(secs => $4)
    WHERE event_id=$1 AND lease_id=$2 AND sent_at IS NULL`, m.Event.ID, m.Lease, success, float64(delay))
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		return ErrLeaseLost
	}
	return nil
}

type Publisher interface {
	Publish(context.Context, Event) error
}

func PublishNext(ctx context.Context, db *sql.DB, p Publisher) (bool, error) {
	m, ok, err := Claim(ctx, db)
	if err != nil || !ok {
		return false, err
	}
	work, cancel := context.WithTimeout(ctx, 8*time.Second)
	err = p.Publish(work, m.Event)
	cancel()
	if finishErr := Finish(ctx, db, m, err == nil); finishErr != nil {
		return true, errors.Join(finishErr, err)
	}
	if err != nil {
		return true, fmt.Errorf("publish learning event (attempt %d): %w", m.Attempts, err)
	}
	return true, nil
}

// The receipt and aggregate are one SQL operation: delivery may repeat but counts do not.
func Apply(ctx context.Context, db *sql.DB, e Event) (bool, error) {
	if !e.Valid() {
		return false, errors.New("invalid learning event")
	}
	res, err := db.ExecContext(ctx, `
    WITH applied AS (
      INSERT INTO learning_receipts(event_id) VALUES ($1)
      ON CONFLICT DO NOTHING RETURNING event_id
    )
    INSERT INTO learning_daily(day_bj,kind,problem_id,scope,outcome,events,total_ms)
      SELECT ($2::timestamptz AT TIME ZONE 'Asia/Shanghai')::date, $3,$4,$5,$6,1,$7 FROM applied
    ON CONFLICT (day_bj,kind,problem_id,scope,outcome) DO UPDATE
    SET events = learning_daily.events + 1, total_ms = learning_daily.total_ms + EXCLUDED.total_ms`,
		e.ID, e.At, e.Kind, e.Problem, e.Scope, e.Outcome, e.Duration)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

// Replay protection must outlive the transport retention and the maximum planned replay horizon.
func Prune(ctx context.Context, db *sql.DB) error {
	_, err := db.ExecContext(ctx, `
    DELETE FROM learning_outbox WHERE sent_at < NOW()-INTERVAL '7 days';
    DELETE FROM learning_receipts WHERE received_at < NOW()-INTERVAL '90 days';
    DELETE FROM learning_rejections WHERE rejected_at < NOW()-INTERVAL '90 days'`)
	return err
}

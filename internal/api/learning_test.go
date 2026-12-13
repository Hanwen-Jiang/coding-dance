package api

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Hanwen-Jiang/coding-dance/internal/learning"
	"github.com/Hanwen-Jiang/coding-dance/internal/progress"
	"github.com/Hanwen-Jiang/coding-dance/internal/stream"
	"github.com/Hanwen-Jiang/coding-dance/internal/transport"
	"github.com/twmb/franz-go/pkg/kgo"
)

// A private schema protects other tests and makes replays independent of previous counts.
func learningStore(t *testing.T) *PostgresStore {
	t.Helper()
	raw := os.Getenv("TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("set TEST_DATABASE_URL to a disposable PostgreSQL instance")
	}
	dsn, err := url.Parse(raw)
	if err != nil {
		t.Fatal("invalid test database URL")
	}
	conn, err := sql.Open("pgx", raw)
	if err != nil {
		t.Fatal(err)
	}
	schema := "study_" + strings.ToLower(rand.Text())
	if _, err := conn.ExecContext(t.Context(), "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := conn.Exec("DROP SCHEMA " + schema + " CASCADE"); err != nil {
			t.Error(err)
		}
		conn.Close()
	})
	q := dsn.Query()
	q.Set("search_path", schema)
	dsn.RawQuery = q.Encode()
	store, err := NewPostgresStore(t.Context(), dsn.String(), []progress.ProblemMeta{{ID: 1, Name: "两数之和"}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	if err := store.EnableLearningEvents(t.Context()); err != nil {
		t.Fatal(err)
	}
	return store
}

type failedPublish struct{}

func (failedPublish) Publish(context.Context, learning.Event) error { return errors.New("offline") }

func TestLearningDeliveryAndReclaim(t *testing.T) {
	ctx := t.Context()
	store := learningStore(t)
	db := store.db
	e := learning.Practice(1, "full", "通过", 9, time.Date(2026, 12, 10, 20, 0, 0, 0, time.UTC))
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err = learning.Enqueue(ctx, tx, e); err != nil {
		t.Fatal(err)
	}
	if err = tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := learning.Claim(ctx, db); ok || err != nil {
		t.Fatal("rolled back event was visible", err)
	}
	if err = learning.Enqueue(ctx, db, e); err != nil {
		t.Fatal(err)
	}
	if ok, err := learning.PublishNext(ctx, db, failedPublish{}); !ok || err == nil {
		t.Fatal("failed publish should defer")
	}
	if _, ok, err := learning.Claim(ctx, db); ok || err != nil {
		t.Fatal("backoff not honored", err)
	}
	expire := func() {
		if _, err := db.Exec("UPDATE learning_outbox SET available_at=now() WHERE event_id=$1", e.ID); err != nil {
			t.Fatal(err)
		}
	}
	expire()
	wg := sync.WaitGroup{}
	got := make(chan learning.Message, 8)
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			m, ok, err := learning.Claim(ctx, db)
			if err != nil {
				t.Error(err)
			}
			if ok {
				got <- m
			}
		}()
	}
	wg.Wait()
	close(got)
	if len(got) != 1 {
		t.Fatalf("%d active leases", len(got))
	}
	old := <-got
	expire()
	m, ok, err := learning.Claim(ctx, db)
	if err != nil || !ok || m.Lease == old.Lease {
		t.Fatal("lease not reissued", err)
	}
	if err := learning.Finish(ctx, db, old, true); !errors.Is(err, learning.ErrLeaseLost) {
		t.Fatal("stale publisher should not ack", err)
	}
	if err := learning.Finish(ctx, db, m, true); err != nil {
		t.Fatal(err)
	}
	for i := range 2 {
		added, err := learning.Apply(ctx, db, e)
		if err != nil || added != (i == 0) {
			t.Fatalf("apply %d: %v %v", i, added, err)
		}
	}
	var day string
	if err := db.QueryRow("SELECT day_bj::text FROM learning_daily WHERE events=1 AND total_ms=9").Scan(&day); err != nil || day != "2026-12-11" {
		t.Fatal("bad daily projection", day, err)
	}
	if err := learning.Prune(ctx, db); err != nil {
		t.Fatal(err)
	}
}

func TestKafkaLearningRoundTrip(t *testing.T) {
	brokers, topic := os.Getenv("TEST_KAFKA_BROKERS"), os.Getenv("TEST_KAFKA_TOPIC")
	if brokers == "" || topic == "" {
		t.Skip("use a disposable broker and precreated TEST_KAFKA_TOPIC")
	}
	store := learningStore(t)
	db := store.db
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	srv := NewServerWithStore(Config{SiteOrigins: []string{"https://codingdance.cn"}}, nil, store, NewMemoryKV(), nil)
	// The API has no dependency on a live broker. Both writes complete before Kafka is connected.
	_, err := store.SavePractice(ctx, "test-only", "local/test", "sealed-fixture", progress.PracticeSave{
		Kind: "run", ID: 1, Lang: "python", Mode: "leetcode", Code: "do_not_stream_this()", Result: "答案错误", Passed: 12, Total: 14, Scope: "full", Duration: 17,
	}, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("POST", "https://codingdance.cn/api/companion/hint-reveal", strings.NewReader(`{"user_consented":true,"intent":"hint","hint_level":"L1","problem_id":"1","code":"never_publish_me"}`))
	req.Header.Set("Origin", "https://codingdance.cn")
	w := httptest.NewRecorder()
	srv.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatal(w.Code, w.Body)
	}
	rows, err := db.QueryContext(ctx, "SELECT payload FROM learning_outbox ORDER BY created_at")
	if err != nil {
		t.Fatal(err)
	}
	var events []learning.Event
	for rows.Next() {
		var b []byte
		var e learning.Event
		if err := rows.Scan(&b); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(b, &e); err != nil || !e.Valid() {
			t.Fatal("unexpected event", err)
		}
		for _, bad := range []string{"do_not_stream", "test-only", "sealed-fixture", "never_publish", "local/test"} {
			if strings.Contains(string(b), bad) {
				t.Fatal("unexpected private payload")
			}
		}
		events = append(events, e)
	}
	if err := rows.Close(); err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 {
		t.Fatalf("expected one committed run and one reply, got %d", len(events))
	}
	cfg, err := transport.ClientTLS("TEST_KAFKA")
	if err != nil {
		t.Fatal(err)
	}
	var opts []kgo.Opt
	if cfg != nil {
		opts = append(opts, kgo.DialTLSConfig(cfg))
	}
	k, err := stream.New(brokers, topic, "it-"+rand.Text(), opts...)
	if err != nil {
		t.Fatal(err)
	}
	defer k.Close()
	for range 2 {
		if ok, err := learning.PublishNext(ctx, db, k); err != nil || !ok {
			t.Fatal("publish", err)
		}
	}
	if err := k.Publish(ctx, events[0]); err != nil {
		t.Fatal("duplicate delivery", err)
	}
	// Exercise quarantine with a non-JSON record. Store its coordinate only.
	poison, err := kgo.NewClient(append(opts, kgo.SeedBrokers(strings.Split(brokers, ",")...))...)
	if err != nil {
		t.Fatal(err)
	}
	defer poison.Close()
	bad := &kgo.Record{Topic: topic, Value: []byte("bad fixture")}
	if err := poison.ProduceSync(ctx, bad).FirstErr(); err != nil {
		t.Fatal(err)
	}
	for ctx.Err() == nil {
		if _, err := k.Consume(ctx, db); err != nil {
			t.Fatal(err)
		}
		var seen, quarantined int
		if err := db.QueryRowContext(ctx, "SELECT count(*) FROM learning_receipts WHERE event_id IN ($1,$2)", events[0].ID, events[1].ID).Scan(&seen); err != nil {
			t.Fatal(err)
		}
		if err := db.QueryRowContext(ctx, "SELECT count(*) FROM learning_rejections WHERE topic=$1 AND partition_id=$2 AND record_offset=$3", topic, bad.Partition, bad.Offset).Scan(&quarantined); err != nil {
			t.Fatal(err)
		}
		if seen == 2 && quarantined == 1 {
			break
		}
	}
	if err := ctx.Err(); err != nil {
		t.Fatal(err)
	}
	var sum int
	if err := db.QueryRow("SELECT COALESCE(SUM(events),0) FROM learning_daily").Scan(&sum); err != nil {
		t.Fatal(err)
	}
	var receipts int
	if err := db.QueryRow("SELECT count(*) FROM learning_receipts").Scan(&receipts); err != nil || sum != receipts || sum < 2 {
		t.Fatalf("aggregate %d, deduplicated count %d, error %v", sum, receipts, err)
	}
	report, err := learning.ReadReport(ctx, db, 7)
	if err != nil || report.Pending != 0 || report.Rejections < 1 || len(report.Daily) < 2 {
		t.Fatalf("unexpected read model: %+v, err=%v", report, err)
	}
	t.Logf("2 committed event IDs observed; daily count equals %d unique IDs including earlier fixtures, malformed record quarantined", sum)
}

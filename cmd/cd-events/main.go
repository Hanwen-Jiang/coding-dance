// cd-events publishes the committed outbox and projects Kafka records into PostgreSQL.
// It never requires access to the model gateway, GitHub, or user workspaces.
package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/Hanwen-Jiang/coding-dance/internal/learning"
	"github.com/Hanwen-Jiang/coding-dance/internal/stream"
	"github.com/Hanwen-Jiang/coding-dance/internal/transport"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/twmb/franz-go/pkg/kgo"
)

func main() {
	report := flag.Bool("report", false, "print aggregate learning statistics to stdout and exit")
	days := flag.Int("days", 7, "number of Beijing calendar days in the report (1-90)")
	flag.Parse()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, *report, *days); err != nil && !errors.Is(err, context.Canceled) {
		log.Fatal(err)
	}
}

func run(ctx context.Context, report bool, days int) error {
	dsn, brokers := os.Getenv("DATABASE_URL"), os.Getenv("KAFKA_BROKERS")
	if dsn == "" || (!report && brokers == "") {
		return fmt.Errorf("DATABASE_URL and KAFKA_BROKERS are required")
	}
	topic := os.Getenv("KAFKA_TOPIC")
	if topic == "" {
		topic = learning.DefaultTopic
	}
	group := os.Getenv("KAFKA_GROUP")
	if group == "" {
		group = "cd-learning-daily-v1"
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		return err
	}
	defer db.Close()
	db.SetMaxOpenConns(6)
	if report {
		summary, err := learning.ReadReport(ctx, db, days)
		if err != nil {
			return err
		}
		out := json.NewEncoder(os.Stdout)
		out.SetIndent("", "  ")
		return out.Encode(summary)
	}
	if _, err = db.ExecContext(ctx, learning.Schema); err != nil {
		return fmt.Errorf("learning schema: %w", err)
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	config, err := transport.ClientTLS("KAFKA")
	if err != nil {
		return err
	}
	var opts []kgo.Opt
	if config != nil {
		opts = append(opts, kgo.DialTLSConfig(config))
	}
	k, err := stream.New(brokers, topic, group, opts...)
	if err != nil {
		return err
	}
	defer k.Close()
	log.Printf("cd-events started topic=%s group=%s", topic, group)
	done := make(chan struct{})
	go func() {
		defer close(done)
		nextPrune := time.Now().Add(time.Hour)
		for ctx.Err() == nil {
			if time.Now().After(nextPrune) {
				if err := learning.Prune(ctx, db); err != nil {
					log.Print("learning retention cleanup failed")
				}
				nextPrune = time.Now().Add(time.Hour)
			}
			worked, err := learning.PublishNext(ctx, db, k)
			if err != nil && ctx.Err() == nil {
				log.Printf("delivery deferred: %v", err)
			}
			if err != nil || !worked {
				select {
				case <-ctx.Done():
					return
				case <-time.After(500 * time.Millisecond):
				}
			}
		}
	}()
	defer func() { cancel(); <-done }()
	for ctx.Err() == nil {
		n, err := k.Consume(ctx, db)
		if err != nil {
			return fmt.Errorf("projection stopped before advancing offsets: %w", err)
		}
		if n > 0 {
			log.Printf("projected %d new events", n)
		}
	}
	return ctx.Err()
}

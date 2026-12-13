// Package stream isolates Kafka dependencies from the HTTP service and judge.
package stream

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/Hanwen-Jiang/coding-dance/internal/learning"
	"github.com/twmb/franz-go/pkg/kgo"
)

type Kafka struct {
	producer *kgo.Client
	consumer *kgo.Client
	topic    string
}

func New(brokers, topic, group string, opts ...kgo.Opt) (*Kafka, error) {
	if strings.TrimSpace(brokers) == "" || strings.TrimSpace(group) == "" || strings.TrimSpace(topic) == "" {
		return nil, errors.New("Kafka requires brokers, topic and a consumer group")
	}
	seeds := strings.Split(brokers, ",")
	for i := range seeds {
		seeds[i] = strings.TrimSpace(seeds[i])
	}
	producerOpts := []kgo.Opt{kgo.SeedBrokers(seeds...), kgo.ClientID("cd-events-publisher"),
		kgo.RequiredAcks(kgo.AllISRAcks()), kgo.RecordDeliveryTimeout(7 * time.Second), kgo.RequestTimeoutOverhead(2 * time.Second),
		kgo.ProduceRequestTimeout(3 * time.Second), kgo.MaxBufferedRecords(256)}
	producer, err := kgo.NewClient(append(producerOpts, opts...)...)
	if err != nil {
		return nil, err
	}
	consumerOpts := []kgo.Opt{kgo.SeedBrokers(seeds...), kgo.ClientID("cd-events-projection"),
		kgo.ConsumerGroup(group), kgo.ConsumeTopics(topic), kgo.DisableAutoCommit(), kgo.BlockRebalanceOnPoll(),
		kgo.ConsumeResetOffset(kgo.NewOffset().AtStart()), kgo.FetchMaxWait(400 * time.Millisecond)}
	consumer, err := kgo.NewClient(append(consumerOpts, opts...)...)
	if err != nil {
		producer.Close()
		return nil, err
	}
	return &Kafka{producer, consumer, topic}, nil
}

func (k *Kafka) Close() {
	k.consumer.CloseAllowingRebalance()
	k.producer.Close()
}

func (k *Kafka) Publish(ctx context.Context, e learning.Event) error {
	if !e.Valid() {
		return errors.New("invalid learning event")
	}
	data, err := json.Marshal(e)
	if err != nil {
		return err
	}
	// A stable key also keeps a replay on the same partition.
	record := &kgo.Record{Topic: k.topic, Key: []byte(e.ID), Value: data}
	return k.producer.ProduceSync(ctx, record).FirstErr()
}

// Consume one batch and only advance offsets after every projection has succeeded.
// On errors the caller closes this consumer and restarts from committed offsets.
func (k *Kafka) Consume(ctx context.Context, db *sql.DB) (int, error) {
	batch := k.consumer.PollRecords(ctx, 64)
	defer k.consumer.AllowRebalance()
	if err := batch.Err(); err != nil {
		return 0, err
	}
	records := batch.Records()
	if len(records) == 0 {
		return 0, ctx.Err()
	}
	applied := 0
	for _, r := range records {
		var event learning.Event
		if err := json.Unmarshal(r.Value, &event); err != nil || !event.Valid() || event.ID != string(r.Key) {
			_, err = db.ExecContext(ctx, `INSERT INTO learning_rejections(topic,partition_id,record_offset) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
				r.Topic, r.Partition, r.Offset)
			if err != nil {
				return applied, err
			}
			continue
		}
		changed, err := learning.Apply(ctx, db, event)
		if err != nil {
			return applied, fmt.Errorf("apply event: %w", err)
		}
		if changed {
			applied++
		}
	}
	return applied, k.consumer.CommitRecords(ctx, records...)
}

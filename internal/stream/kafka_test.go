package stream

import (
	"github.com/Hanwen-Jiang/coding-dance/internal/learning"
	"testing"
)

func TestKafkaConfiguration(t *testing.T) {
	t.Parallel()
	for _, args := range [][3]string{{"", learning.DefaultTopic, "group"}, {"127.0.0.1:9092", "", "group"}, {"127.0.0.1:9092", learning.DefaultTopic, " "}} {
		if _, err := New(args[0], args[1], args[2]); err == nil {
			t.Fatalf("accepted incomplete configuration %q", args)
		}
	}
	var k Kafka
	if err := k.Publish(t.Context(), learning.Event{}); err == nil {
		t.Fatal("invalid event reached producer")
	}
}

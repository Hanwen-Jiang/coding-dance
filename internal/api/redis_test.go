package api

import (
	"context"
	"crypto/rand"
	"net/http"
	"net/http/httptest"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Hanwen-Jiang/coding-dance/internal/transport"
)

func TestRedisMiddleware(t *testing.T) {
	addr := os.Getenv("TEST_REDIS_ADDR")
	if addr == "" {
		t.Skip("set TEST_REDIS_ADDR to exercise a disposable Redis")
	}
	cfg, err := transport.ClientTLS("TEST_REDIS")
	if err != nil {
		t.Fatal(err)
	}
	a, b := &ValkeyClient{Addr: addr, TLS: cfg}, &ValkeyClient{Addr: addr, TLS: cfg}
	defer a.Close()
	defer b.Close()
	clients := []*ValkeyClient{a, b}
	ctx := t.Context()
	key := "cd:test:" + rand.Text()
	var wg sync.WaitGroup
	var accepted atomic.Int32
	for i := range 80 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			ok, err := clients[i%2].Admit(ctx, key, 30, 5*time.Second)
			if err != nil {
				t.Error(err)
			}
			if ok {
				accepted.Add(1)
			}
		}()
	}
	wg.Wait()
	if accepted.Load() != 30 {
		t.Fatalf("admitted %d, want 30", accepted.Load())
	}

	tiny := key + "ttl"
	if ok, err := a.Admit(ctx, tiny, 1, 100*time.Millisecond); !ok || err != nil {
		t.Fatal("initial", err)
	}
	if ok, err := b.Admit(ctx, tiny, 1, 100*time.Millisecond); ok || err != nil {
		t.Fatal("second", err)
	}
	time.Sleep(150 * time.Millisecond)
	if ok, err := b.Admit(ctx, tiny, 1, 100*time.Millisecond); !ok || err != nil {
		t.Fatal("expired", err)
	}

	now := time.Now()
	accepted.Store(0)
	for i := range 60 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			manager := QuotaManager{KV: clients[i%2], Cfg: QuotaConfig{FreeLimit: 10}}
			ok, status, _, _, _ := manager.Consume(ctx, key, QuotaProfile{}, now)
			if ok {
				accepted.Add(1)
			} else if status != 429 {
				t.Errorf("quota status %d", status)
			}
		}()
	}
	wg.Wait()
	if accepted.Load() != 10 {
		t.Fatalf("spent %d, want 10", accepted.Load())
	}
	k := quotaDayKey(BeijingDay(now), key)
	if n, _, err := b.Get(ctx, k); err != nil || n != "10" {
		t.Fatalf("unexpected persisted quota %s %v", n, err)
	}
	if ttl := a.client().TTL(ctx, k).Val(); ttl < time.Hour {
		t.Fatalf("missing quota expiry %v", ttl)
	}
	for range 12 {
		if n, err := a.DecrFloorZero(ctx, k); err != nil || n < 0 {
			t.Fatalf("unexpected refund %d %v", n, err)
		}
	}
	if _, ok, err := a.Get(ctx, k); err != nil || ok {
		t.Fatalf("residual quota or error %v", err)
	}

	var probes atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		probes.Add(1)
		writePrivateJSON(w, 200, map[string]bool{"llm_enabled": true})
	}))
	defer upstream.Close()
	for _, kv := range clients {
		gateway := NewCompanionGateway(upstream.URL+"/"+key, "fixture", "", "")
		gateway.shared = kv
		if !gateway.enabled(ctx) {
			t.Fatal("capability should be true")
		}
	}
	if probes.Load() != 1 {
		t.Fatalf("two replicas issued %d probes", probes.Load())
	}
}

func TestCoachLimitLocalFallback(t *testing.T) {
	gateway := NewCompanionGateway("", "", "", "")
	gateway.shared = &ValkeyClient{Addr: "127.0.0.1:0", Timeout: 5 * time.Millisecond}
	defer gateway.shared.Close()
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	now := time.Now()
	for i := range 31 {
		if gateway.admit(ctx, "test", now) != (i < 30) {
			t.Fatalf("local fallback failed at %d", i)
		}
	}
}

func TestAtomicReservation(t *testing.T) {
	store := NewMemoryKV()
	ctx := t.Context()
	for _, want := range []int64{1, 2, -1, -1} {
		got, err := store.Reserve(ctx, "atomic", 2, time.Hour)
		if err != nil || got != want {
			t.Fatalf("got %d, want %d, err %v", got, want, err)
		}
	}
	if got, _, _ := store.Get(ctx, "atomic"); got != "2" {
		t.Fatalf("reject changed count: %q", got)
	}
	if remaining, err := store.DecrFloorZero(ctx, "atomic"); err != nil || remaining != 1 {
		t.Fatal(remaining, err)
	}
	if got, err := store.Reserve(ctx, "atomic", 2, time.Hour); err != nil || got != 2 {
		t.Fatal(got, err)
	}
}

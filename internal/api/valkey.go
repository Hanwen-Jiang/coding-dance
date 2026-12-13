package api

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
)

// KVStore abstracts Valkey/Redis atomic operations with an in-memory fallback for local dev & tests.
type KVStore interface {
	Get(ctx context.Context, key string) (string, bool, error)
	Set(ctx context.Context, key, value string, ttl time.Duration) error
	// Reserve returns the new usage, or -1 if the reservation would exceed the cap.
	Reserve(ctx context.Context, key string, limit int, ttl time.Duration) (int64, error)
	DecrFloorZero(ctx context.Context, key string) (int64, error)
}

type memEntry struct {
	val string
	exp time.Time
}

type MemoryKV struct {
	mu   sync.Mutex
	data map[string]memEntry
}

func NewMemoryKV() *MemoryKV {
	return &MemoryKV{data: make(map[string]memEntry)}
}

func (m *MemoryKV) Get(_ context.Context, key string) (string, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e, ok := m.data[key]
	if !ok {
		return "", false, nil
	}
	if !e.exp.IsZero() && time.Now().After(e.exp) {
		delete(m.data, key)
		return "", false, nil
	}
	return e.val, true, nil
}

func (m *MemoryKV) Set(_ context.Context, key, value string, ttl time.Duration) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	var exp time.Time
	if ttl > 0 {
		exp = time.Now().Add(ttl)
	}
	m.data[key] = memEntry{val: value, exp: exp}
	return nil
}

func (m *MemoryKV) Reserve(_ context.Context, key string, limit int, ttl time.Duration) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	e, ok := m.data[key]
	var cur int64
	var exp time.Time
	if ok && (e.exp.IsZero() || now.Before(e.exp)) {
		cur, _ = strconv.ParseInt(e.val, 10, 64)
		exp = e.exp
	} else if ttl > 0 {
		exp = now.Add(ttl)
	}
	if cur >= int64(limit) {
		return -1, nil
	}
	cur++
	m.data[key] = memEntry{val: strconv.FormatInt(cur, 10), exp: exp}
	return cur, nil
}

func (m *MemoryKV) DecrFloorZero(_ context.Context, key string) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e, ok := m.data[key]
	if !ok || (!e.exp.IsZero() && !time.Now().Before(e.exp)) {
		delete(m.data, key)
		return 0, nil
	}
	cur, _ := strconv.ParseInt(e.val, 10, 64)
	if cur <= 1 {
		delete(m.data, key)
		return 0, nil
	}
	cur--
	e.val = strconv.FormatInt(cur, 10)
	m.data[key] = e
	return cur, nil
}

// ValkeyClient uses a pooled Redis connection. The existing VALKEY_* settings and
// REDIS_* settings refer to the same service. All counters have a TTL.
type ValkeyClient struct {
	TLS      *tls.Config
	Username string
	Addr     string
	Password string
	Timeout  time.Duration
	once     sync.Once
	pool     *redis.Client
}

func (v *ValkeyClient) client() *redis.Client {
	v.once.Do(func() {
		timeout := v.Timeout
		if timeout <= 0 {
			timeout = 350 * time.Millisecond
		}
		v.pool = redis.NewClient(&redis.Options{
			Addr: v.Addr, Username: v.Username, Password: v.Password, TLSConfig: v.TLS, Protocol: 2, PoolSize: 16, MaxRetries: -1,
			ContextTimeoutEnabled: true, DialTimeout: timeout, ReadTimeout: timeout, WriteTimeout: timeout, PoolTimeout: timeout,
		})
	})
	return v.pool
}
func (v *ValkeyClient) Close() error { return v.client().Close() }
func (v *ValkeyClient) Get(ctx context.Context, key string) (string, bool, error) {
	value, err := v.client().Get(ctx, key).Result()
	if errors.Is(err, redis.Nil) {
		return "", false, nil
	}
	return value, err == nil, err
}
func (v *ValkeyClient) Set(ctx context.Context, key, value string, ttl time.Duration) error {
	return v.client().Set(ctx, key, value, ttl).Err()
}

// Mutate and expire in one operation, including keys left without a TTL by old releases.
var incrCounter = redis.NewScript(`
local current = tonumber(redis.call('get', KEYS[1]) or '0')
if current >= tonumber(ARGV[2]) then return -1 end
local n = redis.call('incr', KEYS[1])
if tonumber(ARGV[1]) > 0 and redis.call('pttl', KEYS[1]) < 0 then
  redis.call('pexpire', KEYS[1], ARGV[1])
end
return n`)

var refundCounter = redis.NewScript(`
local current = tonumber(redis.call('get', KEYS[1]) or '0')
if current <= 1 then
  redis.call('del', KEYS[1])
  return 0
end
return redis.call('decr', KEYS[1])`)

func (v *ValkeyClient) Reserve(ctx context.Context, key string, limit int, ttl time.Duration) (int64, error) {
	return incrCounter.Run(ctx, v.client(), []string{key}, ttl.Milliseconds(), limit).Int64()
}
func (v *ValkeyClient) DecrFloorZero(ctx context.Context, key string) (int64, error) {
	return refundCounter.Run(ctx, v.client(), []string{key}).Int64()
}

// Redis time avoids clock skew between API replicas. Only admitted requests enter the sliding window.
var admitCall = redis.NewScript(`
local t = redis.call('time')
local now = t[1]*1000 + math.floor(t[2]/1000)
redis.call('zremrangebyscore', KEYS[1], '-inf', now-tonumber(ARGV[1]))
if redis.call('zcard', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
redis.call('zadd', KEYS[1], now, ARGV[3])
redis.call('pexpire', KEYS[1], ARGV[1])
return 1`)

func (v *ValkeyClient) Admit(ctx context.Context, actor string, limit int, window time.Duration) (bool, error) {
	digest := sha256.Sum256([]byte(actor))
	key := fmt.Sprintf("cd:coach:window:v1:%x", digest[:16])
	return admitCall.Run(ctx, v.client(), []string{key}, window.Milliseconds(), limit, rand.Text()).Bool()
}

// —— Cloud Daily Quota (100% compatible with site/functions/_lib/quota.ts) ——

type QuotaConfig struct {
	FreeLimit      int
	ProLimit       int
	MinAccountDays int
	FreePaused     bool
}

type QuotaProfile struct {
	Tier      string `json:"tier"` // "free" | "pro"
	Founder   bool   `json:"founder"`
	CreatedAt string `json:"createdAt,omitempty"`
}

type CloudQuota struct {
	Tier          string `json:"tier"`
	Founder       bool   `json:"founder"`
	Limit         int    `json:"limit"`
	Used          int    `json:"used"`
	Remaining     int    `json:"remaining"`
	Day           string `json:"day"`
	ResetAt       string `json:"resetAt"`
	BlockedReason string `json:"blockedReason,omitempty"`
}

type QuotaManager struct {
	KV  KVStore
	Cfg QuotaConfig
}

func BeijingDay(now time.Time) string {
	return now.In(time.FixedZone("CST", 8*3600)).Format("2006-01-02")
}

func NextBeijingMidnightISO(now time.Time) string {
	bj := now.In(time.FixedZone("CST", 8*3600)).Add(24 * time.Hour)
	return bj.Format("2006-01-02") + "T00:00:00+08:00"
}

func quotaDayKey(day, login string) string {
	return "quota:day:" + day + ":" + strings.ToLower(login)
}

func (qm *QuotaManager) buildQuota(p QuotaProfile, used int, now time.Time) CloudQuota {
	freeLim := qm.Cfg.FreeLimit
	if freeLim <= 0 {
		freeLim = 30
	}
	proLim := qm.Cfg.ProLimit
	if proLim <= 0 {
		proLim = 2000
	}
	limit := freeLim
	if p.Tier == "pro" {
		limit = proLim
	}
	rem := limit - used
	if rem < 0 {
		rem = 0
	}
	var blocked string
	if p.Tier == "free" && qm.Cfg.FreePaused {
		blocked = "free_paused"
	} else if p.Tier == "free" && !p.Founder && qm.Cfg.MinAccountDays > 0 && p.CreatedAt != "" {
		if createdTime, err := time.Parse(time.RFC3339, p.CreatedAt); err == nil {
			if now.Sub(createdTime) < time.Duration(qm.Cfg.MinAccountDays)*24*time.Hour {
				blocked = "account_too_new"
			}
		}
	}
	if blocked == "" && used >= limit {
		blocked = "quota_exceeded"
	}
	return CloudQuota{
		Tier:          p.Tier,
		Founder:       p.Founder,
		Limit:         limit,
		Used:          used,
		Remaining:     rem,
		Day:           BeijingDay(now),
		ResetAt:       NextBeijingMidnightISO(now),
		BlockedReason: blocked,
	}
}

func (qm *QuotaManager) Status(ctx context.Context, login string, p QuotaProfile, now time.Time) CloudQuota {
	day := BeijingDay(now)
	raw, ok, _ := qm.KV.Get(ctx, quotaDayKey(day, login))
	used := 0
	if ok {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			used = n
		}
	}
	return qm.buildQuota(p, used, now)
}

func (qm *QuotaManager) Consume(ctx context.Context, login string, p QuotaProfile, now time.Time) (ok bool, httpStatus int, code, errMsg string, q CloudQuota) {
	cur := qm.buildQuota(p, 0, now)
	switch cur.BlockedReason {
	case "free_paused":
		return false, 503, "free_paused", "免费云端运行因全站预算限制已暂时关闭，Python / JavaScript / TypeScript 可先切换回浏览器运行。", cur
	case "account_too_new":
		return false, 403, "account_too_new", fmt.Sprintf("为防止滥用，免费云端运行要求 GitHub 账号注册满 %d 天；Python / JavaScript / TypeScript 可直接免费在浏览器里运行。", qm.Cfg.MinAccountDays), cur
	}
	nextUsed, err := qm.KV.Reserve(ctx, quotaDayKey(cur.Day, login), cur.Limit, 48*time.Hour)
	if err != nil {
		return false, 503, "quota_unavailable", "暂时无法确认云端额度，请稍后再试。", cur
	}
	if nextUsed < 0 {
		return false, 429, "quota_exceeded", fmt.Sprintf("今日云端运行额度已用完（%d/%d 次），北京时间 0 点自动重置。", cur.Limit, cur.Limit), qm.buildQuota(p, cur.Limit, now)
	}
	return true, 200, "", "", qm.buildQuota(p, int(nextUsed), now)
}

func (qm *QuotaManager) Refund(ctx context.Context, login, day string) {
	_, _ = qm.KV.DecrFloorZero(ctx, quotaDayKey(day, login))
}

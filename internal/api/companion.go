package api

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/Hanwen-Jiang/coding-dance/contracts/coach"
	"github.com/Hanwen-Jiang/coding-dance/internal/learning"
	"github.com/Hanwen-Jiang/coding-dance/internal/otel"
)

const companionPrefix = "/api/integrations/coding-dance/v1/"

var nonSlugChars = regexp.MustCompile(`[^a-z0-9_-]`)

func SanitizeCompanionUser(login string) string {
	raw := strings.ToLower(strings.TrimSpace(login))
	raw = nonSlugChars.ReplaceAllString(raw, "-")
	raw = strings.TrimLeft(raw, "-")
	if raw == "" {
		return "guest"
	}
	out := "gh-" + raw
	if len(out) > 63 {
		out = out[:63]
	}
	return out
}

type CompanionGateway struct {
	step       *stepClient
	AgentURL   string
	APIToken   string
	WebhookURL string
	WebhookKey string
	HTTPClient *http.Client
	capability companionCapability
	shared     *ValkeyClient
	metrics    *otel.Registry
	logFn      func(map[string]any)
	events     func(context.Context, learning.Event) error

	mu      sync.Mutex
	buckets map[string][]time.Time
}

func NewCompanionGateway(agentURL, token, webhookURL, webhookKey string) *CompanionGateway {
	return &CompanionGateway{
		AgentURL:   strings.TrimRight(strings.TrimSpace(agentURL), "/"),
		APIToken:   strings.TrimSpace(token),
		WebhookURL: strings.TrimSpace(webhookURL),
		WebhookKey: strings.TrimSpace(webhookKey),
		HTTPClient: &http.Client{Timeout: 10 * time.Second},
		buckets:    make(map[string][]time.Time),
	}
}

func (cg *CompanionGateway) Configured() bool {
	return cg.step != nil || cg.legacyConfigured()
}

func (cg *CompanionGateway) legacyConfigured() bool { return cg.AgentURL != "" && cg.APIToken != "" }

func (cg *CompanionGateway) admit(ctx context.Context, actor string, now time.Time) bool {
	if cg.shared != nil {
		bounded, cancel := context.WithTimeout(ctx, 400*time.Millisecond)
		ok, err := cg.shared.Admit(bounded, actor, 30, time.Minute)
		cancel()
		if err == nil {
			return ok
		}
		if cg.metrics != nil {
			cg.metrics.IncCounter("cd_companion_redis_fallback_total", map[string]string{"operation": "limit"})
		}
	}
	cg.mu.Lock()
	defer cg.mu.Unlock()
	if len(cg.buckets) > 4096 {
		for k, times := range cg.buckets {
			if len(times) == 0 || now.Sub(times[len(times)-1]) >= time.Minute {
				delete(cg.buckets, k)
			}
		}
	}
	hits := cg.buckets[actor]
	kept := hits[:0]
	for _, ts := range hits {
		if now.Sub(ts) < time.Minute {
			kept = append(kept, ts)
		}
	}
	if len(kept) >= 30 {
		cg.buckets[actor] = kept
		return false
	}
	kept = append(kept, now)
	cg.buckets[actor] = kept
	return true
}

type companionCapability struct {
	mu         sync.Mutex
	validUntil time.Time
	value      bool
	pending    chan struct{}
}

// Share only the service capability. The user/session part of the status is never cached.
func (cg *CompanionGateway) enabled(ctx context.Context) bool {
	if !cg.Configured() {
		return false
	}
	c := &cg.capability
	c.mu.Lock()
	if time.Now().Before(c.validUntil) {
		v := c.value
		c.mu.Unlock()
		return v
	}
	if done := c.pending; done != nil {
		c.mu.Unlock()
		select {
		case <-ctx.Done():
			return false
		case <-done:
			c.mu.Lock()
			defer c.mu.Unlock()
			return c.value
		}
	}
	c.pending = make(chan struct{})
	c.mu.Unlock()
	enabled := cg.cachedProbe(ctx)
	c.mu.Lock()
	c.value = enabled
	ttl := 30 * time.Second
	if !enabled {
		ttl = 5 * time.Second
	}
	c.validUntil = time.Now().Add(ttl)
	close(c.pending)
	c.pending = nil
	c.mu.Unlock()
	return enabled
}

func (cg *CompanionGateway) cachedProbe(ctx context.Context) bool {
	if cg.shared == nil {
		return cg.probe(ctx)
	}
	keyBase := cg.AgentURL
	if cg.step != nil {
		keyBase += fmt.Sprintf("|step:%s|legacy:%t", cg.step.target, cg.step.fallback)
	}
	digest := sha256.Sum256([]byte(keyBase))
	key := fmt.Sprintf("cd:coach:capability:v1:%x", digest[:12])
	bounded, cancel := context.WithTimeout(ctx, 300*time.Millisecond)
	cached, ok, err := cg.shared.Get(bounded, key)
	cancel()
	if err == nil && ok {
		return cached == "yes"
	}
	enabled := cg.probe(ctx)
	if err == nil && ctx.Err() == nil {
		v, ttl := "no", 5*time.Second
		if enabled {
			v, ttl = "yes", 30*time.Second
		}
		bounded, cancel = context.WithTimeout(ctx, 300*time.Millisecond)
		err = cg.shared.Set(bounded, key, v, ttl)
		cancel()
	}
	if err != nil && cg.metrics != nil {
		cg.metrics.IncCounter("cd_companion_redis_fallback_total", map[string]string{"operation": "capability"})
	}
	return enabled
}

func (cg *CompanionGateway) probe(parent context.Context) bool {
	ctx, cancel := context.WithTimeout(parent, 3*time.Second)
	defer cancel()
	if cg.step != nil {
		ok, err := cg.step.probe(ctx)
		if err == nil || !cg.step.fallback || !cg.legacyConfigured() || stepReason(err) != "unavailable" {
			return ok
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, cg.AgentURL+companionPrefix+"status", nil)
	if err != nil {
		return false
	}
	req.Header.Set("Authorization", "Bearer "+cg.APIToken)
	req.Header.Set("User-Agent", "CodingDanceCompanion/2.0")
	resp, err := cg.HTTPClient.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	var result struct {
		Enabled bool `json:"llm_enabled"`
	}
	return resp.StatusCode == 200 && json.NewDecoder(io.LimitReader(resp.Body, 65536)).Decode(&result) == nil && result.Enabled
}

func (cg *CompanionGateway) recordReply(id, endpoint, engine, reason string, started time.Time) {
	labels := map[string]string{"endpoint": endpoint, "engine": engine, "reason": reason}
	ms := time.Since(started).Milliseconds()
	if cg.metrics != nil {
		cg.metrics.IncCounter("cd_companion_replies_total", labels)
		cg.metrics.ObserveMs("cd_companion_reply_duration_ms", float64(ms), labels)
	}
	if cg.events != nil {
		// A telemetry write is bounded and cannot change the student's response.
		ctx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
		err := cg.events(ctx, learning.Reply(id, endpoint, engine, reason, ms))
		cancel()
		if err != nil && cg.metrics != nil {
			cg.metrics.IncCounter("cd_learning_telemetry_dropped_total", nil)
		}
	}
	if cg.logFn != nil {
		cg.logFn(map[string]any{"event": "companion_reply", "response_id": id, "endpoint": endpoint, "engine": engine, "reason": reason, "duration_ms": ms})
	}
}

func companionInput(body map[string]any, ep string) {
	// Client-supplied identity and account settings are never gateway inputs.
	for _, key := range []string{"subject", "request_id", "memory", "memory_used", "practice_summary", "server_catalog"} {
		delete(body, key)
	}
	if ep == "hint-check" {
		for k := range body {
			switch k {
			case "consent_mode", "problem_id", "language", "attempt_count", "stuck_seconds", "failed_tests", "locale":
			default:
				delete(body, k)
			}
		}
		return
	}
	if ep != "chat" && ep != "hint-reveal" {
		return
	}
	level, _ := body["hint_level"].(string)
	if ctx, ok := body["problem_context"].(map[string]any); ok {
		switch level {
		case "L1", "":
			delete(ctx, "topic")
			delete(ctx, "hints")
			delete(ctx, "points")
			delete(ctx, "lede")
		case "L2", "L3":
			delete(ctx, "points")
			delete(ctx, "lede")
			if a, ok := ctx["hints"].([]any); level == "L2" && ok && len(a) > 1 {
				ctx["hints"] = a[:1]
			}
		}
	}
	q, _ := body["question"].(string)
	prompt := "你叫" + coach.Name("zh") + "。只分析当前实现，区分参考解与学生写法。没有全量通过的记录时，不要声称已经全部通过。"
	if body["locale"] == "en" {
		prompt = "Your name is " + coach.Name("en") + ". Reply in English. Review this implementation. Never claim a full pass without a full test verdict."
	}
	if intent, ok := body["intent"].(string); ok {
		prompt += "\nTask · " + intent
	}
	if run, ok := body["run"].(map[string]any); ok {
		// v1 accepts the question field. Keep the student's actual question ahead of trace truncation.
		summary := map[string]any{"scope": run["scope"], "verdict": run["verdict"], "passed": run["passed"], "total": run["total"]}
		data, _ := json.Marshal(summary)
		prompt += "\nRun · " + string(data)
		if tr, ok := run["trace"].([]any); ok && len(tr) > 0 {
			if len(tr) > 5 {
				tr = tr[len(tr)-5:]
			}
			steps, _ := json.Marshal(tr)
			q += "\nRecorded steps · " + string(steps)
		}
	}
	body["question"] = prompt + "\n" + q
	delete(body, "run")
}

func (cg *CompanionGateway) Forward(w http.ResponseWriter, r *http.Request, endpoint string, sess *Session, requireAuth bool) {
	started := time.Now()
	id := rand.Text()
	w.Header().Set("X-Request-ID", id)
	generated := endpoint == "chat" || endpoint == "hint-reveal"
	fail := func(status int, reason string) {
		if generated {
			cg.recordReply(id, endpoint, "none", reason, started)
		}
		writePrivateJSON(w, status, map[string]any{"error": "伴学服务暂不可用", "fallback_reason": reason, "response_id": id})
	}
	if requireAuth && sess == nil {
		writePrivateJSON(w, 401, map[string]any{"error": "请先用 GitHub 登录后再使用历史复盘"})
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, 131073))
	if err != nil || len(raw) > 131072 {
		writePrivateJSON(w, 413, map[string]any{"error": "请求内容过大（上限 128 KB）"})
		return
	}
	var body map[string]any
	if json.Unmarshal(raw, &body) != nil || body == nil {
		writePrivateJSON(w, 400, map[string]any{"error": "请求体必须是 JSON 对象"})
		return
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	actor, login := "ip:"+host, ""
	if sess != nil {
		actor = "u:" + sess.Login
		login = sess.Login
	}
	if !cg.admit(r.Context(), actor, time.Now()) {
		writePrivateJSON(w, 429, map[string]any{"error": "伴学请求过于频繁，请稍后再试"})
		return
	}
	if endpoint != "hint-check" && (body["consent_mode"] == "off" || body["user_consented"] != true) {
		writePrivateJSON(w, 403, map[string]any{"error": "请先开启并同意本次伴学请求"})
		return
	}
	if body["mode"] == "runtime" && (cg.step != nil || (endpoint == "hint-reveal" && sess == nil)) {
		body["mode"] = "fast"
	}
	if generated {
		level, ok := body["hint_level"].(string)
		if !ok && body["hint_level"] == nil {
			level = "L1"
			body["hint_level"] = level
		}
		switch level {
		case "L1", "L2", "L3", "L4":
		default:
			writePrivateJSON(w, 400, map[string]any{"error": "请选择 L1–L4 提示等级"})
			return
		}
		if level == "L1" && (body["intent"] == "hint" || (endpoint == "hint-reveal" && body["intent"] == nil)) && body["mode"] != "runtime" {
			pid, _ := body["problem_id"].(string)
			locale, _ := body["locale"].(string)
			if q := coach.FirstQuestion(pid, locale); q != "" {
				title := "先想一个问题"
				if locale == "en" {
					title = "One question to start"
				}
				cg.recordReply(id, endpoint, "curriculum", "none", started)
				writePrivateJSON(w, 200, map[string]any{"title": title, "hint": q, "hint_level": "L1", "engine": "curriculum", "source": "curriculum", "response_id": id, "next_steps": []string{}, "quick_replies": []string{}, "available_levels": []string{"L1", "L2", "L3", "L4"}})
				return
			}
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 9*time.Second)
	defer cancel()
	if cg.step != nil && endpoint == "hint-check" {
		count, _ := body["attempt_count"].(float64)
		ask := body["consent_mode"] == "proactive_consent" && count >= 2
		action := "standby"
		if ask {
			action = "ask_consent"
		}
		writePrivateJSON(w, 200, map[string]any{"consent_mode": body["consent_mode"], "action": action, "should_prompt": ask, "recommended_level": "L1", "spoiler_free": true})
		return
	}
	if cg.step != nil && !(cg.legacyConfigured() && cg.step.allowsLegacy(ctx)) {
		payload, err := cg.step.generate(ctx, endpoint, id, body, sess, r.Header.Get("X-Step-Preview-Inference") == "owner-grant-v1")
		if err == nil {
			if generated {
				reason, _ := payload["fallback_reason"].(string)
				if reason == "" {
					reason = "none"
				}
				engine, _ := payload["engine"].(string)
				cg.recordReply(id, endpoint, engine, reason, started)
			}
			writePrivateJSON(w, 200, payload)
			return
		}
		reason := stepReason(err)
		if cg.metrics != nil {
			cg.metrics.IncCounter("cd_step_rpc_failures_total", map[string]string{"reason": reason})
		}
		switch reason {
		case "invalid_request":
			fail(400, reason)
		case "timeout":
			fail(504, reason)
		case "invalid_response":
			fail(502, reason)
		default:
			fail(503, reason)
		}
		return
	}
	if !cg.legacyConfigured() {
		fail(503, "not_configured")
		return
	}
	companionInput(body, endpoint)
	encoded, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(ctx, "POST", cg.AgentURL+companionPrefix+endpoint, bytes.NewReader(encoded))
	if err != nil {
		fail(502, "network")
		return
	}
	slug := SanitizeCompanionUser(login)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+cg.APIToken)
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; CodingDanceCompanion/2.0)")
	req.Header.Set("X-Request-ID", id)
	req.Header.Set("X-Coding-Dance-User", slug)
	if sess != nil {
		req.Header.Set("X-Coding-Dance-Tenant", slug)
	}
	resp, err := cg.HTTPClient.Do(req)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			fail(504, "timeout")
		} else {
			fail(502, "network")
		}
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		switch resp.StatusCode {
		case 408, 504:
			fail(504, "timeout")
		case 429:
			fail(503, "rate_limited")
		default:
			if !generated && resp.StatusCode >= 400 && resp.StatusCode < 500 {
				fail(resp.StatusCode, "unavailable")
			} else {
				fail(502, "unavailable")
			}
		}
		return
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, (2<<20)+1))
	var payload map[string]any
	if err != nil || len(data) > 2<<20 || json.Unmarshal(data, &payload) != nil || payload == nil {
		fail(502, "invalid_response")
		return
	}
	if generated {
		if payload["source"] == "companion_fast" {
			fail(503, "upstream_template")
			return
		}
		hint, ok := payload["hint"].(string)
		if !ok || strings.TrimSpace(hint) == "" || len([]rune(hint)) > 5000 {
			fail(502, "invalid_response")
			return
		}
		if level, ok := payload["hint_level"].(string); payload["hint_level"] != nil && (!ok || level != body["hint_level"]) {
			fail(502, "level_mismatch")
			return
		}
		engine, _ := payload["engine"].(string)
		switch engine {
		case "llm", "context_coach", "curriculum":
		default:
			engine = "upstream"
		}
		payload["engine"], payload["response_id"], payload["hint_level"] = engine, id, body["hint_level"]
		cg.recordReply(id, endpoint, engine, "none", started)
	}
	writePrivateJSON(w, http.StatusOK, payload)
}

package api

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	pb "github.com/Hanwen-Jiang/coding-dance/contracts/step/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

type fakeStep struct {
	pb.UnimplementedTutorServer
	calls   atomic.Int32
	offline atomic.Bool
}

func (s *fakeStep) Status(context.Context, *pb.StatusRequest) (*pb.StatusReply, error) {
	if s.offline.Load() {
		return nil, status.Error(codes.Unavailable, "offline")
	}
	return &pb.StatusReply{Ready: true, ModelConfigured: true, CatalogVersion: "test"}, nil
}
func (s *fakeStep) Coach(ctx context.Context, in *pb.CoachRequest) (*pb.CoachReply, error) {
	s.calls.Add(1)
	md, _ := metadata.FromIncomingContext(ctx)
	if len(md.Get("authorization")) != 1 || md.Get("authorization")[0] != "Bearer local-token" {
		return nil, status.Error(codes.Unauthenticated, "missing service identity")
	}
	if in.ProblemId == 3 {
		if !in.PreviewInference {
			return nil, status.Error(codes.PermissionDenied, "missing preview request flag")
		}
		left := uint32(0)
		return &pb.CoachReply{RequestId: in.RequestId, Title: "Review", Hint: "Try the first input.", Engine: "context_coach", Source: "step_rules", HintLevel: in.HintLevel, ModelRemaining: &left, FallbackReason: "budget_exhausted"}, nil
	}
	if in.ProblemId == 62 {
		return nil, status.Error(codes.Unavailable, "unavailable")
	}
	if in.ProblemId == 21 {
		return nil, status.Error(codes.PermissionDenied, "denied")
	}
	if in.ProblemId == 22 {
		return &pb.CoachReply{Hint: "Bad reply"}, nil
	}
	if in.ProblemId == 20 {
		return nil, status.Error(codes.InvalidArgument, "invalid")
	}
	if in.ProblemId == 102 {
		return nil, status.Error(codes.DeadlineExceeded, "expired")
	}
	return &pb.CoachReply{RequestId: in.RequestId, Title: "Check the case", Engine: "llm", Source: "step_model",
		HintLevel: in.HintLevel, Hint: "Both indices are zero.", References: []*pb.Reference{{Label: "Hashing", Path: "/en/learn/hash-table/"}}}, nil
}

const stepFixture = `{"problem_id":"0001","question":"Check the indices","locale":"en","intent":"debug","language":"python","hint_level":"L2","code":"seen[x] = i\nif target - x in seen:","consent_mode":"on_demand","user_consented":true,"subject":"client-subject","run":{"run_id":"run-a","scope":"sample","verdict":"failed","total":3,"passed":1,"case_id":"two","revision":"rev0","trace":[{"step":2,"line":2,"event":"line","changes":[["seen","{3: 0}"]]}]},"failed_case":{"actual":"[0,0]","expected":"[1,2]","input":"[3,2,4]"},"problem_context":{"points":[{"t":"should not pass"}]}}`

func stepCall(t *testing.T, s *Server, method, ep, body, login string) (int, map[string]any) {
	t.Helper()
	r := httptest.NewRequest(method, "http://127.0.0.1/api/companion/"+ep, strings.NewReader(body))
	r.Header.Set("Origin", "http://localhost:3000")
	r.Header.Set("Content-Type", "application/json")
	if login != "" {
		uid := map[string]int64{"one": 1, "two": 2}[login]
		sealed, err := SealData(s.Cfg.SessionSecret, Session{Login: login, GitHubID: uid, Token: "fixture", ExpMs: time.Now().Add(time.Hour).UnixMilli()})
		if err != nil {
			t.Fatal(err)
		}
		r.AddCookie(&http.Cookie{Name: SessionCookieName, Value: sealed})
	}
	out := httptest.NewRecorder()
	s.ServeHTTP(out, r)
	var obj map[string]any
	if err := json.Unmarshal(out.Body.Bytes(), &obj); err != nil {
		t.Fatalf("expected JSON, status=%d", out.Code)
	}
	return out.Code, obj
}

func TestStepMapping(t *testing.T) {
	var body map[string]any
	if err := json.Unmarshal([]byte(stepFixture), &body); err != nil {
		t.Fatal(err)
	}
	body["preview_inference"] = true
	req, err := stepRequest(body, "request-a", "server-subject", "chat")
	if err != nil {
		t.Fatal(err)
	}
	if req.PreviewInference || req.Subject != "server-subject" || req.ProblemId != 1 || req.Run.Trace[0].Changes[0].Name != "seen" || req.PracticeMode != "leetcode" {
		t.Fatalf("unexpected normalized payload: %+v", req)
	}
	req, err = stepRequest(map[string]any{"problem_id": "1", "failed_case": map[string]any{"actual": "stale"}}, "request-a", "", "chat")
	if err != nil || req.FailedCase != nil {
		t.Fatal("unbound failure passed through", err)
	}
}

func TestStepGateway(t *testing.T) {
	lis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	serv := grpc.NewServer()
	fixture := &fakeStep{}
	pb.RegisterTutorServer(serv, fixture)
	go func() { _ = serv.Serve(lis) }()
	defer serv.Stop()
	var fallback atomic.Int32
	old := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fallback.Add(1)
		var body map[string]any
		if json.NewDecoder(r.Body).Decode(&body) != nil || body["subject"] != nil {
			t.Error("unexpected gateway profile")
		}
		writePrivateJSON(w, 200, map[string]any{"hint": "Legacy response", "engine": "llm", "hint_level": "L2"})
	}))
	defer old.Close()
	srv := NewServer(Config{SiteOrigins: []string{"http://localhost:3000"}, StepAddress: lis.Addr().String(), StepToken: "local-token", StepLegacyFallback: true,
		CompanionURL: old.URL, CompanionToken: "fixture", SessionSecret: "test-only-integration-key"}, nil, nil, nil)
	defer srv.Close()
	code, state := stepCall(t, srv, "GET", "status", "", "")
	if code != 200 || state["llmEnabled"] != true {
		t.Fatalf("missing model capability %+v", state)
	}
	for _, item := range []struct {
		id              string
		status          int
		field, expected string
	}{
		{"1", 200, "source", "step_model"},
		{"62", 503, "fallback_reason", "unavailable"},
		{"20", 400, "fallback_reason", "invalid_request"},
		{"21", 503, "fallback_reason", "service_auth"},
		{"22", 502, "fallback_reason", "invalid_response"},
		{"102", 504, "fallback_reason", "timeout"},
	} {
		body := strings.Replace(stepFixture, `"0001"`, `"`+item.id+`"`, 1)
		status, reply := stepCall(t, srv, "POST", "chat", body, "")
		if status != item.status || reply[item.field] != item.expected {
			t.Errorf("%s: %d %#v", item.id, status, reply)
		}
	}
	code, data := stepCall(t, srv, "POST", "chat", strings.Replace(stepFixture, `"question":`, `"mode":"runtime","question":`, 1), "one")
	if code != 200 || data["source"] != "step_model" {
		t.Fatal("routing must be decided by the server", code, data)
	}
	fixture.offline.Store(true)
	code, data = stepCall(t, srv, "POST", "chat", stepFixture, "")
	if code != 200 || data["hint"] != "Legacy response" {
		t.Fatal("preflight fallback", code, data)
	}
	if fixture.calls.Load() != 7 || fallback.Load() != 1 {
		t.Fatal("unexpected fallback fanout", fixture.calls.Load(), fallback.Load())
	}
}

func TestStepPythonIntegration(t *testing.T) {
	target := os.Getenv("TEST_STEP_GRPC_ADDR")
	if target == "" {
		t.Skip("start a private test step-ai instance and set TEST_STEP_GRPC_ADDR")
	}
	srv := NewServer(Config{SiteOrigins: []string{"http://localhost:3000"}, StepAddress: target, StepToken: os.Getenv("TEST_STEP_TOKEN"), StepRootCA: os.Getenv("TEST_STEP_CA_FILE"),
		StepMemoryKey: "private-fixture-key-for-pseudonymous-identities", SessionSecret: "synthetic-identity-test-secret"}, nil, nil, nil)
	defer srv.Close()
	for _, tc := range []struct {
		method, path, body, user string
		want                     int
	}{
		{"GET", "memory", "", "", 401}, {"GET", "memory", "", "older-login", 409}, {"PUT", "memory", `{"user_consented":false}`, "one", 403},
		{"DELETE", "memory", "", "one", 200}, {"PUT", "memory", `{"user_consented":true,"consent_mode":"on_demand"}`, "one", 200},
		{"POST", "chat", stepFixture, "one", 200}, {"POST", "hint-reveal", stepFixture, "one", 200},
	} {
		code, obj := stepCall(t, srv, tc.method, tc.path, tc.body, tc.user)
		if code != tc.want {
			t.Fatalf("unexpected %s response: %d %+v", tc.path, code, obj)
		}
		if tc.path == "chat" && (obj["source"] != "step_rules" || !strings.Contains(obj["hint"].(string), "seen") || obj["references"] == nil) {
			t.Fatalf("missing evidence %+v", obj)
		}
		if tc.path == "hint-reveal" && obj["memory_used"] != true {
			t.Fatalf("memory not used %+v", obj)
		}
	}
	_, mine := stepCall(t, srv, "GET", "memory", "", "one")
	_, other := stepCall(t, srv, "GET", "memory", "", "two")
	if len(mine["records"].([]any)) != 1 || other["enabled"] != false {
		t.Fatalf("unexpected memory snapshots %+v %+v", mine, other)
	}
	code, review := stepCall(t, srv, "POST", "history-analyze", `{"user_consented":true,"locale":"en","submissions":[{"problem_id":"1","attempt_id":"a","status":"accepted"},{"problem_id":"1","attempt_id":"b","status":"runtime_error"}]}`, "one")
	if code != 200 || review["summary"].(map[string]any)["pass_rate"] != 0.5 {
		t.Fatal("review mismatch", code, review)
	}
	_, erased := stepCall(t, srv, "DELETE", "memory", "", "one")
	if erased["enabled"] != false || len(erased["records"].([]any)) != 0 {
		t.Fatal("erase failed", erased)
	}
}

func TestStepTransport(t *testing.T) {
	for _, address := range []string{"127.0.0.1:8811", "[::1]:8811", "localhost:8811"} {
		tc, err := stepTransport(Config{StepAddress: address})
		if err != nil || tc.Info().SecurityProtocol != "insecure" {
			t.Fatal(address, err)
		}
	}
	if ValidateStepConfig(Config{StepAddress: "step.internal:8811"}) == nil {
		t.Fatal("expected a service token requirement")
	}
	tc, err := stepTransport(Config{StepAddress: "step.internal:8811", StepToken: strings.Repeat("a", 24)})
	if err != nil || tc.Info().SecurityProtocol != "tls" {
		t.Fatal(err)
	}
	if ValidateStepConfig(Config{StepAddress: "127.0.0.1:8811", StepMemoryKey: "short"}) == nil {
		t.Fatal("short key accepted")
	}
}

func TestStepProviderIntegration(t *testing.T) {
	addr := os.Getenv("TEST_STEP_PROVIDER_ADDR")
	if addr == "" {
		t.Skip("run via the Python loopback model fixture")
	}
	cfg := Config{
		SiteOrigins: []string{"http://localhost:3000"}, StepAddress: addr, StepRootCA: os.Getenv("TEST_STEP_CA_FILE"),
		StepToken: os.Getenv("TEST_STEP_TOKEN"), SessionSecret: "local-integration-test-only",
	}
	if err := ValidateStepConfig(cfg); err != nil {
		t.Fatal(err)
	}
	svc := NewServer(cfg, nil, nil, nil)
	defer svc.Close()
	code, caps := stepCall(t, svc, "GET", "status", "", "")
	if code != 200 || caps["llmEnabled"] != true {
		t.Fatalf("model not ready: %d %+v", code, caps)
	}
	tests := []struct{ question, engine, reason string }{
		{"valid", "llm", ""},
		{"unsupported", "context_coach", "unsupported_claim"},
		{"language", "context_coach", "locale_mismatch"},
		{"malformed", "context_coach", "invalid_response"},
		{"busy", "context_coach", "rate_limited"},
		{"late", "context_coach", "timeout"},
	}
	for _, tc := range tests {
		t.Run(tc.question, func(t *testing.T) {
			body := strings.Replace(stepFixture, "Check the indices", tc.question, 1)
			code, out := stepCall(t, svc, "POST", "chat", body, "")
			reason, _ := out["fallback_reason"].(string)
			if code != 200 || out["engine"] != tc.engine || reason != tc.reason || out["server_catalog"] != true {
				t.Fatalf("unexpected response: %d %#v", code, out)
			}
			if tc.engine == "llm" && out["hint"] != "Do both indices refer to the same position?" {
				t.Fatal(out)
			}
			if tc.engine != "llm" && !strings.Contains(out["hint"].(string), "same position") {
				t.Fatal("missing rule fallback", out)
			}
			if len(out["references"].([]any)) == 0 {
				t.Fatal("missing curriculum evidence")
			}
		})
	}
}

func TestStepIdentityUsesStableAccountNumber(t *testing.T) {
	client := stepClient{memoryKey: strings.Repeat("a", 32)}
	before := client.subject(&Session{Login: "learner", GitHubID: 45})
	if len(before) != 64 || before != client.subject(&Session{Login: "changed", GitHubID: 45}) {
		t.Fatal("rename disconnected study memory")
	}
	if before == client.subject(&Session{Login: "learner", GitHubID: 46}) || client.subject(&Session{Login: "learner"}) != "" {
		t.Fatal("login alone must not identify a learner")
	}
}

func TestPagesOwnsLoginDuringCompanionRollout(t *testing.T) {
	t.Setenv("STEP_SESSION_OWNER", "pages")
	if LoadConfigFromEnv().StepSessionOwner != "pages" || ValidateStepConfig(Config{StepSessionOwner: "mistyped"}) == nil {
		t.Fatal("expected an explicit session owner")
	}
	const origin = "https://learning.example"
	const secret = "local-rollout-synthetic-session-only"
	var exchanges atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		exchanges.Add(1)
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer provider.Close()
	srv := NewServer(Config{
		SessionSecret: secret, SiteOrigins: []string{origin}, StepSessionOwner: "pages",
		GitHubOAuthBase: provider.URL, GitHubClientID: "fixture", GitHubClientSecret: "fixture",
	}, nil, nil, nil)
	defer srv.Close()
	now := time.Now()
	for _, tc := range []struct {
		label                      string
		tokenExpiry, sessionExpiry int64
		active                     bool
	}{
		{"near expiry", now.Add(time.Minute).UnixMilli(), now.Add(time.Hour).UnixMilli(), true},
		{"expired token", now.Add(-time.Minute).UnixMilli(), now.Add(time.Hour).UnixMilli(), false},
		{"expired session", now.Add(time.Hour).UnixMilli(), now.Add(-time.Minute).UnixMilli(), false},
		{"no provider expiry", 0, now.Add(time.Hour).UnixMilli(), true},
	} {
		t.Run(tc.label, func(t *testing.T) {
			sealed, err := SealData(secret, Session{Login: "learner", GitHubID: 42, Token: "fixture", RefreshToken: "fixture", TokenExpMs: tc.tokenExpiry, ExpMs: tc.sessionExpiry})
			if err != nil {
				t.Fatal(err)
			}
			for _, ep := range []string{"status", "memory", "history-analyze"} {
				method := http.MethodGet
				if ep == "history-analyze" {
					method = http.MethodPost
				}
				req := httptest.NewRequest(method, origin+"/api/companion/"+ep, strings.NewReader(`{"user_consented":true,"submissions":[]}`))
				req.Header.Set("Origin", origin)
				req.AddCookie(&http.Cookie{Name: SessionCookieName, Value: sealed})
				rec := httptest.NewRecorder()
				srv.ServeHTTP(rec, req)
				if rec.Header().Get("Set-Cookie") != "" {
					t.Fatalf("%s changed a Pages-owned cookie", ep)
				}
				if ep == "status" {
					var state struct {
						Authenticated bool `json:"authenticated"`
					}
					if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &state) != nil || state.Authenticated != tc.active {
						t.Fatalf("wrong session state for %s: %d", ep, rec.Code)
					}
				} else if (rec.Code == http.StatusUnauthorized) == tc.active {
					t.Fatalf("%s did not respect login state: %d", ep, rec.Code)
				}
			}
		})
	}
	if exchanges.Load() != 0 {
		t.Fatal("a read-only companion requested a token refresh")
	}
}

func TestPreviewBudgetAtGateway(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := grpc.NewServer()
	pb.RegisterTutorServer(server, &fakeStep{})
	go func() { _ = server.Serve(listener) }()
	defer server.Stop()
	api := NewServer(Config{StepAddress: listener.Addr().String(), StepToken: "local-token"}, nil, nil, nil)
	defer api.Close()
	r := httptest.NewRequest("POST", "https://preview.example/api/companion/chat", strings.NewReader(strings.Replace(stepFixture, `"0001"`, `"3"`, 1)))
	r.Header.Set("Origin", "https://preview.example")
	r.Header.Set("X-Forwarded-Proto", "https")
	r.Header.Set("X-Step-Preview-Inference", "owner-grant-v1")
	rec := httptest.NewRecorder()
	api.ServeHTTP(rec, r)
	var reply map[string]any
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &reply) != nil || reply["model_remaining"] != float64(0) || reply["fallback_reason"] != "budget_exhausted" {
		t.Fatal("exhaustion must preserve a zero balance and rule fallback", rec.Code, reply)
	}
}

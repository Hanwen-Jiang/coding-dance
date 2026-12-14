package api

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	pb "github.com/Hanwen-Jiang/coding-dance/contracts/step/v1"
	"github.com/gin-gonic/gin"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/encoding/protojson"
)

type stepClient struct {
	conn      *grpc.ClientConn
	client    pb.TutorClient
	token     string
	memoryKey string
	target    string
	fallback  bool
}

// A non-loopback target always verifies the server certificate. The auth token
// identifies this service separately from the student's browser session.
func stepTransport(cfg Config) (credentials.TransportCredentials, error) {
	host, port, err := net.SplitHostPort(cfg.StepAddress)
	if err != nil || host == "" || port == "" {
		return nil, errors.New("STEP_GRPC_ADDR must be host:port")
	}
	loopback := host == "localhost" || net.ParseIP(host).IsLoopback()
	if !loopback && len(cfg.StepToken) < 24 {
		return nil, errors.New("non-local Step requires STEP_SERVICE_TOKEN (at least 24 characters)")
	}
	if cfg.StepRootCA != "" {
		return credentials.NewClientTLSFromFile(cfg.StepRootCA, host)
	}
	if loopback {
		return insecure.NewCredentials(), nil
	}
	return credentials.NewTLS(&tls.Config{MinVersion: tls.VersionTLS12, ServerName: host}), nil
}

func ValidateStepConfig(cfg Config) error {
	switch cfg.StepSessionOwner {
	case "", "pages", "go":
	default:
		return errors.New("STEP_SESSION_OWNER must be pages or go")
	}
	if cfg.StepAddress == "" {
		return nil
	}
	if cfg.StepMemoryKey != "" && len(cfg.StepMemoryKey) < 32 {
		return errors.New("STEP_MEMORY_KEY must be at least 32 characters")
	}
	_, err := stepTransport(cfg)
	return err
}

func newStepClient(cfg Config) *stepClient {
	if cfg.StepAddress == "" {
		return nil
	}
	transport, err := stepTransport(cfg)
	if err != nil {
		return &stepClient{target: cfg.StepAddress}
	}
	conn, err := grpc.NewClient(cfg.StepAddress, grpc.WithTransportCredentials(transport),
		grpc.WithDisableRetry(), grpc.WithDefaultCallOptions(grpc.MaxCallRecvMsgSize(256<<10)))
	if err != nil {
		return &stepClient{target: cfg.StepAddress}
	}
	return &stepClient{conn: conn, client: pb.NewTutorClient(conn), token: cfg.StepToken, memoryKey: cfg.StepMemoryKey, target: cfg.StepAddress, fallback: cfg.StepLegacyFallback}
}

// Only a failed preflight is safe to retry elsewhere. Once Coach has been sent,
// an RPC error cannot prove the model has not already processed the request.
func (s *stepClient) allowsLegacy(ctx context.Context) bool {
	if !s.fallback || s.client == nil {
		return false
	}
	probe, cancel := context.WithTimeout(ctx, 750*time.Millisecond)
	defer cancel()
	result, err := s.client.Status(s.auth(probe), &pb.StatusRequest{})
	return ctx.Err() == nil && (status.Code(err) == codes.Unavailable || (err == nil && !result.Ready))
}

func (s *stepClient) subject(session *Session) string {
	if s == nil || len(s.memoryKey) < 32 || session == nil || session.GitHubID <= 0 {
		return ""
	}
	mac := hmac.New(sha256.New, []byte(s.memoryKey))
	mac.Write([]byte("codingdance:step:v1:github:" + strconv.FormatInt(session.GitHubID, 10)))
	return hex.EncodeToString(mac.Sum(nil))
}

func (s *stepClient) auth(ctx context.Context) context.Context {
	if s.token == "" {
		return ctx
	}
	return metadata.AppendToOutgoingContext(ctx, "authorization", "Bearer "+s.token)
}

func (s *stepClient) probe(ctx context.Context) (bool, error) {
	if s.client == nil {
		return false, errors.New("step unavailable")
	}
	resp, err := s.client.Status(s.auth(ctx), &pb.StatusRequest{})
	if err != nil {
		return false, err
	}
	return resp.Ready && resp.ModelConfigured, nil
}

// With a companion-only rollout, Pages is the only writer of the login cookie.
// An expired token is treated as signed out until the owning /api/session renews it.
func (s *Server) companionSession(w http.ResponseWriter, r *http.Request) *Session {
	if s.Cfg.StepSessionOwner != "pages" {
		return s.ResolveSession(r.Context(), w, r)
	}
	now := time.Now()
	session := ReadSessionFromRequest(r, s.Cfg.SessionSecret, now)
	if session == nil || (session.TokenExpMs != 0 && session.TokenExpMs <= now.UnixMilli()) {
		return nil
	}
	return session
}

// Limit the migration to the companion route group. Existing HTTP routes retain their handlers.
func (s *Server) coachRoutes() http.Handler {
	router := gin.New()
	router.RedirectTrailingSlash = false
	router.RedirectFixedPath = false
	router.HandleMethodNotAllowed = true
	router.NoRoute(func(c *gin.Context) {
		writePrivateJSON(c.Writer, 404, map[string]string{"error": "Unknown companion endpoint"})
	})
	router.NoMethod(func(c *gin.Context) {
		writePrivateJSON(c.Writer, 405, map[string]string{"error": "Method not allowed"})
	})
	group := router.Group("/api/companion")
	group.Use(func(c *gin.Context) {
		if c.Request.Method != http.MethodGet && !CheckWriteOrigin(c.Request, s.Cfg.SiteOrigins) {
			writePrivateJSON(c.Writer, 403, map[string]string{"error": "不接受跨站请求"})
			c.Abort()
			return
		}
		c.Next()
	})
	group.GET("/status", func(c *gin.Context) {
		sess := s.companionSession(c.Writer, c.Request)
		cg := s.Companion
		writePrivateJSON(c.Writer, 200, map[string]any{"available": cg.Configured(), "authenticated": sess != nil,
			"llmEnabled": cg.enabled(c.Request.Context()), "memoryAvailable": cg.step.subject(sess) != ""})
	})
	for _, endpoint := range []string{"chat", "hint-reveal", "hint-check", "history-analyze"} {
		group.POST("/"+endpoint, func(c *gin.Context) {
			sess := s.companionSession(c.Writer, c.Request)
			s.Companion.Forward(c.Writer, c.Request, endpoint, sess, endpoint == "history-analyze")
		})
	}
	for _, method := range []string{http.MethodGet, http.MethodPut, http.MethodDelete} {
		group.Handle(method, "/memory", s.handleStepMemory)
	}
	return router
}

func (s *Server) handleStepMemory(c *gin.Context) {
	r, w := c.Request, c.Writer
	sess := s.companionSession(w, r)
	if sess == nil {
		writePrivateJSON(w, 401, map[string]string{"error": "Sign in to manage study memory"})
		return
	}
	step := s.Companion.step
	subject := step.subject(sess)
	if step == nil || len(step.memoryKey) < 32 {
		writePrivateJSON(w, 501, map[string]string{"error": "Study memory is not configured"})
		return
	}
	if subject == "" {
		writePrivateJSON(w, 409, map[string]string{"error": "Sign in again to use account memory"})
		return
	}
	if step.client == nil {
		writePrivateJSON(w, 503, map[string]string{"error": "Study memory unavailable"})
		return
	}
	req := &pb.MemoryRequest{Subject: subject}
	switch r.Method {
	case http.MethodPut:
		var opt struct {
			Consent bool   `json:"user_consented"`
			Mode    string `json:"consent_mode"`
		}
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&opt) != nil || decoder.Decode(&struct{}{}) != io.EOF || !opt.Consent || (opt.Mode != "proactive_consent" && opt.Mode != "on_demand") {
			writePrivateJSON(w, 403, map[string]string{"error": "Explicit consent is required"})
			return
		}
		req.Operation = pb.MemoryRequest_ENABLE
		req.UserConsented = true
	case http.MethodDelete:
		req.Operation = pb.MemoryRequest_ERASE
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2500*time.Millisecond)
	defer cancel()
	resp, err := step.client.Memory(step.auth(ctx), req)
	if err != nil {
		writePrivateJSON(w, 503, map[string]string{"error": "Study memory unavailable"})
		return
	}
	rows := resp.Records
	if rows == nil {
		rows = []*pb.StudyRecord{}
	}
	writePrivateJSON(w, 200, map[string]any{"enabled": resp.Enabled, "records": rows})
}

func stepReason(err error) string {
	switch status.Code(err) {
	case codes.DeadlineExceeded, codes.Canceled:
		return "timeout"
	case codes.ResourceExhausted:
		return "rate_limited"
	case codes.InvalidArgument, codes.NotFound:
		return "invalid_request"
	case codes.Unauthenticated, codes.PermissionDenied:
		return "service_auth"
	case codes.Unavailable:
		return "unavailable"
	default:
		return "invalid_response"
	}
}

// Only forward normalized fields. Ignore any request-supplied profile or curriculum data.
func stepRequest(body map[string]any, id, subject, ep string) (*pb.CoachRequest, error) {
	selected := map[string]any{}
	for _, name := range []string{"problem_id", "locale", "language", "practice_mode", "hint_level", "intent", "question", "code", "history", "failed_case", "run", "user_consented", "code_truncated"} {
		if value, ok := body[name]; ok {
			selected[name] = value
		}
	}
	if pid, ok := body["problem_id"].(string); ok {
		n, err := strconv.Atoi(pid)
		if err != nil || n <= 0 {
			return nil, errors.New("invalid problem id")
		}
		selected["problem_id"] = n
	}
	if selected["practice_mode"] == nil {
		selected["practice_mode"] = "leetcode"
		if body["mode"] == "acm" {
			selected["practice_mode"] = "acm"
		}
	}
	if selected["intent"] == nil {
		selected["intent"] = "hint"
		if ep == "chat" {
			selected["intent"] = "chat"
		}
	}
	if selected["locale"] == nil {
		selected["locale"] = "zh"
	}
	if selected["language"] == nil {
		selected["language"] = "python"
	}
	if turns, ok := selected["history"].([]any); ok && len(turns) > 4 {
		selected["history"] = turns[len(turns)-4:]
	}
	if selected["hint_level"] == "L1" {
		delete(selected, "history")
	}
	if run, ok := selected["run"].(map[string]any); ok {
		if run["verdict"] != "failed" {
			delete(selected, "failed_case")
			delete(run, "trace")
			delete(run, "case_id")
		}
		if frames, ok := run["trace"].([]any); ok {
			if len(frames) > 4 {
				frames = frames[len(frames)-4:]
				run["trace"] = frames
			}
			for _, raw := range frames {
				frame, ok := raw.(map[string]any)
				if !ok {
					return nil, errors.New("invalid frame")
				}
				changes := []map[string]string{}
				if pairs, ok := frame["changes"].([]any); ok {
					for _, p := range pairs {
						pair, ok := p.([]any)
						if !ok || len(pair) != 2 {
							return nil, errors.New("invalid variable")
						}
						name, nok := pair[0].(string)
						v, vok := pair[1].(string)
						if !nok || !vok {
							return nil, errors.New("invalid variable value")
						}
						changes = append(changes, map[string]string{"name": name, "value": v})
					}
				}
				frame["changes"] = changes
			}
		}
	} else {
		delete(selected, "failed_case")
	}
	data, err := json.Marshal(selected)
	if err != nil {
		return nil, err
	}
	req := &pb.CoachRequest{}
	if err = protojson.Unmarshal(data, req); err != nil {
		return nil, err
	}
	req.RequestId = id
	req.Subject = subject
	return req, nil
}

func (s *stepClient) generate(ctx context.Context, ep, id string, body map[string]any, sess *Session, privatePreview bool) (map[string]any, error) {
	if s.client == nil {
		return nil, status.Error(codes.Unavailable, "step unavailable")
	}
	if ep == "history-analyze" {
		req := &pb.ReviewRequest{UserConsented: true, Locale: "zh"}
		if body["locale"] == "en" {
			req.Locale = "en"
		}
		rows, ok := body["submissions"].([]any)
		if !ok || len(rows) > 500 {
			return nil, status.Error(codes.InvalidArgument, "invalid submissions")
		}
		for _, row := range rows {
			item, ok := row.(map[string]any)
			if !ok {
				return nil, status.Error(codes.InvalidArgument, "invalid submission")
			}
			pid, _ := item["problem_id"].(string)
			n, err := strconv.ParseUint(pid, 10, 32)
			if err != nil {
				return nil, status.Error(codes.InvalidArgument, "invalid problem")
			}
			attempt, _ := item["attempt_id"].(string)
			result, _ := item["status"].(string)
			failure, _ := item["error_type"].(string)
			req.Submissions = append(req.Submissions, &pb.Submission{ProblemId: uint32(n), AttemptId: attempt, Status: result, ErrorType: failure})
		}
		out, err := s.client.Analyze(s.auth(ctx), req)
		if err != nil {
			return nil, err
		}
		var rate float64
		if out.Total > 0 {
			rate = float64(out.Accepted) / float64(out.Total)
		}
		return map[string]any{"summary": map[string]any{"total_submissions": out.Total, "accepted": out.Accepted, "pass_rate": rate,
			"error_breakdown": out.ErrorBreakdown}, "recommendations": out.Recommendations, "suggested_drills": out.SuggestedDrills}, nil
	}
	req, err := stepRequest(body, id, s.subject(sess), ep)
	if err != nil {
		return nil, status.Error(codes.InvalidArgument, "invalid coach request")
	}
	req.PreviewInference = privatePreview
	out, err := s.client.Coach(s.auth(ctx), req)
	if err != nil {
		return nil, err
	}
	if out.RequestId != id || out.HintLevel != req.HintLevel || strings.TrimSpace(out.Hint) == "" || len(out.Hint) > 12000 {
		return nil, status.Error(codes.DataLoss, "invalid tutor response")
	}
	switch out.Engine {
	case "llm", "context_coach", "curriculum":
	default:
		return nil, status.Error(codes.DataLoss, "invalid tutor engine")
	}
	result := map[string]any{"hint": out.Hint, "title": out.Title, "hint_level": out.HintLevel, "source": out.Source, "engine": out.Engine,
		"response_id": id, "next_steps": out.NextSteps, "quick_replies": out.QuickReplies, "references": out.References,
		"available_levels": []string{"L1", "L2", "L3", "L4"}, "memory_used": out.MemoryUsed, "server_catalog": !s.fallback}
	if out.ModelRemaining != nil && out.GetModelRemaining() <= 20 {
		result["model_remaining"] = out.GetModelRemaining()
	}
	switch out.FallbackReason {
	case "":
	case "not_configured", "budget_exhausted", "rate_limited", "timeout", "network", "invalid_response", "level_mismatch", "locale_mismatch", "unsupported_claim", "unavailable":
		result["fallback_reason"] = out.FallbackReason
	default:
		return nil, status.Error(codes.DataLoss, "invalid tutor fallback reason")
	}
	return result, nil
}

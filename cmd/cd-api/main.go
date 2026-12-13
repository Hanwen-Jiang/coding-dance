package main

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/Hanwen-Jiang/coding-dance/internal/api"
	"github.com/Hanwen-Jiang/coding-dance/internal/runner"
	"github.com/Hanwen-Jiang/coding-dance/internal/transport"
	"github.com/gin-gonic/gin"
)

func main() {
	gin.SetMode(gin.ReleaseMode)
	cfg := api.LoadConfigFromEnv()
	if cfg.ValkeyAddr != "" {
		clientTLS, err := transport.ClientTLS("REDIS")
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		cfg.ValkeyTLS = clientTLS
	}
	if err := api.ValidateStepConfig(cfg); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	if len(cfg.SessionSecret) < 16 {
		fmt.Fprintln(os.Stderr, "SESSION_SECRET 必须配置（用于兼容加解密 hot100_session Cookie 及加密 Git 同步令牌）")
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	problems := api.LoadProblemsFromDir(cfg.ProblemsDir)
	var store api.Store
	if cfg.LearningEvents && cfg.DatabaseURL == "" {
		fmt.Fprintln(os.Stderr, "LEARNING_EVENTS=1 requires DATABASE_URL")
		os.Exit(1)
	}
	if cfg.DatabaseURL != "" {
		pgStore, err := api.NewPostgresStore(ctx, cfg.DatabaseURL, problems)
		if err != nil {
			fmt.Fprintf(os.Stderr, "连接 PostgreSQL 失败: %v\n", err)
			os.Exit(1)
		}
		defer pgStore.Close()
		if cfg.LearningEvents {
			if err := pgStore.EnableLearningEvents(ctx); err != nil {
				fmt.Fprintf(os.Stderr, "learning events: %v\n", err)
				os.Exit(1)
			}
		}
		store = pgStore
	}

	srv := api.NewServerWithStore(cfg, problems, store, nil, runner.DefaultJSONLogger)
	defer srv.Close()
	srv.Worker.Start(ctx)
	srv.Metrics.StartOTLPPusher(ctx, cfg.OTLPEndpoint, 15*time.Second)

	addr := fmt.Sprintf("%s:%d", cfg.Host, cfg.Port)
	httpSrv := &http.Server{
		Addr:              addr,
		Handler:           srv,
		ReadHeaderTimeout: 10 * time.Second,
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
	runner.DefaultJSONLogger(map[string]any{
		"event":           "listening",
		"binary":          "cd-api",
		"host":            cfg.Host,
		"port":            cfg.Port,
		"postgres":        cfg.DatabaseURL != "",
		"learning_events": cfg.LearningEvents,
		"runnerNodes":     len(cfg.RunnerNodes),
		"valkey":          cfg.ValkeyAddr != "",
		"companion":       srv.Companion.Configured(),
		"siteOrigins":     cfg.SiteOrigins,
		"progressRepo":    cfg.ProgressRepo,
	})

	drained := make(chan struct{})
	go func() {
		defer close(drained)
		<-ctx.Done()
		shutCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if err := httpSrv.Shutdown(shutCtx); err != nil {
			fmt.Fprintln(os.Stderr, "HTTP drain timed out")
		}
		// Git writes are durable and picked up by the next healthy replica.
		srv.Worker.FlushReady(shutCtx)
	}()

	if err := httpSrv.Serve(ln); err != nil && err != http.ErrServerClosed {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
	// Serve returns as soon as Shutdown closes the listener. Keep dependencies
	// alive until HTTP requests and the bounded final flush have finished.
	<-drained
}

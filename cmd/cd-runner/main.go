package main

import (
	"context"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/Hanwen-Jiang/coding-dance/internal/runner"
)

func envIntOr(key string, def int) int {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return def
}

func envStrOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func runBatchServer(batchAddr string, workers int, casesDir, sandboxDir, illustrationsDir string, caseMs, totalMs, memoryMB int) {
	if err := runner.ValidateBatchListenAddr(batchAddr); err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
	bv, err := runner.NewBatchVerifier(runner.BatchVerifyConfig{
		Addr:             batchAddr,
		Workers:          workers,
		CasesDir:         casesDir,
		SandboxDir:       sandboxDir,
		IllustrationsDir: illustrationsDir,
		DefaultCaseMs:    caseMs,
		DefaultTotalMs:   totalMs,
		DefaultMemoryMB:  memoryMB,
		LogFn:            runner.DefaultJSONLogger,
	}, nil)
	if err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	httpSrv := &http.Server{
		Addr:              batchAddr,
		Handler:           bv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	ln, err := net.Listen("tcp", batchAddr)
	if err != nil {
		_ = bv.Close()
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
	runner.DefaultJSONLogger(map[string]any{
		"event":        "listening",
		"binary":       "cd-runner",
		"mode":         "batch-verify",
		"addr":         batchAddr,
		"workers":      workers,
		"problems":     bv.ProblemCount(),
		"cases_sha256": bv.CasesSHA256(),
	})

	go func() {
		<-ctx.Done()
		shutCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(shutCtx)
		_ = bv.Close()
	}()

	if err := httpSrv.Serve(ln); err != nil && err != http.ErrServerClosed {
		_ = bv.Close()
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
	_ = bv.Close()
}

func main() {
	batchAddr := flag.String("batch-addr", envStrOr("RUNNER_BATCH_ADDR", ""), "Run standalone RLVR batch verifier HTTP server on loopback address (e.g. 127.0.0.1:18090)")
	batchWorkers := flag.Int("batch-workers", envIntOr("RUNNER_BATCH_WORKERS", 8), "Concurrent workers for batch verifier")
	batchCasesDir := flag.String("batch-cases-dir", envStrOr("RUNNER_BATCH_CASES_DIR", ""), "Path to tools/illustrations/cases")
	batchSandboxDir := flag.String("batch-sandbox-dir", envStrOr("RUNNER_BATCH_SANDBOX_DIR", ""), "Path to tools/runner/sandbox")
	batchIllusDir := flag.String("batch-illustrations-dir", envStrOr("RUNNER_BATCH_ILLUSTRATIONS_DIR", ""), "Path to tools/illustrations")
	batchCaseMs := flag.Int("batch-case-ms", envIntOr("RUNNER_BATCH_CASE_MS", 2000), "Default per-case timeout ms for batch verifier")
	batchTotalMs := flag.Int("batch-total-ms", envIntOr("RUNNER_BATCH_TOTAL_MS", 6000), "Default per-item total timeout ms for batch verifier")
	batchMemMB := flag.Int("batch-memory-mb", envIntOr("RUNNER_BATCH_MEMORY_MB", 512), "Default memory limit MB for batch verifier")
	flag.Parse()

	if *batchAddr != "" {
		runBatchServer(*batchAddr, *batchWorkers, *batchCasesDir, *batchSandboxDir, *batchIllusDir, *batchCaseMs, *batchTotalMs, *batchMemMB)
		return
	}

	cfg := runner.LoadConfigFromEnv()
	if len(cfg.Secret) < 32 {
		fmt.Fprintln(os.Stderr, "RUNNER_SECRET 要设成至少 32 个字符的随机串（和网站的 RUNNER_SECRET 一样）")
		os.Exit(1)
	}
	if !runner.NodeIDPattern.MatchString(cfg.Node) {
		fmt.Fprintln(os.Stderr, "RUNNER_NODE_ID 要设成这个节点的编号（小写字母、数字、横线，比如 lou1），和网站 RUNNER_NODES 里写的一样")
		os.Exit(1)
	}
	if cfg.Driver == "local" && os.Getenv("RUNNER_ALLOW_LOCAL") != "1" {
		fmt.Fprintln(os.Stderr, "RUNNER_DRIVER=local 不隔离用户代码，只能本机开发用；确定的话再设 RUNNER_ALLOW_LOCAL=1")
		os.Exit(1)
	}
	if cfg.Driver == "docker" && os.Getenv("RUNNER_ALLOW_DOCKER") != "1" {
		fmt.Fprintln(os.Stderr, "RUNNER_DRIVER=docker 和宿主共用内核，只能开发和测试用；生产上用 firecracker。确定的话再设 RUNNER_ALLOW_DOCKER=1")
		os.Exit(1)
	}
	if cfg.Driver == "firecracker" && cfg.FCToken == "" && cfg.FCTokenFile == "" {
		fmt.Fprintln(os.Stderr, "RUNNER_DRIVER=firecracker 要设 RUNNER_FC_TOKEN 或 RUNNER_FC_TOKEN_FILE（fc-manager 的 API 令牌）")
		os.Exit(1)
	}

	var drv runner.Driver
	switch cfg.Driver {
	case "local":
		drv = &runner.LocalDriver{}
	case "docker":
		drv = &runner.DockerPool{
			Image:   cfg.Image,
			Size:    cfg.Pool,
			Runtime: cfg.Runtime,
			Memory:  cfg.Memory,
			CPUs:    cfg.CPUs,
			PIDs:    cfg.PIDs,
			LogFn:   runner.DefaultJSONLogger,
		}
	case "firecracker":
		drv = runner.NewFirecrackerDriver(runner.FirecrackerConfig{
			URL:       cfg.FCURL,
			Token:     cfg.FCToken,
			TokenFile: cfg.FCTokenFile,
			Runtime:   cfg.FCRuntime,
			CPUMillis: cfg.FCCPUMillis,
			MemoryMB:  cfg.FCMemoryMB,
			LogFn:     runner.DefaultJSONLogger,
		})
	default:
		fmt.Fprintf(os.Stderr, "不支持的 RUNNER_DRIVER=%s（可选 firecracker / docker / local）\n", cfg.Driver)
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	if err := drv.Init(ctx); err != nil {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}

	srv := runner.NewServer(cfg, drv, runner.DefaultJSONLogger)
	srv.Metrics().StartOTLPPusher(ctx, cfg.OTLPEndpoint, 15*time.Second)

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
	rtName := cfg.Runtime
	if rtName == "" {
		rtName = "runc"
	}
	runner.DefaultJSONLogger(map[string]any{
		"event":   "listening",
		"binary":  "cd-runner",
		"node":    cfg.Node,
		"host":    cfg.Host,
		"port":    cfg.Port,
		"driver":  cfg.Driver,
		"image":   cfg.Image,
		"runtime": rtName,
	})

	go func() {
		<-ctx.Done()
		shutCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(shutCtx)
		_ = drv.Close()
	}()

	if err := httpSrv.Serve(ln); err != nil && err != http.ErrServerClosed {
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(1)
	}
}

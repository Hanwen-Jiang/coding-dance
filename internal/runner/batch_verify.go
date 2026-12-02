package runner

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const MaxBatchBodyBytes = 16 << 20 // 16 MiB
const MaxBatchItems = 256

type BatchVerifyConfig struct {
	Addr             string
	Workers          int
	CasesDir         string
	SandboxDir       string
	IllustrationsDir string
	DefaultCaseMs    int
	DefaultTotalMs   int
	DefaultMemoryMB  int
	LogFn            func(map[string]any)
}

type BatchVerifyRequest struct {
	TimeoutMs int               `json:"timeout_ms,omitempty"`
	TotalMs   int               `json:"total_ms,omitempty"`
	MemoryMB  int               `json:"memory_mb,omitempty"`
	Items     []BatchVerifyItem `json:"items"`
}

type BatchVerifyItem struct {
	ItemID    string          `json:"item_id,omitempty"`
	ProblemID string          `json:"problem_id,omitempty"`
	Lang      string          `json:"lang"`
	Mode      string          `json:"mode,omitempty"`
	Code      string          `json:"code"`
	Sig       json.RawMessage `json:"sig,omitempty"`
	Cases     []BatchCaseSpec `json:"cases,omitempty"`
}

type BatchCaseSpec struct {
	Input    json.RawMessage `json:"input,omitempty"`
	Expected json.RawMessage `json:"expected,omitempty"`
	Stdin    *string         `json:"stdin,omitempty"`
	Stdout   *string         `json:"stdout,omitempty"`
	Quick    *bool           `json:"quick,omitempty"`
}

type BatchVerifyResponse struct {
	OK          bool                `json:"ok"`
	CasesSHA256 string              `json:"cases_sha256"`
	Workers     int                 `json:"workers"`
	DurationMs  int64               `json:"duration_ms"`
	Results     []BatchVerifyResult `json:"results"`
}

type BatchVerifyResult struct {
	ItemID      string `json:"item_id,omitempty"`
	ProblemID   string `json:"problem_id"`
	Lang        string `json:"lang"`
	SyntaxOK    bool   `json:"syntax_ok"`
	Compiled    bool   `json:"compiled"`
	PassedCases int    `json:"passed_cases"`
	TotalCases  int    `json:"total_cases"`
	QuickPassed bool   `json:"quick_passed"`
	FullPassed  bool   `json:"full_passed"`
	ErrorKind   string `json:"error_kind"`
	ErrorDetail string `json:"error_detail,omitempty"`
	RuntimeMs   int64  `json:"runtime_ms"`
}

type storedCase struct {
	In     json.RawMessage
	Out    json.RawMessage
	Stdin  *string
	Stdout *string
	Quick  bool
}

type parsedSig struct {
	Kind    string `json:"kind"`
	Fn      string `json:"fn"`
	Cls     string `json:"cls"`
	Ret     string `json:"ret"`
	Cmp     string `json:"cmp"`
	Out     *int   `json:"out"`
	Methods map[string]struct {
		Params []string `json:"params"`
		Ret    string   `json:"ret"`
	} `json:"methods"`
}

type problemCases struct {
	ID        string
	SigRaw    json.RawMessage
	Sig       parsedSig
	Fixed     int
	Cases     []storedCase
	FileSHA   string
	Canonical string
}

type BatchVerifier struct {
	cfg           BatchVerifyConfig
	cases         map[string]*problemCases
	canonicalIDs  []string
	casesSHA256   string
	runtimeDir    string
	sandboxJS     string
	prlimitPath   string
	driver        Driver // optional injected driver for testing/custom isolation
	sem           chan struct{}
	closeOnce     sync.Once
	logFn         func(map[string]any)
}

func ValidateBatchListenAddr(addr string) error {
	host, port, err := net.SplitHostPort(strings.TrimSpace(addr))
	if err != nil {
		return fmt.Errorf("invalid batch listen address %q: %w", addr, err)
	}
	if port == "" {
		return fmt.Errorf("invalid batch listen address %q: missing port", addr)
	}
	if os.Getenv("RUNNER_BATCH_ALLOW_NON_LOOPBACK") == "1" {
		return nil
	}
	h := strings.Trim(host, "[]")
	if h == "localhost" {
		return nil
	}
	ip := net.ParseIP(h)
	if ip == nil || !ip.IsLoopback() {
		return fmt.Errorf("refusing to bind batch verifier to non-loopback address %q (use 127.0.0.1:18090 or set RUNNER_BATCH_ALLOW_NON_LOOPBACK=1)", addr)
	}
	return nil
}

func NewBatchVerifier(cfg BatchVerifyConfig, customDriver Driver) (*BatchVerifier, error) {
	if cfg.Addr == "" {
		cfg.Addr = "127.0.0.1:18090"
	}
	if cfg.Workers <= 0 {
		cfg.Workers = 8
	}
	if cfg.Workers > 16 {
		cfg.Workers = 16
	}
	if cfg.DefaultCaseMs <= 0 {
		cfg.DefaultCaseMs = 2000
	}
	if cfg.DefaultTotalMs <= 0 {
		cfg.DefaultTotalMs = 6000
	}
	if cfg.DefaultMemoryMB <= 0 {
		cfg.DefaultMemoryMB = 512
	}
	if cfg.CasesDir == "" {
		cfg.CasesDir = resolveRepoRelDir("tools/illustrations/cases")
	}
	if cfg.IllustrationsDir == "" {
		cfg.IllustrationsDir = resolveRepoRelDir("tools/illustrations")
	}
	if cfg.SandboxDir == "" {
		cfg.SandboxDir = resolveRepoRelDir("tools/runner/sandbox")
	}
	logFn := cfg.LogFn
	if logFn == nil {
		logFn = DefaultJSONLogger
	}

	casesMap, canonicalIDs, casesHash, err := loadProblemCases(cfg.CasesDir)
	if err != nil {
		return nil, err
	}

	prlimitPath, _ := exec.LookPath("prlimit")

	bv := &BatchVerifier{
		cfg:          cfg,
		cases:        casesMap,
		canonicalIDs: canonicalIDs,
		casesSHA256:  casesHash,
		prlimitPath:  prlimitPath,
		driver:       customDriver,
		sem:          make(chan struct{}, cfg.Workers),
		logFn:        logFn,
	}

	if customDriver == nil {
		rtDir, sbJS, err := stageBatchRuntime(cfg.SandboxDir, cfg.IllustrationsDir)
		if err != nil {
			return nil, err
		}
		bv.runtimeDir = rtDir
		bv.sandboxJS = sbJS
	}

	return bv, nil
}

func resolveRepoRelDir(rel string) string {
	candidates := []string{
		rel,
		filepath.Join("..", rel),
		filepath.Join("../..", rel),
		filepath.Join("../../..", rel),
	}
	for _, c := range candidates {
		if abs, err := filepath.Abs(c); err == nil {
			if st, err := os.Stat(abs); err == nil && st.IsDir() {
				return abs
			}
		}
	}
	return rel
}

func loadProblemCases(casesDir string) (map[string]*problemCases, []string, string, error) {
	st, err := os.Stat(casesDir)
	if err != nil || !st.IsDir() {
		return nil, nil, "", fmt.Errorf("cases dir not found: %s", casesDir)
	}

	entries, err := os.ReadDir(casesDir)
	if err != nil {
		return nil, nil, "", err
	}

	out := make(map[string]*problemCases, 200)
	var canonicalIDs []string
	var hashLines []string

	loadOne := func(canonicalID, path string, aliases []string) error {
		raw, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		sum := sha256.Sum256(raw)
		sumHex := hex.EncodeToString(sum[:])

		var fileObj struct {
			Sig   json.RawMessage `json:"sig"`
			Fixed int             `json:"fixed"`
			Cases []struct {
				In  json.RawMessage `json:"in"`
				Out json.RawMessage `json:"out"`
			} `json:"cases"`
		}
		if err := json.Unmarshal(raw, &fileObj); err != nil {
			return fmt.Errorf("parse case file %s: %w", path, err)
		}
		var sig parsedSig
		if len(fileObj.Sig) > 0 {
			_ = json.Unmarshal(fileObj.Sig, &sig)
		}
		sc := make([]storedCase, len(fileObj.Cases))
		for i, c := range fileObj.Cases {
			quick := i < fileObj.Fixed || fileObj.Fixed == 0
			sc[i] = storedCase{In: c.In, Out: c.Out, Quick: quick}
		}
		pc := &problemCases{
			ID:        canonicalID,
			SigRaw:    fileObj.Sig,
			Sig:       sig,
			Fixed:     fileObj.Fixed,
			Cases:     sc,
			FileSHA:   sumHex,
			Canonical: canonicalID,
		}
		out[canonicalID] = pc
		for _, a := range aliases {
			if _, exists := out[a]; !exists {
				out[a] = pc
			}
		}
		canonicalIDs = append(canonicalIDs, canonicalID)
		hashLines = append(hashLines, canonicalID+":"+sumHex)
		return nil
	}

	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		id := strings.TrimSuffix(e.Name(), ".json")
		var aliases []string
		if n, err := strconv.Atoi(id); err == nil {
			aliases = append(aliases, strconv.Itoa(n), fmt.Sprintf("%04d", n))
		}
		if err := loadOne(id, filepath.Join(casesDir, e.Name()), aliases); err != nil {
			return nil, nil, "", err
		}
	}

	topicsDir := filepath.Join(casesDir, "topics")
	if tst, err := os.Stat(topicsDir); err == nil && tst.IsDir() {
		tEntries, err := os.ReadDir(topicsDir)
		if err != nil {
			return nil, nil, "", err
		}
		for _, e := range tEntries {
			if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
				continue
			}
			slugKey := strings.TrimSuffix(e.Name(), ".json")
			canonicalID := "topic:" + slugKey
			if err := loadOne(canonicalID, filepath.Join(topicsDir, e.Name()), []string{slugKey}); err != nil {
				return nil, nil, "", err
			}
		}
	}

	sort.Strings(canonicalIDs)
	sort.Strings(hashLines)
	agg := sha256.Sum256([]byte(strings.Join(hashLines, "\n")))
	return out, canonicalIDs, hex.EncodeToString(agg[:]), nil
}

// stageBatchRuntime copies only the JS/Python harness files (NOT cases/*.json) onto native /tmp ext4
// and marks them read-only so child processes run fast without touching /mnt/e or mutating judge code.
func stageBatchRuntime(sandboxDir, illustrationsDir string) (string, string, error) {
	rtRoot, err := os.MkdirTemp("", "cd-batch-rt-")
	if err != nil {
		return "", "", fmt.Errorf("create batch runtime dir: %w", err)
	}

	dstSandbox := filepath.Join(rtRoot, "tools", "runner", "sandbox")
	dstJudge := filepath.Join(rtRoot, "tools", "illustrations", "judge")
	dstPrelude := filepath.Join(rtRoot, "tools", "illustrations", "pytest_prelude.py")

	if err := copyDirReadOnly(sandboxDir, dstSandbox); err != nil {
		_ = os.RemoveAll(rtRoot)
		return "", "", fmt.Errorf("stage sandbox dir: %w", err)
	}
	if err := copyDirReadOnly(filepath.Join(illustrationsDir, "judge"), dstJudge); err != nil {
		_ = os.RemoveAll(rtRoot)
		return "", "", fmt.Errorf("stage judge dir: %w", err)
	}
	if err := copyFileReadOnly(filepath.Join(illustrationsDir, "pytest_prelude.py"), dstPrelude); err != nil {
		_ = os.RemoveAll(rtRoot)
		return "", "", fmt.Errorf("stage pytest_prelude.py: %w", err)
	}

	// Lock directories against modification after files are written.
	_ = makeDirsReadOnly(rtRoot)

	return rtRoot, filepath.Join(dstSandbox, "sandbox.js"), nil
}

func copyFileReadOnly(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0444)
	if err != nil {
		return err
	}
	_, cpErr := io.Copy(out, in)
	clErr := out.Close()
	if cpErr != nil {
		return cpErr
	}
	return clErr
}

func copyDirReadOnly(srcDir, dstDir string) error {
	return filepath.WalkDir(srcDir, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(srcDir, p)
		if err != nil {
			return err
		}
		target := filepath.Join(dstDir, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0755)
		}
		if !d.Type().IsRegular() {
			return nil
		}
		return copyFileReadOnly(p, target)
	})
}

func makeDirsReadOnly(root string) error {
	var dirs []string
	err := filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			dirs = append(dirs, p)
		}
		return nil
	})
	if err != nil {
		return err
	}
	for i := len(dirs) - 1; i >= 0; i-- {
		_ = os.Chmod(dirs[i], 0555)
	}
	return nil
}

func (bv *BatchVerifier) Close() error {
	bv.closeOnce.Do(func() {
		if bv.runtimeDir != "" {
			// Restore write permission on dirs so RemoveAll succeeds cleanly.
			_ = filepath.WalkDir(bv.runtimeDir, func(p string, d os.DirEntry, err error) error {
				if err == nil && d.IsDir() {
					_ = os.Chmod(p, 0755)
				}
				return nil
			})
			_ = os.RemoveAll(bv.runtimeDir)
		}
	})
	return nil
}

func (bv *BatchVerifier) ProblemCount() int {
	return len(bv.canonicalIDs)
}

func (bv *BatchVerifier) CasesSHA256() string {
	return bv.casesSHA256
}

func (bv *BatchVerifier) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", bv.handleHealthz)
	mux.HandleFunc("/v1/batch-status", bv.handleStatus)
	mux.HandleFunc("/v1/batch-verify", bv.handleBatchVerify)
	return mux
}

func (bv *BatchVerifier) handleHealthz(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"}, nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"problems":     len(bv.canonicalIDs),
		"workers":      bv.cfg.Workers,
		"cases_sha256": bv.casesSHA256,
	}, nil)
}

func (bv *BatchVerifier) handleStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"}, nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"addr":             bv.cfg.Addr,
		"workers":          bv.cfg.Workers,
		"problems":         len(bv.canonicalIDs),
		"cases_sha256":     bv.casesSHA256,
		"default_case_ms":  bv.cfg.DefaultCaseMs,
		"default_total_ms": bv.cfg.DefaultTotalMs,
		"default_mem_mb":   bv.cfg.DefaultMemoryMB,
		"prlimit":          bv.prlimitPath != "",
	}, nil)
}

func (bv *BatchVerifier) handleBatchVerify(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"}, nil)
		return
	}
	body, ok := readBoundedBody(w, r, MaxBatchBodyBytes)
	if !ok {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "batch request too large"}, nil)
		return
	}
	var req BatchVerifyRequest
	if err := json.Unmarshal(body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid JSON: " + err.Error()}, nil)
		return
	}
	if len(req.Items) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "items must be non-empty"}, nil)
		return
	}
	if len(req.Items) > MaxBatchItems {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": fmt.Sprintf("items exceeds max %d", MaxBatchItems)}, nil)
		return
	}

	t0 := time.Now()
	resp := bv.VerifyBatch(r.Context(), req)
	resp.DurationMs = time.Since(t0).Milliseconds()
	writeJSON(w, http.StatusOK, resp, nil)
}

func (bv *BatchVerifier) VerifyBatch(ctx context.Context, req BatchVerifyRequest) BatchVerifyResponse {
	caseMs := req.TimeoutMs
	if caseMs <= 0 {
		caseMs = bv.cfg.DefaultCaseMs
	}
	totalMs := req.TotalMs
	if totalMs <= 0 {
		totalMs = bv.cfg.DefaultTotalMs
		if caseMs*3 > totalMs {
			totalMs = caseMs * 3
		}
	}
	memMB := req.MemoryMB
	if memMB <= 0 {
		memMB = bv.cfg.DefaultMemoryMB
	}

	results := make([]BatchVerifyResult, len(req.Items))
	var wg sync.WaitGroup
	for i := range req.Items {
		idx := i
		item := req.Items[i]
		wg.Add(1)
		go func() {
			defer wg.Done()
			select {
			case bv.sem <- struct{}{}:
				defer func() { <-bv.sem }()
			case <-ctx.Done():
				results[idx] = BatchVerifyResult{
					ItemID:      item.ItemID,
					ProblemID:   item.ProblemID,
					Lang:        item.Lang,
					ErrorKind:   "timeout",
					ErrorDetail: "batch context cancelled before execution",
				}
				return
			}
			results[idx] = bv.verifyOne(ctx, item, caseMs, totalMs, memMB)
		}()
	}
	wg.Wait()

	return BatchVerifyResponse{
		OK:          true,
		CasesSHA256: bv.casesSHA256,
		Workers:     bv.cfg.Workers,
		Results:     results,
	}
}

func (bv *BatchVerifier) verifyOne(ctx context.Context, item BatchVerifyItem, caseMs, totalMs, memMB int) BatchVerifyResult {
	t0 := time.Now()
	lang := strings.ToLower(strings.TrimSpace(item.Lang))
	if lang == "" {
		lang = "python"
	}
	mode := strings.ToLower(strings.TrimSpace(item.Mode))
	if mode == "" {
		mode = "leetcode"
	}

	res := BatchVerifyResult{
		ItemID:    item.ItemID,
		ProblemID: item.ProblemID,
		Lang:      lang,
		ErrorKind: "bad_request",
	}

	if !slices.Contains(Langs, lang) {
		res.ErrorDetail = "unsupported language: " + lang
		res.RuntimeMs = time.Since(t0).Milliseconds()
		return res
	}
	if mode != "leetcode" && mode != "acm" {
		res.ErrorDetail = "mode must be leetcode or acm"
		res.RuntimeMs = time.Since(t0).Milliseconds()
		return res
	}
	if strings.TrimSpace(item.Code) == "" {
		res.ErrorDetail = "empty code"
		res.ErrorKind = "syntax_error"
		res.RuntimeMs = time.Since(t0).Milliseconds()
		return res
	}
	if len(item.Code) > 400000 {
		res.ErrorDetail = "code exceeds 400 KB"
		res.RuntimeMs = time.Since(t0).Milliseconds()
		return res
	}

	sigRaw, pSig, cases, pid, errMsg := bv.resolveTarget(item, mode)
	if errMsg != "" {
		res.ErrorDetail = errMsg
		res.RuntimeMs = time.Since(t0).Milliseconds()
		return res
	}
	res.ProblemID = pid
	res.TotalCases = len(cases)

	sbCases := make([]SandboxCase, len(cases))
	for i, c := range cases {
		if mode == "acm" {
			sbCases[i] = SandboxCase{Stdin: c.Stdin}
		} else {
			sbCases[i] = SandboxCase{Input: c.In}
		}
	}

	task := SandboxTask{
		Lang:   lang,
		Mode:   mode,
		Code:   item.Code,
		Sig:    sigRaw,
		Cases:  sbCases,
		Debug:  false,
		Limits: TaskLimits{CaseMs: caseMs, TotalMs: totalMs, Steps: 1000},
	}
	taskBytes, err := json.Marshal(task)
	if err != nil {
		res.ErrorDetail = "marshal sandbox task: " + err.Error()
		res.RuntimeMs = time.Since(t0).Milliseconds()
		return res
	}

	compileSlack := 4000
	if lang != "python" && lang != "javascript" && lang != "typescript" {
		compileSlack = 15000
	}
	outerTimeout := time.Duration(totalMs+compileSlack) * time.Millisecond

	var outcome RunOutcome
	if bv.driver != nil {
		outcome = bv.driver.Run(ctx, taskBytes, outerTimeout)
	} else {
		outcome = bv.runLocalIsolated(ctx, taskBytes, outerTimeout, memMB)
	}
	res.RuntimeMs = time.Since(t0).Milliseconds()

	if !outcome.OK {
		res.ErrorDetail = outcome.Error
		res.ErrorKind = classifyOutcomeError(outcome.Error)
		return res
	}
	if outcome.JSON == nil {
		res.ErrorKind = "runtime_error"
		res.ErrorDetail = "empty sandbox JSON"
		return res
	}
	if okVal, _ := outcome.JSON["ok"].(bool); !okVal {
		errStr, _ := outcome.JSON["error"].(string)
		if errStr == "" {
			errStr = "sandbox rejected job"
		}
		res.ErrorKind = classifyOutcomeError(errStr)
		res.ErrorDetail = errStr
		return res
	}

	if ce, hasCE := outcome.JSON["compileError"].(string); hasCE && ce != "" {
		res.ErrorDetail = truncateStr(ce, 800)
		if isSyntaxErrorMsg(lang, ce) {
			res.ErrorKind = "syntax_error"
		} else {
			res.ErrorKind = "compile_error"
		}
		return res
	}

	res.SyntaxOK = true
	res.Compiled = true

	rawResults, _ := outcome.JSON["results"].([]any)
	passed := 0
	quickTotal := 0
	quickPassedCount := 0
	firstErrKind := ""
	firstErrDetail := ""

	for i, c := range cases {
		if c.Quick {
			quickTotal++
		}
		var casePassed bool
		var caseErr string

		if i < len(rawResults) {
			if rm, ok := rawResults[i].(map[string]any); ok {
				if es, ok := rm["error"].(string); ok && es != "" {
					caseErr = es
				} else if mode == "acm" {
					gotStdout, _ := rm["stdout"].(string)
					expStdout := ""
					if c.Stdout != nil {
						expStdout = *c.Stdout
					}
					casePassed = normalizeACMText(gotStdout) == normalizeACMText(expStdout)
				} else {
					actualVal := rm["actual"]
					casePassed = CompareProblemOutput(pid, pSig, c.In, c.Out, actualVal)
				}
			} else {
				caseErr = "missing case result entry"
			}
		} else {
			caseErr = "程序提前结束了"
		}

		if casePassed {
			passed++
			if c.Quick {
				quickPassedCount++
			}
		} else if firstErrKind == "" {
			if caseErr != "" {
				firstErrKind = classifyCaseError(caseErr)
				firstErrDetail = truncateStr(caseErr, 500)
			} else {
				firstErrKind = "wrong_answer"
				firstErrDetail = fmt.Sprintf("case %d mismatch", i)
			}
		}
	}

	res.PassedCases = passed
	res.FullPassed = len(cases) > 0 && passed == len(cases)
	res.QuickPassed = quickTotal > 0 && quickPassedCount == quickTotal
	if quickTotal == 0 {
		res.QuickPassed = res.FullPassed
	}
	if res.FullPassed {
		res.ErrorKind = "none"
	} else if firstErrKind != "" {
		res.ErrorKind = firstErrKind
		res.ErrorDetail = firstErrDetail
	} else {
		res.ErrorKind = "wrong_answer"
	}
	return res
}

func (bv *BatchVerifier) resolveTarget(item BatchVerifyItem, mode string) (json.RawMessage, parsedSig, []storedCase, string, string) {
	if len(item.Cases) > 0 {
		pid := item.ProblemID
		if pid == "" {
			pid = "inline"
		}
		var pSig parsedSig
		if mode == "leetcode" {
			if len(item.Sig) == 0 {
				return nil, pSig, nil, pid, "leetcode mode with inline cases requires sig"
			}
			if err := json.Unmarshal(item.Sig, &pSig); err != nil {
				return nil, pSig, nil, pid, "invalid sig JSON: " + err.Error()
			}
		}
		cases := make([]storedCase, len(item.Cases))
		for i, c := range item.Cases {
			q := true
			if c.Quick != nil {
				q = *c.Quick
			}
			if mode == "leetcode" && len(c.Input) == 0 {
				return nil, pSig, nil, pid, fmt.Sprintf("case %d missing input", i)
			}
			if mode == "acm" && c.Stdin == nil {
				return nil, pSig, nil, pid, fmt.Sprintf("case %d missing stdin", i)
			}
			cases[i] = storedCase{In: c.Input, Out: c.Expected, Stdin: c.Stdin, Stdout: c.Stdout, Quick: q}
		}
		return item.Sig, pSig, cases, pid, ""
	}

	pid := strings.TrimSpace(item.ProblemID)
	if pid == "" {
		return nil, parsedSig{}, nil, "", "problem_id or inline cases is required"
	}
	entry, ok := bv.cases[pid]
	if !ok {
		return nil, parsedSig{}, nil, pid, "unknown problem_id: " + pid
	}
	return entry.SigRaw, entry.Sig, entry.Cases, entry.Canonical, ""
}

func (bv *BatchVerifier) runLocalIsolated(ctx context.Context, input []byte, timeout time.Duration, memMB int) RunOutcome {
	workDir, err := os.MkdirTemp("", "cd-bv-work-")
	if err != nil {
		return RunOutcome{OK: false, Error: "创建工作目录失败：" + err.Error()}
	}
	defer os.RemoveAll(workDir)

	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	cmd := exec.CommandContext(runCtx, "node", bv.sandboxJS)
	cmd.Dir = workDir
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process != nil && cmd.Process.Pid > 0 {
			return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		}
		return nil
	}
	cmd.WaitDelay = 500 * time.Millisecond

	pathEnv := os.Getenv("PATH")
	if pathEnv == "" {
		pathEnv = "/usr/local/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
	}
	env := []string{
		"PATH=" + pathEnv,
		"HOME=/tmp",
		"LANG=C.UTF-8",
		"LC_ALL=C.UTF-8",
		"TMPDIR=" + workDir,
		"RUNNER_WORK=" + workDir,
		"GOTOOLCHAIN=local",
		"CGO_ENABLED=0",
		"PYTHONDONTWRITEBYTECODE=1",
		"PYTHONNOUSERSITE=1",
	}
	if bv.prlimitPath != "" && memMB > 0 {
		asBytes := int64(memMB) * 1024 * 1024
		env = append(env, fmt.Sprintf("PYTHON=%s --as=%d --fsize=67108864 --nproc=64 --core=0 python3 -I", bv.prlimitPath, asBytes))
	} else {
		env = append(env, "PYTHON=python3 -I")
	}
	cmd.Env = env
	cmd.Stdin = bytes.NewReader(input)

	var stdout, stderr bytes.Buffer
	cmd.Stdout = &limitedBuffer{buf: &stdout, max: 32 << 20}
	cmd.Stderr = &tailBuffer{max: 4000, buf: &stderr}

	runErr := cmd.Run()
	if cmd.Process != nil && cmd.Process.Pid > 0 {
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}

	if errors.Is(runCtx.Err(), context.DeadlineExceeded) {
		return RunOutcome{OK: false, Error: "这次运行超过了总时间限制，被停下了"}
	}
	if runErr != nil && stdout.Len() == 0 {
		var execErr *exec.Error
		if errors.As(runErr, &execErr) {
			return RunOutcome{OK: false, Error: "启动沙箱失败：" + execErr.Error()}
		}
	}
	var parsed map[string]any
	if err := json.Unmarshal(stdout.Bytes(), &parsed); err != nil {
		tail := lastLines(stderr.String(), 3)
		msg := "沙箱没有返回结果"
		if tail != "" {
			msg += "：" + tail
		}
		return RunOutcome{OK: false, Error: msg}
	}
	return RunOutcome{OK: true, JSON: parsed}
}

func isSyntaxErrorMsg(lang, msg string) bool {
	if lang == "python" || lang == "javascript" || lang == "typescript" || lang == "ruby" || lang == "php" {
		return strings.Contains(msg, "SyntaxError") ||
			strings.Contains(msg, "IndentationError") ||
			strings.Contains(msg, "TabError") ||
			strings.Contains(msg, "Unexpected") ||
			strings.Contains(msg, "Parse error") ||
			strings.Contains(msg, "compile")
	}
	return false
}

func classifyOutcomeError(msg string) string {
	switch {
	case strings.Contains(msg, "超过了总时间限制"), strings.Contains(msg, "超时"):
		return "timeout"
	case strings.Contains(msg, "MemoryError"), strings.Contains(msg, "内存超出限制"), strings.Contains(msg, "Cannot allocate memory"), strings.Contains(msg, "SIGKILL"):
		return "memory_exceeded"
	default:
		return "runtime_error"
	}
}

func classifyCaseError(msg string) string {
	switch {
	case strings.Contains(msg, "超时"), strings.Contains(msg, "总时间用完了"):
		return "timeout"
	case strings.Contains(msg, "MemoryError"), strings.Contains(msg, "内存超出限制"), strings.Contains(msg, "OutOfMemory"), strings.Contains(msg, "Cannot allocate memory"), strings.Contains(msg, "SIGKILL"), strings.Contains(msg, "std::bad_alloc"):
		return "memory_exceeded"
	case strings.Contains(msg, "输出太多"):
		return "output_limit"
	case strings.Contains(msg, "程序提前结束了"), strings.Contains(msg, "程序没有跑完"), strings.Contains(msg, "程序异常退出"):
		return "early_exit"
	default:
		return "runtime_error"
	}
}

func normalizeACMText(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	lines := strings.Split(s, "\n")
	for i := range lines {
		lines[i] = strings.TrimRight(lines[i], " \t")
	}
	for len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	return strings.Join(lines, "\n")
}

// CompareProblemOutput mirrors site/lib/practice/compare.ts and tools/illustrations/judge/util.js,
// with strict structural verification instead of length-only matching.
func CompareProblemOutput(problemID string, sig parsedSig, inputRaw, expectedRaw json.RawMessage, actual any) bool {
	var expected any
	if len(expectedRaw) > 0 {
		if err := json.Unmarshal(expectedRaw, &expected); err != nil {
			return false
		}
	}
	var input []any
	if len(inputRaw) > 0 {
		_ = json.Unmarshal(inputRaw, &input)
	}

	if errMap, ok := actual.(map[string]any); ok {
		if _, hasErr := errMap["__error"]; hasErr {
			return false
		}
	}

	floating := sigInvolvesDouble(sig)
	actual = fillExpectedShape(expected, actual)

	// Problem-specific structural validators for multi-solution problems
	normID := normalizeNumericProblemID(problemID)
	switch {
	case normID == "0001":
		return validateTwoSum(input, actual)
	case normID == "0005":
		return validateLongestPalindrome(input, expected, actual)
	case normID == "0076":
		return validateMinWindow(input, expected, actual)
	case normID == "0108":
		return validateSortedArrayToBST(input, actual)
	case normID == "0347":
		return validateTopKFrequent(input, actual)
	case problemID == "topic:topo-sort.kahn":
		return validateCourseOrder(input, expected, actual)
	}

	if sig.Cmp == "unordered" || isUnorderedProblem(normID, problemID) {
		expArr, ok1 := expected.([]any)
		actArr, ok2 := actual.([]any)
		if !ok1 || !ok2 {
			return false
		}
		bothLevels := isBothLevelsUnordered(normID, problemID)
		return deepEqual(normalizeUnordered(expArr, bothLevels), normalizeUnordered(actArr, bothLevels), floating)
	}

	if sig.Cmp == "length" {
		// Safety fallback if another problem ever uses cmp="length": require palindrome/string structure if string
		expS, ok1 := expected.(string)
		actS, ok2 := actual.(string)
		if ok1 && ok2 {
			return len(expS) == len(actS)
		}
		return false
	}

	return deepEqual(expected, actual, floating)
}

func normalizeNumericProblemID(pid string) string {
	if n, err := strconv.Atoi(pid); err == nil {
		return fmt.Sprintf("%04d", n)
	}
	return pid
}

func sigInvolvesDouble(sig parsedSig) bool {
	if strings.Contains(sig.Ret, "double") {
		return true
	}
	for _, m := range sig.Methods {
		if strings.Contains(m.Ret, "double") {
			return true
		}
	}
	return false
}

func fillExpectedShape(exp, got any) any {
	if expArr, ok := exp.([]any); ok {
		if got == nil {
			return []any{}
		}
		if gotArr, ok2 := got.([]any); ok2 && len(expArr) > 0 {
			out := make([]any, len(gotArr))
			for i, g := range gotArr {
				idx := i
				if idx >= len(expArr) {
					idx = len(expArr) - 1
				}
				out[i] = fillExpectedShape(expArr[idx], g)
			}
			return out
		}
	}
	return got
}

func asInt(v any) (int, bool) {
	switch x := v.(type) {
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) || math.Trunc(x) != x {
			return 0, false
		}
		return int(x), true
	case int:
		return x, true
	case int64:
		return int(x), true
	case json.Number:
		i, err := x.Int64()
		return int(i), err == nil
	default:
		return 0, false
	}
}

func asFloat(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		return x, !math.IsNaN(x) && !math.IsInf(x, 0)
	case int:
		return float64(x), true
	case int64:
		return float64(x), true
	default:
		return 0, false
	}
}

func deepEqual(a, b any, floating bool) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	if fa, okA := asFloat(a); okA {
		fb, okB := asFloat(b)
		if !okB {
			return false
		}
		if floating {
			scale := math.Max(1.0, math.Max(math.Abs(fa), math.Abs(fb)))
			return math.Abs(fa-fb) <= 1e-5*scale
		}
		return fa == fb
	}
	if arrA, okA := a.([]any); okA {
		arrB, okB := b.([]any)
		if !okB || len(arrA) != len(arrB) {
			return false
		}
		for i := range arrA {
			if !deepEqual(arrA[i], arrB[i], floating) {
				return false
			}
		}
		return true
	}
	if mapA, okA := a.(map[string]any); okA {
		mapB, okB := b.(map[string]any)
		if !okB || len(mapA) != len(mapB) {
			return false
		}
		for k, va := range mapA {
			vb, exists := mapB[k]
			if !exists || !deepEqual(va, vb, floating) {
				return false
			}
		}
		return true
	}
	return a == b
}

func canonicalJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func normalizeUnordered(arr []any, bothLevels bool) []any {
	out := make([]any, len(arr))
	for i, item := range arr {
		if bothLevels {
			if sub, ok := item.([]any); ok {
				cp := append([]any(nil), sub...)
				sort.Slice(cp, func(a, b int) bool {
					return canonicalJSON(cp[a]) < canonicalJSON(cp[b])
				})
				out[i] = cp
				continue
			}
		}
		out[i] = item
	}
	sort.Slice(out, func(a, b int) bool {
		return canonicalJSON(out[a]) < canonicalJSON(out[b])
	})
	return out
}

func isUnorderedProblem(normID, rawID string) bool {
	switch normID {
	case "0015", "0017", "0022", "0039", "0046", "0049", "0051", "0078", "0090", "0131", "0347":
		return true
	}
	switch rawID {
	case "topic:backtracking.subsets", "topic:backtracking.permute", "topic:backtracking.combine", "topic:hash-table.set":
		return true
	}
	return false
}

func isBothLevelsUnordered(normID, rawID string) bool {
	switch normID {
	case "0015", "0039", "0049", "0078", "0090":
		return true
	}
	switch rawID {
	case "topic:backtracking.subsets", "topic:backtracking.combine":
		return true
	}
	return false
}

func validateTwoSum(input []any, actual any) bool {
	if len(input) < 2 {
		return false
	}
	nums, ok1 := input[0].([]any)
	target, ok2 := asInt(input[1])
	act, ok3 := actual.([]any)
	if !ok1 || !ok2 || !ok3 || len(act) != 2 {
		return false
	}
	i, okI := asInt(act[0])
	j, okJ := asInt(act[1])
	if !okI || !okJ || i == j || i < 0 || j < 0 || i >= len(nums) || j >= len(nums) {
		return false
	}
	vi, okVI := asInt(nums[i])
	vj, okVJ := asInt(nums[j])
	return okVI && okVJ && vi+vj == target
}

func validateLongestPalindrome(input []any, expected, actual any) bool {
	if len(input) < 1 {
		return false
	}
	s, okS := input[0].(string)
	exp, okE := expected.(string)
	act, okA := actual.(string)
	if !okS || !okE || !okA || len(act) != len(exp) {
		return false
	}
	if !strings.Contains(s, act) {
		return false
	}
	runes := []rune(act)
	for l, r := 0, len(runes)-1; l < r; l, r = l+1, r-1 {
		if runes[l] != runes[r] {
			return false
		}
	}
	return true
}

func validateMinWindow(input []any, expected, actual any) bool {
	if len(input) < 2 {
		return false
	}
	s, okS := input[0].(string)
	t, okT := input[1].(string)
	exp, okE := expected.(string)
	act, okA := actual.(string)
	if !okS || !okT || !okE || !okA || len(act) != len(exp) {
		return false
	}
	if !strings.Contains(s, act) {
		return false
	}
	if act == "" && exp == "" {
		return true
	}
	counts := make(map[rune]int)
	for _, r := range act {
		counts[r]++
	}
	for _, r := range t {
		if counts[r] <= 0 {
			return false
		}
		counts[r]--
	}
	return true
}

func validateSortedArrayToBST(input []any, actual any) bool {
	if len(input) < 1 {
		return false
	}
	wantInorder, ok1 := input[0].([]any)
	arr, ok2 := actual.([]any)
	if !ok1 || !ok2 || len(arr) > 100000 {
		return false
	}
	type node struct {
		val   any
		left  int
		right int
	}
	if len(arr) == 0 {
		return len(wantInorder) == 0
	}
	if arr[0] == nil {
		return false
	}
	nodes := []node{{val: arr[0], left: -1, right: -1}}
	i := 1
	for n := 0; n < len(nodes) && i < len(arr); n++ {
		if i < len(arr) {
			if arr[i] != nil {
				nodes[n].left = len(nodes)
				nodes = append(nodes, node{val: arr[i], left: -1, right: -1})
			}
			i++
		}
		if i < len(arr) {
			if arr[i] != nil {
				nodes[n].right = len(nodes)
				nodes = append(nodes, node{val: arr[i], left: -1, right: -1})
			}
			i++
		}
	}
	for ; i < len(arr); i++ {
		if arr[i] != nil {
			return false
		}
	}
	heights := make([]int, len(nodes))
	for n := len(nodes) - 1; n >= 0; n-- {
		lh, rh := 0, 0
		if nodes[n].left >= 0 {
			lh = heights[nodes[n].left]
		}
		if nodes[n].right >= 0 {
			rh = heights[nodes[n].right]
		}
		if lh-rh > 1 || rh-lh > 1 {
			return false
		}
		if lh > rh {
			heights[n] = lh + 1
		} else {
			heights[n] = rh + 1
		}
	}
	inorder := make([]any, 0, len(nodes))
	var stack []int
	cur := 0
	hasCur := true
	for hasCur || len(stack) > 0 {
		for hasCur {
			stack = append(stack, cur)
			if nodes[cur].left >= 0 {
				cur = nodes[cur].left
			} else {
				hasCur = false
			}
		}
		n := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		inorder = append(inorder, nodes[n].val)
		if nodes[n].right >= 0 {
			cur = nodes[n].right
			hasCur = true
		}
	}
	return deepEqual(inorder, wantInorder, false)
}

func validateTopKFrequent(input []any, actual any) bool {
	if len(input) < 2 {
		return false
	}
	nums, ok1 := input[0].([]any)
	k, ok2 := asInt(input[1])
	act, ok3 := actual.([]any)
	if !ok1 || !ok2 || !ok3 || k < 0 || len(act) != k {
		return false
	}
	counts := make(map[int]int)
	for _, raw := range nums {
		v, ok := asInt(raw)
		if !ok {
			return false
		}
		counts[v]++
	}
	if k == 0 {
		return len(act) == 0
	}
	freqs := make([]int, 0, len(counts))
	for _, c := range counts {
		freqs = append(freqs, c)
	}
	sort.Slice(freqs, func(a, b int) bool { return freqs[a] > freqs[b] })
	if k > len(freqs) {
		return false
	}
	threshold := freqs[k-1]
	seen := make(map[int]bool, len(act))
	for _, raw := range act {
		v, ok := asInt(raw)
		if !ok || seen[v] {
			return false
		}
		if counts[v] < threshold {
			return false
		}
		seen[v] = true
	}
	for val, cnt := range counts {
		if cnt > threshold && !seen[val] {
			return false
		}
	}
	return true
}

func validateCourseOrder(input []any, expected, actual any) bool {
	if len(input) < 2 {
		return false
	}
	n, ok1 := asInt(input[0])
	prereqs, ok2 := input[1].([]any)
	expArr, ok3 := expected.([]any)
	actArr, ok4 := actual.([]any)
	if !ok1 || !ok2 || !ok3 || !ok4 {
		return false
	}
	if len(expArr) == 0 {
		return len(actArr) == 0
	}
	if len(actArr) != n {
		return false
	}
	pos := make([]int, n)
	for i := range pos {
		pos[i] = -1
	}
	for idx, raw := range actArr {
		c, ok := asInt(raw)
		if !ok || c < 0 || c >= n || pos[c] != -1 {
			return false
		}
		pos[c] = idx
	}
	for _, rawEdge := range prereqs {
		edge, ok := rawEdge.([]any)
		if !ok || len(edge) != 2 {
			return false
		}
		a, okA := asInt(edge[0])
		b, okB := asInt(edge[1])
		if !okA || !okB || a < 0 || a >= n || b < 0 || b >= n {
			return false
		}
		if pos[b] >= pos[a] {
			return false
		}
	}
	return true
}

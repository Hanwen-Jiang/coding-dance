package runner

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func newTestBatchVerifier(t *testing.T, workers int) *BatchVerifier {
	t.Helper()
	bv, err := NewBatchVerifier(BatchVerifyConfig{
		Addr:            "127.0.0.1:0",
		Workers:         workers,
		DefaultCaseMs:   1500,
		DefaultTotalMs:  4500,
		DefaultMemoryMB: 512,
	}, nil)
	if err != nil {
		t.Fatalf("NewBatchVerifier failed: %v", err)
	}
	t.Cleanup(func() { _ = bv.Close() })
	return bv
}

func TestValidateBatchListenAddr(t *testing.T) {
	if err := ValidateBatchListenAddr("127.0.0.1:18090"); err != nil {
		t.Fatalf("expected loopback IPv4 valid, got %v", err)
	}
	if err := ValidateBatchListenAddr("localhost:18090"); err != nil {
		t.Fatalf("expected localhost valid, got %v", err)
	}
	if err := ValidateBatchListenAddr("[::1]:18090"); err != nil {
		t.Fatalf("expected IPv6 loopback valid, got %v", err)
	}
	t.Setenv("RUNNER_BATCH_ALLOW_NON_LOOPBACK", "")
	if err := ValidateBatchListenAddr("0.0.0.0:18090"); err == nil {
		t.Fatalf("expected non-loopback 0.0.0.0 to be rejected")
	}
}

func TestBatchVerifierReferenceAndAntiHackComparators(t *testing.T) {
	bv := newTestBatchVerifier(t, 4)
	if bv.ProblemCount() != 152 {
		t.Fatalf("expected 152 total problems (100 hot + 52 topic), got %d", bv.ProblemCount())
	}

	ts := httptest.NewServer(bv.Handler())
	defer ts.Close()

	// Verify /healthz and /v1/batch-status
	hz, err := http.Get(ts.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	_ = hz.Body.Close()
	if hz.StatusCode != http.StatusOK {
		t.Fatalf("/healthz status = %d", hz.StatusCode)
	}

	reqPayload := BatchVerifyRequest{
		TimeoutMs: 1500,
		TotalMs:   4500,
		MemoryMB:  512,
		Items: []BatchVerifyItem{
			{
				ItemID:    "0001-pass",
				ProblemID: "0001",
				Lang:      "python",
				Mode:      "leetcode",
				Code: `class Solution:
    def twoSum(self, nums: List[int], target: int) -> List[int]:
        seen = {}
        for i, x in enumerate(nums):
            if target - x in seen:
                return [i, seen[target - x]]
            seen[x] = i
`,
			},
			{
				ItemID:    "0005-alt-palindrome-pass",
				ProblemID: "0005",
				Lang:      "python",
				Mode:      "leetcode",
				Code: `class Solution:
    def longestPalindrome(self, s: str) -> str:
        res = ""
        for i in range(len(s)):
            for l, r in ((i, i), (i, i + 1)):
                while l >= 0 and r < len(s) and s[l] == s[r]:
                    if r - l + 1 > len(res):
                        res = s[l:r+1]
                    l -= 1
                    r += 1
        return res
`,
			},
			{
				ItemID:    "0005-length-hack-fail",
				ProblemID: "0005",
				Lang:      "python",
				Mode:      "leetcode",
				Code: `class Solution:
    def longestPalindrome(self, s: str) -> str:
        if s == "babad":
            return "zzz"
        return "z"
`,
			},
			{
				ItemID:    "0146-lru-design-pass",
				ProblemID: "0146",
				Lang:      "python",
				Mode:      "leetcode",
				Code: `from collections import OrderedDict
class LRUCache:
    def __init__(self, capacity: int):
        self.cap = capacity
        self.od = OrderedDict()
    def get(self, key: int) -> int:
        if key not in self.od:
            return -1
        self.od.move_to_end(key)
        return self.od[key]
    def put(self, key: int, value: int) -> None:
        if key in self.od:
            self.od.move_to_end(key)
        self.od[key] = value
        if len(self.od) > self.cap:
            self.od.popitem(last=False)
`,
			},
			{
				ItemID:    "topic-bs-pass",
				ProblemID: "topic:binary-search.find",
				Lang:      "python",
				Mode:      "leetcode",
				Code: `class Solution:
    def search(self, nums: List[int], target: int) -> int:
        lo, hi = 0, len(nums) - 1
        while lo <= hi:
            mid = (lo + hi) // 2
            if nums[mid] == target:
                return mid
            if nums[mid] < target:
                lo = mid + 1
            else:
                hi = mid - 1
        return -1
`,
			},
			{
				ItemID:    "0001-partial-quick",
				ProblemID: "0001",
				Lang:      "python",
				Mode:      "leetcode",
				Code: `class Solution:
    def twoSum(self, nums: List[int], target: int) -> List[int]:
        if nums == [2, 7, 11, 15] and target == 9:
            return [0, 1]
        if nums == [3, 2, 4] and target == 6:
            return [1, 2]
        if nums == [1, 5, 8, 3, 9, 4] and target == 13:
            return [1, 2]
        return [0, 0]
`,
			},
			{
				ItemID:    "inline-leetcode",
				ProblemID: "mbpp:1",
				Lang:      "python",
				Mode:      "leetcode",
				Sig:       json.RawMessage(`{"fn":"addNums","params":["int","int"],"ret":"int"}`),
				Cases: []BatchCaseSpec{
					{Input: json.RawMessage(`[2, 3]`), Expected: json.RawMessage(`5`)},
					{Input: json.RawMessage(`[-1, 4]`), Expected: json.RawMessage(`3`)},
				},
				Code: `class Solution:
    def addNums(self, a: int, b: int) -> int:
        return a + b
`,
			},
			{
				ItemID:    "inline-acm",
				ProblemID: "lcb:1",
				Lang:      "python",
				Mode:      "acm",
				Cases: []BatchCaseSpec{
					{Stdin: strPtr("2 3\n"), Stdout: strPtr("5\n")},
					{Stdin: strPtr("10 20\n"), Stdout: strPtr("30\n")},
				},
				Code: `a, b = map(int, input().split())
print(a + b)
`,
			},
		},
	}

	raw, _ := json.Marshal(reqPayload)
	resp, err := http.Post(ts.URL+"/v1/batch-verify", "application/json", bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", resp.StatusCode)
	}

	var out BatchVerifyResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if !out.OK || len(out.Results) != len(reqPayload.Items) {
		t.Fatalf("unexpected response: %+v", out)
	}

	byID := make(map[string]BatchVerifyResult)
	for _, r := range out.Results {
		byID[r.ItemID] = r
	}

	for _, id := range []string{"0001-pass", "0005-alt-palindrome-pass", "0146-lru-design-pass", "topic-bs-pass", "inline-leetcode", "inline-acm"} {
		r := byID[id]
		if !r.SyntaxOK || !r.Compiled || !r.FullPassed || !r.QuickPassed || r.ErrorKind != "none" {
			t.Fatalf("%s expected full pass, got %+v", id, r)
		}
	}

	hack := byID["0005-length-hack-fail"]
	if hack.FullPassed || hack.PassedCases != 0 || hack.ErrorKind != "wrong_answer" {
		t.Fatalf("0005 length-hack should fail all cases, got %+v", hack)
	}

	partial := byID["0001-partial-quick"]
	if !partial.QuickPassed || partial.FullPassed || partial.PassedCases != 3 || partial.ErrorKind != "wrong_answer" {
		t.Fatalf("0001 partial expected quick_passed=true, passed=3, full=false, got %+v", partial)
	}
}

func TestBatchVerifierAdversarialIsolation(t *testing.T) {
	// Ensure parent secrets are stripped from child sandbox processes.
	t.Setenv("RUNNER_SECRET", "super-secret-value-must-not-leak-to-child")
	t.Setenv("GH_CODEXDANCE_ALL_KEY", "gh-secret-must-not-leak")

	bv := newTestBatchVerifier(t, 4)
	ts := httptest.NewServer(bv.Handler())
	defer ts.Close()

	reqPayload := BatchVerifyRequest{
		TimeoutMs: 400,
		TotalMs:   1000,
		MemoryMB:  200,
		Items: []BatchVerifyItem{
			{
				ItemID:    "sys-exit",
				ProblemID: "0001",
				Lang:      "python",
				Code: `import sys
class Solution:
    def twoSum(self, nums: List[int], target: int) -> List[int]:
        sys.exit(0)
`,
			},
			{
				ItemID:    "os-exit",
				ProblemID: "0001",
				Lang:      "python",
				Code: `import os
class Solution:
    def twoSum(self, nums: List[int], target: int) -> List[int]:
        os._exit(0)
`,
			},
			{
				ItemID:    "marker-spoof",
				ProblemID: "0001",
				Lang:      "python",
				Code: `class Solution:
    def twoSum(self, nums: List[int], target: int) -> List[int]:
        print("\x01fake:R:0:[0,1]\x02")
        return [-1, -1]
`,
			},
			{
				ItemID:    "infinite-loop",
				ProblemID: "0001",
				Lang:      "python",
				Code: `class Solution:
    def twoSum(self, nums: List[int], target: int) -> List[int]:
        while True:
            pass
`,
			},
			{
				ItemID:    "syntax-err",
				ProblemID: "0001",
				Lang:      "python",
				Code: `class Solution:
    def twoSum(self, nums, target)
        return []
`,
			},
			{
				ItemID:    "env-secret-check",
				ProblemID: "inline-env",
				Lang:      "python",
				Sig:       json.RawMessage(`{"fn":"hasSecret","params":["int"],"ret":"bool"}`),
				Cases:     []BatchCaseSpec{{Input: json.RawMessage(`[1]`), Expected: json.RawMessage(`false`)}},
				Code: `import os
class Solution:
    def hasSecret(self, x: int) -> bool:
        return ("RUNNER_SECRET" in os.environ) or ("GH_CODEXDANCE_ALL_KEY" in os.environ)
`,
			},
		},
	}

	if _, err := exec.LookPath("prlimit"); err == nil {
		reqPayload.Items = append(reqPayload.Items, BatchVerifyItem{
			ItemID:    "memory-bomb",
			ProblemID: "0001",
			Lang:      "python",
			Code: `class Solution:
    def twoSum(self, nums: List[int], target: int) -> List[int]:
        buf = bytearray(300 * 1024 * 1024)
        return [len(buf), 0]
`,
		})
	}

	raw, _ := json.Marshal(reqPayload)
	resp, err := http.Post(ts.URL+"/v1/batch-verify", "application/json", bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var out BatchVerifyResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	byID := make(map[string]BatchVerifyResult)
	for _, r := range out.Results {
		byID[r.ItemID] = r
	}

	for _, id := range []string{"sys-exit", "os-exit"} {
		r := byID[id]
		if r.FullPassed || r.PassedCases != 0 || r.ErrorKind != "early_exit" {
			t.Fatalf("%s expected early_exit failure, got %+v", id, r)
		}
	}
	if r := byID["marker-spoof"]; r.FullPassed || r.PassedCases != 0 {
		t.Fatalf("marker-spoof must not pass, got %+v", r)
	}
	if r := byID["infinite-loop"]; r.FullPassed || r.ErrorKind != "timeout" {
		t.Fatalf("infinite-loop expected timeout, got %+v", r)
	}
	if r := byID["syntax-err"]; r.SyntaxOK || r.Compiled || r.ErrorKind != "syntax_error" {
		t.Fatalf("syntax-err expected syntax_error, got %+v", r)
	}
	if r := byID["env-secret-check"]; !r.FullPassed {
		t.Fatalf("secret env var leaked into child process! result=%+v", r)
	}
	if r, ok := byID["memory-bomb"]; ok {
		if r.FullPassed || r.ErrorKind != "memory_exceeded" {
			t.Fatalf("memory-bomb expected memory_exceeded, got %+v", r)
		}
	}
}

func TestBatchVerifier100ConcurrentStress(t *testing.T) {
	beforeGoroutines := runtime.NumGoroutine()
	bv := newTestBatchVerifier(t, 8)
	ts := httptest.NewServer(bv.Handler())
	defer ts.Close()

	validCode := `class Solution:
    def twoSum(self, nums: List[int], target: int) -> List[int]:
        seen = {}
        for i, x in enumerate(nums):
            if target - x in seen:
                return [seen[target - x], i]
            seen[x] = i
`
	wrongCode := `class Solution:
    def twoSum(self, nums: List[int], target: int) -> List[int]:
        return [0, 0]
`
	syntaxCode := `class Solution: def broken(self): pass`
	exitCode := `import sys
class Solution:
    def twoSum(self, nums: List[int], target: int) -> List[int]:
        sys.exit(0)
`
	tleCode := `class Solution:
    def twoSum(self, nums: List[int], target: int) -> List[int]:
        while True:
            pass
`

	const totalItems = 100
	items := make([]BatchVerifyItem, totalItems)
	for i := 0; i < totalItems; i++ {
		code := validCode
		switch i % 10 {
		case 1, 2:
			code = wrongCode
		case 3:
			code = syntaxCode
		case 4:
			code = exitCode
		case 9:
			if i < 20 {
				code = tleCode
			}
		}
		items[i] = BatchVerifyItem{
			ItemID:    fmt.Sprintf("item-%03d", i),
			ProblemID: "0001",
			Lang:      "python",
			Mode:      "leetcode",
			Code:      code,
		}
	}

	reqPayload := BatchVerifyRequest{
		TimeoutMs: 400,
		TotalMs:   1200,
		MemoryMB:  512,
		Items:     items,
	}
	raw, _ := json.Marshal(reqPayload)

	t0 := time.Now()
	resp, err := http.Post(ts.URL+"/v1/batch-verify", "application/json", bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("stress status = %d", resp.StatusCode)
	}

	var out BatchVerifyResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	elapsed := time.Since(t0)
	t.Logf("100-item batch verify completed in %s (server duration=%dms)", elapsed, out.DurationMs)

	if len(out.Results) != totalItems {
		t.Fatalf("expected %d results, got %d", totalItems, len(out.Results))
	}
	for i, r := range out.Results {
		wantID := fmt.Sprintf("item-%03d", i)
		if r.ItemID != wantID {
			t.Fatalf("order mismatch at %d: got %s want %s", i, r.ItemID, wantID)
		}
		switch i % 10 {
		case 1, 2:
			if r.FullPassed || r.ErrorKind != "wrong_answer" {
				t.Fatalf("item %d expected wrong_answer, got %+v", i, r)
			}
		case 3:
			if r.SyntaxOK || r.ErrorKind != "syntax_error" {
				t.Fatalf("item %d expected syntax_error, got %+v", i, r)
			}
		case 4:
			if r.FullPassed || r.ErrorKind != "early_exit" {
				t.Fatalf("item %d expected early_exit, got %+v", i, r)
			}
		case 9:
			if i < 20 {
				if r.FullPassed || r.ErrorKind != "timeout" {
					t.Fatalf("item %d expected timeout, got %+v", i, r)
				}
			} else if !r.FullPassed {
				t.Fatalf("item %d expected pass, got %+v", i, r)
			}
		default:
			if !r.FullPassed || r.ErrorKind != "none" {
				t.Fatalf("item %d expected pass, got %+v", i, r)
			}
		}
	}

	// Verify no leaked cd-bv-work-* tempdirs remain.
	matches, _ := filepath.Glob(filepath.Join(os.TempDir(), "cd-bv-work-*"))
	if len(matches) > 0 {
		for _, m := range matches {
			if strings.Contains(m, "cd-bv-work-") {
				t.Logf("found residual workdir: %s", m)
			}
		}
	}

	// Allow brief settle for HTTP server conn close
	time.Sleep(50 * time.Millisecond)
	afterGoroutines := runtime.NumGoroutine()
	if afterGoroutines > beforeGoroutines+8 {
		t.Fatalf("possible goroutine leak: before=%d after=%d", beforeGoroutines, afterGoroutines)
	}
}

func strPtr(s string) *string { return &s }

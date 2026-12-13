package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Hanwen-Jiang/coding-dance/internal/progress"
)

func TestPreviewReplicaProgress(t *testing.T) {
	pg := learningStore(t)
	ctx := t.Context()
	login, repo := "fixture", "fixture/test"
	if err := pg.initializeFromHydration(ctx, login, HydratedRepo{}, time.Now()); err != nil {
		t.Fatal(err)
	}
	const count = 10
	var wg sync.WaitGroup
	for i := range count {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := pg.SavePractice(ctx, login, repo, "test", progress.PracticeSave{
				ID: 1, Kind: "run", Lang: "python", Mode: "leetcode", Code: fmt.Sprintf("return [%d,0]", i),
				Result: "答案错误", Passed: 0, Total: 14, Duration: 2, Scope: "full",
			}, time.Now())
			if err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if err := pg.initializeFromHydration(ctx, login, HydratedRepo{}, time.Now()); err != nil {
		t.Fatal(err)
	}
	if err := pg.ReplaceFromHydration(ctx, login, HydratedRepo{}, time.Now()); err == nil {
		t.Fatal("overwrote pending writes")
	}
	var attempts, events int
	if err := pg.db.QueryRowContext(ctx, `SELECT (SELECT count(DISTINCT file_path) FROM practice_attempts),
            (SELECT count(*) FROM learning_outbox)`).Scan(&attempts, &events); err != nil || attempts != count || events != count {
		t.Fatal("concurrent saves lost or double-counted", attempts, events, err)
	}
}

func TestPreviewWriterOwnershipAndOrdering(t *testing.T) {
	pg := learningStore(t)
	ctx := t.Context()
	release, ok, err := pg.gitWriter(ctx)
	if err != nil || !ok {
		t.Fatal(err)
	}
	if again, ok, err := pg.gitWriter(ctx); err != nil || ok {
		if again != nil {
			again()
		}
		t.Fatal("duplicate ownership", err)
	}
	release()
	release, ok, err = pg.gitWriter(ctx)
	if err != nil || !ok {
		t.Fatal("writer unavailable after release", err)
	}
	defer release()
	now := time.Now()
	for i := range 2 {
		_, err := pg.SavePractice(ctx, "sample", "sample/demo", "fixture", progress.PracticeSave{
			ID: 1, Kind: "draft", Lang: "python", Mode: "leetcode", Code: fmt.Sprintf("return %d", i),
		}, now)
		if err != nil {
			t.Fatal(err)
		}
	}
	_, _, _, batch, err := pg.PendingBatchForNextUser(ctx, now.Add(time.Second))
	if err != nil || len(batch) != 2 {
		t.Fatal(len(batch), err)
	}
	if err := pg.MarkOutboxRetry(ctx, []int64{batch[0].ID}, "offline", 10*time.Minute, now); err != nil {
		t.Fatal(err)
	}
	_, _, _, later, err := pg.PendingBatchForNextUser(ctx, now.Add(time.Minute))
	if err != nil || len(later) != 0 {
		t.Fatal("newer update overtook failed draft", err)
	}
	_, _, _, both, err := pg.PendingBatchForNextUser(ctx, now.Add(11*time.Minute))
	if err != nil || len(both) != 2 || both[1].ID != batch[1].ID {
		t.Fatal("failed to retry in order", err)
	}
}

func TestNoWriteWhenProgressImportFails(t *testing.T) {
	for _, scenario := range []string{"truncated", "bad_blob", "missing_repo", "bad_json"} {
		t.Run(scenario, func(t *testing.T) {
			gh := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if scenario == "missing_repo" {
					w.WriteHeader(404)
					return
				}
				if strings.Contains(r.URL.Path, "/trees/") {
					_ = json.NewEncoder(w).Encode(map[string]any{"truncated": scenario == "truncated", "tree": []map[string]string{{"type": "blob", "path": "progress.json", "sha": "fixture"}}})
					return
				}
				if scenario == "bad_blob" {
					_, _ = w.Write([]byte(`{"encoding":"base64","content":"***"}`))
					return
				}
				_, _ = w.Write([]byte(`{"encoding":"utf-8","content":"{"}`))
			}))
			defer gh.Close()
			const origin = "http://localhost:3000"
			s := NewServer(Config{SiteOrigins: []string{origin}, GitHubAPIBase: gh.URL, SessionSecret: "fixture-preview-only"}, []progress.ProblemMeta{{ID: 1, Name: "test"}}, nil, nil)
			defer s.Close()
			sealed, err := SealData(s.Cfg.SessionSecret, Session{Token: "fixture", Login: "fixture", ExpMs: time.Now().Add(time.Hour).UnixMilli()})
			if err != nil {
				t.Fatal(err)
			}
			for _, endpoint := range []struct{ method, path, payload string }{
				{"PUT", "/api/progress", `{"id":1,"status":"曾通过"}`},
				{"POST", "/api/progress/practice", `{"id":1,"kind":"draft","mode":"leetcode","lang":"python","code":"pass"}`},
				{"PUT", "/api/settings", `{"langs":["go"]}`},
			} {
				req := httptest.NewRequest(endpoint.method, origin+endpoint.path, strings.NewReader(endpoint.payload))
				req.Header.Set("Origin", origin)
				req.AddCookie(&http.Cookie{Name: SessionCookieName, Value: sealed})
				w := httptest.NewRecorder()
				s.ServeHTTP(w, req)
				if w.Code != 502 {
					t.Fatalf("%s wrote after a failed import: %d", endpoint.path, w.Code)
				}
			}
			if pending, _, err := s.Store.OutboxCounts(t.Context()); err != nil || pending != 0 {
				t.Fatal("outbox should be empty", pending, err)
			}
		})
	}
}

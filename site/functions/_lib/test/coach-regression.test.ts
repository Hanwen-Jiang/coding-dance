// node functions/_lib/test/coach-regression.test.ts • no provider or database required
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { forwardCompanion, clearCompanionRateMemory, type CompanionEnv } from "../companion.ts";
import { prepareCoach, modelQuestion } from "../companion-coach.ts";
import { firstQuestion } from "../../../lib/coach/questions.ts";
import { readReply, resolveIntent, contextForLevel, fullPass, type CoachRequestBody } from "../../../lib/coach/contract.ts";
import { direction, synthesizeContextCoach as coach } from "../../../lib/coach/rules.ts";
import { evidenceFor, traceWindow, type RunReport } from "../../../lib/coach/evidence.ts";
import { attemptsToSubmissions, emptyMemory, applyStudyEvent, dueDrills } from "../../../lib/coach/practice-memory.ts";
import { IDS } from "../../../lib/ids.ts";
import type { PracticeProblem } from "../../../lib/practice/types.ts";
import type { Attempt, Spec } from "../../../lib/types.ts";

const load = (file: string) => JSON.parse(readFileSync(new URL("../../../../" + file, import.meta.url), "utf8"));
const ids = Object.keys(load("contracts/coach/questions.json")).map(Number);
assert.deepEqual(ids, IDS);
const unique = new Set<string>();
let cases = 0;
for (const id of ids) {
  const key = String(id).padStart(4, "0");
  const spec: Spec = load("tools/illustrations/data/" + key + ".json");
  const p: PracticeProblem = load("tools/practice/data/" + key + ".json");
  cases += p.cases.length;
  const ctx = {
    topic: spec.topic,
    level: spec.level,
    lede: spec.lede,
    points: spec.points,
    hints: spec.hints.map((h) => ({ t: h.t, body: h.body.join(" ") })),
  };
  for (const locale of ["zh", "en"] as const) {
    const q = firstQuestion(key, locale)!;
    assert.ok(q?.endsWith(locale === "zh" ? "？" : "?"), key + " missing a first question");
    assert.doesNotMatch(
      q,
      /哈希表|双指针|快慢指针|前缀和|广度优先|单调栈|dp\s*\[|栈里放|归并排序|\bBFS\b|\bDFS\b|并查集|```/i,
    );
    assert.ok(!unique.has(q));
    unique.add(q);
    assert.equal(direction({ problem_id: key, locale }).hint, q);
    assert.deepEqual(contextForLevel(ctx, "L1", "hint"), { level: spec.level });
    const request: CoachRequestBody = {
      mode: "leetcode",
      locale,
      problem_id: String(id),
      intent: "chat",
      hint_level: "L1",
      problem_context: ctx,
    };
    const review = {
      ...request,
      question: locale === "zh" ? "点评我的代码复杂度和可读性" : "Review complexity and readability",
    };
    assert.equal(resolveIntent(review), "review");
    assert.doesNotMatch(coach(review).title, /ACM/);
    const debug = { ...request, question: locale === "zh" ? "分析当前失败用例的错因" : "Explain this failure" };
    const a = coach({ ...debug, failed_case: { input: "11", expected: "22", actual: "13" } });
    const b = coach({ ...debug, failed_case: { input: "14", expected: "19", actual: "18" } });
    assert.notEqual(a.hint, b.hint);
    assert.match(a.hint, /13/);
    assert.doesNotMatch(coach({ ...debug, question: "为什么输出不对？" }).title, /ACM/);
    assert.doesNotMatch(
      coach({ ...review, hint_level: "L4", code: spec.codes[0].code }).hint,
      /已通过全部|已经全部通过|All \d+ tests passed/,
    );
  }
}
console.log(
  "✓",
  ids.length,
  "problems,",
  unique.size,
  "bilingual questions,",
  cases,
  "cases in corpus. Intent and evidence checks passed.",
);

const p = load("tools/practice/data/0001.json") as PracticeProblem;
const report: RunReport = {
  code: "v1",
  unchecked: false,
  scope: "sample",
  runId: "run-a",
  cases: p.examples,
  result: {
    duration: 7,
    results: p.examples.map((c, index) => ({
      index,
      passed: false,
      expected: c.expected,
      actual: [0, 0],
      duration: 1,
      stdout: "",
    })),
  },
};
const ev = evidenceFor(p, "leetcode", "zh", report, "v1", 1);
assert.equal(ev.resultIndex, 1);
assert.match(ev.failed_case!.input!, /3,2,4/);
assert.deepEqual(evidenceFor(p, "leetcode", "en", report, "v2", 1), { stale: true });
for (const alternate of [
  { ...report, unchecked: true },
  { ...report, result: { ...report.result, cancelled: true } },
]) {
  const e = evidenceFor(p, "leetcode", "zh", alternate, "v1");
  assert.equal(e.failed_case, undefined);
  assert.equal(fullPass(e.run), false);
}
const run = { ...ev.run!, verdict: "passed" as const, passed: 3, total: 3 };
assert.equal(fullPass(run), false);
assert.equal(fullPass({ ...run, scope: "full" }), true);
const trace = {
  limit: 10,
  truncated: false,
  steps: [1, 2, 3, 4, 5, 6].map((line) => ({
    line,
    event: "line" as const,
    fn: "twoSum",
    stack: [],
    out: 0,
    vars: [
      ["i", String(line)],
      ["n", "3"],
    ] as [string, string][],
  })),
};
const record = { code: "v1", test: p.examples[1], trace };
assert.equal(evidenceFor(p, "leetcode", "zh", report, "v1", 1, record).run?.trace, undefined);
assert.equal(evidenceFor(p, "leetcode", "zh", report, "v1", 0, record, true).run?.trace, undefined);
assert.equal(evidenceFor(p, "leetcode", "zh", report, "v1", 1, record, true).run?.trace?.length, 4);
assert.deepEqual(traceWindow(trace).at(-1)?.changes, [["i", "6"]]);
const doubleLoop =
  "for i in range(len(nums)):\n    for j in range(i + 1, len(nums)):\n        if nums[i]+nums[j]==target: return [i,j]";
const common = { intent: "review" as const, problem_id: "1", hint_level: "L4" as const, run };
assert.match(coach({ ...common, code: doubleLoop }).hint, /O\(n²\)/);
assert.match(
  coach({
    ...common,
    code: "seen = {}\nfor i,x in enumerate(nums):\n    if target - x in seen: return [i,seen[target - x]]",
  }).hint,
  /O\(n\)/,
);
assert.match(coach({ ...common, problem_id: "20", code: 'while "()" in s:\n    s=s.replace("()","")' }).hint, /O\(n²\)/);
assert.match(
  coach({ ...common, intent: "debug", failed_case: ev.failed_case, code: "seen[x] = i\nif target - x in seen:" }).hint,
  /第 1 行/,
);
assert.match(
  coach({ mode: "acm", intent: "acm_io", failed_case: { expected: "2\n0 1\n", actual: "0 1\n" } }).hint,
  /第一行缺少/,
);
assert.equal(readReply({ hint: " " }, "zh", "L1"), null);
assert.equal(readReply({ hint: "Valid", hint_level: "L4" }, "zh", "L1"), null);
assert.deepEqual(readReply({ hint: "Fine", next_steps: [{}, 1, "go"] }, "en", "L2")?.next_steps, ["go"]);
assert.equal(readReply({ title: "XiaoWu", hint: "小舞" }, "en", "L1")?.hint, "Step");
assert.ok(modelQuestion(prepareCoach({ intent: "debug", run, question: "explain" }, "chat")).includes("no full pass"));
console.log("✓ Scope, source, trace sharing, stale code, two implementations, ACM and response schema");

const one = {
  file: "attempts/one.md",
  lang: "python",
  result: "超时",
  date: "2026-12-01",
  seq: 1,
  submission: null,
  source: "practice",
} as Attempt;
const two = { ...one, file: "two.md", seq: 2 };
const subs = attemptsToSubmissions([one, two], "哈希", 1);
assert.equal(subs[0].problem_id, subs[1].problem_id);
assert.deepEqual(subs[0].tags, ["哈希"]);
assert.notEqual(subs[0].attempt_id, subs[1].attempt_id);
assert.equal(subs[0].attempt_id, attemptsToSubmissions([two, one], "哈希", 1)[1].attempt_id);
let memory = applyStudyEvent(emptyMemory(), 1, { kind: "reply", engine: "llm" }, 10);
memory = applyStudyEvent(memory, 1, { kind: "run", run: { ...run, scope: "full" }, fixed: true, assisted: true }, 20);
assert.equal(memory.stats.verified, 1);
assert.equal(memory.drills[0].independent, 0);
assert.equal(dueDrills(memory, 2, 30).length, 0);
assert.equal(dueDrills(memory, 2, 90_000_000)[0].id, 1);
memory = applyStudyEvent(
  memory,
  1,
  { kind: "run", run: { ...run, scope: "full" }, fixed: false, assisted: false },
  90_000_001,
);
assert.equal(dueDrills(memory, 2, 100_000_000).length, 0);
console.log("✓ Stable attempt IDs, separate language, opt-in practice and independent review");

const env: CompanionEnv = {
  TEMPLATE_REPO: "example/template",
  PROGRESS_REPO: "progress",
  CODING_AGENT_URL: "https://coach.test",
  CODING_DANCE_API_TOKEN: "test-only",
};
const post = (payload: object) =>
  new Request("https://example.test/api/companion/chat", {
    method: "POST",
    headers: { Origin: "https://example.test", "Content-Type": "application/json" },
    body: JSON.stringify({
      user_consented: true,
      consent_mode: "on_demand",
      intent: "chat",
      locale: "en",
      hint_level: "L2",
      problem_id: "1",
      question: "please explain",
      code: "sensitive-fixture",
      ...payload,
    }),
  });
clearCompanionRateMemory();
const metrics: Record<string, unknown>[] = [];
for (const [reason, fetchImpl] of [
  ["invalid_response", async () => new Response("html")],
  ["invalid_response", async () => Response.json({})],
  ["upstream_template", async () => Response.json({ source: "companion_fast" })],
  ["rate_limited", async () => new Response("busy", { status: 429 })],
  ["level_mismatch", async () => Response.json({ hint_level: "L4", hint: "Over-disclosed" })],
  [
    "network",
    async () => {
      throw Error("offline");
    },
  ],
  ["timeout", async () => new Promise<Response>(() => {})],
] as const) {
  const r = await forwardCompanion(post({}), env, "chat", {
    timeoutMs: 30,
    fetchImpl,
    record: (event) => metrics.push(event),
  });
  const out = await r.json();
  assert.equal(out.fallback_reason, reason);
  assert.equal(out.engine, "context_coach");
  assert.ok(out.response_id);
  assert.ok(out.hint.trim());
  assert.doesNotMatch(out.hint, /Over-disclosed|[\u4e00-\u9fff]/);
}
assert.doesNotMatch(JSON.stringify(metrics), /sensitive-fixture|please explain|test-only/);
assert.equal(new Set(metrics.map((m) => m.response_id)).size, metrics.length);
let calls = 0;
const gatewayFirst = await forwardCompanion(
  post({}),
  { ...env, COMPANION_MODEL_ROUTE: "gateway_first", LLM_API_KEY: "test-only" },
  "chat",
  {
    fetchImpl: async (url, init) => {
      calls++;
      if (calls === 1) {
        assert.match(String(url), /coding-dance\/v1\/chat/);
        assert.ok(new Headers(init?.headers).has("X-Request-ID"));
        return Response.json({ source: "companion_fast" });
      }
      return Response.json({
        choices: [{ message: { content: '{"hint":"Try a smaller input","next_steps":["Replay"]}' } }],
      });
    },
  },
);
const healthy = await gatewayFirst.json();
assert.equal(healthy.engine, "llm");
assert.equal(healthy.fallback_reason, undefined);
assert.equal(calls, 2);
assert.equal((await forwardCompanion(post({ hint_level: "L9" }), env, "chat")).status, 400);
const direct = await forwardCompanion(post({}), { ...env, AI: { run: async () => ({ response: "{bad output" }) } }, "chat");
assert.equal((await direct.json()).fallback_reason, "invalid_response");
console.log("✓ Model failover, gateway/direct precedence, malformed JSON, timeout and redacted metrics");

// Reproduce the response-language mismatch observed in a synthetic Workers AI trial.
// This fixture never contacts a provider or consumes inference quota.
const enReview = {
  problem_id: "20",
  problem_title: "Valid Parentheses",
  locale: "en",
  intent: "review",
  hint_level: "L4",
  question: "Only examples passed. What is the worst-case complexity of my implementation?",
  code: 'while "()" in s:\n    s=s.replace("()", "")',
  run,
};
const languageMismatch = await forwardCompanion(
  post(enReview),
  {
    ...env,
    AI: {
      run: async () => ({
        response: {
          title: "复杂度分析",
          hint: "当前实现中，每次替换操作的时间复杂度为O(n)，而最坏情况下可能需要进行多次替换。",
          next_steps: ["分析最坏情况下的替换次数"],
        },
      }),
    },
  },
  "chat",
);
const substituted = await languageMismatch.json();
assert.equal(substituted.fallback_reason, "locale_mismatch");
assert.equal(substituted.engine, "context_coach");
assert.match(substituted.hint, /O\(n²\)/);
assert.doesNotMatch(substituted.hint, /[\u4e00-\u9fff]/);
const falseClaim = await forwardCompanion(post(enReview), env, "chat", {
  fetchImpl: async () => Response.json({ engine: "llm", hint: "All tests passed!" }),
});
assert.equal((await falseClaim.json()).fallback_reason, "unsupported_claim");
const wrongLevel = await forwardCompanion(
  post({ intent: "chat", question: "How can I start?", hint_level: "L1", problem_id: "102" }),
  env,
  "chat",
  {
    fetchImpl: async () => Response.json({ engine: "llm", hint: "Use BFS!" }),
  },
);
assert.equal((await wrongLevel.json()).fallback_reason, "level_mismatch");
const recorded = {
  ...common,
  locale: "en" as const,
  problem_id: "146",
  code: "cache = OrderedDict()\ncache.move_to_end(key)",
};
assert.match(coach(recorded).hint, /OrderedDict/);
assert.match(coach({ ...recorded, code: "node.prev.next = node.next" }).hint, /neighboring links/);
assert.match(coach({ ...recorded, problem_id: "102", code: "n=q.popleft()" }).hint, /maximum width/);
assert.match(coach({ ...recorded, problem_id: "62", code: "return comb(m+n-2, n-1)" }).hint, /binomial/);
console.log(
  "✓ English recovery from recorded model mismatch, overclaims, disclosure level, implementation-specific reviews",
);

const studyHelp = applyStudyEvent(emptyMemory(), 1, { kind: "study_help" }, 100);
assert.equal(studyHelp.stats.replied, 0);
assert.equal(
  applyStudyEvent(studyHelp, 1, { kind: "run", run: { ...run, scope: "full" }, assisted: false, fixed: false }, 500)
    .drills[0].independent,
  0,
);

// A zero balance must not be discarded by truthiness checks.
const depleted = readReply({hint:"Use the selected example.",engine:"context_coach",fallback_reason:"budget_exhausted",model_remaining:0},"en","L2");
assert.equal(depleted?.model_remaining,0);
assert.equal(depleted?.fallback_reason,"budget_exhausted");
for (const bad of [-1,21,0.5,"0",true]) {
  assert.equal(readReply({hint:"Test",model_remaining:bad},"en","L3")?.model_remaining,undefined);
}

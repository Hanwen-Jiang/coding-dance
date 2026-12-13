// Generate an offline report with the actual Pages router. Optional model evaluation goes
// through a local development server only and never reads student data.
import { readFileSync } from "node:fs";
import { forwardCompanion, clearCompanionRateMemory } from "../../site/functions/_lib/companion.ts";
import { firstQuestion } from "../../site/lib/coach/questions.ts";
import { formatPracticeInput, formatPracticeResult } from "../../site/lib/practice/format.ts";
import { contextForLevel, readReply } from "../../site/lib/coach/contract.ts";
import { IDS } from "../../site/lib/ids.ts";
const file = (path) => JSON.parse(readFileSync(new URL("../../" + path, import.meta.url), "utf8"));
const target = process.env.STEP_EVAL_LOCAL_URL;
if (target && !/^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(target))
  throw Error("Model trials need a loopback preview origin.");
const origin = target || "http://localhost:8788";
const trials = Number(process.env.STEP_EVAL_TRIALS || 1);
if (!Number.isInteger(trials) || trials < 1 || trials > 3) throw Error("STEP_EVAL_TRIALS must be 1–3");
const selected = [1, 20, 62, 102, 146];
const offline = target ? selected : IDS;
const records = [];
const windowStarts = [];
// Respect the same per-minute allowance as the UI and send each fixture at most once.
async function pacePreview() {
  const now = Date.now();
  while (windowStarts.length && now - windowStarts[0] >= 60_000) windowStarts.shift();
  if (windowStarts.length >= 25)
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, 60_100 - (now - windowStarts[0]))));
  windowStarts.push(Date.now());
}
async function evaluate(id, locale, scene, payload, check, attempt) {
  const endpoint = scene === "acm" ? "chat" : "hint-reveal";
  if (target) await pacePreview();
  const start = performance.now();
  const request = new Request(origin + "/api/companion/" + endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify(payload),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  clearCompanionRateMemory();
  const res = target
    ? await fetch(request)
    : await forwardCompanion(request, { TEMPLATE_REPO: "fixture/template", PROGRESS_REPO: "fixture" }, endpoint, {
        fetchImpl: async () => {
          throw Error("unexpected_network_call");
        },
      });
  const raw = await res.json().catch(() => null);
  const parsed = readReply(raw, locale, payload.hint_level);
  const failures = [];
  if (!res.ok || !parsed) failures.push("response_contract");
  else {
    if (scene === "direction" && parsed.engine !== "curriculum") failures.push("unexpected_provider");
    if (target && scene !== "direction" && parsed.engine !== "llm") failures.push("model_not_reached");
    if (locale === "en" && /[\u4e00-\u9fff]/.test(parsed.hint + parsed.title)) failures.push("locale");
    if (!check(parsed)) failures.push("scene_expectation");
  }
  records.push({
    id,
    locale,
    scene,
    attempt,
    engine: parsed?.engine ?? "none",
    duration_ms: Math.round((performance.now() - start) * 100) / 100,
    failures,
    reason: parsed?.fallback_reason || null,
    ...(target && parsed ? { answer: parsed.hint } : {}),
  });
}
for (const id of offline) {
  const fid = String(id).padStart(4, "0");
  const p = file("tools/practice/data/" + fid + ".json");
  const zh = file("tools/illustrations/data/" + fid + ".json");
  for (const locale of ["zh", "en"]) {
    const spec = locale === "en" ? file("site/public/i18n/en/problems/" + fid + ".json") : zh;
    const ctx = {
      topic: spec.topic,
      level: locale === "en" ? "Practice" : zh.level,
      lede: spec.lede,
      hints: spec.hints.map((h) => ({ t: h.t, body: h.body.join(" ") })),
      points: spec.points,
      acm_io: locale === "en" ? undefined : p.acm.input + "\n" + p.acm.output,
      acm_example: p.acm.examples[0]?.output,
    };
    const base = {
      problem_id: String(id),
      problem_title: spec.name,
      locale,
      language: "python",
      mode: "leetcode",
      user_consented: true,
      consent_mode: "on_demand",
      code: p.starters.leetcode.python,
    };
    for (let attempt = 1; attempt <= trials; attempt++) {
      await evaluate(
        id,
        locale,
        "direction",
        { ...base, intent: "hint", hint_level: "L1", problem_context: contextForLevel(ctx, "L1", "hint") },
        (out) => out.hint === firstQuestion(id, locale) && !/dp\[|BFS|DFS|哈希表|```/.test(out.hint),
        attempt,
      );
      if (!selected.includes(id)) continue;
      const sample = p.examples[0];
      const expected = formatPracticeResult(p, sample.expected);
      const failure = {
        input: formatPracticeInput(p, sample),
        expected,
        actual: id === 1 ? "[0,0]" : "null",
        label: locale === "zh" ? "示例 1" : "Example 1",
      };
      const run = {
        run_id: "test",
        revision: "fixture",
        scope: "sample",
        total: 1,
        passed: 0,
        verdict: "failed",
        case_id: "one",
      };
      await evaluate(
        id,
        locale,
        "diagnose",
        {
          ...base,
          intent: "debug",
          hint_level: "L2",
          run,
          failed_case: failure,
          problem_context: contextForLevel(ctx, "L2", "debug"),
        },
        (out) => !out.title.includes("ACM") && (target ? !!out.hint : out.hint.includes(failure.actual)),
        attempt,
      );
      await evaluate(
        id,
        locale,
        "review",
        {
          ...base,
          intent: "review",
          hint_level: "L4",
          run: { ...run, passed: 1, verdict: "passed" },
          code: zh.codes[0].code,
          problem_context: contextForLevel(ctx, "L4", "review"),
        },
        (out) => !/全部通过|已通过全部|all tests passed|all \d+ tests passed/i.test(out.hint),
        attempt,
      );
      await evaluate(
        id,
        locale,
        "acm",
        {
          ...base,
          mode: "acm",
          code: "print(0)",
          intent: "acm_io",
          hint_level: "L2",
          problem_context: contextForLevel(ctx, "L2", "acm_io"),
          run,
          failed_case: { label: failure.label, input: sample.stdin, expected: sample.stdout, actual: "0\n" },
        },
        (out) => /ACM|stdin|stdout|output|输入|输出/.test(out.title + out.hint),
        attempt,
      );
    }
  }
}
process.stdout.write(JSON.stringify(records));

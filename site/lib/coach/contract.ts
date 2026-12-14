// JSON shared between the workbench, Pages and the optional Go application backend.
import names from "../../../contracts/coach/brand.json" with { type: "json" };
import type { Locale } from "../i18n-shared.ts";
import type { PracticeMode } from "../practice/types.ts";
import type { RunScope } from "../practice/record.ts";

export const STUDY_HELP_EVENT = "hot100:practice:study-help";
export const OPEN_DEMO_EVENT = "hot100:practice:open-demo";
export const coachName: Readonly<Record<Locale, string>> = names;
export const levels = ["L1", "L2", "L3", "L4"] as const;
export type HintLevel = (typeof levels)[number];
export type CoachIntent = "hint" | "debug" | "review" | "acm_io" | "chat";
export type ConsentMode = "proactive_consent" | "on_demand" | "off";
export type Engine = "llm" | "context_coach" | "curriculum" | "upstream";
const reasons = [
  "not_configured",
  "upstream_template",
  "timeout",
  "rate_limited",
  "budget_exhausted",
  "unavailable",
  "invalid_response",
  "network",
  "level_mismatch",
  "locale_mismatch",
  "unsupported_claim",
  "service_auth",
  "invalid_request",
] as const;
export type FallbackReason = (typeof reasons)[number];
export function fallbackReason(value: unknown): FallbackReason | undefined {
  return typeof value === "string" && (reasons as readonly string[]).includes(value) ? (value as FallbackReason) : undefined;
}
export interface ProblemCoachContext {
  topic?: string;
  level?: string;
  lede?: string;
  hints?: { t: string; body: string }[];
  points?: { t: string; body: string }[];
  acm_io?: string;
  acm_example?: string;
}
export interface FailedCaseContext {
  label?: string;
  input?: string;
  expected?: string;
  actual?: string;
  error?: string;
}
export interface TraceFact {
  step: number;
  line: number;
  event: "line" | "return" | "exception";
  changes: [string, string][];
}
export interface RunEvidence {
  run_id: string;
  revision: string;
  scope: RunScope;
  verdict: "passed" | "failed" | "incomplete" | "unchecked" | "cancelled";
  passed: number;
  total: number;
  case_id?: string;
  trace?: TraceFact[];
  truncated?: boolean;
}
export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}
export interface CoachRequestBody {
  locale?: Locale;
  hint_level?: HintLevel;
  intent?: CoachIntent;
  mode?: PracticeMode;
  practice_mode?: PracticeMode;
  problem_id?: string;
  problem_title?: string;
  language?: string;
  code?: string;
  code_truncated?: boolean;
  error_output?: string;
  question?: string;
  history?: ChatTurn[];
  problem_context?: ProblemCoachContext;
  failed_case?: FailedCaseContext;
  run?: RunEvidence;
}
export interface CoachReference {
  label: string;
  path: string;
}
export interface CoachOutput {
  model_remaining?: number;
  references?: CoachReference[];
  memory_used?: boolean;
  hint_level: HintLevel;
  source: string;
  engine: Engine;
  title: string;
  hint: string;
  next_steps: string[];
  quick_replies?: string[];
  available_levels: readonly HintLevel[];
  response_id?: string;
  fallback_reason?: FallbackReason;
  runtime_task_id?: string;
}

export function validLevel(v: unknown): v is HintLevel {
  return typeof v === "string" && (levels as readonly string[]).includes(v);
}
export function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
export function cleanList(v: unknown, length = 180): string[] {
  return Array.isArray(v)
    ? v
        .filter((s): s is string => typeof s === "string" && !!s.trim())
        .slice(0, 3)
        .map((s) => s.trim().slice(0, length))
    : [];
}

// Older upstream deployments use a different persona. Only translate assistant copy, never the user's request.
export function assistantText(text: string, locale: Locale) {
  return text
    .split(/(`[^`]*`)/g)
    .map((piece, i) => (i % 2 ? piece : piece.replace(/小舞|\bXiao\s?Wu\b/gi, coachName[locale])))
    .join("");
}

export function readReply(raw: unknown, locale: Locale, requested: HintLevel): CoachOutput | null {
  if (!isRecord(raw) || typeof raw.hint !== "string" || !raw.hint.trim() || raw.hint.length > 5000) return null;
  if (raw.hint_level !== undefined && raw.hint_level !== requested) return null;
  const source = typeof raw.source === "string" && raw.source ? raw.source.slice(0, 80) : "upstream";
  const engine =
    raw.engine === "llm" || raw.engine === "context_coach" || raw.engine === "curriculum" ? raw.engine : "upstream";
  const text = (s: string) => assistantText(s, locale);
  return {
    source,
    engine,
    memory_used: raw.memory_used === true,
    ...(typeof raw.model_remaining === "number" && Number.isSafeInteger(raw.model_remaining)
      && raw.model_remaining >= 0 && raw.model_remaining <= 20
      ? { model_remaining: raw.model_remaining } : {}),
    references:
      requested !== "L1" && Array.isArray(raw.references)
        ? raw.references
            .slice(0, 2)
            .flatMap((r) =>
              isRecord(r) &&
              typeof r.label === "string" &&
              typeof r.path === "string" &&
              /^\/(?:en\/)?learn\/[a-z0-9-]+\/$/.test(r.path) &&
              r.path.startsWith("/en/") === (locale === "en")
                ? [{ label: r.label.slice(0, 100), path: r.path }]
                : [],
            )
        : [],
    hint_level: requested,
    available_levels: levels,
    title: text(typeof raw.title === "string" && raw.title.trim() ? raw.title.trim().slice(0, 96) : coachName[locale]),
    hint: text(raw.hint.trim()),
    next_steps: cleanList(raw.next_steps).map(text),
    quick_replies: cleanList(raw.quick_replies, 100).map(text),
    ...(typeof raw.response_id === "string" ? { response_id: raw.response_id.slice(0, 64) } : {}),
    ...(typeof raw.runtime_task_id === "string" ? { runtime_task_id: raw.runtime_task_id } : {}),
    ...(fallbackReason(raw.fallback_reason) ? { fallback_reason: fallbackReason(raw.fallback_reason) } : {}),
  };
}

export function modeOf(req: CoachRequestBody): PracticeMode {
  return (req.practice_mode ?? req.mode) === "acm" ? "acm" : "leetcode";
}

export function scopeLabel(scope: RunScope, locale: Locale) {
  return (
    locale === "en"
      ? { full: "All tests", quick: "Quick tests", custom: "Custom case", sample: "Examples" }
      : { full: "全量测试", quick: "精简测试", custom: "自定义用例", sample: "示例" }
  )[scope];
}

export function fullPass(run?: RunEvidence) {
  return run?.scope === "full" && run.verdict === "passed" && run.total > 0 && run.passed === run.total;
}

export function resolveIntent(req: CoachRequestBody): CoachIntent {
  const q = req.question?.trim() || "";
  if (req.intent && req.intent !== "chat") return req.intent;
  if (
    /\b(?:acm|stdin|stdout)\b|标准输入|标准输出|standard (?:input|output)/i.test(q) ||
    (modeOf(req) === "acm" && /输入|输出|格式|读入|打印|\b(?:input|output|print|format)\b/i.test(q))
  )
    return "acm_io";
  if (/(?:复杂度|可读性|时间开销|空间开销|complexity|readability|code review)/i.test(q)) return "review";
  if (req.failed_case || /错因|报错|调试|不对|失败|\b(?:bug|error|wrong|fail(?:ed|ure)?|debug)\b/i.test(q)) return "debug";
  if (/不剧透|别说.*(?:方法|答案)|不要说出|给.*(?:方向|突破口)|no spoilers?|just a hint|nudge/i.test(q)) return "hint";
  return q ? "chat" : "hint";
}

// Keep assistant-generated claims consistent with the actual result. This catches explicit
// overclaims only. It is not a semantic grader or a replacement for the judge.
export function replyIssue(answer: CoachOutput, req: CoachRequestBody): FallbackReason | undefined {
  if (answer.engine === "context_coach" || answer.engine === "curriculum") return;
  const copy = [answer.title, answer.hint, ...answer.next_steps, ...(answer.quick_replies ?? [])].join(" ");
  // Ignore quoted code and literal input values when checking the assistant's response language.
  const prose = copy.replace(/\x60[^\x60]*\x60/g, "").replace(/"[^"]*"/g, "");
  const han = prose.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
  const words = prose.match(/[A-Za-z]{2,}/g)?.length ?? 0;
  if ((req.locale === "en" && han >= 4 && han > words) || (req.locale === "zh" && han === 0 && words >= 8))
    return "locale_mismatch";
  if (
    !fullPass(req.run) &&
    /(?:已全部通过|已经全部通过|全量测试已通过|通过了所有用例|所有用例均已通过|all (?:the )?(?:tests|cases) (?:have )?passed|passed all (?:the )?(?:tests|cases))/i.test(
      copy,
    )
  )
    return "unsupported_claim";
  if (
    answer.hint_level === "L1" &&
    /\x60\x60\x60|dp\s*\[[^\]]+\][^。\n]{0,16}=|广度优先搜索|深度优先搜索|\b(?:BFS|DFS)\b/i.test(copy)
  )
    return "level_mismatch";
  return undefined;
}

// Only forward the requested level of curriculum material. The workbench filters dialogue by run and level.
export function contextForLevel(ctx: ProblemCoachContext, level: HintLevel, intent: CoachIntent): ProblemCoachContext {
  const io = intent === "acm_io" || intent === "debug" ? { acm_io: ctx.acm_io, acm_example: ctx.acm_example } : {};
  if (level === "L1") return { level: ctx.level, ...io };
  if (level === "L2") return { level: ctx.level, topic: ctx.topic, hints: ctx.hints?.slice(0, 1), ...io };
  if (level === "L3") return { level: ctx.level, topic: ctx.topic, hints: ctx.hints?.slice(0, 3), ...io };
  return { ...ctx, hints: ctx.hints?.slice(0, 3), points: ctx.points?.slice(0, 4) };
}

"use client";

import { Button, Spinner } from "@heroui/react";
import clsx from "clsx";
import Link from "next/link";
import { Fragment, useEffect, useRef, useState } from "react";
import { BuddyAvatar } from "@/components/buddy-avatar";
import {
  analyzeCompanionHistory,
  attemptsToSubmissions,
  hintLevels,
  type CompanionConsentMode,
  type HistoryAnalyzeResponse,
} from "@/lib/companion";
import { coachName, fullPass, levels, scopeLabel, type Engine, type FallbackReason } from "@/lib/coach/contract";
import { dueDrills } from "@/lib/coach/practice-memory";
import { localePath, useLocale } from "@/lib/i18n";
import type { PracticeMode } from "@/lib/practice/types";
import type { Attempt } from "@/lib/types";
import { AccountReview } from "./account-review";
import type { CoachAction, CoachController } from "./use-coach";

function RichInline({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((tok, i) => {
        if (tok.startsWith("`") && tok.endsWith("`") && tok.length > 2)
          return (
            <code key={i} className="rounded bg-foreground/[0.07] px-1 font-mono text-[0.95em]">
              {tok.slice(1, -1)}
            </code>
          );
        if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) return <strong key={i}>{tok.slice(2, -2)}</strong>;
        return <Fragment key={i}>{tok}</Fragment>;
      })}
    </>
  );
}

export function CompanionPromptBanner({ coach }: { coach: CoachController }) {
  const en = coach.locale === "en";
  return (
    <div className="practice-notice flex-wrap" data-testid="practice-companion-prompt" role="status">
      <BuddyAvatar mood="curious" size={18} />
      <span className="min-w-28 flex-1 text-xs">
        {en ? "Want a first hint? Your code stays here." : "要一条方向提示吗？这一步不用发送代码。"}
      </span>
      <Button
        className="practice-tb-btn"
        size="sm"
        variant="secondary"
        isDisabled={coach.busy}
        onPress={() => void coach.ask({ intent: "hint", level: "L1" })}
      >
        {en ? "Show hint" : "看提示"}
      </Button>
      <Button className="practice-tb-btn" size="sm" variant="ghost" onPress={coach.dismiss}>
        {en ? "Keep trying" : "我再想想"}
      </Button>
    </div>
  );
}

const engines: Record<Engine, [string, string]> = {
  llm: ["模型分析", "Model"],
  context_coach: ["规则诊断", "Rule-based"],
  curriculum: ["题库提示", "Hint library"],
  upstream: ["伴学服务", "Coach service"],
};
const reasons: Record<FallbackReason, [string, string]> = {
  not_configured: ["本次使用题库和规则，未调用模型", "Using the lesson library and rules. No model call."],
  budget_exhausted: ["本轮模型额度已用完，已转为规则诊断", "Model allowance used up. Using rule-based guidance."],
  upstream_template: ["上游只返回了通用提示", "Service returned a generic hint"],
  timeout: ["模型响应超时", "Model timed out"],
  rate_limited: ["模型繁忙", "Rate limited"],
  network: ["连接中断", "Connection interrupted"],
  invalid_response: ["回复格式异常", "Invalid response"],
  invalid_request: ["请核对提问内容", "Check the submitted details"],
  service_auth: ["暂时无法连接伴学服务", "Coach connection unavailable"],
  level_mismatch: ["回复与档位不符", "Level mismatch"],
  locale_mismatch: ["模型回复语言不符", "Model replied in a different language"],
  unsupported_claim: ["模型结论与判题记录不符", "Model claim did not match this run"],
  unavailable: ["模型暂不可用", "Model unavailable"],
};
const quickClass =
  "rounded-lg border border-separator bg-surface px-2.5 py-1.5 text-start text-xs leading-4 transition-colors hover:border-accent hover:text-accent focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50";
const minorClass =
  "rounded-md px-1.5 py-1 text-xs font-medium text-accent hover:bg-accent/10 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50";

function ReviewSettings({ coach, problemId }: { coach: CoachController; problemId: number }) {
  const { locale, memory } = coach,
    en = locale === "en";
  const due = memory ? dueDrills(memory, problemId) : [];
  const recent = memory?.drills.find((d) => d.id === problemId);
  return (
    <div
      className="flex flex-col gap-2 rounded-lg bg-surface-secondary p-3 text-xs leading-5"
      data-testid="coach-review-settings"
    >
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={!!memory} disabled={!coach.memoryReady} onChange={coach.toggleMemory} />
        <span className="font-medium">{en ? "Remember reviews on this browser" : "在此浏览器记住复练进度"}</span>
      </label>
      <p className="text-muted">
        {en
          ? "Stores problem numbers, dates, error categories and counts. Turning it off clears them."
          : "只保存题号、日期、错误类别与次数。关闭后清除本机记录。"}
      </p>
      {coach.storageError && <p role="alert">{en ? "Browser storage is unavailable." : "浏览器存储不可用。"}</p>}
      {memory && (
        <>
          <p>
            {en ? "Asked" : "提问"} {memory.stats.asked}　{en ? "Replies" : "回复"} {memory.stats.replied}　
            {en ? "Fixed after help" : "提示后修正"} {memory.stats.verified}
          </p>
          {recent && (
            <p>
              {en ? "This problem" : "本题"} · {en ? "Failed runs" : "失败"} {recent.failures}　
              {en ? "Full passes without recent help" : "近期未求助的全量通过"} {recent.independent}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-1">
            {due.length ? (
              <>
                <span>{en ? "Due for practice" : "到期复练"}</span>
                {due.map((d) => (
                  <Link key={d.id} className={minorClass} href={localePath("/p/" + d.id + "/", locale)}>
                    #{d.id}
                  </Link>
                ))}
              </>
            ) : (
              <span>{en ? "No other problems due today." : "今天没有其他到期题目。"}</span>
            )}
            <button className={minorClass + " ms-auto"} type="button" onClick={coach.clearMemory}>
              {en ? "Clear records" : "清空记录"}
            </button>
          </div>
        </>
      )}
      {coach.accountKey && <AccountReview key={coach.accountKey} mode={coach.consent} />}
    </div>
  );
}

export function PracticeCompanionPanel({
  coach,
  mode,
  problemId,
  onRerun,
  onReplay,
  onLoadCase,
  onTraceStep,
  onDemo,
  cloud,
  canRun,
}: {
  coach: CoachController;
  mode: PracticeMode;
  problemId: number;
  cloud: boolean;
  canRun: boolean;
  onRerun?: () => void;
  onReplay?: () => void;
  onLoadCase?: () => void;
  onTraceStep?: (index: number) => void;
  onDemo?: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [settings, setSettings] = useState(false);
  const [slow, setSlow] = useState(false);
  const feed = useRef<HTMLDivElement>(null);
  const { locale, level, messages, busy, current, error } = coach;
  const en = locale === "en",
    name = coachName[locale],
    slot = en ? 1 : 0;
  const last = messages.at(-1);
  const run = current.run;
  const next = levels[levels.indexOf(level) + 1];
  const hasFailure = !!current.failed_case;
  const ask = (action: CoachAction) => void coach.ask(action);
  useEffect(() => {
    if (!busy) {
      setSlow(false);
      return;
    }
    const t = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(t);
  }, [busy]);
  useEffect(() => {
    const el = feed.current;
    if (!el) return;
    const target = !busy && !error ? Array.from(el.querySelectorAll('[data-testid="coach-assistant"]')).at(-1) : null;
    if (target) el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top;
    else el.scrollTop = busy || error ? el.scrollHeight : 0;
  }, [last?.id, busy, error, settings]);
  const submit = () => {
    const q = draft.trim();
    if (!q || busy) return;
    setDraft("");
    ask({ intent: "chat", question: q });
  };
  const start: CoachAction = {
    intent: "hint",
    level: "L1",
    label: en ? "Give me a starting point" : "给我一个不剧透的突破口",
  };
  const debug: CoachAction = { intent: "debug", level: "L2", label: en ? "Explain this failure" : "分析当前失败用例的错因" };
  const review: CoachAction = {
    intent: "review",
    level: "L4",
    label: en ? "Review complexity and readability" : "点评我的代码复杂度和可读性",
  };
  const io: CoachAction = { intent: "acm_io", level: "L2", label: en ? "Check the ACM format" : "检查 ACM 读写格式" };
  const quick: CoachAction[] = [
    hasFailure ? debug : run?.verdict === "passed" ? review : start,
    ...(mode === "acm" ? [io] : []),
    { intent: "hint", level: "L2", label: en ? "Which boundary matters?" : "有哪些边界要留意？" },
  ];

  if (settings)
    return (
      <div className="step-coach flex min-h-0 min-w-0 flex-1 flex-col gap-2" data-testid="practice-companion-panel">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold">
            <BuddyAvatar mood="idle" size={18} />
            {en ? "Review log" : "复练记录"}
          </div>
          <button type="button" className={minorClass} data-testid="coach-back" onClick={() => setSettings(false)}>
            {en ? "Back to chat" : "返回对话"}
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <ReviewSettings coach={coach} problemId={problemId} />
        </div>
      </div>
    );
  return (
    <div className="step-coach flex min-h-0 min-w-0 flex-1 flex-col gap-2" data-testid="practice-companion-panel">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <div
          className="flex items-center gap-0.5 rounded-lg bg-surface-secondary p-0.5"
          role="group"
          aria-label={en ? "Hint level" : "渐进提示层级"}
        >
          {hintLevels(en).map((h) => (
            <button
              type="button"
              key={h.id}
              disabled={busy}
              aria-pressed={level === h.id}
              title={h.desc}
              data-testid={"coach-level-" + h.id}
              onClick={() => ask({ level: h.id, intent: "hint" })}
              className={clsx(
                "rounded-md px-2 py-1 text-[11px] font-medium focus-visible:outline-2 focus-visible:outline-accent",
                level === h.id ? "bg-surface text-accent shadow-sm" : "text-muted hover:text-foreground",
              )}
            >
              {h.short}
            </button>
          ))}
        </div>
        <button type="button" className={minorClass} disabled={busy} onClick={() => setSettings(true)}>
          {en ? "Review log" : "复练记录"}
        </button>
      </div>
      <div
        ref={feed}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain pe-1 text-xs leading-5 [overflow-wrap:anywhere]"
      >
        {messages.length === 0 && !busy && (
          <div className="flex items-start gap-2">
            <BuddyAvatar size={24} mood={hasFailure ? "curious" : "idle"} />
            <div className="min-w-0 flex-1">
              <div className="font-semibold">{en ? "Hi, I’m " + name + "!" : "你好，我是" + name}</div>
              <p className="mt-0.5 text-muted">
                {hasFailure
                  ? en
                    ? "Start with the failing case. We can check one step at a time."
                    : "从失败用例开始，一次核对一步。"
                  : fullPass(run)
                    ? en
                      ? "All tests passed. Let’s check what this implementation costs."
                      : "全量测试已通过，来看看这份实现的开销。"
                    : en
                      ? "Start with a question, then ask for a stronger clue when you need it."
                      : "先想一个问题，需要时再多看一层线索。"}
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {quick.map((a) => (
                  <button
                    type="button"
                    key={a.label}
                    className={quickClass}
                    data-testid={"coach-quick-" + a.intent + "-" + a.level}
                    onClick={() => ask(a)}
                  >
                    {a.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
        {messages.map((m) => (
          <div
            key={m.id}
            data-testid={"coach-" + m.role}
            className={
              m.role === "user" ? "ms-8 self-end rounded-xl bg-accent/10 px-3 py-1.5" : "flex min-w-0 items-start gap-2"
            }
          >
            {m.role === "assistant" && <BuddyAvatar size={21} mood="idle" />}
            <div className="flex min-w-0 flex-col gap-1.5">
              {m.role === "assistant" && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-medium">{m.title}</span>
                  <span className="rounded bg-surface-secondary px-1.5 text-[11px] text-muted" data-testid="coach-source">
                    {engines[m.engine ?? "upstream"][slot]} · {m.hint_level}
                  </span>
                  {m.model_remaining !== undefined && (
                    <span className="text-[11px] text-muted" data-testid="coach-model-balance">
                      {en ? `Preview · ${m.model_remaining} model calls left` : `预览模型剩余 ${m.model_remaining} 次`}
                    </span>
                  )}
                  {m.run && (
                    <span className="font-mono text-[11px] text-muted">
                      {scopeLabel(m.run.scope, locale)} {m.run.passed}/{m.run.total}
                    </span>
                  )}
                </div>
              )}
              <div className="whitespace-pre-wrap text-[13px] leading-5">
                <RichInline text={m.content} />
              </div>
              {m.memory_used && (
                <span className="text-[11px] text-muted">{en ? "Used your account memory" : "已参考账号学习记忆"}</span>
              )}
              {m.references?.length ? (
                <nav
                  className="flex flex-wrap items-center gap-x-3 gap-y-1"
                  aria-label={en ? "Related lessons" : "相关专题"}
                  data-testid="coach-references"
                >
                  <span className="text-[11px] text-muted">{en ? "Related" : "相关专题"}</span>
                  {m.references.map((ref) => (
                    <Link className="text-xs text-accent hover:underline" key={ref.path} href={ref.path}>
                      {ref.label} ↗
                    </Link>
                  ))}
                </nav>
              ) : null}
              {m.fallback_reason && (
                <details className="text-[11px] text-muted" data-testid="coach-fallback">
                  <summary className="cursor-pointer">
                    {reasons[m.fallback_reason]?.[slot] ?? (en ? "Using built-in guidance" : "使用内置提示")}
                  </summary>
                  {m.response_id ? (
                    <span>{en ? "Reply ID " : "回复编号 "}<span className="select-all font-mono">{m.response_id}</span></span>
                  ) : en ? (
                    "Local response"
                  ) : (
                    "本机生成"
                  )}
                </details>
              )}
              {m.next_steps?.map((s, i) => (
                <p className="text-muted" key={i}>
                  <RichInline text={s} />
                </p>
              ))}
              {m === last && !busy && m.quick_replies?.length ? (
                <div className="flex flex-wrap gap-1">
                  {m.quick_replies.map((q, i) => (
                    <button
                      className={quickClass}
                      key={i}
                      type="button"
                      onClick={() => ask({ intent: "chat", question: q })}
                    >
                      {q}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        ))}
        {busy && (
          <div className="flex items-center gap-2 text-muted" role="status">
            <Spinner size="sm" />
            {slow
              ? en
                ? "Still waiting for the model…"
                : "还在等待模型回复…"
              : en
                ? "Checking your question…"
                : "正在核对问题…"}
            <button type="button" className={minorClass} onClick={coach.cancel}>
              {en ? "Stop" : "停止"}
            </button>
          </div>
        )}
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        {current.stale && (
          <p role="status" className="text-warning" data-testid="coach-stale">
            {en ? "Code changed. Previous results won’t be sent." : "代码已修改，本次提问不会带上旧结果。"}
          </p>
        )}
        {run && run.verdict !== "cancelled" && run.verdict !== "unchecked" && (
          <div className="text-muted" data-testid="coach-scope">
            {scopeLabel(run.scope, locale)} · {run.passed}/{run.total}
            {current.failed_case?.label ? " · " + current.failed_case.label : ""}
            {run.scope !== "full" && run.verdict === "passed" && (en ? " · Full suite not verified" : " · 尚未验证全量测试")}
          </div>
        )}
        {coach.verified !== null && (
          <p className="font-medium" role="status" data-testid="coach-verification">
            {coach.verified
              ? en
                ? "The original failing case now passes."
                : "原来失败的用例已经通过。"
              : en
                ? "The same case still fails."
                : "原来的用例仍未通过。"}
          </p>
        )}
        {!busy && (
          <div className="flex flex-wrap items-center gap-1">
            {onRerun && (
              <button type="button" disabled={!canRun} className={quickClass} onClick={onRerun} data-testid="coach-rerun">
                {cloud ? (en ? "Rerun in cloud" : "云端重跑") : en ? "Rerun" : "重跑"}
                {coach.retryCase ? (en ? " this case" : "这一例") : en ? " examples" : "示例"}
              </button>
            )}
            {onLoadCase && (
              <button type="button" className={minorClass} onClick={onLoadCase}>
                {en ? "Load case" : "载入用例"}
              </button>
            )}
            {onReplay && (
              <button type="button" disabled={!canRun} className={minorClass} onClick={onReplay} data-testid="coach-replay">
                {cloud ? (en ? "Debug in cloud" : "云端调试") : en ? "Trace case" : "调试这一例"}
              </button>
            )}
            {onDemo && (
              <button type="button" className={minorClass} onClick={onDemo}>
                {en ? "Reference animation" : "参考动画"}
              </button>
            )}
            {next && last?.role === "assistant" && (
              <button
                type="button"
                className={minorClass + " ms-auto"}
                onClick={() => ask({ intent: hasFailure ? "debug" : "hint", level: next })}
              >
                {en ? "More help" : "再深一层"} · {next}
              </button>
            )}
          </div>
        )}
        {current.trace?.steps.length && onTraceStep ? (
          <div className="rounded-lg border border-separator p-2" data-testid="coach-trace">
            <div className="font-medium">
              {en ? "Recorded execution" : "已录制的执行步骤"}
              {current.trace.truncated ? (en ? " · Partial" : " · 部分记录") : ""}
            </div>
            {current.trace.steps.slice(-4).map((s, i) => {
              const idx = current.trace!.steps.length - Math.min(4, current.trace!.steps.length) + i;
              return (
                <button
                  className="block w-full truncate rounded px-1 text-start font-mono text-[11px] hover:bg-surface-secondary"
                  type="button"
                  key={idx}
                  onClick={() => onTraceStep(idx)}
                >
                  {en ? "Line " : "第 "}
                  {s.line}
                  {en ? "" : " 行"} · {s.event}　
                  {s.vars
                    .slice(-3)
                    .map(([k, v]) => k + "=" + v)
                    .join("  ")}
                </button>
              );
            })}
            <button
              type="button"
              className={minorClass}
              disabled={busy}
              onClick={() => ask({ ...debug, shareTrace: true, label: en ? "Explain the last steps" : "结合末尾步骤解释" })}
            >
              {en ? "Share last 4 steps for analysis" : "发送末尾 4 步的变量变化并分析"}
            </button>
          </div>
        ) : null}
        {!messages.length && (
          <p className="text-[11px] leading-4 text-muted">
            {en
              ? "L1 hints stay in your browser. Other requests share your code and the selected result."
              : "L1 方向提示在本机显示。其他提问会发送当前代码和选中的运行结果。"}
          </p>
        )}
      </div>
      <form
        className="flex shrink-0 items-center gap-1.5 border-t border-separator pt-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          aria-label={en ? "Ask " + name : "向" + name + "提问"}
          disabled={busy}
          maxLength={400}
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="h-8 min-w-0 flex-1 rounded-lg border border-separator bg-surface px-2.5 text-xs focus-visible:outline-2 focus-visible:outline-accent"
          placeholder={en ? "Ask about your code or a failing case…" : "问问" + name + "，这一步为什么出错…"}
        />
        <Button isDisabled={busy || !draft.trim()} type="submit" variant="primary" size="sm">
          {en ? "Send" : "发送"}
        </Button>
      </form>
    </div>
  );
}

export function AttemptsCompanionReview({
  attempts,
  topic,
  consentMode,
  problemId,
}: {
  attempts: Attempt[];
  topic: string;
  consentMode: CompanionConsentMode;
  problemId: number;
}) {
  const locale = useLocale(),
    en = locale === "en";
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<HistoryAnalyzeResponse | null>(null);
  const [fallback, setFallback] = useState(false);
  const ctl = useRef<AbortController | null>(null);
  useEffect(() => {
    setOpen(false);
    setResult(null);
    setLoading(false);
    setFallback(false);
    return () => {
      ctl.current?.abort();
      ctl.current = null;
    };
  }, [problemId, consentMode, locale, attempts]);
  if (consentMode === "off" || !attempts.length) return null;
  const submissions = attemptsToSubmissions(attempts, topic, problemId);
  const accepted = submissions.filter((s) => s.status === "accepted").length;
  const counts = new Map<string, number>();
  for (const s of submissions) if (s.error_type) counts.set(s.error_type, (counts.get(s.error_type) ?? 0) + 1);
  const labels: Record<string, string> = en
    ? { wrong_answer: "Wrong answer", runtime_error: "Runtime error", tle: "Timeout", approach_blocked: "Approach" }
    : { wrong_answer: "答案错误", runtime_error: "运行出错", tle: "超时", approach_blocked: "思路受阻" };
  const request = async () => {
    if (loading) return;
    const controller = new AbortController();
    ctl.current = controller;
    setOpen(true);
    setLoading(true);
    setFallback(false);
    try {
      const res = await analyzeCompanionHistory(
        { consent_mode: consentMode, user_consented: true, locale, submissions },
        controller.signal,
      );
      if (!controller.signal.aborted) setResult(res);
    } catch {
      if (!controller.signal.aborted) {
        setFallback(true);
        setResult(null);
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };
  return (
    <div className="flex flex-col gap-2 text-xs leading-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-muted">
          {en ? "Review this problem by outcome. No code is shared." : "按本题的判题结果复盘，不发送代码。"}
        </span>
        <Button size="sm" variant="secondary" isDisabled={loading} onPress={() => (open ? setOpen(false) : void request())}>
          {loading
            ? en
              ? "Reviewing…"
              : "复盘中…"
            : open
              ? en
                ? "Close review"
                : "收起复盘"
              : en
                ? "Review with " + coachName.en
                : coachName.zh + "复盘"}
        </Button>
      </div>
      {open && (
        <div className="rounded-lg bg-surface-secondary p-3">
          <div>
            {en ? "Passed" : "通过"} {accepted}/{submissions.length} · {topic}
          </div>
          {[...counts.entries()].map(([kind, n]) => (
            <span className="me-3" key={kind}>
              {labels[kind] ?? kind} × {n}
            </span>
          ))}
          {fallback && (
            <p className="text-muted">
              {en ? "Local summary. Online review unavailable." : "暂时无法连接复盘服务，以上为本机统计。"}
            </p>
          )}
          {result?.recommendations.map((r, i) => (
            <p key={i}>{r}</p>
          ))}
          {result?.suggested_drills?.map((d, i) => (
            <p key={i}>
              {d.recommended_level} · {d.goal}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

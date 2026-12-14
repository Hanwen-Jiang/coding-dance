"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { askCoach, useCompanionMode, type CompanionMessage, type CoachPayload } from "@/lib/companion";
import {
  STUDY_HELP_EVENT,
  contextForLevel,
  resolveIntent,
  type CoachIntent,
  type HintLevel,
  type ProblemCoachContext,
} from "@/lib/coach/contract";
import { caseKey, evidenceFor, type RecordedCase, type RunReport } from "@/lib/coach/evidence";
import {
  applyStudyEvent,
  emptyMemory,
  memoryKey,
  readMemory,
  type PracticeMemory,
  type StudyEvent,
} from "@/lib/coach/practice-memory";
import { levelLabel, useLocale } from "@/lib/i18n";
import { starterHash } from "@/lib/practice/format";
import type { PracticeLanguage, PracticeMode, PracticeProblem } from "@/lib/practice/types";
import { useProgress } from "@/lib/progress";
import type { ProblemDetail } from "@/lib/types";

export interface CoachAction {
  intent: CoachIntent;
  level?: HintLevel;
  question?: string;
  caseIndex?: number;
  label?: string;
  shareTrace?: boolean;
}

type Args = {
  problem: PracticeProblem;
  detail: ProblemDetail;
  mode: PracticeMode;
  language: PracticeLanguage;
  code: string;
  report: RunReport | null;
  recording: RecordedCase | null;
  visible: boolean;
  open: () => void;
  close: () => void;
};

export function useCoach({ problem, detail, mode, language, code, report, recording, visible, open, close }: Args) {
  const locale = useLocale(),
    en = locale === "en";
  const [consent, setConsent] = useCompanionMode();
  const [level, setLevel] = useState<HintLevel>("L1");
  const [messages, setMessages] = useState<CompanionMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [prompt, setPrompt] = useState(false);
  const [picked, setPicked] = useState<{ run: string; index: number } | null>(null);
  const [verified, setVerified] = useState<boolean | null>(null);
  const active = useRef<AbortController | null>(null);
  const seq = useRef(0);
  const assisted = useRef(false);
  const streak = useRef(0);
  const lastHelp = useRef<{ key: string; code: string; tries: number } | null>(null);
  const { session, loading } = useProgress();
  const key = memoryKey(session?.user?.login);
  const [memory, setMemory] = useState<PracticeMemory | null>(null);
  const [storageError, setStorageError] = useState(false);
  const previousKey = useRef(key);
  const enabled = consent !== "off";
  useEffect(() => {
    if (!loading) {
      previousKey.current = key;
      setMemory(enabled ? readMemory(key) : null);
    }
    const sync = (event: StorageEvent) => {
      if (!loading && (event.key === key || event.key === null)) setMemory(enabled ? readMemory(key) : null);
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key, loading, enabled]);
  const store = useCallback(
    (next: PracticeMemory | null) => {
      if (loading || previousKey.current !== key) return;
      try {
        if (next) localStorage.setItem(key, JSON.stringify(next));
        else localStorage.removeItem(key);
        setMemory(next);
        setStorageError(false);
      } catch {
        setStorageError(true);
      }
    },
    [key, loading],
  );
  const remember = useCallback(
    (event: StudyEvent) => {
      if (!enabled || loading || previousKey.current !== key) return;
      const prev = readMemory(key);
      if (prev) store(applyStudyEvent(prev, problem.id, event));
    },
    [enabled, loading, key, problem.id, store],
  );
  const cancel = useCallback(() => {
    active.current?.abort();
    active.current = null;
    setBusy(false);
  }, []);
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );
  useEffect(() => {
    if (!visible || !enabled) cancel();
    if (!enabled) {
      setMessages([]);
      setPrompt(false);
      setPicked(null);
      setError(null);
      setLevel("L1");
      lastHelp.current = null;
      streak.current = 0;
      if (visible) close();
    }
    if (consent !== "proactive_consent") setPrompt(false);
  }, [visible, enabled, consent, cancel, close]);
  useEffect(() => {
    if (visible && enabled) remember({ kind: "opened" });
  }, [visible, enabled, remember]);
  useEffect(() => {
    cancel();
    setPrompt(false);
    setError(null);
    setVerified(null);
  }, [code, cancel]);
  useEffect(() => {
    cancel();
    setMessages([]);
    setError(null);
    setLevel("L1");
    setPicked(null);
    setPrompt(false);
    lastHelp.current = null;
    streak.current = 0;
    assisted.current = false;
    setVerified(null);
  }, [key, locale, cancel]);
  useEffect(() => {
    const mark = () => {
      assisted.current = true;
      remember({ kind: "study_help" });
    };
    window.addEventListener(STUDY_HELP_EVENT, mark);
    return () => window.removeEventListener(STUDY_HELP_EVENT, mark);
  }, [remember]);

  const problemContext = useMemo<ProblemCoachContext>(() => {
    const spec = detail.spec;
    return {
      topic: detail.summary.topic,
      level: levelLabel(detail.summary.level, locale),
      lede: spec?.lede,
      hints: spec?.hints.slice(0, 3).map((h) => ({ t: h.t, body: h.body.join(" ") })),
      points: spec?.points.slice(0, 4),
      acm_io: mode === "acm" && !en ? problem.acm.input + "\n" + problem.acm.output : undefined,
      acm_example: mode === "acm" ? problem.acm.examples[0]?.output : undefined,
    };
  }, [detail, locale, en, mode, problem]);
  const selected = report?.runId === picked?.run ? picked?.index : undefined;
  const previousCase = report && selected !== undefined ? report.cases[report.result.results[selected]?.index] : undefined;
  const current = useMemo(
    () => evidenceFor(problem, mode, locale, report, code, selected, recording),
    [problem, mode, locale, report, code, selected, recording],
  );
  const onRun = useCallback(
    (rep: RunReport) => {
      if (!enabled || rep.result.results.some((row) => row.error?.startsWith("运行环境加载超时"))) return;
      const ev = evidenceFor(problem, mode, locale, rep, rep.code);
      const run = ev.run;
      if (!run || run.verdict === "cancelled" || run.verdict === "unchecked" || run.verdict === "incomplete") return;
      const failed = run.verdict === "failed";
      const runtime = rep.result.results.some((r) => !!r.error);
      let fixed = false;
      if (lastHelp.current && rep.code !== lastHelp.current.code) {
        const previous = lastHelp.current;
        const match = rep.result.results.find(
          (row) => rep.cases[row.index] && caseKey(rep.cases[row.index]) === previous.key,
        );
        if (match) {
          fixed = match.passed && !match.error;
          setVerified(fixed);
          if (fixed || ++previous.tries >= 2) lastHelp.current = null;
        }
      }
      const timedOut = rep.result.results.some((r) => /超时|timeout|time limit/i.test(r.error ?? ""));
      remember({
        kind: "run",
        run,
        fixed,
        assisted: assisted.current,
        error: failed ? (timedOut ? "time" : runtime ? "runtime" : "answer") : undefined,
      });
      streak.current = failed ? streak.current + 1 : 0;
      setPrompt(failed && consent === "proactive_consent" && !dismissed && (streak.current >= 2 || runtime));
    },
    [enabled, problem, mode, locale, remember, consent, dismissed],
  );
  const add = useCallback((message: Omit<CompanionMessage, "id">) => {
    const id = String(++seq.current);
    setMessages((prev) => [...prev.slice(-11), { ...message, id }]);
  }, []);
  const ask = useCallback(
    async (action: CoachAction) => {
      if (!enabled || active.current) return;
      const ev = evidenceFor(
        problem,
        mode,
        locale,
        report,
        code,
        action.caseIndex ?? selected,
        recording,
        action.shareTrace,
      );
      open();
      setError(null);
      setPrompt(false);
      if ((action.intent === "debug" || action.intent === "review") && ev.stale) {
        setError(
          en
            ? "Run this version first. Previous results belong to different code."
            : "请先重跑当前代码，上次结果属于修改前的版本。",
        );
        return;
      }
      if (ev.resultIndex !== undefined && report) setPicked({ run: report.runId, index: ev.resultIndex });
      const next = action.level ?? level;
      const revision = starterHash(code);
      const question = action.question?.trim();
      const intent = resolveIntent({ intent: action.intent, question, mode, failed_case: ev.failed_case });
      const context = contextForLevel(problemContext, next, intent);
      const history = messages
        .filter(
          (m) =>
            m.revision === revision &&
            m.run?.run_id === ev.run?.run_id &&
            m.run?.case_id === ev.run?.case_id &&
            (!m.hint_level || m.hint_level <= next),
        )
        .slice(-4)
        .map((m) => ({ role: m.role, content: m.content.slice(0, 600) }));
      const payload: CoachPayload = {
        consent_mode: consent,
        user_consented: true,
        locale,
        mode,
        practice_mode: mode,
        hint_level: next,
        intent,
        problem_id: String(problem.id),
        problem_title: detail.summary.name,
        language,
        code: code.slice(0, 12000),
        code_truncated: code.length > 12000,
        problem_context: context,
        question,
        history,
        failed_case: ev.failed_case,
        error_output: ev.failed_case?.error,
        run: ev.run,
      };
      const controller = new AbortController();
      active.current = controller;
      setLevel(next);
      setBusy(true);
      remember({ kind: "asked" });
      const label = question || action.label;
      const common = { hint_level: next, revision, run: ev.run, intent };
      if (label) add({ role: "user", content: label, ...common });
      try {
        const out = await askCoach(payload, controller.signal);
        if (active.current !== controller || controller.signal.aborted) return;
        add({
          role: "assistant",
          ...common,
          title: out.title,
          content: out.hint,
          engine: out.engine,
          next_steps: out.next_steps,
          quick_replies: out.quick_replies,
          response_id: out.response_id,
          model_remaining: out.model_remaining,
          references: out.references,
          memory_used: out.memory_used,
          fallback_reason: out.fallback_reason,
        });
        assisted.current = true;
        if (ev.run?.case_id && intent === "debug") {
          lastHelp.current = { key: ev.run.case_id, code, tries: 0 };
          setVerified(null);
        }
        remember({ kind: "reply", engine: out.engine });
      } catch (e) {
        if (active.current === controller && !controller.signal.aborted)
          setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (active.current === controller) {
          active.current = null;
          setBusy(false);
        }
      }
    },
    [
      enabled,
      problem,
      mode,
      locale,
      report,
      code,
      selected,
      recording,
      open,
      en,
      level,
      problemContext,
      messages,
      consent,
      detail.summary.name,
      language,
      remember,
      add,
    ],
  );
  return {
    consent,
    setConsent: (next: typeof consent) => {
      setDismissed(false);
      setConsent(next);
    },
    enabled,
    locale,
    level,
    messages,
    busy,
    error,
    prompt: prompt && !dismissed && consent === "proactive_consent" && !current.stale,
    dismiss: () => {
      setDismissed(true);
      setPrompt(false);
    },
    ask,
    cancel,
    onRun,
    current,
    retryCase: current.test ?? (current.stale ? previousCase : undefined),
    verified,
    memory: previousKey.current === key ? memory : null,
    storageError,
    memoryReady: !loading,
    accountKey: !loading && session?.user?.login ? key : null,
    toggleMemory: () => store(memory ? null : emptyMemory()),
    clearMemory: () => store(emptyMemory()),
  };
}
export type CoachController = ReturnType<typeof useCoach>;

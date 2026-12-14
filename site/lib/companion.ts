"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "./api-base.ts";
import {
  replyIssue,
  fallbackReason,
  isRecord,
  readReply,
  validLevel,
  type CoachOutput,
  type CoachReference,
  type CoachRequestBody,
  type ConsentMode,
  type Engine,
  type FallbackReason,
  type HintLevel,
  type RunEvidence,
  type CoachIntent,
  type ChatTurn,
} from "./coach/contract.ts";
import { direction, synthesizeContextCoach, shouldUseDirection } from "./coach/rules.ts";
import { attemptsToSubmissions } from "./coach/practice-memory.ts";
import type { Locale } from "./i18n-shared.ts";
export { attemptsToSubmissions };
export type { ConsentMode as CompanionConsentMode, HintLevel as CompanionHintLevel, CoachIntent as CompanionIntent };

export const COMPANION_MODE_KEY = "hot100:companion:mode";
const MODE_EVENT = "hot100:companion-mode";

export function companionModes(en: boolean): { id: ConsentMode; label: string; desc: string }[] {
  return [
    {
      id: "proactive_consent",
      label: en ? "Ask when stuck" : "主动询问",
      desc: en ? "Offer a hint locally after failed runs" : "在浏览器判断卡点，点选后再提供帮助",
    },
    {
      id: "on_demand",
      label: en ? "Only on request" : "仅按需点击",
      desc: en ? "Only respond when you ask" : "只在你提问时提供帮助",
    },
    {
      id: "off",
      label: en ? "Off" : "静默关闭",
      desc: en ? "Hide the coach and stop companion requests" : "隐藏伴学入口并停止伴学请求",
    },
  ];
}

export function hintLevels(en: boolean): { id: HintLevel; short: string; desc: string }[] {
  return [
    { id: "L1", short: en ? "L1 Start" : "L1 方向", desc: en ? "One guiding question" : "用一个问题引导思考" },
    { id: "L2", short: en ? "L2 Clue" : "L2 边界", desc: en ? "A boundary or invariant" : "寻找边界或不变量" },
    { id: "L3", short: en ? "L3 Plan" : "L3 骨架", desc: en ? "Outline the steps" : "梳理解题步骤" },
    { id: "L4", short: en ? "L4 Review" : "L4 排查", desc: en ? "Review the implementation" : "结合实现和运行结果排查" },
  ];
}

export interface CompanionMessage extends ChatTurn {
  id: string;
  title?: string;
  hint_level?: HintLevel;
  intent?: CoachIntent;
  engine?: Engine;
  next_steps?: string[];
  quick_replies?: string[];
  response_id?: string;
  model_remaining?: number;
  fallback_reason?: FallbackReason;
  run?: RunEvidence;
  revision?: string;
  references?: CoachReference[];
  memory_used?: boolean;
}

export function isCompanionMode(v: unknown): v is ConsentMode {
  return v === "proactive_consent" || v === "on_demand" || v === "off";
}
export function readCompanionMode(): ConsentMode {
  try {
    const v = localStorage.getItem(COMPANION_MODE_KEY);
    if (isCompanionMode(v)) return v;
  } catch {}
  return "proactive_consent";
}
export function writeCompanionMode(next: ConsentMode) {
  try {
    localStorage.setItem(COMPANION_MODE_KEY, next);
  } catch {}
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(MODE_EVENT, { detail: next }));
}
export function useCompanionMode(): [ConsentMode, (next: ConsentMode) => void] {
  const [mode, setMode] = useState<ConsentMode>("proactive_consent");
  useEffect(() => {
    setMode(readCompanionMode());
    const sync = (e: Event) => {
      if (e instanceof StorageEvent && e.key !== null && e.key !== COMPANION_MODE_KEY) return;
      const next = (e as CustomEvent<unknown>).detail;
      setMode(isCompanionMode(next) ? next : readCompanionMode());
    };
    window.addEventListener(MODE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(MODE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return [
    mode,
    useCallback((next: ConsentMode) => {
      setMode(next);
      writeCompanionMode(next);
    }, []),
  ];
}

export interface HistoryAnalyzeResponse {
  summary: { total_submissions: number; accepted: number; pass_rate: number; error_breakdown?: Record<string, number> };
  weak_tags?: { tag: string; failures: number }[];
  recommendations: string[];
  suggested_drills?: { focus_tag: string; goal: string; recommended_level: HintLevel }[];
}

export type CoachPayload = CoachRequestBody & {
  locale: Locale;
  consent_mode: ConsentMode;
  user_consented: true;
  hint_level: HintLevel;
  intent: CoachIntent;
  problem_id: string;
  code: string;
};
class ServiceError extends Error {
  status: number;
  reason?: FallbackReason;
  responseId?: string;
  constructor(status: number, reason: FallbackReason | undefined, locale: Locale, responseId?: string) {
    super(
      locale === "en"
        ? status === 429
          ? "Too many requests. Try again shortly."
          : status === 401
            ? "Sign in to review your attempts."
            : "Coach unavailable. Please try again."
        : status === 429
          ? "提问过于频繁，请稍后重试。"
          : status === 401
            ? "请先登录后再复盘。"
            : "伴学暂时不可用，请稍后再试。",
    );
    this.status = status;
    this.reason = reason;
    this.responseId = responseId;
  }
}

async function post(
  path: string,
  body: { locale: Locale; consent_mode: ConsentMode; user_consented: true },
  signal?: AbortSignal,
) {
  if (body.consent_mode === "off" || body.user_consented !== true) throw new ServiceError(403, undefined, body.locale);
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, 11_000);
  try {
    const res = await apiFetch("/api/companion/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const result: unknown = await res.json().catch(() => null);
    if (!res.ok)
      throw new ServiceError(
        res.status,
        isRecord(result) ? fallbackReason(result.fallback_reason) : undefined,
        body.locale,
        isRecord(result) && typeof result.response_id === "string" ? result.response_id : undefined,
      );
    return result;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

// Capability is learned only from an explicit request. Keep it in memory briefly
// so a route rollback restores the original body without a separate status probe.
let catalogUntil = 0;

export async function askCoach(payload: CoachPayload, signal?: AbortSignal): Promise<CoachOutput> {
  if (payload.consent_mode === "off" || payload.user_consented !== true)
    throw new ServiceError(403, undefined, payload.locale);
  if (shouldUseDirection(payload)) return direction(payload);
  let reason: FallbackReason = "invalid_response";
  let responseId: string | undefined;
  try {
    const compact = Date.now() < catalogUntil;
    const wire = compact
      ? { ...payload, problem_context: undefined, problem_title: undefined, error_output: undefined }
      : payload;
    const raw = await post(payload.intent === "chat" ? "chat" : "hint-reveal", wire, signal);
    catalogUntil = isRecord(raw) && raw.server_catalog === true ? Date.now() + 60_000 : 0;
    if (isRecord(raw) && raw.source === "companion_fast") reason = "upstream_template";
    else {
      const parsed = readReply(raw, payload.locale, payload.hint_level);
      if (parsed) {
        const issue = replyIssue(parsed, payload);
        if (!issue) return parsed;
        reason = issue;
        responseId = parsed.response_id;
      }
    }
  } catch (e) {
    catalogUntil = 0;
    if (signal?.aborted) throw e;
    if (e instanceof ServiceError) {
      if (e.status < 500) throw e;
      reason = e.reason ?? "unavailable";
      responseId = e.responseId;
    } else reason = e instanceof Error && e.name === "AbortError" ? "timeout" : "network";
  }
  return { ...synthesizeContextCoach(payload, reason), response_id: responseId };
}

export async function analyzeCompanionHistory(
  payload: {
    locale: Locale;
    consent_mode: ConsentMode;
    user_consented: true;
    submissions: ReturnType<typeof attemptsToSubmissions>;
  },
  signal?: AbortSignal,
): Promise<HistoryAnalyzeResponse> {
  const raw = await post("history-analyze", payload, signal);
  if (
    !isRecord(raw) ||
    !isRecord(raw.summary) ||
    ![raw.summary.total_submissions, raw.summary.accepted, raw.summary.pass_rate].every(Number.isFinite)
  ) {
    throw new ServiceError(502, "invalid_response", payload.locale);
  }
  const summary = raw.summary;
  return {
    summary: {
      total_submissions: Number(summary.total_submissions),
      accepted: Number(summary.accepted),
      pass_rate: Number(summary.pass_rate),
    },
    recommendations: Array.isArray(raw.recommendations)
      ? raw.recommendations.filter((s): s is string => typeof s === "string").slice(0, 4)
      : [],
    suggested_drills: Array.isArray(raw.suggested_drills)
      ? raw.suggested_drills
          .flatMap((d) =>
            isRecord(d) && typeof d.goal === "string" && typeof d.focus_tag === "string" && validLevel(d.recommended_level)
              ? [{ focus_tag: d.focus_tag, goal: d.goal, recommended_level: d.recommended_level }]
              : [],
          )
          .slice(0, 3)
      : [],
  };
}

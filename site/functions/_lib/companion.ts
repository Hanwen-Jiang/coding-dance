import {
  assistantText,
  replyIssue,
  isRecord,
  levels,
  readReply,
  validLevel,
  type CoachOutput,
  type FallbackReason,
} from "../../lib/coach/contract.ts";
import { direction, shouldUseDirection } from "../../lib/coach/rules.ts";
import {
  type CoachLlmEnv,
  failureForStatus,
  modelQuestion,
  prepareCoach,
  withinBudget,
  callCompanionLlm,
  llmConfigured,
  synthesizeContextCoach,
} from "./companion-coach.ts";
import { type AuthEnv, clean, getSession, privateJson, sameOrigin } from "./session.ts";

export interface CompanionEnv extends AuthEnv, CoachLlmEnv {
  /** coding-agent 服务根地址，如 https://code.cgent.link */
  CODING_AGENT_URL?: string;
  COMPANION_TELEMETRY?: string;
  COMPANION_MODEL_ROUTE?: "gateway_first" | "direct_first";
  /** coding-agent 上配置的 CODING_DANCE_API_TOKEN（只放 Pages 加密环境变量） */
  CODING_DANCE_API_TOKEN?: string;
  /** 可选：练习提交事件推送的 coding_dance Webhook 地址与密钥 */
  CODING_DANCE_WEBHOOK_URL?: string;
  CODING_DANCE_WEBHOOK_SECRET?: string;
}

export type CompanionEndpoint = "hint-check" | "hint-reveal" | "history-analyze" | "chat";

const MAX_BODY = 131_072; // 128 KiB
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT_PER_MIN = 30;
const rateBuckets = new Map<string, number[]>();

export function clearCompanionRateMemory() {
  rateBuckets.clear();
}

export function companionConfigured(env: CompanionEnv): boolean {
  return !!(clean(env.CODING_AGENT_URL) && clean(env.CODING_DANCE_API_TOKEN)) || llmConfigured(env);
}

/** 将 GitHub 用户名规范成 coding-agent 租户/用户 slug（^[a-z0-9][a-z0-9_-]{0,62}$） */
export function sanitizeCompanionUser(login?: string | null): string {
  const raw = (login || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/^-+/, "");
  if (!raw) return "guest";
  return `gh-${raw}`.slice(0, 63);
}

/** 单实例每分钟滑动窗口限流（防止未登录访客刷爆上游伴学接口） */
export function admitCompanionCall(actorKey: string, limitPerMin = RATE_LIMIT_PER_MIN, now = Date.now()): boolean {
  const hits = (rateBuckets.get(actorKey) || []).filter((ts) => now - ts < RATE_WINDOW_MS);
  if (hits.length >= limitPerMin) {
    rateBuckets.set(actorKey, hits);
    return false;
  }
  hits.push(now);
  rateBuckets.set(actorKey, hits);
  if (rateBuckets.size > 4096) {
    for (const [k, list] of rateBuckets) {
      if (!list.some((ts) => now - ts < RATE_WINDOW_MS)) rateBuckets.delete(k);
    }
  }
  return true;
}

/** Edge-side Consent-First proxy + 3-tier AI coach router for /api/companion/*. */
export async function forwardCompanion(
  request: Request,
  env: CompanionEnv,
  endpoint: CompanionEndpoint,
  opts: {
    requireAuth?: boolean;
    fetchImpl?: typeof fetch;
    now?: number;
    timeoutMs?: number;
    record?: (event: Record<string, unknown>) => void;
  } = {},
): Promise<Response> {
  if (!sameOrigin(request, env)) {
    return privateJson({ error: "不接受跨站请求" }, 403);
  }
  if (endpoint === "hint-check" && !companionConfigured(env)) {
    return privateJson({ error: "伴学服务暂未配置" }, 503);
  }

  const { session, cookie } = await getSession(request, env).catch(() => ({ session: null, cookie: null }));
  if ((opts.requireAuth || endpoint === "history-analyze") && !session) {
    return privateJson({ error: "请先用 GitHub 登录后再使用历史复盘" }, 401, [cookie]);
  }

  const rawBody = await request.text();
  if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY) {
    return privateJson({ error: "请求内容过大（上限 128 KB）" }, 413, [cookie]);
  }
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawBody) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return privateJson({ error: "请求体必须是 JSON 对象" }, 400, [cookie]);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return privateJson({ error: "JSON 格式不合法" }, 400, [cookie]);
  }

  const actorKey = session ? `u:${session.l}` : `ip:${request.headers.get("CF-Connecting-IP") || "anon"}`;
  if (!admitCompanionCall(actorKey, RATE_LIMIT_PER_MIN, opts.now ?? Date.now())) {
    return privateJson({ error: "伴学请求过于频繁，请稍后再试" }, 429, [cookie]);
  }

  // Defense-in-depth Consent-First validation
  if (endpoint === "hint-reveal" || endpoint === "history-analyze" || endpoint === "chat") {
    if (body.consent_mode === "off") {
      return privateJson({ error: "当前处于隐私静默模式（off），已阻止生成提示或分析" }, 403, [cookie]);
    }
    if (body.user_consented !== true) {
      return privateJson({ error: "需要明确点击同意后才显示提示或复盘" }, 403, [cookie]);
    }
  }
  if (endpoint === "hint-reveal" && !session && body.mode === "runtime") {
    body.mode = "fast";
  }

  const doFetch = opts.fetchImpl ?? fetch;
  const upstreamEnabled = !!(clean(env.CODING_AGENT_URL) && clean(env.CODING_DANCE_API_TOKEN));
  const slug = sanitizeCompanionUser(session?.l);
  const id = crypto.randomUUID();
  const start = Date.now();
  const en = body.locale === "en";
  const targetURL = clean(env.CODING_AGENT_URL).replace(/\/$/, "") + "/api/integrations/coding-dance/v1/" + endpoint;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: "Bearer " + clean(env.CODING_DANCE_API_TOKEN),
    "User-Agent": "Mozilla/5.0 (compatible; CodingDanceCompanion/1.0)",
    "X-Coding-Dance-User": slug,
    "X-Request-ID": id,
  };
  if (session) headers["X-Coding-Dance-Tenant"] = slug;
  const post = async (payload: unknown, signal: AbortSignal) => {
    const res = await doFetch(targetURL, { method: "POST", headers, body: JSON.stringify(payload), signal });
    return { status: res.status, ok: res.ok, data: (await res.json().catch(() => null)) as unknown };
  };
  const respond = (payload: unknown, status = 200) => privateJson(payload, status, [cookie]);

  if (endpoint === "hint-check" || endpoint === "history-analyze") {
    if (!upstreamEnabled) {
      if (endpoint === "history-analyze")
        return respond({ error: en ? "History review is unavailable." : "历史复盘暂不可用" }, 503);
      const ask = body.consent_mode === "proactive_consent" && Number(body.attempt_count) >= 2;
      return respond({
        consent_mode: body.consent_mode,
        action: ask ? "ask_consent" : "standby",
        should_prompt: ask,
        spoiler_free: true,
        recommended_level: "L1",
        available_levels: levels,
      });
    }
    // The browser can decide whether to ask locally. Legacy clients send only counters upstream.
    const { consent_mode, problem_id, language, attempt_count, stuck_seconds, failed_tests, locale } = body;
    const payload =
      endpoint === "hint-check"
        ? { consent_mode, problem_id, language, attempt_count, stuck_seconds, failed_tests, locale }
        : body;
    try {
      const res = await withinBudget(request.signal, opts.timeoutMs ?? 9000, (signal) => post(payload, signal));
      if (!res.ok || !isRecord(res.data))
        return respond(
          { error: en ? "Companion service unavailable." : "伴学服务暂时不可用" },
          res.status >= 400 && res.status < 500 ? res.status : 502,
        );
      if (typeof res.data.prompt_text === "string")
        res.data.prompt_text = assistantText(res.data.prompt_text, en ? "en" : "zh");
      return respond(res.data);
    } catch {
      return respond({ error: en ? "Companion request timed out." : "伴学请求暂时未完成" }, 502);
    }
  }

  if (body.hint_level !== undefined && !validLevel(body.hint_level))
    return respond({ error: en ? "Choose L1–L4." : "请选择 L1–L4 提示等级" }, 400);
  const req = prepareCoach(body, endpoint);
  const timeout = opts.timeoutMs ?? 9000;
  let route = "curriculum";
  let upstreamStatus: number | undefined;
  let primaryFailure: FallbackReason | undefined;
  function reply(out: CoachOutput) {
    // Only bounded categories and an opaque correlation ID, never prompts, code, user IDs or trace values.
    const metric = {
      event: "companion_reply",
      response_id: id,
      endpoint,
      intent: req.intent,
      locale: req.locale,
      level: req.hint_level,
      route,
      upstream_status: upstreamStatus,
      engine: out.engine,
      reason: out.fallback_reason ?? primaryFailure,
      duration_ms: Date.now() - start,
    };
    if (opts.record) opts.record(metric);
    else if (env.COMPANION_TELEMETRY === "1") console.info(JSON.stringify(metric));
    return respond({ ...out, response_id: id });
  }
  if (shouldUseDirection(req) && body.mode !== "runtime") return reply(direction(req));

  const direct = llmConfigured(env);
  const preferGateway = upstreamEnabled && (!direct || env.COMPANION_MODEL_ROUTE === "gateway_first");
  const fallback = (reason: FallbackReason) => synthesizeContextCoach(req, reason);
  if (!preferGateway && !direct) {
    route = "rules";
    return reply(fallback("not_configured"));
  }
  try {
    const outcome = await withinBudget(request.signal, timeout, async (signal) => {
      if (!preferGateway) {
        route = "direct";
        return callCompanionLlm(env, req, doFetch, signal);
      }
      route = "gateway";
      const { run: _run, ...input } = req;
      const payload = {
        ...input,
        consent_mode: body.consent_mode,
        user_consented: true,
        consent_token: body.consent_token,
        practice_mode: req.mode,
        mode: body.mode === "runtime" || body.mode === "fast" ? body.mode : req.mode,
        project_id: body.project_id,
        question: modelQuestion(req),
      };
      try {
        const res = await withinBudget(signal, direct ? Math.max(1, Math.floor(timeout * 0.6)) : timeout, (s) =>
          post(payload, s),
        );
        upstreamStatus = res.status;
        if (!res.ok) primaryFailure = failureForStatus(res.status);
        else if (isRecord(res.data) && res.data.source === "companion_fast") primaryFailure = "upstream_template";
        else {
          const requested =
            body.hint_level === undefined && isRecord(res.data) && validLevel(res.data.hint_level)
              ? res.data.hint_level
              : req.hint_level!;
          const out = readReply(res.data, req.locale!, requested);
          if (out) {
            primaryFailure = replyIssue(out, req);
            if (!primaryFailure) return out;
          } else {
            primaryFailure =
              isRecord(res.data) && validLevel(res.data.hint_level) && res.data.hint_level !== requested
                ? "level_mismatch"
                : "invalid_response";
          }
        }
      } catch (e) {
        primaryFailure = e instanceof Error && e.name === "AbortError" ? "timeout" : "network";
      }
      if (direct && !signal.aborted) {
        route = "gateway_then_direct";
        return callCompanionLlm(env, req, doFetch, signal);
      }
      return fallback(primaryFailure);
    });
    return reply(outcome);
  } catch (e) {
    return reply(fallback(e instanceof Error && e.name === "AbortError" ? "timeout" : "network"));
  }
}

/** Optional fire-and-forget async webhook delivery to coding-agent coding_dance entry point. */
export async function notifyCompanionWebhook(
  env: CompanionEnv,
  userLogin: string,
  event: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const url = clean(env.CODING_DANCE_WEBHOOK_URL);
  const secret = clean(env.CODING_DANCE_WEBHOOK_SECRET);
  if (!url || !secret) return;
  try {
    await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${secret}`,
        "User-Agent": "Mozilla/5.0 (compatible; CodingDanceWebhook/1.0)",
      },
      body: JSON.stringify({ user_handle: userLogin, ...event }),
    });
  } catch {
    // Non-blocking notification; never fail user progress saves
  }
}

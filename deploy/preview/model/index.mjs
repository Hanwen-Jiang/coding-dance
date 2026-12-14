import { DurableObject } from "cloudflare:workers";

// This authorization has a fixed lifetime cap. Do not derive its identity or
// limit from a caller, process, date rollover, replica count or build version.
const GRANT = "step-owner-preview-20261214-01";
const LIMIT = 20;
const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const DOMAIN = "step-model-preview.codingdance.cn";
const REQUEST = /^[A-Za-z0-9_-]{8,64}$/;
const schema = {
  type: "object",
  properties: {
    title: { type: "string" },
    hint: { type: "string" },
    next_steps: { type: "array", items: { type: "string" } },
    quick_replies: { type: "array", items: { type: "string" } },
  },
  required: ["title", "hint", "next_steps", "quick_replies"],
  additionalProperties: false,
};

export class PreviewGrant extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY, reserved_at INTEGER NOT NULL)");
  }

  snapshot() {
    const used = this.sql.exec("SELECT count(*) AS n FROM attempts").one().n;
    return { limit: LIMIT, used, remaining: Math.max(0, LIMIT - used) };
  }

  reserve(id) {
    if (!REQUEST.test(id)) throw Error("Invalid request identifier");
    const rows = this.sql.exec(
      "INSERT INTO attempts(id,reserved_at) SELECT ?,? WHERE (SELECT count(*) FROM attempts) < ? ON CONFLICT(id) DO NOTHING RETURNING 1 AS ok",
      id, Date.now(), LIMIT,
    ).toArray();
    return { granted: rows.length === 1, ...this.snapshot() };
  }
}

function reply(payload, status = 200, state = null) {
  const headers = { "Cache-Control": "no-store" };
  if (state) {
    headers["X-Step-Remaining"] = String(state.remaining);
    headers["X-Step-Limit"] = String(state.limit);
  }
  return Response.json(payload, { status, headers });
}

async function authorized(request, env) {
  const key = env.STEP_RELAY_KEY;
  if (typeof key !== "string" || key.length < 32) return false;
  const actual = new TextEncoder().encode(request.headers.get("Authorization") || "");
  const expected = new TextEncoder().encode("Bearer " + key);
  return actual.byteLength === expected.byteLength && crypto.subtle.timingSafeEqual(actual, expected);
}

function valid(body) {
  if (body?.model !== MODEL || !Array.isArray(body.messages)) return false;
  const msgs = body.messages;
  if (msgs.length < 2 || msgs.length > 6 || msgs[0]?.role !== "system" || msgs.at(-1)?.role !== "user") return false;
  return msgs.every((msg, i) =>
    (i === 0 || msg?.role === "user" || msg?.role === "assistant") &&
    typeof msg?.content === "string" && msg.content.length <= (i === 0 ? 3500 : i === msgs.length - 1 ? 33000 : 600));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol !== "https:" || url.hostname !== DOMAIN || !(await authorized(request, env)))
      return reply({ error: "Denied" }, 403);
    try {
      const counter = env.BUDGETS.getByName(GRANT);
      if (request.method === "GET" && url.pathname === "/v1/budget") {
        const state = await counter.snapshot();
        return reply(state, 200, state);
      }
      if (request.method !== "POST" || url.pathname !== "/v1/chat/completions")
        return reply({ error: "Route not found" }, 404);
      const id = request.headers.get("X-Request-ID") || "";
      const n = Number(request.headers.get("content-length"));
      if (!REQUEST.test(id) || !Number.isSafeInteger(n) || n < 2 || n > 131072 ||
          !request.headers.get("content-type")?.toLowerCase().startsWith("application/json"))
        return reply({ error: "Invalid request" }, 400);
      const body = await request.json().catch(() => null);
      if (!valid(body)) return reply({ error: "Invalid input" }, 400);
      const state = await counter.reserve(id);
      if (!state.granted)
        return reply({ error: state.remaining === 0 ? "budget_exhausted" : "duplicate" }, state.remaining === 0 ? 429 : 409, state);

      // No auto-retries or refund. Ambiguous upstream failures still count.
      try {
        const result = await env.AI.run(MODEL, {
          messages: body.messages,
          temperature: 0.2,
          max_tokens: 500,
          response_format: { type: "json_schema", json_schema: schema },
        });
        const answer = result?.response;
        if (!answer) return reply({ error: "No structured response" }, 502, state);
        const content = typeof answer === "string" ? answer : JSON.stringify(answer);
        if (content.length > 12000) return reply({ error: "Response too long" }, 502, state);
        const total = result?.usage?.total_tokens;
        return reply({
          choices: [{ message: { role: "assistant", content } }],
          usage: { total_tokens: Number.isSafeInteger(total) && total > 0 ? total : 0 },
        }, 200, state);
      } catch {
        return reply({ error: "Model unavailable" }, 502, state);
      }
    } catch {
      return reply({ error: "Budget unavailable" }, 503);
    }
  },
};

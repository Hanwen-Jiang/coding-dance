import { companionConfigured } from "../../_lib/companion.ts";
import { llmConfigured, type CoachLlmEnv } from "../../_lib/companion-coach.ts";
import { clean, getSession, privateJson, type AuthEnv } from "../../_lib/session.ts";

type Env = AuthEnv & CoachLlmEnv & { CODING_AGENT_URL?: string; CODING_DANCE_API_TOKEN?: string };

// Only the machine capability is shared. Login state and Set-Cookie stay request-scoped.
const capabilities = new WeakMap<Env, { expires: number; enabled: Promise<boolean> }>();
function upstreamLlmEnabled(env: Env): Promise<boolean> {
  const previous = capabilities.get(env);
  if (previous && previous.expires > Date.now()) return previous.enabled;
  const entry = { expires: Date.now() + 30_000, enabled: probe(env) };
  capabilities.set(env, entry);
  void entry.enabled.then(enabled => {
    if (!enabled) entry.expires = Date.now() + 5_000;
  });
  return entry.enabled;
}

async function probe(env: Env): Promise<boolean> {
  const base = clean(env.CODING_AGENT_URL);
  const token = clean(env.CODING_DANCE_API_TOKEN);
  if (!base || !token) return false;
  try {
    const res = await fetch(`${base.replace(/\/$/, "")}/api/integrations/coding-dance/v1/status`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "User-Agent": "Mozilla/5.0 (compatible; CodingDanceCompanion/1.0)",
      },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return false;
    const data = (await res.json().catch(() => null)) as { llm_enabled?: boolean } | null;
    return data?.llm_enabled === true;
  } catch {
    return false;
  }
}

export const onRequestGet = async ({ request, env }: { request: Request; env: Env }) => {
  const { session, cookie } = await getSession(request, env).catch(() => ({ session: null, cookie: null }));
  const llmEnabled = llmConfigured(env) || (await upstreamLlmEnabled(env));
  return privateJson(
    { available: companionConfigured(env), authenticated: !!session, llmEnabled },
    200,
    [cookie],
  );
};

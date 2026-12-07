import { edgeCached } from "../../../_lib/edge-cache.ts";
import type { Env } from "../../../_lib/github.ts";
import { fail, json } from "../../../_lib/github.ts";
import { mergeEnProblem, readEnIndex, readEnProblem, readEnTopicsIndex } from "../../../_lib/i18n.ts";
import { loadProblem } from "../../../_lib/repo.ts";

type Ctx = { request: Request; env: Env; params: { id: string }; waitUntil: (p: Promise<unknown>) => void };

export const onRequestGet = edgeCached(async ({ request, env, params }: Ctx) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return json({ error: "Invalid problem id" }, 400);
  const pad4 = String(id).padStart(4, "0");
  try {
    const [detail, enProb, enIndex, enTopics] = await Promise.all([
      loadProblem(env, id, request.url),
      readEnProblem(env, pad4, request.url),
      readEnIndex(env, request.url),
      readEnTopicsIndex(env, request.url),
    ]);
    return json(mergeEnProblem(detail, enProb, enIndex, enTopics));
  } catch (e) {
    return fail(e);
  }
});

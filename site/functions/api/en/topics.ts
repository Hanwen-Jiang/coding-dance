import { edgeCached } from "../../_lib/edge-cache.ts";
import type { Env } from "../../_lib/github.ts";
import { fail, json } from "../../_lib/github.ts";
import { mergeEnTopics, readEnTopicsIndex } from "../../_lib/i18n.ts";
import { loadTopics } from "../../_lib/repo.ts";

type Ctx = { request: Request; env: Env; waitUntil: (p: Promise<unknown>) => void };

export const onRequestGet = edgeCached(async ({ request, env }: Ctx) => {
  try {
    const [topics, enTopics] = await Promise.all([
      loadTopics(env, request.url),
      readEnTopicsIndex(env, request.url),
    ]);
    return json({ topics: mergeEnTopics(topics, enTopics) });
  } catch (e) {
    return fail(e);
  }
});

import { edgeCached } from "../../../_lib/edge-cache.ts";
import type { Env } from "../../../_lib/github.ts";
import { fail, json } from "../../../_lib/github.ts";
import { mergeEnTopic, readEnIndex, readEnTopic, readEnTopicsIndex } from "../../../_lib/i18n.ts";
import { loadTopic } from "../../../_lib/repo.ts";

type Ctx = { request: Request; env: Env; params: { slug: string }; waitUntil: (p: Promise<unknown>) => void };

export const onRequestGet = edgeCached(async ({ request, env, params }: Ctx) => {
  const slug = String(params.slug);
  if (!/^[a-z0-9-]+$/.test(slug)) return json({ error: "Invalid topic slug" }, 400);
  try {
    const [detail, enTopic, enIndex, enTopics] = await Promise.all([
      loadTopic(env, slug, request.url),
      readEnTopic(env, slug, request.url),
      readEnIndex(env, request.url),
      readEnTopicsIndex(env, request.url),
    ]);
    return json(mergeEnTopic(detail, enTopic, enIndex, enTopics));
  } catch (e) {
    return fail(e);
  }
});

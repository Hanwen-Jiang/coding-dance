import type {
  Demo,
  DemoMethod,
  IndexData,
  ProblemDetail,
  ProblemSummary,
  Spec,
  SpecCode,
  TopicDetail,
  TopicLink,
  TopicSection,
  TopicSummary,
} from "../../lib/types.ts";
import { type Env, readText } from "./github.ts";

export interface EnIndexOverlay {
  topicsMap: Record<string, string>;
  topics: string[];
  problems: Record<string, { name: string; topic: string }>;
}

export interface EnDemoOverlay {
  title: string;
  legend: [string, string][];
  presets: { label: string; note: string }[];
  methods: { t: string; note: string | null }[];
}

export interface EnProblemOverlay {
  id: number;
  name: string;
  topic: string;
  excerpt: string;
  statementHtml: string;
  h1: string;
  lede: string;
  hints: { t: string; body: string[] }[];
  points: { t: string; body: string }[];
  codes: { key?: string; t: string; note: string | null }[];
  demo: EnDemoOverlay | null;
}

export interface EnTopicSectionOverlay {
  key: string;
  t: string;
  body: string[];
  points: { t: string; body: string }[];
  codes: { key?: string; t: string; note: string | null }[];
  demo: EnDemoOverlay | null;
}

export interface EnTopicOverlay {
  slug: string;
  name: string;
  lede: string;
  sections: EnTopicSectionOverlay[];
}

const TTL_MS = 60_000;
const memo = new Map<string, { at: number; value: unknown }>();

export function resetEnI18nCacheForTest(): void {
  memo.clear();
}

function originOf(reqUrl?: string): string {
  if (!reqUrl) return "";
  try {
    return new URL(reqUrl).origin;
  } catch {
    return "";
  }
}

async function loadEnJson<T>(env: Env, relPath: string, reqUrl?: string): Promise<T | null> {
  const clean = relPath.replace(/^\/+/, "");
  const key = `${originOf(reqUrl)}::${clean}`;
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value as T;

  let text: string | null = null;
  const origin = originOf(reqUrl);
  if (env.ASSETS && origin) {
    try {
      const res = await env.ASSETS.fetch(new Request(`${origin}/i18n/en/${clean}`, { method: "GET" }));
      if (res.ok) text = await res.text();
    } catch {
      text = null;
    }
  }
  if (text === null) {
    text = await readText(env, `site/public/i18n/en/${clean}`).catch(() => null);
  }
  if (!text) return null;

  try {
    const parsed = JSON.parse(text) as T;
    memo.set(key, { at: Date.now(), value: parsed });
    return parsed;
  } catch {
    return null;
  }
}

export const readEnIndex = (env: Env, reqUrl?: string) => loadEnJson<EnIndexOverlay>(env, "index.json", reqUrl);
export const readEnProblem = (env: Env, pad4: string, reqUrl?: string) =>
  loadEnJson<EnProblemOverlay>(env, `problems/${pad4}.json`, reqUrl);
export const readEnTopicsIndex = (env: Env, reqUrl?: string) =>
  loadEnJson<TopicSummary[]>(env, "topics/index.json", reqUrl);
export const readEnTopic = (env: Env, slug: string, reqUrl?: string) =>
  loadEnJson<EnTopicOverlay>(env, `topics/${slug}.json`, reqUrl);

function translateSummary(p: ProblemSummary, enIndex: EnIndexOverlay | null): ProblemSummary {
  if (!enIndex) return p;
  const hit = enIndex.problems[String(p.id)];
  return {
    ...p,
    name: hit?.name || p.name,
    topic: hit?.topic || enIndex.topicsMap[p.topic] || p.topic,
  };
}

function mergeCodes(src: SpecCode[], tr: { key?: string; t: string; note: string | null }[] | undefined): SpecCode[] {
  if (!tr?.length) return src;
  return src.map((c, i) => {
    const m = (c.key ? tr.find((x) => x.key === c.key) : undefined) ?? tr[i];
    if (!m) return c;
    return {
      ...c,
      t: m.t || c.t,
      note: m.note !== undefined ? m.note : c.note,
    };
  });
}

function mergeDemo(src: Demo | null, tr: EnDemoOverlay | null | undefined): Demo | null {
  if (!src || !tr) return src;
  const methods: DemoMethod[] | undefined = src.methods?.map((m, i) => {
    const tm = tr.methods?.[i];
    if (!tm) return m;
    return {
      ...m,
      t: tm.t || m.t,
      note: tm.note !== undefined ? tm.note : m.note,
    };
  });
  return {
    ...src,
    title: tr.title || src.title,
    legend: tr.legend?.length === src.legend.length ? tr.legend : src.legend,
    presets: src.presets.map((p, i) => {
      const tp = tr.presets?.[i];
      if (!tp) return p;
      return { ...p, label: tp.label || p.label, note: tp.note || p.note };
    }),
    ...(methods ? { methods } : {}),
  };
}

export function mergeEnIndex(index: IndexData, enIndex: EnIndexOverlay | null): IndexData {
  if (!enIndex) return index;
  return {
    problems: index.problems.map((p) => translateSummary(p, enIndex)),
    topics: enIndex.topics?.length ? enIndex.topics : index.topics.map((t) => enIndex.topicsMap[t] || t),
  };
}

export function mergeEnProblem(
  detail: ProblemDetail,
  enProb: EnProblemOverlay | null,
  enIndex: EnIndexOverlay | null,
  enTopics: TopicSummary[] | null,
): ProblemDetail {
  const summary = translateSummary(detail.summary, enIndex);
  if (enProb) {
    if (enProb.name) summary.name = enProb.name;
    if (enProb.topic) summary.topic = enProb.topic;
  }

  let spec: Spec | null = detail.spec;
  if (spec && enProb) {
    spec = {
      ...spec,
      name: enProb.name || summary.name,
      topic: enProb.topic || summary.topic,
      h1: enProb.h1 || spec.h1,
      lede: enProb.lede || spec.lede,
      hints: enProb.hints?.length ? enProb.hints : spec.hints,
      points: enProb.points?.length ? enProb.points : spec.points,
      codes: mergeCodes(spec.codes, enProb.codes),
      demo: mergeDemo(spec.demo, enProb.demo),
    };
  }

  const translateLink = (link: ProblemDetail["prev"]) => {
    if (!link) return null;
    const hit = enIndex?.problems[String(link.id)];
    return hit?.name ? { ...link, name: hit.name } : link;
  };

  const topicMap = new Map((enTopics ?? []).map((t) => [t.slug, t.name]));
  const learn: TopicLink[] | undefined = detail.learn?.map((t) => ({
    ...t,
    name: topicMap.get(t.slug) || t.name,
  }));

  return {
    ...detail,
    summary,
    statementHtml: enProb?.statementHtml || detail.statementHtml,
    spec,
    prev: translateLink(detail.prev),
    next: translateLink(detail.next),
    ...(learn ? { learn } : {}),
  };
}

export function mergeEnTopics(topics: TopicSummary[], enTopics: TopicSummary[] | null): TopicSummary[] {
  if (!enTopics?.length) return topics;
  const map = new Map(enTopics.map((t) => [t.slug, t]));
  return topics.map((t) => {
    const tr = map.get(t.slug);
    if (!tr) return t;
    const secMap = new Map(tr.sections.map((s) => [s.key, s.t]));
    return {
      ...t,
      name: tr.name || t.name,
      lede: tr.lede || t.lede,
      sections: t.sections.map((s) => ({ ...s, t: secMap.get(s.key) || s.t })),
    };
  });
}

export function mergeEnTopic(
  detail: TopicDetail,
  enTopic: EnTopicOverlay | null,
  enIndex: EnIndexOverlay | null,
  enTopics: TopicSummary[] | null,
): TopicDetail {
  let topic = detail.topic;
  if (enTopic) {
    const secMap = new Map(enTopic.sections.map((s) => [s.key, s]));
    const sections: TopicSection[] = topic.sections.map((s) => {
      const ts = secMap.get(s.key);
      if (!ts) return s;
      return {
        ...s,
        t: ts.t || s.t,
        body: ts.body?.length ? ts.body : s.body,
        points: ts.points?.length ? ts.points : s.points,
        codes: mergeCodes(s.codes, ts.codes),
        demo: mergeDemo(s.demo, ts.demo),
      };
    });
    topic = {
      ...topic,
      name: enTopic.name || topic.name,
      lede: enTopic.lede || topic.lede,
      sections,
    };
  }

  const topicMap = new Map((enTopics ?? []).map((t) => [t.slug, t.name]));
  const translateTopicLink = (l: TopicLink | null) =>
    l ? { ...l, name: topicMap.get(l.slug) || l.name } : null;

  return {
    topic,
    problems: detail.problems.map((p) => translateSummary(p, enIndex)),
    prev: translateTopicLink(detail.prev),
    next: translateTopicLink(detail.next),
  };
}

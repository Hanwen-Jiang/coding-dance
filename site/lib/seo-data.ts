// 构建期静态 SEO 数据加载器（仅在 Server Component / sitemap.ts 等 Node 构建期调用）。
// 与 site/functions/_lib/repo.ts 保持同一套解析规则，读取仓库根目录下的题单、题目文档和专题索引。

import fs from "node:fs";
import path from "node:path";

import {
  OG_IMAGE_EN_URL,
  OG_IMAGE_URL,
  SITE_DEFAULT_TITLE,
  SITE_DESCRIPTION,
  SITE_EN_DESCRIPTION,
  SITE_EN_TITLE,
  SITE_NAME,
  SITE_URL,
  stripHtml,
} from "./seo-meta";
import type { IndexData, Level, ProblemLink, ProblemSummary, Spec, Tier, Topic, TopicLink, TopicSummary } from "./types";
import { byImportance } from "./types";

export {
  OG_IMAGE_EN_URL,
  OG_IMAGE_URL,
  SITE_DEFAULT_TITLE,
  SITE_DESCRIPTION,
  SITE_EN_DESCRIPTION,
  SITE_EN_TITLE,
  SITE_NAME,
  SITE_URL,
};

export function languageAlternates(zhPath: string): Record<string, string> {
  const norm = zhPath.startsWith("/") ? zhPath : `/${zhPath}`;
  const enPath = norm === "/" ? "/en/" : `/en${norm}`;
  return {
    "zh-CN": `${SITE_URL}${norm}`,
    en: `${SITE_URL}${enPath}`,
    "x-default": `${SITE_URL}${enPath}`,
  };
}

export interface SeoProblemInfo extends ProblemSummary {
  slug: string | null;
  excerpt: string;
  enName: string | null;
  h1: string;
  lede: string;
  hints: { t: string; body: string[] }[];
  points: { t: string; body: string }[];
  methods: { t: string; note: string | null }[];
  prev: ProblemLink | null;
  next: ProblemLink | null;
  sameTopicProblems: ProblemLink[];
  relatedTopics: TopicLink[];
}

export interface SeoTopicRichSection {
  key: string;
  t: string;
  body: string[];
  points: { t: string; body: string }[];
  codeTitles: string[];
}

export interface SeoTopicDetailInfo extends TopicSummary {
  richSections: SeoTopicRichSection[];
  relatedProblems: ProblemLink[];
  prev: TopicLink | null;
  next: TopicLink | null;
}

const REPO_ROOT = path.resolve(process.cwd(), "..");
const pad = (n: number) => String(n).padStart(4, "0");
const LINK = String.raw`\[([^\]]+)\]\((?:<[^>]*>|[^)]*)\)`;

let cachedIndex: IndexData | null = null;
let cachedTopics: TopicSummary[] | null = null;
let cachedProblemFiles: Map<number, string> | null = null;
let cachedIllustrationFiles: Set<number> | null = null;
const cachedProblems = new Map<number, SeoProblemInfo | null>();
const cachedTopicDetails = new Map<string, SeoTopicDetailInfo | null>();

function readUtf8(relPath: string): string | null {
  try {
    // Static-export inputs are present at build time. Avoid tracing the entire monorepo per page.
    return fs.readFileSync(path.join(/* turbopackIgnore: true */ REPO_ROOT, relPath), "utf8");
  } catch {
    return null;
  }
}

function parsePlan(md: string): { id: number; name: string; level: Level; topic: string }[] {
  const out: { id: number; name: string; level: Level; topic: string }[] = [];
  const row = new RegExp(String.raw`^\|\s*(\d+)\s*\|\s*${LINK}\s*\|\s*(简单|中等|困难)\s*\|`);
  let topic = "";
  for (const line of md.split(/\r?\n/)) {
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) {
      topic = h[1];
      continue;
    }
    const m = topic ? line.match(row) : null;
    if (m) out.push({ id: +m[1], name: m[2], level: m[3] as Level, topic });
  }
  return out;
}

function parsePriority(md: string): Map<number, { tier: Tier; order: number }> {
  const map = new Map<number, { tier: Tier; order: number }>();
  let tier: Tier | null = null;
  for (const line of md.split(/\r?\n/)) {
    const h = line.match(/^##\s+(Hot 20|P[0-3])\b/);
    if (h) {
      tier = h[1] as Tier;
      continue;
    }
    if (line.startsWith("## ")) tier = null;
    if (!tier || !line.startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((s) => s.trim());
    const order = Number(cells[0]);
    const id = Number(cells[1]);
    if (id && order) map.set(id, { tier, order });
  }
  return map;
}

function scanRepoDirectories() {
  if (cachedProblemFiles && cachedIllustrationFiles) return;
  cachedProblemFiles = new Map();
  cachedIllustrationFiles = new Set();

  const probDir = path.join(REPO_ROOT, "problems");
  if (fs.existsSync(probDir)) {
    for (const f of fs.readdirSync(probDir)) {
      const m = f.match(/^(\d{4})\..+\.md$/);
      if (m) cachedProblemFiles.set(Number(m[1]), path.join("problems", f));
    }
  }

  const illDir = path.join(REPO_ROOT, "illustrations");
  if (fs.existsSync(illDir)) {
    for (const f of fs.readdirSync(illDir)) {
      const m = f.match(/^(\d{4})\..+\.html$/);
      if (m) cachedIllustrationFiles.add(Number(m[1]));
    }
  }
}

export function getSeoIndex(): IndexData {
  if (cachedIndex) return cachedIndex;
  scanRepoDirectories();
  const plan = readUtf8("studyplan/热题100.md") ?? "";
  const prio = readUtf8("studyplan/优先级清单.md") ?? "";
  const tiers = parsePriority(prio);
  const topics: string[] = [];

  const problems: ProblemSummary[] = parsePlan(plan).map((r, i) => {
    if (!topics.includes(r.topic)) topics.push(r.topic);
    const t = tiers.get(r.id);
    const hasSpec = fs.existsSync(path.join(REPO_ROOT, "tools/illustrations/data", `${pad(r.id)}.json`));
    return {
      ...r,
      tier: t?.tier ?? "P3",
      order: t?.order ?? 100 + i,
      planOrder: i + 1,
      hasSpec,
      hasIllustration: cachedIllustrationFiles?.has(r.id) ?? false,
    };
  });

  cachedIndex = { problems, topics };
  return cachedIndex;
}

export function getSeoTopics(): TopicSummary[] {
  if (cachedTopics) return cachedTopics;
  const raw = readUtf8("tools/illustrations/data/topics/index.json");
  if (!raw) {
    cachedTopics = [];
    return cachedTopics;
  }
  try {
    cachedTopics = JSON.parse(raw) as TopicSummary[];
  } catch {
    cachedTopics = [];
  }
  return cachedTopics;
}

function extractExcerpt(md: string): string {
  const head = "## 题目描述";
  const start = md.indexOf(head);
  if (start < 0) return "";
  const rest = md.slice(start + head.length);
  const end = rest.search(/\r?\n## /);
  let raw = (end >= 0 ? rest.slice(0, end) : rest).trim();

  // 去掉「示例 1：」之后的冗长样例块，优先保留纯题面描述
  const exIdx = raw.search(/示例\s*1\s*[：:]/);
  if (exIdx > 20) raw = raw.slice(0, exIdx);

  const plain = stripHtml(raw);
  if (plain.length <= 140) return plain;
  return `${plain.slice(0, 140).trimEnd()}…`;
}

function readProblemSpec(id: number): Spec | null {
  const raw = readUtf8(`tools/illustrations/data/${pad(id)}.json`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Spec;
  } catch {
    return null;
  }
}

export function getSeoProblem(id: number): SeoProblemInfo | null {
  if (cachedProblems.has(id)) return cachedProblems.get(id) ?? null;
  const index = getSeoIndex();
  const summary = index.problems.find((p) => p.id === id);
  if (!summary) {
    cachedProblems.set(id, null);
    return null;
  }

  scanRepoDirectories();
  const relDoc = cachedProblemFiles?.get(id);
  const md = relDoc ? readUtf8(relDoc) : null;
  const slug = md?.match(/leetcode\.cn\/problems\/([\w-]+)/)?.[1] ?? null;
  const excerpt = md ? extractExcerpt(md) : "";
  const spec = readProblemSpec(id);
  const enName = getEnIndexOverlay()?.problems[String(id)]?.name ?? null;

  const ranked = index.problems.slice().sort(byImportance);
  const k = ranked.findIndex((x) => x.id === id);
  const toLink = (x?: ProblemSummary): ProblemLink | null => (x ? { id: x.id, name: x.name } : null);

  const sameTopicProblems: ProblemLink[] = index.problems
    .filter((x) => x.topic === summary.topic && x.id !== id)
    .sort(byImportance)
    .slice(0, 4)
    .map((x) => ({ id: x.id, name: x.name }));

  const relatedTopics = getSeoTopics()
    .filter((t) => t.related.includes(id))
    .map(({ slug: s, name, kind }) => ({ slug: s, name, kind }));

  const info: SeoProblemInfo = {
    ...summary,
    slug,
    excerpt,
    enName,
    h1: spec?.h1 ?? "",
    lede: spec?.lede ?? "",
    hints: spec?.hints ?? [],
    points: spec?.points ?? [],
    methods: (spec?.codes ?? []).map((c) => ({ t: c.t, note: c.note ?? null })),
    prev: toLink(ranked[k - 1]),
    next: toLink(ranked[k + 1]),
    sameTopicProblems,
    relatedTopics,
  };
  cachedProblems.set(id, info);
  return info;
}

export function getSeoTopic(slug: string): TopicSummary | null {
  return getSeoTopics().find((t) => t.slug === slug) ?? null;
}

export function getSeoTopicDetail(slug: string): SeoTopicDetailInfo | null {
  if (cachedTopicDetails.has(slug)) return cachedTopicDetails.get(slug) ?? null;
  const list = getSeoTopics();
  const k = list.findIndex((t) => t.slug === slug);
  if (k < 0) {
    cachedTopicDetails.set(slug, null);
    return null;
  }
  const summary = list[k];
  const raw = readUtf8(`tools/illustrations/data/topics/${slug}.json`);
  let topicData: Topic | null = null;
  if (raw) {
    try {
      topicData = JSON.parse(raw) as Topic;
    } catch {
      topicData = null;
    }
  }
  const index = getSeoIndex();
  const problemMap = new Map(index.problems.map((p) => [p.id, p]));
  const relatedProblems: ProblemLink[] = summary.related
    .map((id) => problemMap.get(id))
    .filter((p): p is ProblemSummary => !!p)
    .map((p) => ({ id: p.id, name: p.name }));

  const toTopicLink = (t?: TopicSummary): TopicLink | null => (t ? { slug: t.slug, name: t.name, kind: t.kind } : null);
  const richSections: SeoTopicRichSection[] = topicData
    ? topicData.sections.map((s) => ({
        key: s.key,
        t: s.t,
        body: s.body ?? [],
        points: s.points ?? [],
        codeTitles: (s.codes ?? []).map((c) => c.t),
      }))
    : summary.sections.map((s) => ({ key: s.key, t: s.t, body: [], points: [], codeTitles: [] }));

  const detail: SeoTopicDetailInfo = {
    ...summary,
    richSections,
    relatedProblems,
    prev: toTopicLink(list[k - 1]),
    next: toTopicLink(list[k + 1]),
  };
  cachedTopicDetails.set(slug, detail);
  return detail;
}

const EN_DIR = path.join(process.cwd(), "public", "i18n", "en");
let cachedEnIndexFile: { topicsMap: Record<string, string>; topics: string[]; problems: Record<string, { name: string; topic: string }> } | null = null;
let cachedEnIndex: IndexData | null = null;
let cachedEnTopics: TopicSummary[] | null = null;
const cachedEnProblems = new Map<number, SeoProblemInfo | null>();
const cachedEnTopicDetails = new Map<string, SeoTopicDetailInfo | null>();

function readEnFile(relPath: string): string | null {
  try {
    return fs.readFileSync(path.join(EN_DIR, relPath), "utf8");
  } catch {
    return null;
  }
}

function getEnIndexOverlay() {
  if (cachedEnIndexFile) return cachedEnIndexFile;
  const raw = readEnFile("index.json");
  if (!raw) return null;
  try {
    cachedEnIndexFile = JSON.parse(raw);
  } catch {
    cachedEnIndexFile = null;
  }
  return cachedEnIndexFile;
}

export function getSeoIndexEn(): IndexData {
  if (cachedEnIndex) return cachedEnIndex;
  const base = getSeoIndex();
  const overlay = getEnIndexOverlay();
  if (!overlay) {
    cachedEnIndex = base;
    return cachedEnIndex;
  }
  cachedEnIndex = {
    problems: base.problems.map((p) => {
      const hit = overlay.problems[String(p.id)];
      return {
        ...p,
        name: hit?.name || p.name,
        topic: hit?.topic || overlay.topicsMap[p.topic] || p.topic,
      };
    }),
    topics: overlay.topics?.length ? overlay.topics : base.topics.map((t) => overlay.topicsMap[t] || t),
  };
  return cachedEnIndex;
}

export function getSeoTopicsEn(): TopicSummary[] {
  if (cachedEnTopics) return cachedEnTopics;
  const raw = readEnFile("topics/index.json");
  if (!raw) {
    cachedEnTopics = getSeoTopics();
    return cachedEnTopics;
  }
  try {
    cachedEnTopics = JSON.parse(raw) as TopicSummary[];
  } catch {
    cachedEnTopics = getSeoTopics();
  }
  return cachedEnTopics;
}

interface EnProblemJson {
  name?: string;
  topic?: string;
  excerpt?: string;
  h1?: string;
  lede?: string;
  hints?: { t: string; body: string[] }[];
  points?: { t: string; body: string }[];
  codes?: { key?: string; t: string; note: string | null }[];
}

export function getSeoProblemEn(id: number): SeoProblemInfo | null {
  if (cachedEnProblems.has(id)) return cachedEnProblems.get(id) ?? null;
  const zh = getSeoProblem(id);
  if (!zh) {
    cachedEnProblems.set(id, null);
    return null;
  }
  const enIndex = getSeoIndexEn();
  const enProblemMap = new Map(enIndex.problems.map((p) => [p.id, p]));
  const enSum = enProblemMap.get(id);
  const raw = readEnFile(`problems/${pad(id)}.json`);
  let parsed: EnProblemJson | null = null;
  if (raw) {
    try {
      parsed = JSON.parse(raw) as EnProblemJson;
    } catch {
      parsed = null;
    }
  }

  const enTopics = getSeoTopicsEn();
  const enTopicMap = new Map(enTopics.map((t) => [t.slug, t.name]));
  const translateProbLink = (l: ProblemLink | null): ProblemLink | null =>
    l ? { id: l.id, name: enProblemMap.get(l.id)?.name || l.name } : null;

  const info: SeoProblemInfo = {
    ...zh,
    name: parsed?.name || enSum?.name || zh.name,
    topic: parsed?.topic || enSum?.topic || zh.topic,
    excerpt: parsed?.excerpt || zh.excerpt,
    enName: parsed?.name || enSum?.name || zh.enName,
    h1: parsed?.h1 || zh.h1,
    lede: parsed?.lede || zh.lede,
    hints: parsed?.hints?.length ? parsed.hints : zh.hints,
    points: parsed?.points?.length ? parsed.points : zh.points,
    methods: parsed?.codes?.length ? parsed.codes.map((c) => ({ t: c.t, note: c.note ?? null })) : zh.methods,
    prev: translateProbLink(zh.prev),
    next: translateProbLink(zh.next),
    sameTopicProblems: zh.sameTopicProblems.map((p) => ({ id: p.id, name: enProblemMap.get(p.id)?.name || p.name })),
    relatedTopics: zh.relatedTopics.map((t) => ({ ...t, name: enTopicMap.get(t.slug) || t.name })),
  };
  cachedEnProblems.set(id, info);
  return info;
}

export function getSeoTopicEn(slug: string): TopicSummary | null {
  return getSeoTopicsEn().find((t) => t.slug === slug) ?? null;
}

interface EnTopicJson {
  name?: string;
  lede?: string;
  sections?: {
    key: string;
    t: string;
    body?: string[];
    points?: { t: string; body: string }[];
    codes?: { key?: string; t: string; note: string | null }[];
  }[];
}

export function getSeoTopicDetailEn(slug: string): SeoTopicDetailInfo | null {
  if (cachedEnTopicDetails.has(slug)) return cachedEnTopicDetails.get(slug) ?? null;
  const zh = getSeoTopicDetail(slug);
  if (!zh) {
    cachedEnTopicDetails.set(slug, null);
    return null;
  }
  const enTopics = getSeoTopicsEn();
  const enSummary = enTopics.find((t) => t.slug === slug);
  const enTopicMap = new Map(enTopics.map((t) => [t.slug, t.name]));
  const enIndex = getSeoIndexEn();
  const enProbMap = new Map(enIndex.problems.map((p) => [p.id, p.name]));

  const raw = readEnFile(`topics/${slug}.json`);
  let parsed: EnTopicJson | null = null;
  if (raw) {
    try {
      parsed = JSON.parse(raw) as EnTopicJson;
    } catch {
      parsed = null;
    }
  }

  const secMap = new Map((parsed?.sections ?? []).map((s) => [s.key, s]));
  const richSections: SeoTopicRichSection[] = zh.richSections.map((s) => {
    const tr = secMap.get(s.key);
    if (!tr) return s;
    return {
      key: s.key,
      t: tr.t || s.t,
      body: tr.body?.length ? tr.body : s.body,
      points: tr.points?.length ? tr.points : s.points,
      codeTitles: tr.codes?.length ? tr.codes.map((c) => c.t) : s.codeTitles,
    };
  });

  const detail: SeoTopicDetailInfo = {
    ...zh,
    name: parsed?.name || enSummary?.name || zh.name,
    lede: parsed?.lede || enSummary?.lede || zh.lede,
    sections: enSummary?.sections ?? zh.sections,
    richSections,
    relatedProblems: zh.relatedProblems.map((p) => ({ id: p.id, name: enProbMap.get(p.id) || p.name })),
    prev: zh.prev ? { ...zh.prev, name: enTopicMap.get(zh.prev.slug) || zh.prev.name } : null,
    next: zh.next ? { ...zh.next, name: enTopicMap.get(zh.next.slug) || zh.next.name } : null,
  };
  cachedEnTopicDetails.set(slug, detail);
  return detail;
}

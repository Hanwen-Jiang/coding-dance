// 构建期静态 SEO 数据加载器（仅在 Server Component / sitemap.ts 等 Node 构建期调用）。
// 与 site/functions/_lib/repo.ts 保持同一套解析规则，读取仓库根目录下的题单、题目文档和专题索引。

import fs from "node:fs";
import path from "node:path";

import type { IndexData, Level, ProblemSummary, Tier, TopicLink, TopicSummary } from "./types";

export const SITE_URL = "https://codingdance.cn";
export const SITE_NAME = "CodingDance";
export const SITE_DEFAULT_TITLE = "CodingDance · 力扣热题 100 动画图解与在线刷题平台";
export const SITE_DESCRIPTION =
  "CodingDance 力扣热题 100 交互式题解与在线练习：每题配备分层提示、逐步代码高亮动画、Python/Java/C++/Go/JS/TS 六语言题解、15 语言在线运行调试与 GitHub 进度同步。";
export const OG_IMAGE_URL = "/og-cover.png";

export interface SeoProblemInfo extends ProblemSummary {
  slug: string | null;
  excerpt: string;
  relatedTopics: TopicLink[];
}

const REPO_ROOT = path.resolve(process.cwd(), "..");
const pad = (n: number) => String(n).padStart(4, "0");
const LINK = String.raw`\[([^\]]+)\]\((?:<[^>]*>|[^)]*)\)`;

let cachedIndex: IndexData | null = null;
let cachedTopics: TopicSummary[] | null = null;
let cachedProblemFiles: Map<number, string> | null = null;
let cachedIllustrationFiles: Set<number> | null = null;
const cachedProblems = new Map<number, SeoProblemInfo | null>();

function readUtf8(relPath: string): string | null {
  try {
    return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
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

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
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

  const plain = decodeEntities(raw.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();

  if (plain.length <= 140) return plain;
  return `${plain.slice(0, 140).trimEnd()}…`;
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
  const relatedTopics = getSeoTopics()
    .filter((t) => t.related.includes(id))
    .map(({ slug: s, name, kind }) => ({ slug: s, name, kind }));

  const info: SeoProblemInfo = {
    ...summary,
    slug,
    excerpt,
    relatedTopics,
  };
  cachedProblems.set(id, info);
  return info;
}

export function getSeoTopic(slug: string): TopicSummary | null {
  return getSeoTopics().find((t) => t.slug === slug) ?? null;
}

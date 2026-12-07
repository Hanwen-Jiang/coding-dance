import type { Level, Status, Tier, TopicKind } from "@/lib/types";

export type Locale = "zh" | "en";

/** 将站内规范路径（以 / 开头）转成对应语种路径；/sync/ 与 /welcome/ 保持单路径 */
export function localePath(path: string, locale: Locale): string {
  if (locale !== "en") return path;
  if (
    path.startsWith("/sync") ||
    path.startsWith("/welcome") ||
    path.startsWith("/api/") ||
    path === "/en" ||
    path.startsWith("/en/")
  ) {
    return path;
  }
  return path === "/" ? "/en/" : `/en${path.startsWith("/") ? path : `/${path}`}`;
}

/** 在当前页面路径与目标语种路径之间互跳（供顶栏语言切换器使用） */
export function switchLocalePath(pathname: string, target: Locale): string {
  const norm = pathname.endsWith("/") ? pathname : `${pathname}/`;
  if (norm.startsWith("/sync/") || norm.startsWith("/welcome/")) {
    return target === "en" ? "/en/" : "/";
  }
  if (target === "en") {
    if (norm === "/en/" || norm.startsWith("/en/")) return norm;
    return norm === "/" ? "/en/" : `/en${norm}`;
  }
  if (norm === "/en/") return "/";
  return norm.startsWith("/en/") ? norm.slice(3) : norm;
}

/** 将公共只读接口路径切换为对应语种前缀 */
export function apiPath(path: string, locale: Locale): string {
  if (locale !== "en") return path;
  if (path.startsWith("/api/en/")) return path;
  if (path.startsWith("/api/")) return `/api/en/${path.slice(5)}`;
  return path;
}

const LEVEL_MAP: Record<Locale, Record<Level, string>> = {
  zh: { 简单: "简单", 中等: "中等", 困难: "困难" },
  en: { 简单: "Easy", 中等: "Medium", 困难: "Hard" },
};

const STATUS_MAP: Record<Locale, Record<Status, string>> = {
  zh: { 已通过: "已通过", 曾通过: "曾通过", 尝试过: "尝试过", 未开始: "未开始" },
  en: { 已通过: "Solved", 曾通过: "Revisit", 尝试过: "Attempted", 未开始: "Todo" },
};

const TIER_MAP: Record<Locale, Record<Tier, { chip: string; label: string; desc: string }>> = {
  zh: {
    "Hot 20": { chip: "Hot 20", label: "Hot 20 · 重点", desc: "面试最高频，最先做" },
    P0: { chip: "P0", label: "P0 · 必做", desc: "高频原题" },
    P1: { chip: "P1", label: "P1 · 重要", desc: "固定套路" },
    P2: { chip: "P2", label: "P2 · 补全", desc: "中频与变形" },
    P3: { chip: "P3", label: "P3 · 选做", desc: "偏难或少考" },
  },
  en: {
    "Hot 20": { chip: "Hot 20", label: "Hot 20 · Core", desc: "Top interview frequency" },
    P0: { chip: "P0", label: "P0 · Must-Do", desc: "High-frequency classics" },
    P1: { chip: "P1", label: "P1 · Important", desc: "Core patterns" },
    P2: { chip: "P2", label: "P2 · Practice", desc: "Variations & follow-ups" },
    P3: { chip: "P3", label: "P3 · Optional", desc: "Harder or less common" },
  },
};

const TOPIC_KIND_MAP: Record<Locale, Record<TopicKind, { label: string; en: string; desc: string }>> = {
  zh: {
    ds: { label: "数据结构", en: "DATA STRUCTURES", desc: "怎么定义、怎么构造、常用的写法" },
    algo: { label: "算法", en: "ALGORITHMS", desc: "常见算法的模板和它适合的题" },
  },
  en: {
    ds: { label: "Data Structures", en: "DATA STRUCTURES", desc: "Definitions, construction, and common idioms" },
    algo: { label: "Algorithms", en: "ALGORITHMS", desc: "Reusable templates and matching problems" },
  },
};

export const levelLabel = (l: Level, locale: Locale) => LEVEL_MAP[locale][l] ?? l;
export const statusLabel = (s: Status, locale: Locale) => STATUS_MAP[locale][s] ?? s;
export const tierInfo = (t: Tier, locale: Locale) => TIER_MAP[locale][t];
export const topicKindInfo = (k: TopicKind, locale: Locale) => TOPIC_KIND_MAP[locale][k];

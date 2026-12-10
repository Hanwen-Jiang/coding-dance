// Pure isomorphic SEO metadata & copy helpers (no node:* imports, safe for both Server & Client Components).

export const SITE_URL = "https://codingdance.cn";
export const SITE_NAME = "CodingDance";
export const OG_IMAGE_URL = "/og-cover.png";
export const OG_IMAGE_EN_URL = "/og-cover-en.png";
export const SOLUTION_LANGUAGES = ["Python", "Java", "C++", "Go", "JavaScript", "TypeScript"];

export const SITE_DEFAULT_TITLE = "CodingDance · 交互式算法动画与多语言在线刷题平台";
export const SITE_DESCRIPTION =
  "CodingDance 交互式算法可视化与在线刷题平台，覆盖数据结构与算法基础及热题 100，提供代码逐行高亮动画、分层思路提示、6 语言题解与 15 语言在线调试。";
export const SITE_KEYWORDS_ZH = [
  "CodingDance",
  "算法可视化",
  "算法动画演示",
  "数据结构与算法",
  "交互式刷题平台",
  "力扣热题100",
  "代码逐行高亮",
  "多语言算法题解",
  "在线代码调试",
  "算法面试",
];

export const SITE_EN_TITLE = "CodingDance · Interactive Algorithm Visualizer & Practice";
export const SITE_EN_DESCRIPTION =
  "Interactive algorithm visualizations and coding interview practice with step-by-step code-synced animations, progressive hints, and 15-language debugging.";
export const SITE_KEYWORDS_EN = [
  "CodingDance",
  "algorithm visualization",
  "interactive algorithm visualizer",
  "data structures and algorithms",
  "coding interview prep",
  "LeetCode Hot 100",
  "step-by-step code animation",
  "multi-language solutions",
  "online code debugger",
  "Python Java C++ Go",
];

export const LEARN_TITLE_ZH = "数据结构与算法基础（22 大可视化专题）";
export const LEARN_DESC_ZH =
  "系统掌握 9 大数据结构与 13 类核心算法模板：覆盖前缀和、链表、二叉树、图论、回溯、滑动窗口与动态规划，配代码同步动画、6 语言模板与关联经典题。";
export const LEARN_KEYWORDS_ZH = [
  "数据结构与算法",
  "算法模板",
  "数据结构可视化",
  "算法动画教程",
  "二叉树遍历",
  "动态规划入门",
  "回溯算法",
  "滑动窗口",
  "CodingDance",
];

export const LEARN_TITLE_EN = "Data Structures & Algorithms Visual Guides";
export const LEARN_DESC_EN =
  "Master 22 core data structures and algorithm templates—trees, graphs, DP, sliding window, backtracking—with code-synced animations and 6-language code.";
export const LEARN_KEYWORDS_EN = [
  "data structures and algorithms",
  "DSA visualizer",
  "algorithm templates",
  "interactive DSA tutorial",
  "dynamic programming",
  "binary tree traversal",
  "backtracking",
  "sliding window",
  "CodingDance",
];

export function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\s+/g, " ")
    .trim();
}

export function trimZh(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const minBound = Math.floor(maxLen * 0.65);
  let cut = -1;
  for (const sep of ["。", "！", "？", "；", "，"]) {
    const idx = clean.lastIndexOf(sep, maxLen);
    if (idx >= minBound) {
      cut = Math.max(cut, idx);
    }
  }
  if (cut >= minBound) {
    const seg = clean.slice(0, cut + 1).trim();
    if (seg.endsWith("，") || seg.endsWith("；")) {
      return `${seg.slice(0, -1).trimEnd()}…`;
    }
    return seg;
  }
  let raw = clean.slice(0, maxLen - 1).trimEnd();
  raw = raw.replace(/[，、：；,;:\-–—（(]+$/u, "").trimEnd();
  return `${raw}…`;
}

export function trimEn(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const slice = clean.slice(0, maxLen - 1);
  const lastSpace = slice.lastIndexOf(" ");
  let cut = (lastSpace > Math.floor(maxLen * 0.45) ? slice.slice(0, lastSpace) : slice).trimEnd();
  cut = cut.replace(/[,;:\-–—(]+$/, "").trimEnd();
  if (/[.!?]$/.test(cut)) return cut;
  return `${cut}…`;
}

export function firstSentenceZh(text: string): string {
  const plain = stripHtml(text);
  if (!plain) return "";
  const m = plain.match(/^.+?[。！？]/);
  return m ? m[0].trim() : plain;
}

export function firstSentenceEn(text: string): string {
  const plain = stripHtml(text);
  if (!plain) return "";
  const m = plain.match(/^.+?[.!?](?=\s|$)/);
  return m ? m[0].trim() : plain;
}

export function dedupeKeywords(items: (string | null | undefined)[], max = 10): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const item = raw?.replace(/\s+/g, " ").trim();
    if (!item) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

export function problemTitleZh(id: number, name: string, level: string): string {
  return `${id}. ${name}（${level}）- 动画图解与多语言题解`;
}

export function problemFullTitleZh(id: number, name: string, level: string): string {
  return `${problemTitleZh(id, name, level)} · ${SITE_NAME}`;
}

export function problemTitleEn(id: number, name: string, levelEn: string): string {
  const full = `${id}. ${name} (${levelEn}) – Visualizer & Solutions`;
  if (`${full} · ${SITE_NAME}`.length <= 68) return full;
  const medium = `${id}. ${name} – Visualizer & Solutions`;
  if (`${medium} · ${SITE_NAME}`.length <= 68) return medium;
  return `${id}. ${name} – Solutions`;
}

export function problemFullTitleEn(id: number, name: string, levelEn: string): string {
  return `${problemTitleEn(id, name, levelEn)} · ${SITE_NAME}`;
}

export function topicTitleZh(name: string): string {
  return `${name} - 交互式动画与六语言模板`;
}

export function topicFullTitleZh(name: string): string {
  return `${topicTitleZh(name)} · ${SITE_NAME}`;
}

export function topicTitleEn(name: string): string {
  const full = `${name} – Visual Guide & Templates`;
  if (`${full} · ${SITE_NAME}`.length <= 64) return full;
  return `${name} – Visual Guide`;
}

export function topicFullTitleEn(name: string): string {
  return `${topicTitleEn(name)} · ${SITE_NAME}`;
}

export function buildProblemDescZh(
  id: number,
  name: string,
  level: string,
  topic: string,
  excerpt: string,
  lede: string,
): string {
  const prefix = `「${id}. ${name}」（${level}·${topic}）交互式动画图解与 6 语言题解，支持 15 语言在线调试。`;
  const extra = firstSentenceZh(lede || excerpt);
  if (extra && prefix.length + 14 <= 88) {
    return trimZh(`${prefix}${extra}`, 88);
  }
  return trimZh(prefix, 88);
}

export function buildProblemDescEn(
  id: number,
  name: string,
  levelEn: string,
  topic: string,
  excerpt: string,
  lede: string,
): string {
  let prefix = `LeetCode ${id}. ${name} (${levelEn}, ${topic}): step-by-step code animation, hints, 6-lang solutions & 15-lang debugger.`;
  if (prefix.length > 155) {
    prefix = `Visual guide for LeetCode ${id}. ${name} (${topic}): code-synced animation, hints & 6-lang solutions.`;
  }
  const extra = firstSentenceEn(lede || excerpt);
  if (extra && prefix.length <= 115) {
    return trimEn(`${prefix} ${extra}`, 155);
  }
  return trimEn(prefix, 155);
}

export function buildTopicDescZh(
  name: string,
  kindLabel: string,
  lede: string,
  sectionsCount: number,
  relatedCount: number,
): string {
  const prefix = `${name}（${kindLabel}专题）：含 ${sectionsCount} 节代码同步动画、6 语言模板与 ${relatedCount} 道经典题。`;
  const extra = firstSentenceZh(lede);
  if (extra && prefix.length + 14 <= 88) {
    return trimZh(`${prefix}${extra}`, 88);
  }
  return trimZh(prefix, 88);
}

export function buildTopicDescEn(
  name: string,
  kindLabel: string,
  lede: string,
  sectionsCount: number,
  relatedCount: number,
): string {
  const prefix = `Learn ${name} (${kindLabel}) with ${sectionsCount} code-synced animations, 6-language templates & ${relatedCount} practice problems.`;
  const extra = firstSentenceEn(lede);
  if (extra && prefix.length <= 115) {
    return trimEn(`${prefix} ${extra}`, 155);
  }
  return trimEn(prefix, 155);
}

export function buildProblemKeywordsZh(
  id: number,
  name: string,
  enName: string | null | undefined,
  topic: string,
): string[] {
  return dedupeKeywords(
    [
      name,
      `力扣 ${id}`,
      `LeetCode ${id}`,
      enName,
      `${name}题解`,
      `${name}动画演示`,
      topic,
      "Python/Java/C++/Go题解",
      SITE_NAME,
    ],
    9,
  );
}

export function buildProblemKeywordsEn(id: number, name: string, topic: string): string[] {
  return dedupeKeywords(
    [
      `LeetCode ${id}`,
      name,
      `${name} solution`,
      `${name} visualization`,
      topic,
      "algorithm animation",
      "Python Java C++ Go",
      "coding interview",
      SITE_NAME,
    ],
    9,
  );
}

function extractSectionTerm(title: string, isEn: boolean): string {
  const idx = isEn ? title.indexOf(":") : Math.max(title.indexOf("："), title.indexOf(":"));
  const part = idx >= 0 && idx < title.length - 1 ? title.slice(idx + 1).trim() : title.trim();
  return part.replace(/[（(][^）)]*[）)]/g, "").replace(/\s+/g, " ").trim();
}

export function buildTopicKeywordsZh(name: string, kindLabel: string, sectionTitles: string[]): string[] {
  const sectionTerms = sectionTitles.slice(0, 3).map((t) => extractSectionTerm(t, false));
  return dedupeKeywords(
    [name, `${name}动画演示`, `${name}模板`, ...sectionTerms, kindLabel, "数据结构与算法", SITE_NAME],
    9,
  );
}

export function buildTopicKeywordsEn(name: string, kindLabel: string, sectionTitles: string[]): string[] {
  const sectionTerms = sectionTitles.slice(0, 2).map((t) => extractSectionTerm(t, true));
  return dedupeKeywords(
    [name, `${name} visualization`, `${name} template`, ...sectionTerms, kindLabel, "data structures and algorithms", SITE_NAME],
    9,
  );
}

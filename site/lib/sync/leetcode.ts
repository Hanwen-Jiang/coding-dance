// 力扣（中国站 leetcode.cn / 国际站 leetcode.com）的只读查询。transport(query, variables) 负责真正发请求：
// 网站上是让书签在用户已经登录的力扣页面里代发（见 bridge.ts），测试里换成假的。
import type { Detail, LeetCodeSite, Sub } from "./core.ts";

const Q_CN = {
  status: `query { userStatus { isSignedIn username userSlug } }`,
  progress: `query($filters: UserProgressQuestionListInput) { userProgressQuestionList(filters: $filters) {
    totalNum questions { frontendId titleSlug translatedTitle lastSubmittedAt numSubmitted questionStatus } } }`,
  // questionSlug 传空串时，力扣按时间从新到旧列出所有题的提交
  list: `query($offset: Int!, $limit: Int!, $lastKey: String, $questionSlug: String!) {
    submissionList(offset: $offset, limit: $limit, lastKey: $lastKey, questionSlug: $questionSlug) {
      lastKey hasNext submissions { id title status statusDisplay lang langVerboseName runtime memory timestamp isPending } } }`,
  detail: `query($id: ID!) { submissionDetail(submissionId: $id) {
    id code timestamp lang runtime memory passedTestCaseCnt totalTestCaseCnt runtimePercentile memoryPercentile } }`,
};

const Q_COM = {
  status: `query { userStatus { isSignedIn username } }`,
  list: `query($offset: Int!, $limit: Int!, $lastKey: String, $questionSlug: String!) {
    submissionList(offset: $offset, limit: $limit, lastKey: $lastKey, questionSlug: $questionSlug) {
      lastKey hasNext submissions { id title titleSlug status statusDisplay lang langName runtime memory timestamp isPending } } }`,
  detail: `query($id: Int!) { submissionDetails(submissionId: $id) {
    code timestamp statusCode lang { name verboseName } runtimeDisplay memoryDisplay totalCorrect totalTestcases runtimePercentile memoryPercentile } }`,
};

const STATUS_NUM: Record<string, string> = {
  "10": "AC", "11": "WA", "12": "MLE", "13": "OLE", "14": "TLE", "15": "RE", "16": "IE", "20": "CE",
};
const STATUS_DISPLAY: Record<string, string> = {
  accepted: "AC",
  "wrong answer": "WA",
  "time limit exceeded": "TLE",
  "memory limit exceeded": "MLE",
  "output limit exceeded": "OLE",
  "runtime error": "RE",
  "compile error": "CE",
  "internal error": "IE",
};
const CANONICAL_STATUS = new Set(["AC", "WA", "TLE", "MLE", "OLE", "RE", "CE", "IE"]);

/** 把 leetcode.com / leetcode.cn 的判题状态统一成 AC / WA / TLE / MLE / OLE / RE / CE / IE */
export function normalizeStatus(status: unknown, statusDisplay?: unknown): string {
  const raw = status == null ? "" : String(status).trim();
  if (CANONICAL_STATUS.has(raw)) return raw;
  if (STATUS_NUM[raw]) return STATUS_NUM[raw];
  const disp = statusDisplay == null ? "" : String(statusDisplay).trim().toLowerCase();
  if (STATUS_DISPLAY[disp]) return STATUS_DISPLAY[disp];
  return raw || (statusDisplay == null ? "" : String(statusDisplay).trim());
}

export type Transport = (query: string, variables: Record<string, unknown>) => Promise<any>;
export interface ProgressItem { titleSlug: string; translatedTitle?: string; numSubmitted: number; lastSubmittedAt?: string }

export class RateLimited extends Error {}
/** 力扣说请求太频繁了 */
export const isRateLimited = (e: unknown) => e instanceof RateLimited || /超出访问限制|访问太频繁|频繁|HTTP 429|Too Many/i.test(String((e as Error)?.message ?? e));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * gap：两次请求之间至少隔多少毫秒，别给力扣添负担；被限流一次，之后的间隔就翻倍（最多 maxGap）。
 * 被限流时先等一会儿再试，每次等的时间翻倍（默认 15、30、60、120 秒），还不行就抛 RateLimited。
 * onWait(秒数) 用来在界面上提示。
 */
export function createLeetCode(
  transport: Transport,
  { site = "leetcode.cn" as LeetCodeSite, gap = 1200, maxGap = 10000, backoff = 15000, retries = 4, onWait = (_s: number) => {} } = {},
) {
  let last = 0;
  const cache = new Map<string, Promise<any>>();
  const isCom = site === "leetcode.com";
  const Q = isCom ? Q_COM : Q_CN;
  async function q(query: string, variables: Record<string, unknown>, { retries: max = retries } = {}) {
    for (let k = 0; ; k++) {
      const wait = last + gap - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      try {
        return await transport(query, variables);
      } catch (e) {
        if (!isRateLimited(e)) throw e;
        if (max > 0) gap = Math.min(gap * 2, maxGap); // 只试一次的查询（「做过的题」）被拒不影响别的查询的节奏
        if (k >= max) throw new RateLimited("力扣一直提示请求太频繁");
        const ms = backoff * 2 ** k;
        onWait(Math.round(ms / 1000));
        await sleep(ms);
      }
    }
  }
  const memo = <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    if (!cache.has(key)) cache.set(key, fn().catch((e) => { cache.delete(key); throw e; }));
    return cache.get(key)!;
  };
  return {
    site,
    status: async (): Promise<{ isSignedIn: boolean; username: string }> => (await q(Q.status, {})).userStatus,
    /** 做过的所有题（有提交记录的）。leetcode.cn 用来按 slug 兜底改名题；leetcode.com 提交列表自带 titleSlug，无需调用 */
    progress: () => memo("progress", async () => {
      if (isCom) return [] as ProgressItem[];
      const out: ProgressItem[] = [];
      for (let skip = 0; ; skip += 100) {
        const p = (await q(Q_CN.progress, { filters: { skip, limit: 100 } }, { retries: 0 })).userProgressQuestionList;
        if (!p) throw new Error("读不到力扣的做题记录：确认已经登录 leetcode.cn");
        out.push(...p.questions);
        if (!p.questions.length || skip + 100 >= p.totalNum) return out;
      }
    }),
    /**
     * 力扣上的全部提交（所有题），最新的在前，每条带题目名。同步以它为准：仓库里没有的提交都从这里找出来。
     * onPage(已读条数) 用来在界面上显示进度。
     * 翻到一半一直被限流：已经读到的（最新的那部分）照常返回，complete 为 false；第一页就读不到才抛出。
     */
    all: (onPage: (n: number) => void = () => {}) => memo("all", async (): Promise<{ subs: Sub[]; complete: boolean }> => {
      const out: Sub[] = [];
      let lastKey: string | null = null;
      for (let offset = 0; offset < 10000; offset += 20) {
        let l: { submissions: any[] | null; lastKey: string | null; hasNext: boolean | null } | null;
        try {
          l = (await q(Q.list, { offset, limit: 20, lastKey, questionSlug: "" })).submissionList;
        } catch (e) {
          if (out.length && isRateLimited(e)) return { subs: out, complete: false };
          throw e;
        }
        if (!l || !l.submissions) {
          if (!out.length) throw new Error(isCom ? "读不到 LeetCode 的提交列表：确认已经登录 leetcode.com" : "读不到力扣的提交列表：确认已经登录 leetcode.cn");
          break;
        }
        const batch: Sub[] = isCom
          ? l.submissions.map((s) => ({
            id: s.id,
            title: s.title,
            titleSlug: s.titleSlug,
            status: normalizeStatus(s.status, s.statusDisplay),
            statusDisplay: s.statusDisplay,
            lang: s.lang,
            langVerboseName: s.langName || s.langVerboseName,
            runtime: s.runtime,
            memory: s.memory,
            timestamp: s.timestamp,
            isPending: s.isPending,
          }))
          : l.submissions;
        out.push(...batch);
        onPage(out.length);
        lastKey = l.lastKey;
        if (!l.hasNext || !l.submissions.length) break;
      }
      return { subs: out, complete: true };
    }),
    detail: (id: string | number) => memo(`detail:${id}`, async (): Promise<Detail> => {
      if (!isCom) return (await q(Q_CN.detail, { id: String(id) })).submissionDetail;
      const d = (await q(Q_COM.detail, { id: Number(id) })).submissionDetails;
      return {
        code: d?.code ?? null,
        lang: d?.lang?.name,
        runtime: d?.runtimeDisplay ?? undefined,
        memory: d?.memoryDisplay ?? undefined,
        passedTestCaseCnt: d?.totalCorrect ?? undefined,
        totalTestCaseCnt: d?.totalTestcases ?? undefined,
        runtimePercentile: d?.runtimePercentile ?? undefined,
        memoryPercentile: d?.memoryPercentile ?? undefined,
      };
    }),
  };
}
export type LeetCode = ReturnType<typeof createLeetCode>;

/** 把页面里代发请求的结果变成 data，出错时抛异常 */
export function unwrap(res: { status: number; json?: any; text?: string } | null | undefined) {
  if (!res) throw new Error("力扣页面没有返回结果");
  if (!res.json) throw new Error(`力扣返回了 HTTP ${res.status}：${res.text || ""}`);
  if (res.json.errors?.length) throw new Error("力扣：" + res.json.errors.map((e: { message: string }) => e.message).join("；"));
  return res.json.data;
}

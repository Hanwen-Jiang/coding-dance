// Run against npm run preview:local. Only the localhost preview and local JS runner are exercised.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(new URL("../../site/package.json", import.meta.url));
const { chromium } = require("@playwright/test");
const mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || (fs.existsSync(mac) ? mac : undefined),
  headless: true,
});
const base = process.env.PRACTICE_BASE_URL || "http://127.0.0.1:8788";
if (!["127.0.0.1", "localhost"].includes(new URL(base).hostname)) throw Error("Use the local preview");
const apiBase = process.env.PRACTICE_API_BASE || base;
if (!["127.0.0.1", "localhost"].includes(new URL(apiBase).hostname)) throw Error("Use a local Go API");
const resources = new Set();
const code = "var twoSum = function(nums, target) { return [0,0]; };";
const updated = "var twoSum = function(nums, target) { return nums[1] === 2 ? [1,2] : [0,1]; };";
const errors = [],
  requests = [];
const shots = process.env.PRACTICE_SCREENSHOT_DIR;
const screenshot = async (page, name) => {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, name + ".png") });
};
let page;
const launch = async (route, opts = {}) => {
  const ctx = await browser.newContext({
    viewport: opts.phone ? { width: 390, height: 844 } : { width: 1580, height: 1070 },
    colorScheme: opts.dark ? "dark" : "light",
    reducedMotion: "reduce",
  });
  page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(
    ({ code, off }) => {
      if (window !== window.top) return;
      localStorage.setItem("hot100:practice:mode-intro-v1", "1");
      localStorage.setItem("hot100:practice:dock", "open");
      localStorage.setItem("hot100:practice:options", JSON.stringify({ mode: "leetcode", language: "javascript" }));
      localStorage.setItem("hot100:practice:draft:1:leetcode:javascript", code);
      if (off) localStorage.setItem("hot100:companion:mode", "off");
    },
    { code, off: opts.off },
  );
  let optedIn = false;
  await page.route("**/*", async (r) => {
    const req = r.request(),
      url = new URL(req.url());
    if (url.origin !== base && url.origin !== apiBase && ["http:", "https:"].includes(url.protocol)) return r.abort();
    if (url.pathname.startsWith("/api/")) resources.add(url.origin + url.pathname);
    if (req.method() === "OPTIONS") return r.continue();
    if (opts.account && url.pathname === "/api/session")
      return r.fulfill({
        json: {
          configured: true,
          user: { login: "synthetic-learner", avatar: "/brand/hot100-icon.svg" },
          member: { tier: "free", founder: false },
          stars: [],
          starred: true,
          repo: null,
          template: "test/template",
          repoName: "study",
          createUrl: "/",
        },
      });
    if (opts.account && url.pathname === "/api/companion/memory") {
      requests.push({ path: url.pathname, method: req.method(), body: req.postDataJSON() });
      if (opts.olderSession) return r.fulfill({ status: 409, json: { error: "Sign in again" } });
      if (req.method() === "PUT") optedIn = true;
      if (req.method() === "DELETE") optedIn = false;
      return r.fulfill({
        json: {
          enabled: optedIn,
          records: optedIn ? [{ problem_id: 1, requests: 2, failed_runs: 1, latest_category: "wrong_answer" }] : [],
        },
      });
    }
    if (url.pathname === "/api/run") return r.fulfill({ json: { available: false, authenticated: false } });
    if (url.pathname.startsWith("/api/companion/")) {
      const body = req.postDataJSON();
      requests.push({ path: url.pathname, body });
      if (opts.mock === "delay") {
        await new Promise((resolve) => setTimeout(resolve, 650));
        return r
          .fulfill({
            json: { hint: "LATE RESPONSE", title: "Old", source: "test", engine: "llm", hint_level: body.hint_level },
          })
          .catch(() => {});
      }
      if (opts.mock === "model")
        return r.fulfill({
          json: {
            engine: "llm",
            source: "agent_runtime_gateway",
            model_remaining: 19,
            title: "Step",
            hint_level: body.hint_level,
            hint: "Try one more case.",
            references: [
              { label: "Hashing", path: "/en/learn/hash-table/" },
              { label: "Unrelated", path: "/other-path" },
            ],
            next_steps: ["Check the bounds."],
          },
        });
    }
    await r.continue();
  });
  await page.goto(base + route);
  if (opts.phone) await page.getByRole("button", { name: "写代码", exact: true }).click();
  await page.locator(".cm-content").first().waitFor();
  await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent?.includes("return [0,0]"));
};
const tid = (id) => page.getByTestId(id);
const exact = (s) => page.getByText(s, { exact: true }).first();
const run = async (result = "有用例未通过", full = false) => {
  await page
    .getByRole("button", { name: full ? /^全量测试，/ : /^运行示例$/ })
    .first()
    .click();
  await exact(result).waitFor();
};
const edit = async (c) => {
  await page.locator(".cm-content").first().click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText(c);
  await page.keyboard.press("Escape");
  await page.waitForFunction((c) => document.querySelector(".cm-content")?.textContent?.includes(c), c);
};
const open = async () => {
  await tid("practice-companion-toggle").click();
  await tid("practice-companion-panel").waitFor();
};
const send = async (q) => {
  const box = tid("practice-companion-panel").locator("input[type=text]");
  await box.fill(q);
  await box.press("Enter");
  await box.waitFor();
};
try {
  await launch("/p/1/");
  await run();
  await run();
  await tid("practice-companion-prompt").waitFor();
  assert.equal(requests.length, 0, "no background error text or status calls");
  await exact("看提示").click();
  await tid("coach-source").first().waitFor();
  assert.match(await tid("coach-source").first().innerText(), /题库/);
  assert.equal(requests.length, 0, "first question stays on device");
  await screenshot(page, "coach-zh-l1");
  await run();
  await page
    .getByRole("button", { name: /用例 2$/ })
    .first()
    .click();
  await exact("问小步错因").click();
  await tid("coach-fallback").last().waitFor();
  assert.equal(requests.at(-1).body.intent, "debug");
  assert.match(requests.at(-1).body.failed_case.input, /3,2,4/);
  assert.equal(requests.at(-1).body.run.scope, "sample");
  assert.ok(!requests.at(-1).body.problem_context.points);
  assert.match(await tid("coach-assistant").last().innerText(), /两个下标都是 0|两个下标指向同一位置/);
  if (process.env.STEP_EXPECT_RPC === "1") {
    assert.equal(await tid("coach-references").last().locator("a").first().getAttribute("href"), "/learn/hash-table/");
    assert.match(await tid("coach-assistant").last().innerText(), /固定的一对下标/);
    await screenshot(page, "coach-zh-evidence");
  }
  await send("为什么输出一样？");
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="coach-assistant"]').length === 3);
  assert.equal(requests.at(-1).body.run.case_id, requests.at(-2).body.run.case_id);
  if (process.env.STEP_EXPECT_RPC === "1") {
    assert.equal(requests.at(-1).body.problem_context, undefined, "Step loads its own curriculum");
    assert.equal(requests.at(-1).body.problem_title, undefined);
    assert.match(await tid("coach-assistant").last().innerText(), /顺序换一下/);
  }
  assert.doesNotMatch(await tid("coach-assistant").last().innerText(), /ACM/);
  await screenshot(page, "coach-zh-debug");
  await tid("coach-replay").click();
  await page
    .locator(".practice-console-body")
    .getByText(/步骤|第 .*步|执行记录|上一步|下一步|· 行/)
    .first()
    .waitFor();
  await open();
  await tid("coach-trace").waitFor();
  await tid("coach-trace")
    .getByText(/发送末尾/)
    .click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="coach-assistant"]').length === 4);
  assert.ok(requests.at(-1).body.run.trace.length > 0 && requests.at(-1).body.run.trace.length <= 4);
  await edit(updated);
  await tid("coach-stale").waitFor();
  await send("新写法有什么特点？");
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="coach-assistant"]').length === 5);
  assert.equal(requests.at(-1).body.failed_case, undefined);
  assert.equal(requests.at(-1).body.run, undefined);
  assert.equal(requests.at(-1).body.history.length, 0);
  await tid("coach-rerun").click();
  await exact("自定义用例通过").waitFor();
  await exact("1 / 1").waitFor();
  assert.match(await page.locator(".practice-console-body").innerText(), /3,2,4/);
  await run("示例通过");
  await exact("让小步点评复杂度").click();
  await tid("practice-companion-panel").waitFor();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="coach-assistant"]').length === 6);
  const rv = requests.at(-1).body;
  assert.deepEqual([rv.run.scope, rv.run.passed, rv.run.total], ["sample", 3, 3]);
  assert.doesNotMatch(await tid("coach-assistant").last().innerText(), /全部通过/);
  assert.match(await tid("coach-verification").innerText(), /原来失败的用例已经通过/);
  await run("有用例未通过", true);
  await exact("3 / 14").waitFor();
  assert.ok(resources.has(base + "/api/practice/1"), "practice assets stay on the Pages host");
  assert.ok(resources.has(apiBase + "/api/companion/hint-reveal"), "coach uses the selected business backend");
  assert.ok(resources.has(apiBase + "/api/session"), "session uses the selected business backend");
  console.log("✓ Local consent, L1, selected case, trace, stale code, rerun, partial verdict");
  await page.context().close();

  await launch("/en/p/1/", { mock: "model", dark: true });
  await open();
  await tid("coach-level-L1").click();
  assert.match(await tid("coach-assistant").last().innerText(), /partner/);
  await tid("coach-level-L2").click();
  await exact("Try one more case.").waitFor();
  assert.equal(requests.at(-1).body.locale, "en");
  assert.equal(requests.at(-1).body.problem_title, "Two Sum");
  assert.match(await tid("coach-source").last().innerText(), /Model/);
  assert.match(await tid("coach-model-balance").last().innerText(), /19 model calls left/);
  assert.equal(await tid("coach-references").locator("a").count(), 1);
  assert.equal(await tid("coach-references").locator("a").getAttribute("href"), "/en/learn/hash-table/");
  await screenshot(page, "coach-en");
  await exact("Review log").click();
  await tid("coach-review-settings").locator("input").check();
  await tid("coach-back").click();
  await tid("coach-level-L1").click();
  await tid("coach-assistant").nth(2).waitFor();
  const value = await page.evaluate(() => localStorage.getItem("hot100:step:review:v1:guest"));
  assert.equal(JSON.parse(value).stats.curriculum, 1);
  assert.doesNotMatch(value, /twoSum|partner/);
  await exact("Review log").click();
  await tid("coach-review-settings").locator("input").uncheck();
  assert.equal(await page.evaluate(() => localStorage.getItem("hot100:step:review:v1:guest")), null);
  console.log("✓ English, actual engine, opt-in and deletion");
  await page.context().close();

  await launch("/p/1/", { account: true });
  const memoryStart = requests.length;
  await open();
  assert.equal(requests.length, memoryStart, "Opening the coach does not opt in to cloud memory");
  await exact("复练记录").click();
  await exact("同意并开启账号记忆").click();
  await exact("关闭并删除账号记忆").waitFor();
  assert.match(await tid("account-review").innerText(), /求助 2/);
  assert.equal(requests.at(-1).body.user_consented, true);
  await screenshot(page, "coach-account");
  await exact("关闭并删除账号记忆").click();
  await tid("account-review").getByText("取消", { exact: true }).click();
  assert.equal(requests.at(-1).method, "PUT");
  await exact("关闭并删除账号记忆").click();
  await exact("确认删除").click();
  await exact("同意并开启账号记忆").waitFor();
  assert.deepEqual(
    requests.slice(memoryStart).map((r) => r.method),
    ["GET", "PUT", "DELETE"],
  );
  await page.context().close();
  await launch("/p/1/", { account: true, olderSession: true });
  await open();
  await exact("复练记录").click();
  await exact("请重新登录后再使用账号记忆。").waitFor();
  assert.equal(await exact("同意并开启账号记忆").count(), 0);
  await tid("coach-back").click();
  await tid("coach-level-L1").click();
  await tid("coach-source").first().waitFor();
  await page.context().close();
  console.log("✓ Account memory: opt in, read, cancel erase, confirm erase and old sessions");
  await launch("/p/1/", { mock: "delay" });
  await open();
  await tid("coach-level-L2").click();
  await exact("停止").click();
  await page.waitForTimeout(800);
  assert.equal(await tid("coach-assistant").count(), 0);
  await page.context().close();
  await launch("/p/1/", { off: true });
  const before = requests.length;
  await run();
  await run();
  assert.equal(await tid("practice-companion-toggle").count(), 0);
  assert.equal(requests.length, before);
  console.log("✓ Cancel and silent mode");
  await page.context().close();

  await launch("/p/1/", { phone: true });
  await open();
  await tid("coach-level-L1").click();
  await tid("coach-assistant").waitFor();
  assert.ok(await tid("practice-companion-panel").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await screenshot(page, "coach-phone");
  console.log("✓ Narrow screen");
  assert.deepEqual(errors, []);
} catch (e) {
  console.error(
    (
      await page
        .locator("#practice")
        .innerText()
        .catch(() => "")
    ).slice(-850),
  );
  await screenshot(page, "coach-failure");
  throw e;
} finally {
  await browser.close();
}

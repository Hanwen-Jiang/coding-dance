// Run after prepare-pages.py. All resource lookups use the isolated output tree.
import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";

const root = path.resolve(process.argv[2], "site");
const require = createRequire(new URL("../../site/package.json", import.meta.url));
const { build } = require("esbuild");
const { text } = (await build({
  stdin: { resolveDir: root, loader: "ts", contents: `
    export { loadIndex, loadProblem, loadTopic, loadTopics } from "./functions/_lib/repo.ts";
    export { readR2Practice } from "./functions/_lib/r2.ts";
    export { readBytes } from "./functions/_lib/github.ts";
    export { onRequestGet as english } from "./functions/api/en/problem/[id].ts";
    export { onRequest } from "./functions/api/_middleware.ts";` },
  bundle: true, write: false, format: "esm", platform: "browser", target: "es2022",
})).outputFiles[0];
const catalog = await import("data:text/javascript;base64," + Buffer.from(text).toString("base64"));
const preview = "https://step.codingdance-step-preview.pages.dev";
const env = {
  ASSETS: {
    async fetch(request) {
      const url = new URL(request.url);
      assert.equal(url.origin, preview);
      assert.match(url.pathname, /^\/(_preview-catalog|_r2|i18n)\//);
      return new Response(await readFile(path.join(root, "out", url.pathname)));
    },
  },
};
globalThis.fetch = () => { throw new Error("No outbound requests during the preview resource check"); };
const { problems } = await catalog.loadIndex(env, preview);
assert.equal(problems.length, 100);
const topics = await catalog.loadTopics(env, preview);
assert.equal(topics.length, 22);
const images = new Set();
for (const { id } of problems) {
  const detail = await catalog.loadProblem(env, id, preview);
  assert.equal(detail.spec.id, id);
  assert.ok(detail.statementHtml.trim());
  const en = await catalog.english({ request: new Request(preview + "/api/en/problem/" + id), params: { id }, env, waitUntil() {} });
  assert.equal(en.status, 200);
  const english = await en.json();
  assert.equal(english.summary.id, id);
  assert.ok(english.statementHtml.trim());
  const practice = JSON.parse(await catalog.readR2Practice(env, String(id).padStart(4, "0"), preview));
  assert.equal(practice.id, id);
  assert.ok(practice.cases.length > 0);
  if (detail.illustrationUrl) {
    const source = decodeURIComponent(detail.illustrationUrl.slice("/api/raw/".length));
    assert.ok((await catalog.readBytes(env, source)).byteLength > 0);
  }
  for (const html of [detail.statementHtml,english.statementHtml]) {
    for (const match of html.matchAll(/src="\/api\/raw\/([^"]+)"/g)) images.add(decodeURIComponent(match[1]));
  }
}
for (const item of topics) assert.equal((await catalog.loadTopic(env,item.slug,preview)).topic.slug,item.slug);
for (const img of images) assert.ok((await catalog.readBytes(env,img))?.byteLength>0,img);
console.log("Offline Preview catalog passed",problems.length,"bilingual problems and practice files,",topics.length,"topics,",images.size,"referenced images");
const ctx={request:new Request(preview+"/api/auth/login"),env:{},next:()=>Promise.reject(new Error("unhandled"))};
assert.equal((await catalog.onRequest(ctx)).status,403);
ctx.env = { CD_API_UPSTREAM:"https://step-api-preview.codingdance.cn",CD_API_ACCESS_ID:"fixture",CD_API_ACCESS_SECRET:"synthetic" };
const login=await catalog.onRequest(ctx);
assert.equal(login.status,200);
assert.match(await login.text(),/step-demo/);
console.log("Preview rejects missing service bindings and explains synthetic login");

assert.match(await (await catalog.onRequest(ctx)).text(), /Workers AI/);
const observed=[];
globalThis.fetch = async (url, init) => {
  const path = new URL(url).pathname;
  observed.push([path, init.headers.get("X-Step-Preview-Inference")]);
  return Response.json({ok:true});
};
ctx.env.CD_API_GROUPS = "companion,auth,progress";
for (const path of ["/api/companion/status", "/api/companion/hint-check", "/api/companion/chat",
  "/api/companion/hint-reveal", "/api/companion/memory", "/api/progress/practice"]) {
  ctx.request = new Request(preview + path, {
    method: path.endsWith("status") ? "GET" : "POST",
    headers: {"X-Step-Preview-Inference":"caller-supplied","Content-Type":"application/json"},
    body: path.endsWith("status") ? undefined : "{}",
  });
  const answer=await catalog.onRequest(ctx);
  assert.equal(answer.status,200);
}
assert.deepEqual(observed.map(r=>r[1]),[null,null,"owner-grant-v1","owner-grant-v1",null,null]);
console.log("Only preview chat and hint-reveal carry the server-side inference marker.");

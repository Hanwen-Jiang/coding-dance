// Offline Workers runtime test: an in-process stub replaces the AI binding.
// No remote model, credential, or real grant is accessible from this test.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(new URL("../../../site/package.json", import.meta.url));
const { Miniflare, convertV4MiniflareOptions } = require("miniflare");
const temp = await mkdtemp(join(tmpdir(), "step-grant-test-"));
const source = await readFile(new URL("index.mjs", import.meta.url), "utf8");
const script = source.replace("export default {", "const gateway = {") + `
const model = {
  async run(_model, body) {
    if (body.messages.at(-1).content === "fail") throw Error("Synthetic failure");
    return { response: {title:"Demo", hint:"Track the left boundary.", next_steps:[], quick_replies:[]}, usage:{total_tokens:47} };
  }
};
export default { async fetch(request, env) { return gateway.fetch(request, { ...env, AI:model }); } };
`;
const key = "synthetic-test-bound-to-this-miniflare-only";
const config = {
  name: "preview-budget-test", compatibilityDate: "2026-10-01", modules: true, script,
  bindings: { STEP_RELAY_KEY: key }, durableObjects: { BUDGETS: { className: "PreviewGrant", useSQLite: true } },
  resourcePersistencePath: temp, host: "127.0.0.1", port: 0, cf: false, telemetry: { enabled: false },
};
const make = () => new Miniflare(convertV4MiniflareOptions(config));
let worker = make();
const base = "https://step-model-preview.codingdance.cn/v1";
const auth = { Authorization: "Bearer " + key };
const read = async () => (await worker.dispatchFetch(base + "/budget", {headers:auth})).json();
function ask(id, content = "synthetic", model = "@cf/meta/llama-3.3-70b-instruct-fp8-fast") {
  return worker.dispatchFetch(base + "/chat/completions", {
    method: "POST",
    body: JSON.stringify({model, messages: [{role: "system",content:"Tutor"},{role:"user",content}]}),
    headers: {...auth, "Content-Type":"application/json","X-Request-ID": "fixture-" + id},
  });
}
try {
  assert.equal((await worker.dispatchFetch(base+"/budget")).status,403);
  assert.equal((await ask("bad", "synthetic", "unknown")).status, 400);
  assert.deepEqual(await read(),{limit:20,used:0,remaining:20});
  const error = await ask("one", "fail");
  assert.equal(error.status,502);
  assert.equal(error.headers.get("X-Step-Remaining"),"19");
  assert.equal((await ask("one")).status,409);
  const same = await Promise.all(Array.from({length:6},()=>ask("two")));
  assert.equal(same.filter(r=>r.status===200).length,1);
  assert.deepEqual(await read(),{limit:20,used:2,remaining:18});
  await worker.dispose();
  worker = make();
  assert.deepEqual(await read(),{limit:20,used:2,remaining:18});
  const batch = await Promise.all(Array.from({length:40},(_,i)=>ask("parallel-"+i)));
  assert.equal(batch.filter(r=>r.status===200).length,18);
  assert.equal(batch.filter(r=>r.status===429).length,22);
  const denied = await ask("over");
  assert.equal(denied.status,429);
  assert.equal(denied.headers.get("X-Step-Remaining"),"0");
  assert.equal((await denied.json()).error,"budget_exhausted");
  assert.deepEqual(await read(),{limit:20,used:20,remaining:0});
  console.log("Offline grant OK: identity, duplicate requests, restart, 40-way contention, failure, hard cap and exhausted state.");
} finally {
  await worker.dispose();
  await rm(temp, { recursive:true, force:true });
}

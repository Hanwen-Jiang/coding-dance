// Packaged in place of the remote catalog reader in the private build only.
// The Pages asset binding serves the approved public files without any API token.
import paths from "./preview-catalog.json";
import type { Env } from "./github-source.ts";
export { HttpError, fail, json } from "./github-source.ts";
export type { Env };

const source: Readonly<Record<string,string>> = paths;
const origin = "https://step.codingdance-step-preview.pages.dev";

export async function listFiles(_env: Env) {
  return Object.keys(source);
}

export async function readBytes(env: Env, path: string): Promise<ArrayBuffer | null> {
  if (!env.ASSETS || !Object.hasOwn(source,path)) return null;
  const result = await env.ASSETS.fetch(new Request(origin + source[path]));
  return result.ok ? result.arrayBuffer() : null;
}

export async function readText(env: Env, path: string): Promise<string | null> {
  const data = await readBytes(env,path);
  return data ? new TextDecoder().decode(data) : null;
}

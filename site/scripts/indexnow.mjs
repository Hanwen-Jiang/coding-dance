import fs from "node:fs";
import path from "node:path";

const INDEXNOW_KEY = "6146fa798efa66f558639d0f91663e9a";
const HOST = "codingdance.cn";
const KEY_LOCATION = `https://${HOST}/${INDEXNOW_KEY}.txt`;
const ENDPOINT = "https://www.bing.com/indexnow";

function loadUrlsFromSitemap() {
  const sitemapPath = path.resolve(process.cwd(), "out/sitemap.xml");
  if (!fs.existsSync(sitemapPath)) {
    throw new Error(`找不到 ${sitemapPath}，请先运行 npm run build`);
  }
  const xml = fs.readFileSync(sitemapPath, "utf8");
  const urls = Array.from(xml.matchAll(/<loc>(.*?)<\/loc>/g), (m) => m[1].trim()).filter(Boolean);
  if (urls.length === 0) {
    throw new Error("sitemap.xml 中没有解析到任何 URL");
  }
  for (const u of urls) {
    if (!u.startsWith(`https://${HOST}/`)) {
      throw new Error(`发现非主域名 URL: ${u}`);
    }
  }
  return urls;
}

async function verifyKeyFile() {
  const res = await fetch(KEY_LOCATION, { headers: { "Cache-Control": "no-cache" } });
  const body = (await res.text()).trim();
  if (!res.ok || body !== INDEXNOW_KEY) {
    throw new Error(`密钥文件线上校验失败 (${KEY_LOCATION}): status=${res.status}, body=${JSON.stringify(body.slice(0, 80))}`);
  }
}

async function main() {
  const urlList = loadUrlsFromSitemap();
  await verifyKeyFile();

  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      host: HOST,
      key: INDEXNOW_KEY,
      keyLocation: KEY_LOCATION,
      urlList,
    }),
  });
  const text = await res.text();
  console.log(`IndexNow 响应: HTTP ${res.status} (${urlList.length} 条 URL)`);
  if (text.trim()) console.log(`响应正文: ${text.trim()}`);
  if (res.status !== 200 && res.status !== 202) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

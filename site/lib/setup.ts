import type { Locale } from "@/lib/i18n-shared";

// 开通页（/welcome/ 或 /en/welcome/，components/onboarding.tsx）的地址。登录回调里也有一份（functions/_lib/sso.ts 的 SETUP_PATH），两边要一样
export const SETUP_PATH = "/welcome/";
export const EN_SETUP_PATH = "/en/welcome/";

/** 去开通页的地址；开通完回到 back（默认当前页面） */
export function setupHref(back?: string, locale: Locale = "zh"): string {
  const base = locale === "en" ? EN_SETUP_PATH : SETUP_PATH;
  const fallback = locale === "en" ? "/en/" : "/";
  const b = back ?? (typeof window === "undefined" ? fallback : location.pathname + location.search);
  return b === "/" || b === "/en/" || b.startsWith(SETUP_PATH) || b.startsWith(EN_SETUP_PATH)
    ? base
    : `${base}?return=${encodeURIComponent(b)}`;
}

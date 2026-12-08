"use client";

import NextLink from "next/link";

import { localePath, useLocale } from "@/lib/i18n";
import { useProgress } from "@/lib/progress";
import { SETUP_PATH } from "@/lib/setup";
import type { SessionInfo } from "@/lib/types";

const repoOk = (s: SessionInfo | null) => !!(s?.user && s.repo?.exists && s.repo.accessible);

/** 首页上的一行提醒：登录了但进度仓还不能用（跳过了开通页）时才出现，点了去开通页 */
export function SetupReminder() {
  const { loading, session } = useProgress();
  const locale = useLocale();
  const isEn = locale === "en";
  if (loading || !session?.user || !session.repo || repoOk(session)) return null;
  return (
    <NextLink
      className="group flex items-center justify-between gap-3 rounded-2xl border border-dashed border-warning/60 px-4 py-3 text-sm text-muted no-underline hover:text-foreground"
      href={localePath(SETUP_PATH, locale)}
      prefetch={false}
    >
      <span>
        <span className="font-pixel me-2 text-[10px] tracking-wider text-warning">SETUP</span>
        {isEn ? "Progress repo not set up yet — submissions and solutions won't be saved." : "进度仓还没开通，做题进度和题解暂时存不下来"}
      </span>
      <span className="shrink-0 whitespace-nowrap text-foreground">
        {isEn ? "Set up" : "去开通"}<span aria-hidden className="font-pixel ms-1 inline-block text-[11px] transition-transform group-hover:translate-x-0.5">→</span>
      </span>
    </NextLink>
  );
}

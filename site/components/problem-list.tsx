"use client";

import { Card, SearchField } from "@heroui/react";
import { EmptyState, KPIGroup, Segment } from "@heroui-pro/react";
import clsx from "clsx";
import NextLink from "next/link";
import { memo, useEffect, useMemo, useRef, useState } from "react";

import { HistoryIcon, PlayIcon, SearchOffIcon } from "@/components/icons";
import { LevelPixels, PixelTitle, ProgressMatrix, Skel, StatusPixel, TYPING_WORDS, TYPING_WORDS_EN, TypingPixels } from "@/components/pixel";
import { BuddyAvatar } from "@/components/buddy-avatar";
import { TierChip, TopicChip, langShort } from "@/components/tags";
import { LoginHint } from "@/components/account";
import { SetupReminder } from "@/components/setup-reminder";
import { useMatrixPreview } from "@/components/matrix-preview";
import { apiPath, localePath, statusLabel, tierInfo, useLocale } from "@/lib/i18n";
import { useProgress } from "@/lib/progress";
import type { IndexData, Problem, Status, Tier } from "@/lib/types";
import { LEVEL_ORDER, TIER_ORDER, byImportance } from "@/lib/types";
import { useApi } from "@/lib/use-api";

/** 和 Pro 的 KPI（KPI.Header / Title / Content / Value）渲染出一样的结构和类名，样式还是 Pro 的 kpi.css。
 *  不直接用 KPI：从 "@heroui-pro/react/kpi" 引入会连带它的 area-chart 和 recharts（首页多出约 390 KB JS），这里只显示标题和整数 */
function Kpi({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card className="kpi" data-slot="kpi">
      <div className="kpi__header" data-slot="kpi-header">
        <div className="kpi__title" data-slot="kpi-title">
          {title}
        </div>
      </div>
      <div className="kpi__content" data-slot="kpi-content">
        {children}
      </div>
    </Card>
  );
}

type GroupBy = "tier" | "level" | "topic";
type StatusFilter = "all" | Status;

const GROUPS: { id: GroupBy; label: string }[] = [
  { id: "tier", label: "重要程度" },
  { id: "level", label: "难度" },
  { id: "topic", label: "题型" },
];
const FILTERS: { id: StatusFilter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "未开始", label: "未开始" },
  { id: "尝试过", label: "尝试过" },
  { id: "曾通过", label: "曾通过" },
  { id: "已通过", label: "已通过" },
];

function usePersisted<T extends string>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(initial);
  useEffect(() => {
    try {
      const s = localStorage.getItem(key);
      if (s) setV(s as T);
    } catch {}
  }, [key]);
  const set = (x: T) => {
    setV(x);
    try {
      localStorage.setItem(key, x);
    } catch {}
  };
  return [v, set];
}

const ProblemCard = memo(function ProblemCard({ p, groupBy }: { p: Problem; groupBy: GroupBy }) {
  const locale = useLocale();
  const isEn = locale === "en";
  return (
    <NextLink
      className="group block h-full rounded-3xl no-underline outline-none focus-visible:ring-2 focus-visible:ring-accent"
      href={localePath(`/p/${p.id}/`, locale)}
      prefetch={false}
    >
      <div className="card card--default h-full min-h-[118px] gap-3 p-4 transition duration-200 group-hover:-translate-y-0.5 group-hover:shadow-lg" data-slot="card">
        <div className="flex items-center justify-between">
          <span className="font-pixel text-[11px] tracking-wider text-muted">#{p.id}</span>
          <StatusPixel status={p.status} />
        </div>
        <div className="text-[15px] font-semibold leading-snug transition-colors group-hover:text-accent">{p.name}</div>
        <div className="mt-auto flex flex-wrap items-center gap-2">
          <LevelPixels level={p.level} />
          {groupBy !== "topic" && <TopicChip topic={p.topic} />}
          {groupBy !== "tier" && <TierChip tier={p.tier} />}
          <span className="ml-auto flex items-center gap-2 text-[11px] text-muted">
            {p.langs.length > 0 && (
              <span className="inline-flex items-center gap-1" title={isEn ? "My solutions" : "有我的历史题解"}>
                <HistoryIcon height={12} width={12} />
                {p.langs.map(langShort).join(" · ")}
              </span>
            )}
            {p.hasIllustration && (
              <span className="inline-flex items-center" title={isEn ? "Interactive visualization" : "有交互图解"}>
                <PlayIcon height={12} width={12} />
              </span>
            )}
          </span>
        </div>
      </div>
    </NextLink>
  );
});

/** 首页右侧的打字机：不加卡片，直接落在点阵底纹上；下面一行跟着当前的词换 */
function HeroTyping() {
  const [i, setI] = useState(0);
  const words = useLocale() === "en" ? TYPING_WORDS_EN : TYPING_WORDS;
  return (
    <div className="pixel-hover flex flex-col gap-3">
      <TypingPixels className="block h-auto w-full" onWord={setI} />
      <div key={i} className="dm-fade-in truncate font-mono text-xs text-muted">
        {words[i].note}
      </div>
    </div>
  );
}

/** 和真实卡片同样尺寸的骨架，数据到了直接换成卡片，不会跳 */
function LoadingGrid() {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <Skel className="h-6 w-28" />
        <Skel className="h-5 w-8" />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 9 }, (_, i) => (
          <Card key={i} className="h-[118px] gap-3 p-4">
            <div className="flex justify-between">
              <Skel className="h-3 w-10" />
              <Skel className="h-3 w-12" />
            </div>
            <Skel className="h-4 w-2/3" />
            <div className="mt-auto flex gap-2">
              <Skel className="h-5 w-14" />
              <Skel className="h-5 w-12 rounded-full" />
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}

export function ProblemList({ initialData }: { initialData?: IndexData } = {}) {
  const locale = useLocale();
  const isEn = locale === "en";
  const { data, error, loading } = useApi<IndexData>(apiPath("/api/problems", locale), initialData);
  const [groupBy, setGroupBy] = usePersisted<GroupBy>("lc.groupBy", "tier");
  const [filter, setFilter] = usePersisted<StatusFilter>("lc.status", "all");
  const [query, setQuery] = useState("");
  const [pickSeed, setPickSeed] = useState(0);
  const searchBoxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.key !== "/") return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || t.closest("input, textarea, select, [contenteditable]"))) return;
      e.preventDefault();
      searchBoxRef.current?.querySelector("input")?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 题目资源对所有人一样；状态和题解来自当前用户的进度仓（没登录就是 0 进度）
  const { loading: sessionLoading, session, statusOf, langsOf } = useProgress();
  // 进度格子：停一下（手机上点一下）浮出那道题的预览
  const preview = useMatrixPreview();
  const problems: Problem[] = useMemo(
    () => (data?.problems ?? []).map((p) => ({ ...p, status: statusOf(p.id), langs: langsOf(p.id) })),
    [data, statusOf, langsOf],
  );
  const sortedProblems = useMemo(() => (problems.length ? problems.slice().sort(byImportance) : null), [problems]);
  const ready = !!data && !sessionLoading;
  const counts = useMemo(() => {
    const c = { 已通过: 0, 曾通过: 0, 尝试过: 0, 未开始: 0, history: 0, spec: 0 };
    for (const p of problems) {
      c[p.status]++;
      if (p.langs.length) c.history++;
      if (p.hasSpec) c.spec++;
    }
    return c;
  }, [problems]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const shown = problems
      .filter((p) => filter === "all" || p.status === filter)
      .filter((p) => !q || String(p.id) === q || p.name.toLowerCase().includes(q) || p.topic.toLowerCase().includes(q));
    const make = (keys: string[], key: (p: Problem) => string, sort: (a: Problem, b: Problem) => number) =>
      keys
        .map((k) => ({ key: k, items: shown.filter((p) => key(p) === k).sort(sort) }))
        .filter((g) => g.items.length);
    if (groupBy === "tier") return make(TIER_ORDER, (p) => p.tier, byImportance);
    if (groupBy === "level") return make(LEVEL_ORDER, (p) => p.level, byImportance);
    return make(data?.topics ?? [], (p) => p.topic, (a, b) => a.planOrder - b.planOrder);
  }, [problems, data, groupBy, filter, query]);

  // 顶部统计：宽屏用 title，手机用 short（只有状态名，色块和进度矩阵一致）
  const stats: { title: string; short: string; value: number; status?: Status }[] = isEn
    ? [
        { title: "Solved", short: "Solved", value: counts.已通过, status: "已通过" },
        { title: "Revisit", short: "Revisit", value: counts.曾通过, status: "曾通过" },
        { title: "Attempted", short: "Tried", value: counts.尝试过, status: "尝试过" },
        { title: "Todo", short: "Todo", value: counts.未开始, status: "未开始" },
        { title: "My Solutions", short: "Mine", value: counts.history },
      ]
    : [
        { title: "已通过", short: "已通过", value: counts.已通过, status: "已通过" },
        { title: "曾通过 · 待复习", short: "曾通过", value: counts.曾通过, status: "曾通过" },
        { title: "尝试过 · 未通过", short: "尝试过", value: counts.尝试过, status: "尝试过" },
        { title: "未开始", short: "未开始", value: counts.未开始, status: "未开始" },
        { title: "有我的题解", short: "我的题解", value: counts.history },
      ];
  const total = problems.length || 100;
  const shownCount = groups.reduce((s, g) => s + g.items.length, 0);

  // 智能导学推荐：优先巩固「尝试过」未过题 → 再复盘 Hot 20/P0「曾通过」→ 再推荐下一道重要度最高「未开始」
  const recommendation = useMemo(() => {
    if (!problems.length) return null;
    const tried = problems.filter((p) => p.status === "尝试过").sort(byImportance);
    const revisit = problems.filter((p) => p.status === "曾通过").sort(byImportance);
    const todo = problems.filter((p) => p.status === "未开始").sort(byImportance);
    const pool = tried.length ? tried : todo.length ? todo : revisit;
    if (!pool.length) return null;
    const item = pool[pickSeed % Math.min(pool.length, 6)];
    const reason = isEn
      ? item.status === "尝试过"
        ? "Attempted before — give it another shot and solve it today"
        : item.status === "曾通过"
          ? `Previously solved (${item.tier}) — great time for a quick review`
          : `${item.tier} priority · Classic ${item.topic} problem to tackle next`
      : item.status === "尝试过"
        ? "上次试过还没完全通过，今天一鼓作气拿下它"
        : item.status === "曾通过"
          ? `曾通过的 ${item.tier} 重点题，适合再复习一遍加深肌肉记忆`
          : `${item.tier} 优先级 · ${item.topic}经典题，最适合作为下一站`;
    return { item, reason };
  }, [problems, pickSeed, isEn]);

  const groupOptions = isEn
    ? [
        { id: "tier" as GroupBy, label: "Priority" },
        { id: "level" as GroupBy, label: "Difficulty" },
        { id: "topic" as GroupBy, label: "Topic" },
      ]
    : GROUPS;
  const filterOptions = FILTERS.map((f) => ({
    id: f.id,
    label: f.id === "all" ? (isEn ? "All" : "全部") : statusLabel(f.id, locale),
  }));

  return (
    <div className="flex flex-col gap-10">
      <section className="pt-10 sm:pt-14">
        <div className="grid items-center gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
          <div className="flex flex-col gap-4">
            <span className="font-pixel text-[11px] tracking-[0.2em] text-accent">CODINGDANCE · INTERACTIVE ALGORITHMS</span>
            <PixelTitle as="h1" cell={4} px={16} text={isEn ? "Interactive Algorithm Guide" : "热题 100 题解手册"} weight={700} />
            <PixelTitle as="p" cell={2.5} className="text-muted" px={12} text={isEn ? "Hints · Animations · Multi-Lang · Practice" : "提示 · 动画 · 题解 · 我的提交"} weight={500} />
          </div>
          <HeroTyping />
        </div>
        <div className="mt-10 flex flex-col gap-4">
          {/* 宽屏：五个 KPI 一行 */}
          <KPIGroup className="max-md:hidden">
            {stats.flatMap((s, i) => [
              ...(i ? [<KPIGroup.Separator key={`s${i}`} />] : []),
              <Kpi key={s.title} title={s.title}>
                {/* 数据到之前用骨架占住同样的高度，不显示一个假的 0 */}
                {ready ? (
                  <div className="kpi__value" data-slot="kpi-value">
                    {s.value}
                  </div>
                ) : (
                  <Skel className="h-8 w-14" />
                )}
              </Kpi>,
            ])}
          </KPIGroup>
          {/* 手机：一张卡片里五列，数字在上、短标签在下；色块同时当下面进度矩阵的图例 */}
          <Card aria-label={isEn ? "Progress stats" : "进度统计"} className="grid grid-cols-5 gap-0 p-0 md:hidden">
            {stats.map((s, i) => (
              <div key={s.title} className={clsx("flex min-w-0 flex-col items-center gap-1 px-0.5 py-3.5", i === stats.length - 1 && "border-l border-separator")}>
                {ready ? <span className="text-xl leading-7 font-semibold tabular-nums">{s.value}</span> : <Skel className="h-7 w-8" />}
                {s.status ? (
                  <StatusPixel className="h-4 text-[11px] leading-4 whitespace-nowrap" status={s.status} />
                ) : (
                  <span className="inline-flex h-4 items-center text-[11px] leading-4 whitespace-nowrap text-muted">{s.short}</span>
                )}
              </div>
            ))}
          </Card>
          <Card className="gap-3 p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
              <span className="font-pixel tracking-wider">PROGRESS · {ready ? `${counts.已通过 + counts.曾通过}/${total}` : "--/100"}</span>
              <span className="flex items-center gap-3 max-md:hidden">
                <StatusPixel status="已通过" />
                <StatusPixel status="曾通过" />
                <StatusPixel status="尝试过" />
                <StatusPixel status="未开始" />
              </span>
            </div>
            <ProgressMatrix cellProps={preview.cellProps} problems={sortedProblems} />
            {preview.layer}
          </Card>
          {/* 智能下一步导学 */}
          {recommendation && (
            <Card className="flex-row flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
              <div className="flex min-w-0 items-center gap-3">
                <BuddyAvatar mood={recommendation.item.status === "尝试过" ? "curious" : "idle"} size={22} />
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-pixel text-[10px] tracking-wider text-accent">NEXT STEP</span>
                    <NextLink className="font-semibold text-foreground no-underline hover:text-accent" href={localePath(`/p/${recommendation.item.id}/`, locale)} prefetch={false}>
                      {recommendation.item.id}. {recommendation.item.name}
                    </NextLink>
                    <TierChip tier={recommendation.item.tier} />
                  </div>
                  <p className="m-0 text-xs text-muted">{recommendation.reason}</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  className="rounded-lg px-2 py-1 text-xs text-muted transition-colors hover:bg-surface-secondary hover:text-foreground"
                  onClick={() => setPickSeed((s) => s + 1)}
                  type="button"
                >
                  {isEn ? "Shuffle" : "换一道"}
                </button>
                <NextLink
                  className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent/12 px-3 text-xs font-medium text-accent no-underline transition-colors hover:bg-accent/20"
                  href={localePath(`/p/${recommendation.item.id}/`, locale)}
                  prefetch={false}
                >
                  {isEn ? "Solve →" : "去挑战 →"}
                </NextLink>
              </div>
            </Card>
          )}
          {/* 开通进度仓在登录后的开通页（/welcome/）里做；这里只给跳过了的人留一行提醒 */}
          <SetupReminder />
          <LoginHint />
          {/* 进度仓开通好了：提示可以从力扣同步 */}
          {session?.repo?.exists && session.repo.accessible && (
            <NextLink className="group flex items-center justify-between gap-3 rounded-2xl border border-dashed border-border px-4 py-3 text-sm text-muted no-underline hover:text-foreground" href={localePath("/sync/", locale)} prefetch={false}>
              <span>
                <span className="font-pixel me-2 text-[10px] tracking-wider text-accent">SYNC</span>
                {isEn
                  ? "Sync your LeetCode submissions to your progress repo using a bookmarklet"
                  : "把力扣上的提交记录同步进你的进度仓：拖一个书签就行，不用装东西"}
              </span>
              <span aria-hidden className="font-pixel text-[11px] transition-transform group-hover:translate-x-0.5">→</span>
            </NextLink>
          )}
        </div>
      </section>

      <section className="flex flex-col gap-6">
        <div className="z-30 -mx-4 flex flex-col gap-3 border-b border-separator bg-background/85 px-4 py-3 backdrop-blur-xl sm:-mx-6 sm:px-6 md:sticky md:top-14 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <Segment aria-label={isEn ? "Group by" : "分组方式"} selectedKey={groupBy} onSelectionChange={(k) => setGroupBy(k as GroupBy)}>
              {groupOptions.map((g) => (
                <Segment.Item key={g.id} id={g.id}>
                  {g.label}
                </Segment.Item>
              ))}
            </Segment>
            <Segment aria-label={isEn ? "Filter by status" : "状态筛选"} selectedKey={filter} size="sm" variant="ghost" onSelectionChange={(k) => setFilter(k as StatusFilter)}>
              {filterOptions.map((f) => (
                <Segment.Item key={f.id} id={f.id}>
                  {f.label}
                </Segment.Item>
              ))}
            </Segment>
          </div>
          <div className="md:w-64" ref={searchBoxRef}>
            <SearchField aria-label={isEn ? "Search problems" : "搜索题目"} className="w-full" value={query} onChange={setQuery}>
              <SearchField.Group>
                <SearchField.SearchIcon />
                <SearchField.Input placeholder={isEn ? "ID, title, or topic (press /)" : "题号、题名或题型（按 / 搜索）"} />
                <SearchField.ClearButton />
              </SearchField.Group>
            </SearchField>
          </div>
        </div>

        {error && !data ? (
          <EmptyState className="rounded-3xl border border-dashed border-border">
            <EmptyState.Header>
              <EmptyState.Title>{isEn ? "Failed to load problems" : "没能读到题目数据"}</EmptyState.Title>
              <EmptyState.Description>{error}</EmptyState.Description>
            </EmptyState.Header>
          </EmptyState>
        ) : loading && !data ? (
          <LoadingGrid />
        ) : shownCount === 0 ? (
          <EmptyState className="rounded-3xl border border-dashed border-border">
            <EmptyState.Header>
              <EmptyState.Media variant="icon">
                <SearchOffIcon />
              </EmptyState.Media>
              <EmptyState.Title>{isEn ? "No matching problems" : "没有符合条件的题目"}</EmptyState.Title>
              <EmptyState.Description>{isEn ? "Try another keyword or reset status filter to All." : "换个关键词，或者把状态筛选改回「全部」。"}</EmptyState.Description>
            </EmptyState.Header>
          </EmptyState>
        ) : (
          groups.map((g, gi) => {
            const tierMeta = groupBy === "tier" ? tierInfo(g.key as Tier, locale) : null;
            const levelTitle = groupBy === "level" ? (isEn ? ({ 简单: "Easy", 中等: "Medium", 困难: "Hard" }[g.key] ?? g.key) : g.key) : g.key;
            return (
              <div key={g.key} className={clsx("flex flex-col gap-3", gi > 0 && "[content-visibility:auto] [contain-intrinsic-size:auto_700px]")}>
                <div className="flex items-baseline gap-3">
                  <h2 className="text-lg font-bold">{tierMeta ? tierMeta.label : levelTitle}</h2>
                  <span className="chip chip--default chip--sm chip--secondary" data-slot="chip">
                    <span className="chip__label" data-slot="chip-label">
                      {g.items.length}
                    </span>
                  </span>
                  {tierMeta && <span className="hidden text-sm text-muted sm:inline">{tierMeta.desc}</span>}
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {g.items.map((p) => (
                    <ProblemCard key={p.id} groupBy={groupBy} p={p} />
                  ))}
                </div>
              </div>
            );
          })
        )}
      </section>
    </div>
  );
}

"use client";

import { Breadcrumbs, Card, Tabs } from "@heroui/react";
import clsx from "clsx";
import NextLink from "next/link";
import { useEffect } from "react";

import { EmptyState } from "@/components/ui";

import { DemoPlayer } from "@/components/demo/demo-player";
import { ChevronLeft, ChevronRight } from "@/components/icons";
import { LevelPixels, PixelBullet, PixelLoader, PixelTitle, Skel, StatusPixel } from "@/components/pixel";
import { SolutionCode } from "@/components/solution-code";
import { TierChip } from "@/components/tags";
import { apiPath, localePath, topicKindInfo, useLocale } from "@/lib/i18n";
import { useProgress } from "@/lib/progress";
import { topicFullTitleEn, topicFullTitleZh } from "@/lib/seo-meta";
import type { ProblemLink, ProblemSummary, TopicDetail, TopicLink, TopicSection, TopicSummary } from "@/lib/types";
import { useApi } from "@/lib/use-api";

export interface SeoTopicFallback extends TopicSummary {
  richSections?: {
    key: string;
    t: string;
    body: string[];
    points: { t: string; body: string }[];
    codeTitles: string[];
  }[];
  relatedProblems?: ProblemLink[];
  prev?: TopicLink | null;
  next?: TopicLink | null;
}

function SectionTitle({ id, n, children, en }: { id: string; n: number; children: React.ReactNode; en: string }) {
  return (
    <h2 className="flex scroll-mt-20 items-center gap-3 text-xl font-bold" id={id}>
      <PixelBullet />
      <span>
        <span className="me-2 font-mono text-muted">{n}.</span>
        {children}
      </span>
      <span className="font-pixel text-[10px] font-normal tracking-widest text-muted uppercase">{en}</span>
    </h2>
  );
}

/** 一小节的代码：多段时用标签页切换，每段按用户的常用语言显示 */
function SectionCodes({ sec }: { sec: TopicSection }) {
  const isEn = useLocale() === "en";
  const one = (c: TopicSection["codes"][number]) => (
    <div className="flex flex-col gap-3">
      {c.note && <p className="hint-text text-sm leading-6 text-muted" dangerouslySetInnerHTML={{ __html: c.note }} />}
      <SolutionCode code={c} />
    </div>
  );
  if (sec.codes.length === 1) {
    return (
      <div className="flex flex-col gap-2">
        <div className="text-sm font-semibold">{isEn ? "Code" : "代码"} · {sec.codes[0].t}</div>
        {one(sec.codes[0])}
      </div>
    );
  }
  return (
    <Tabs className="w-full">
      <Tabs.ListContainer className="max-w-full overflow-x-auto">
        <Tabs.List aria-label={isEn ? `Code for ${sec.t}` : `${sec.t}的代码`}>
          {sec.codes.map((c, i) => (
            <Tabs.Tab key={i} id={String(i)}>
              {c.t}
              <Tabs.Indicator />
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </Tabs.ListContainer>
      {sec.codes.map((c, i) => (
        <Tabs.Panel key={i} className="pt-4" id={String(i)}>
          {one(c)}
        </Tabs.Panel>
      ))}
    </Tabs>
  );
}

function Section({ sec, n }: { sec: TopicSection; n: number }) {
  return (
    <section className="flex flex-col gap-5">
      <SectionTitle en={sec.key} id={sec.key} n={n}>
        {sec.t}
      </SectionTitle>
      <div className="hint-text flex max-w-3xl flex-col gap-3 text-[15px] leading-7">
        {sec.body.map((p, i) => (
          <p key={i} dangerouslySetInnerHTML={{ __html: p }} />
        ))}
      </div>
      {sec.demo && (
        <div className="flex flex-col gap-3">
          <div className="font-pixel text-[11px] tracking-wider text-muted">DEMO · {sec.demo.title}</div>
          <DemoPlayer codes={sec.codes} demo={sec.demo} />
        </div>
      )}
      <SectionCodes sec={sec} />
      {sec.points.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2">
          {sec.points.map((p, i) => (
            <Card key={i} className="gap-1.5 p-4">
              <div className="text-sm font-semibold">{p.t}</div>
              <p className="hint-text text-sm leading-6 text-muted" dangerouslySetInnerHTML={{ __html: p.body }} />
            </Card>
          ))}
        </div>
      )}
    </section>
  );
}

/** 相关热题：每题一张小卡片，登录后显示自己的状态 */
function Related({ problems }: { problems: ProblemSummary[] }) {
  const locale = useLocale();
  const isEn = locale === "en";
  const { ready, statusOf } = useProgress();
  if (!problems.length) return <p className="text-sm text-muted">{isEn ? "No directly linked problems yet." : "热题 100 里暂时没有直接对应的题。"}</p>;
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {problems.map((p) => (
        <NextLink key={p.id} className="group block rounded-3xl no-underline outline-none focus-visible:ring-2 focus-visible:ring-accent" href={localePath(`/p/${p.id}/`, locale)}>
          <Card className="h-full gap-2 p-4 transition duration-200 group-hover:-translate-y-0.5 group-hover:shadow-lg">
            <div className="flex items-center justify-between">
              <span className="font-pixel text-[11px] tracking-wider text-muted">#{p.id}</span>
              {ready && <StatusPixel status={statusOf(p.id)} />}
            </div>
            <div className="font-semibold leading-snug transition-colors group-hover:text-accent">{p.name}</div>
            <div className="mt-auto flex flex-wrap items-center gap-2">
              <LevelPixels level={p.level} />
              <TierChip tier={p.tier} />
            </div>
          </Card>
        </NextLink>
      ))}
    </div>
  );
}

function TopicFallbackHeader({ fallback }: { fallback: TopicSummary }) {
  const locale = useLocale();
  const isEn = locale === "en";
  const kind = topicKindInfo(fallback.kind, locale);
  return (
    <div className="flex flex-col gap-4">
      <nav aria-label={isEn ? "Breadcrumb" : "面包屑"} className="flex items-center gap-2 text-xs text-muted">
        <NextLink className="no-underline hover:text-foreground" href={localePath("/learn/", locale)}>{isEn ? "Topics" : "基础专题"}</NextLink>
        <span>/</span>
        <NextLink className="no-underline hover:text-foreground" href={`${localePath("/learn/", locale)}#${fallback.kind}`}>{kind.label}</NextLink>
      </nav>
      <span className={clsx("font-pixel text-[11px] tracking-[0.2em]", fallback.kind === "ds" ? "text-accent" : "text-warning")}>
        {kind.en} · {String(fallback.order).padStart(2, "0")}
      </span>
      <PixelTitle as="h1" cell={3.5} px={16} text={fallback.name} weight={700} />
      <p className="max-w-3xl text-[15px] leading-7 text-muted">{fallback.lede}</p>
      <div className="flex flex-wrap gap-2">
        {fallback.sections.map((s, i) => (
          <span key={s.key} className="rounded-md bg-foreground/[0.05] px-2 py-0.5 text-xs text-muted">
            {i + 1}. {s.t}
          </span>
        ))}
      </div>
    </div>
  );
}

function TopicFallbackBody({ fallback }: { fallback: SeoTopicFallback }) {
  const locale = useLocale();
  const isEn = locale === "en";
  const sections = fallback.richSections;
  return (
    <article className="flex flex-col gap-10">
      {sections && sections.length > 0 && (
        <div className="flex flex-col gap-8">
          {sections.map((sec, i) => (
            <section key={sec.key} className="flex flex-col gap-3 border-t border-separator pt-6">
              <h2 className="text-lg font-bold">
                {i + 1}. {sec.t}
              </h2>
              {sec.body.length > 0 && (
                <div className="hint-text flex max-w-3xl flex-col gap-2.5 text-[15px] leading-7 text-foreground/90">
                  {sec.body.map((p, j) => (
                    <p key={j} dangerouslySetInnerHTML={{ __html: p }} />
                  ))}
                </div>
              )}
              {sec.codeTitles.length > 0 && (
                <p className="text-xs text-muted">
                  {isEn ? "Templates (6 languages): " : "六语言代码模板："}
                  {sec.codeTitles.join(" · ")}
                </p>
              )}
              {sec.points.length > 0 && (
                <div className="grid gap-3 sm:grid-cols-2">
                  {sec.points.map((pt, j) => (
                    <Card key={j} className="gap-1.5 p-4">
                      <h3 className="text-sm font-semibold">{pt.t}</h3>
                      <p className="hint-text text-sm leading-6 text-muted" dangerouslySetInnerHTML={{ __html: pt.body }} />
                    </Card>
                  ))}
                </div>
              )}
            </section>
          ))}
        </div>
      )}

      {fallback.relatedProblems && fallback.relatedProblems.length > 0 && (
        <section className="flex flex-col gap-3 border-t border-separator pt-6">
          <h2 className="text-lg font-bold">{isEn ? "Related Problems" : "相关热题"}</h2>
          <div className="flex flex-wrap gap-2.5 text-sm">
            {fallback.relatedProblems.map((p) => (
              <NextLink
                key={p.id}
                className="rounded-xl border border-border bg-surface/60 px-3 py-1.5 no-underline transition hover:border-accent hover:text-accent"
                href={localePath(`/p/${p.id}/`, locale)}
              >
                {p.id}. {p.name}
              </NextLink>
            ))}
          </div>
        </section>
      )}

      <nav
        aria-label={isEn ? "Topic navigation" : "专题导航"}
        className="flex flex-wrap items-center justify-between gap-3 border-t border-separator pt-6 text-xs text-muted"
      >
        <div className="flex flex-wrap items-center gap-4">
          {fallback.prev && (
            <NextLink className="no-underline hover:text-accent" href={localePath(`/learn/${fallback.prev.slug}/`, locale)}>
              {isEn ? `← ${fallback.prev.name}` : `← 上一个专题：${fallback.prev.name}`}
            </NextLink>
          )}
          <NextLink className="no-underline hover:text-accent" href={localePath("/learn/", locale)}>
            {isEn ? "All Topics" : "全部基础专题"}
          </NextLink>
          <NextLink className="no-underline hover:text-accent" href={localePath("/", locale)}>
            {isEn ? "Problem List" : "热题 100 列表"}
          </NextLink>
        </div>
        {fallback.next && (
          <NextLink className="no-underline hover:text-accent" href={localePath(`/learn/${fallback.next.slug}/`, locale)}>
            {isEn ? `${fallback.next.name} →` : `下一个专题：${fallback.next.name} →`}
          </NextLink>
        )}
      </nav>
    </article>
  );
}

function Loading({ fallback }: { fallback?: SeoTopicFallback }) {
  if (fallback) {
    return (
      <div className="flex flex-col gap-8 pt-8" aria-busy>
        <TopicFallbackHeader fallback={fallback} />
        <TopicFallbackBody fallback={fallback} />
        <div aria-hidden className="flex items-center gap-3 py-2">
          <Skel className="h-3 w-24" />
          <Skel className="h-3 w-40" />
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-8 pt-8" aria-busy>
      <div className="flex flex-col gap-4">
        <Skel className="h-4 w-36" />
        <Skel className="h-10 w-64 rounded-xl" />
        <Skel className="h-5 w-full max-w-2xl" />
        <Skel className="h-5 w-3/4 max-w-xl" />
      </div>
      <PixelLoader label="LOADING" />
    </div>
  );
}

export function TopicView({ slug, seoFallback }: { slug: string; seoFallback?: SeoTopicFallback }) {
  const locale = useLocale();
  const isEn = locale === "en";
  const { data: d, error, loading } = useApi<TopicDetail>(apiPath(`/api/topic/${slug}`, locale));
  const { ready, statusOf } = useProgress();

  useEffect(() => {
    if (d) {
      document.title = isEn ? topicFullTitleEn(d.topic.name) : topicFullTitleZh(d.topic.name);
    }
  }, [d, isEn]);

  if (loading && !d) return <Loading fallback={seoFallback} />;
  if (!d) {
    if (seoFallback) {
      return (
        <div className="flex flex-col gap-8 pt-8">
          <TopicFallbackHeader fallback={seoFallback} />
          <EmptyState className="rounded-3xl border border-dashed border-border">
            <EmptyState.Header>
              <EmptyState.Title>{isEn ? "Interactive demos and code failed to load" : "专题交互演示与代码加载未完成"}</EmptyState.Title>
              <EmptyState.Description>{error}</EmptyState.Description>
            </EmptyState.Header>
            <EmptyState.Content>
              <NextLink className="text-sm text-accent" href={localePath("/learn/", locale)}>
                {isEn ? "Back to topics" : "回到专题列表"}
              </NextLink>
            </EmptyState.Content>
          </EmptyState>
        </div>
      );
    }
    return (
      <EmptyState className="mt-16 rounded-3xl border border-dashed border-border">
        <EmptyState.Header>
          <EmptyState.Title>{isEn ? "Failed to load topic" : "没能读到这个专题"}</EmptyState.Title>
          <EmptyState.Description>{error}</EmptyState.Description>
        </EmptyState.Header>
        <EmptyState.Content>
          <NextLink className="text-sm text-accent" href={localePath("/learn/", locale)}>
            {isEn ? "Back to topics" : "回到专题列表"}
          </NextLink>
        </EmptyState.Content>
      </EmptyState>
    );
  }

  const t = d.topic, kind = topicKindInfo(t.kind, locale);
  const done = d.problems.filter((p) => ["已通过", "曾通过"].includes(statusOf(p.id))).length;
  const toc = [...t.sections.map((s, i) => ({ id: s.key, label: `${i + 1}. ${s.t}` })), { id: "problems", label: isEn ? "Related Problems" : "相关热题" }];

  return (
    <div className="reveal flex flex-col gap-8 pt-8">
      <div className="flex flex-col gap-4">
        <Breadcrumbs>
          <Breadcrumbs.Item className="no-underline" href={localePath("/learn/", locale)}>
            {isEn ? "Topics" : "基础专题"}
          </Breadcrumbs.Item>
          <Breadcrumbs.Item className="no-underline" href={`${localePath("/learn/", locale)}#${t.kind}`}>
            {kind.label}
          </Breadcrumbs.Item>
        </Breadcrumbs>
        <span className={clsx("font-pixel text-[11px] tracking-[0.2em]", t.kind === "ds" ? "text-accent" : "text-warning")}>
          {kind.en} · {String(t.order).padStart(2, "0")}
        </span>
        <PixelTitle as="h1" cell={3.5} px={16} text={t.name} weight={700} />
        <p className="max-w-3xl text-[15px] leading-7 text-muted">{t.lede}</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
          <span>{isEn ? `${t.sections.length} sections` : `${t.sections.length} 小节`}</span>
          <span>{isEn ? `${t.sections.filter((s) => s.demo).length} demos` : `${t.sections.filter((s) => s.demo).length} 个演示`}</span>
          {d.problems.length > 0 && (
            <a className="no-underline hover:text-accent" href="#problems">
              {isEn
                ? ready ? `${done}/${d.problems.length} related solved` : `${d.problems.length} related problems`
                : ready ? `相关热题做完 ${done}/${d.problems.length}` : `相关热题 ${d.problems.length} 道`}
            </a>
          )}
        </div>
      </div>

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_200px]">
        <div className="flex min-w-0 flex-col gap-14">
          {t.sections.map((sec, i) => (
            <Section key={sec.key} n={i + 1} sec={sec} />
          ))}

          <section className="flex flex-col gap-4">
            <SectionTitle en="practice" id="problems" n={t.sections.length + 1}>
              {isEn ? "Related Problems" : "相关热题"}
            </SectionTitle>
            <p className="text-sm text-muted">
              {isEn ? "Apply what you learned with these classic problems:" : "学完这个专题，可以拿下面这些热题练手。"}
            </p>
            <Related problems={d.problems} />
          </section>

          <nav className="grid gap-3 border-t border-separator pt-6 sm:grid-cols-2">
            {d.prev ? (
              <NextLink className="group flex flex-col gap-1 rounded-2xl border border-border p-4 no-underline transition hover:border-accent" href={localePath(`/learn/${d.prev.slug}/`, locale)}>
                <span className="flex items-center gap-1 text-xs text-muted">
                  <ChevronLeft height={12} width={12} />
                  {isEn ? "Previous topic" : "上一个专题"}
                </span>
                <span className="font-semibold group-hover:text-accent">{d.prev.name}</span>
              </NextLink>
            ) : (
              <span />
            )}
            {d.next && (
              <NextLink className="group flex flex-col items-end gap-1 rounded-2xl border border-border p-4 text-right no-underline transition hover:border-accent" href={localePath(`/learn/${d.next.slug}/`, locale)}>
                <span className="flex items-center gap-1 text-xs text-muted">
                  {isEn ? "Next topic" : "下一个专题"}
                  <ChevronRight height={12} width={12} />
                </span>
                <span className="font-semibold group-hover:text-accent">{d.next.name}</span>
              </NextLink>
            )}
          </nav>
        </div>

        <aside className="hidden lg:block">
          <div className="sticky top-24 flex flex-col gap-1">
            <span className="mb-2 text-xs font-medium uppercase tracking-wider text-muted">{isEn ? "On this page" : "本页"}</span>
            {toc.map((x) => (
              <a key={x.id} className="rounded-lg px-3 py-1.5 text-sm text-muted no-underline transition-colors hover:bg-surface-secondary hover:text-foreground" href={`#${x.id}`}>
                {x.label}
              </a>
            ))}
          </div>
        </aside>
      </div>
    </div>
  );
}

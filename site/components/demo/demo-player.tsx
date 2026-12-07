"use client";

import { Button, Card, Tabs } from "@heroui/react";
import { Segment } from "@heroui-pro/react";
import clsx from "clsx";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { playDemoFx } from "@/components/demo/fx";
import { morphInto } from "@/components/demo/morph";
import { renderViews } from "@/components/demo/render";
import { StepCode } from "@/components/demo/step-code";
import { ChevronLeft, ChevronRight, EyeIcon, HistoryIcon, PlayIcon } from "@/components/icons";
import { LangTabs } from "@/components/lang-picker";
import { PixelIcon } from "@/components/pixel";
import { codeIn, langLabel } from "@/lib/langs";
import { useLocale } from "@/lib/i18n";
import { usePrefs } from "@/lib/prefs";
import type { Demo, DemoMethod, SpecCode } from "@/lib/types";

/** at：这一步对应代码里的哪些标记（tag），播放器按它高亮代码行；facts 第三项可选填变化前的值 */
type Step = { phase: string; msg: string; views: Record<string, unknown>[]; kind?: string; facts?: [string, unknown, unknown?][]; at?: string | string[] };
const hasMarks = (m?: Record<string, number[]>) => !!m && Object.keys(m).length > 0;
const SHOW_CODE_KEY = "hot100:demo-code";
const SPEEDS = [0.75, 1, 1.5] as const;

function stepHasFx(step?: Step): boolean {
  if (!step) return false;
  if (step.facts?.some((f) => f.length >= 3 && f[2] !== undefined && String(f[2]) !== String(f[1]))) return true;
  return step.views.some((v) =>
    (Array.isArray(v.swaps) && v.swaps.length > 0) ||
    (Array.isArray(v.feeds) && v.feeds.length > 0) ||
    (Array.isArray(v.extra) && v.extra.length > 0) ||
    (Array.isArray(v.cutEdges) && v.cutEdges.length > 0) ||
    (Array.isArray(v.animEdges) && v.animEdges.length > 0) ||
    (Array.isArray(v.ghostEdges) && v.ghostEdges.length > 0) ||
    (Array.isArray(v.onEdges) && v.onEdges.length > 0) ||
    Boolean(v.prevNodes) ||
    (Array.isArray(v.items) && v.items.some((x: unknown) => !!x && typeof x === "object" && "prev" in x)) ||
    (Array.isArray(v.rows) && v.rows.some((r: unknown[]) => Array.isArray(r) && r.some((x) => !!x && typeof x === "object" && "prev" in x)))
  );
}
type BuildFn = (args: unknown, snap: (phase: string, msg: string, views: Step["views"], o?: Partial<Step>) => void) => void;

/** 把 spec 里的 build 方法（形如 "build(a, snap) { ... }"）变回函数。来源是自己仓库里的数据。 */
function compile(src: string): BuildFn | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    return new Function(`return { ${src} }`)().build as BuildFn;
  } catch {
    return null;
  }
}

type Input = { args: unknown; note: string; label?: string };

/** 「随机」：数据里是一段自包含的函数源码，调用后返回 { args, note } */
function compileRandom(src: string | null | undefined): (() => Input) | null {
  if (!src) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    return new Function(`return (${src})`)() as () => Input;
  } catch {
    return null;
  }
}

function runSteps(build: BuildFn, args: unknown): Step[] {
  const steps: Step[] = [];
  try {
    build(JSON.parse(JSON.stringify(args)), (phase, msg, views, o) => steps.push({ phase, msg, views, ...(o || {}) }));
  } catch (e) {
    steps.push({ phase: "出错了", msg: String(e), views: [], kind: "warn" });
  }
  return steps;
}

const PauseIcon = () => (
  <svg fill="currentColor" height={16} viewBox="0 0 16 16" width={16}>
    <rect height="10" rx="1" width="3" x="4" y="3" />
    <rect height="10" rx="1" width="3" x="9" y="3" />
  </svg>
);

/**
 * codes：这道题（或专题这一节）的所有代码；演示的每种解法用 method.code 指到其中一段。
 * codeRevealed：题目页上题解还没点开时是 false，这一步的代码也盖上遮罩（看得到高亮在哪几行，看不清代码）；
 * onRevealCode 点开它，题解区也一起点开。不传就是直接显示（专题页没有剧透的问题）。
 */
export function DemoPlayer({ demo, codes = [], codeRevealed = true, onRevealCode }: { demo: Demo; codes?: SpecCode[]; codeRevealed?: boolean; onRevealCode?: () => void }) {
  const isEn = useLocale() === "en";
  // 多种解法共用同一组输入，切换解法时输入不变、从第 0 步重新播放
  const methods: DemoMethod[] = demo.methods?.length ? demo.methods : [{ t: "", note: null, legend: demo.legend, build: demo.build }];
  const [mi, setMi] = useState(0);
  const method = methods[Math.min(mi, methods.length - 1)];

  // 这种解法对应的代码：只在代码带步骤标记时显示。语言按用户的常用语言来，只列带标记的那些
  const { langs: prefLangs } = usePrefs();
  const entry = method.code ? codes.find((c) => c.key === method.code) : undefined;
  const codeLangs = useMemo(() => {
    if (!entry || !hasMarks(entry.marks)) return [];
    const mine = prefLangs.filter((l) => hasMarks(codeIn(entry, l)?.marks));
    return mine.length ? mine : ["python"];
  }, [entry, prefLangs]);
  const [picked, setPicked] = useState<string | null>(null);
  const lang = picked && codeLangs.includes(picked) ? picked : codeLangs[0];
  const text = entry && lang ? codeIn(entry, lang) : null;
  const [showCode, setShowCode] = useState(true);
  useEffect(() => {
    try { if (localStorage.getItem(SHOW_CODE_KEY) === "0") setShowCode(false); } catch { /* 读不了就默认显示 */ }
  }, []);
  const toggleCode = () => {
    setShowCode((v) => {
      try { localStorage.setItem(SHOW_CODE_KEY, v ? "0" : "1"); } catch { /* 存不了就只在这次访问里生效 */ }
      return !v;
    });
  };
  const build = useMemo(() => compile(method.build), [method.build]);
  const random = useMemo(() => compileRandom(demo.random), [demo.random]);
  // sel 是预设的下标，或者 "random"
  const [sel, setSel] = useState("0");
  const [rolled, setRolled] = useState<Input | null>(null);
  const input: Input | null = sel === "random" ? rolled : demo.presets[Number(sel)] ?? null;
  const steps = useMemo(() => (build && input ? runSteps(build, input.args) : []), [build, input]);
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(1);
  const [replayTick, setReplayTick] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speed = SPEEDS[speedIdx];

  const last = Math.max(0, steps.length - 1);
  const go = useCallback((i: number) => setIdx(Math.max(0, Math.min(last, i))), [last]);

  const reroll = () => {
    if (!random) return;
    try {
      setRolled(random());
      setSel("random");
    } catch {
      /* 随机输入生成失败就留在当前示例 */
    }
  };

  useEffect(() => {
    setIdx(0);
    setPlaying(false);
  }, [input, build]);

  useEffect(() => {
    if (!playing) return;
    const cur = steps[Math.min(idx, last)];
    const hasMorph = !!cur?.views?.some((v) => Boolean(v.prevNodes));
    const delay = Math.round((hasMorph ? 1950 : stepHasFx(cur) ? 1450 : 1050) / speed);
    timer.current = setTimeout(() => {
      if (idx >= last) {
        setPlaying(false);
      } else {
        setIdx((i) => Math.min(last, i + 1));
      }
    }, delay);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [playing, idx, last, speed, steps]);

  const togglePlay = () => {
    if (playing) return setPlaying(false);
    if (idx >= last) setIdx(0);
    setPlaying(true);
  };

  const replayStep = useCallback(() => {
    setPlaying(false);
    setReplayTick((t) => t + 1);
  }, []);

  // 每一步的图是 render.ts 拼的一段 HTML。不整段换 innerHTML（每步整张图重新淡入、闪一下，格子的颜色过渡也不生效，
  // 横向滚动还会回到开头），而是用 morphInto 把现有的 DOM 原地改成新的样子：没变的不动，变色的格子走 CSS 过渡，
  // .dm-scroll 还是原来那个元素，滚动位置自然保留。换了输入或解法时才把横向滚动放回开头。
  // 每次渲染都检查一遍：容器被重新挂载（比如收起代码面板时布局变了）时 HTML 没变也要重新写进去。
  const viewsHtml = steps.length ? renderViews(steps[Math.min(idx, last)].views) : "";
  const viewsRef = useRef<HTMLDivElement>(null);
  const shown = useRef<{ el: HTMLElement | null; html: string; steps: Step[] | null; replay: number }>({ el: null, html: "", steps: null, replay: 0 });
  useLayoutEffect(() => {
    const el = viewsRef.current;
    const prev = shown.current;
    if (!el || (prev.el === el && prev.html === viewsHtml && prev.replay === replayTick)) return;
    if (prev.el !== el || prev.html !== viewsHtml) {
      morphInto(el, viewsHtml);
      if (prev.el === el && prev.steps !== steps) {
        el.querySelectorAll<HTMLElement>(".dm-scroll").forEach((x) => { x.scrollLeft = 0; x.scrollTop = 0; });
      }
    }
    playDemoFx(el);
    shown.current = { el, html: viewsHtml, steps, replay: replayTick };
  });

  if (!build || !steps.length) return <p className="text-sm text-muted">这道题的演示加载失败了。</p>;
  const s = steps[Math.min(idx, last)];
  // 这一步对应的代码行：at 里的每个标记在当前语言里标了哪些行
  const active = text ? (s.at == null ? [] : [s.at].flat()).flatMap((t) => text.marks?.[t] ?? []) : [];

  // 「这一步的代码」：展开时单独一栏（够宽时在左边，和右边的演示一样高，代码在栏里滚），收起时只剩一行标题放在讲解下面
  const wideCode = !!text && showCode;
  const codeHead = text && (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <button
        aria-expanded={showCode}
        className="font-pixel inline-flex items-center gap-1.5 rounded-md text-[11px] tracking-wider text-muted outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent"
        type="button"
        onClick={toggleCode}
      >
        <span aria-hidden className={clsx("inline-block transition-transform", showCode ? "rotate-90" : "")}>▸</span>
        {isEn ? "Code for this step" : "这一步的代码"}{codeLangs.length < 2 && ` · ${langLabel(lang)}`}
      </button>
      {showCode && <LangTabs label={isEn ? "Code language" : "代码的语言"} langs={codeLangs} value={lang} onChange={setPicked} />}
    </div>
  );
  const fill = "@3xl:max-h-none @3xl:min-h-0 @3xl:flex-1";
  const codeBody = text && showCode && (codeRevealed ? (
    <StepCode active={active} className={fill} code={text.code} lang={lang} />
  ) : (
    <div className={clsx("relative overflow-hidden rounded-2xl", "@3xl:flex @3xl:min-h-0 @3xl:flex-1 @3xl:flex-col")}>
      <div aria-hidden className="pointer-events-none select-none blur-[5px] @3xl:flex @3xl:min-h-0 @3xl:flex-1 @3xl:flex-col">
        <StepCode active={active} className={fill} code={text.code} lang={lang} />
      </div>
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/30">
        <span className="font-pixel text-[11px] tracking-widest text-muted">SPOILER</span>
        <Button size="sm" onPress={onRevealCode}>
          <EyeIcon />
          {isEn ? "Reveal Code" : "查看代码"}
        </Button>
        <span className="text-xs text-muted">{isEn ? "Also unlocks the solutions section" : "和题解里的代码一起显示"}</span>
      </div>
    </div>
  ));

  return (
    // 按演示自己有多宽排（不看屏幕）：放在题目页、写代码布局的弹出面板、单独打开的页面里都一样
    <div className="@container flex flex-col gap-4">
      {methods.length > 1 && (
        <div className="flex flex-col gap-2">
          <Tabs className="w-full" selectedKey={String(mi)} onSelectionChange={(k) => setMi(Number(k))}>
            <Tabs.ListContainer className="max-w-full overflow-x-auto">
              <Tabs.List aria-label={isEn ? "Select approach" : "选择解法"}>
                {methods.map((m, i) => (
                  <Tabs.Tab key={i} id={String(i)}>
                    {m.t}
                    <Tabs.Indicator />
                  </Tabs.Tab>
                ))}
              </Tabs.List>
            </Tabs.ListContainer>
          </Tabs>
          {method.note && <p className="hint-text text-sm leading-6 text-muted" dangerouslySetInnerHTML={{ __html: method.note }} />}
        </div>
      )}
      {/*
        够宽（≥ 48rem）且代码展开：左边上面是演示、下面紧跟着讲解，右边代码单独一栏；两栏一样高（代码那栏不撑高度，代码在栏里滚）。
        窄的时候、或者代码收起：演示、讲解、代码从上往下排。
      */}
      <div
        className={clsx("demo grid gap-5 outline-none", wideCode && "@3xl:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)]")}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") {
            setPlaying(false);
            go(idx + 1);
          } else if (e.key === "ArrowLeft") {
            setPlaying(false);
            go(idx - 1);
          } else if (e.key === " ") {
            e.preventDefault();
            togglePlay();
          } else if (e.key === "r" || e.key === "R") {
            e.preventDefault();
            replayStep();
          }
        }}
      >
        {wideCode && (
          // 代码这一栏：窄的时候排在最后；够宽时在右边，绝对定位撑满这一格，高度跟着左边的演示走
          <div className="order-last flex min-w-0 flex-col gap-2 @3xl:relative @3xl:min-h-[22rem]">
            <div className="flex min-h-0 flex-col gap-2 @3xl:absolute @3xl:inset-0">
              {codeHead}
              {codeBody}
            </div>
          </div>
        )}
        <div className="flex min-w-0 flex-col gap-5">
        <Card className="min-w-0 gap-4 p-4 sm:p-5">
          {(demo.presets.length > 1 || random) && (
            <div className="flex flex-wrap items-center gap-2">
              <Segment
                aria-label={isEn ? "Select preset" : "选择示例"}
                className="max-w-full overflow-x-auto"
                selectedKey={sel}
                size="sm"
                onSelectionChange={(k) => (String(k) === "random" ? reroll() : setSel(String(k)))}
              >
                {demo.presets.map((p, i) => (
                  <Segment.Item key={i} id={String(i)}>
                    {p.label}
                  </Segment.Item>
                ))}
                {random ? (
                  <Segment.Item key="random" id="random">
                    {isEn ? "Random" : "随机"}
                  </Segment.Item>
                ) : null}
              </Segment>
              {sel === "random" && (
                <Button size="sm" variant="ghost" onPress={reroll}>
                  <PixelIcon cell={2} name="dice" />
                  {isEn ? "New Input" : "换一组"}
                </Button>
              )}
            </div>
          )}
          {input?.note && (
            <div className="font-mono text-xs text-muted [overflow-wrap:anywhere]">
              {sel === "random" && <span className="font-pixel me-2 text-[10px] tracking-wider text-accent">RANDOM</span>}
              {input.note}
            </div>
          )}
          <div ref={viewsRef} className="dm-views" />
          <div className="flex flex-col gap-3 border-t border-separator pt-4">
            {/* 手机窄屏与桌面临界宽度下始终保持单行不换行，辅助按钮在窄容器中仅显示图标，倍速按钮放在进度条右侧 */}
            <div className="flex flex-nowrap items-center gap-1.5 @md:gap-2">
              <Button className="shrink-0 px-2 text-xs @md:px-3 @md:text-sm" size="sm" variant="ghost" onPress={() => { setPlaying(false); go(0); }}>
                {isEn ? "Reset" : "重置"}
              </Button>
              <Button isDisabled={idx === 0} className="shrink-0 gap-1 px-2.5 text-xs @md:px-3 @md:text-sm" size="sm" variant="secondary" onPress={() => { setPlaying(false); go(idx - 1); }}>
                <ChevronLeft />
                {isEn ? "Prev" : "上一步"}
              </Button>
              <Button isDisabled={idx >= last} className="shrink-0 gap-1 px-2.5 text-xs @md:px-3 @md:text-sm" size="sm" onPress={() => { setPlaying(false); go(idx + 1); }}>
                {isEn ? "Next" : "下一步"}
                <ChevronRight />
              </Button>
              <div className="ms-auto flex shrink-0 items-center gap-1.5">
                <Button
                  aria-label={isEn ? "Replay step transition (R)" : "重播本步过渡动画 (R)"}
                  className="shrink-0 px-2 @lg:px-3"
                  size="sm"
                  variant={stepHasFx(s) ? "secondary" : "ghost"}
                  onPress={replayStep}
                >
                  <HistoryIcon />
                  <span className="hidden @lg:inline">{isEn ? "Replay" : "重播本步"}</span>
                </Button>
                <Button isIconOnly aria-label={isEn ? (playing ? "Pause" : "Auto play") : (playing ? "暂停" : "自动播放")} className="shrink-0" size="sm" variant="outline" onPress={togglePlay}>
                  {playing ? <PauseIcon /> : <PlayIcon />}
                </Button>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <input
                aria-label={isEn ? "Step" : "步骤"}
                className="dm-range min-w-0 flex-1"
                max={last}
                min={0}
                type="range"
                value={idx}
                onChange={(e) => { setPlaying(false); go(Number(e.target.value)); }}
              />
              <Button
                aria-label={isEn ? `Playback speed (${speed}x)` : `切换自动播放速度，当前 ${speed} 倍`}
                className="h-6 min-w-0 shrink-0 px-1.5 font-mono text-[11px] text-muted tabular-nums"
                size="sm"
                variant="ghost"
                onPress={() => setSpeedIdx((i) => (i + 1) % SPEEDS.length)}
              >
                {speed}×
              </Button>
              <span className="font-pixel w-12 shrink-0 text-right text-[11px] text-muted tabular-nums">
                {idx}/{last}
              </span>
            </div>
            {/* 像素进度条：每一步一个格子 */}
            {steps.length <= 120 && (
              <div aria-hidden className="flex flex-wrap gap-[3px]">
                {steps.map((st, i) => (
                  <button
                    key={i}
                    className={clsx(
                      "size-[7px] rounded-[2px] transition-colors",
                      i === idx ? "bg-accent" : i < idx ? (st.kind === "warn" ? "bg-warning/60" : "bg-accent/35") : "bg-foreground/10",
                    )}
                    tabIndex={-1}
                    type="button"
                    onClick={() => { setPlaying(false); go(i); }}
                  />
                ))}
              </div>
            )}
          </div>
        </Card>

        <div className="flex min-w-0 flex-col gap-4" aria-live="polite">
          {s.facts && s.facts.length > 0 && (
            <div className="grid grid-cols-[repeat(auto-fit,minmax(92px,1fr))] gap-3 border-b border-separator pb-4">
              {s.facts.map(([k, v, prev]) => (
                <div key={k} className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-xs text-muted">{k}</span>
                  <span className={clsx("flex flex-wrap items-baseline gap-1 font-bold text-accent [overflow-wrap:anywhere]", String(v).length > 6 ? "font-mono text-sm" : "text-2xl")}>
                    {prev !== undefined && String(prev) !== String(v) && (
                      <span className="font-mono text-xs font-normal text-muted line-through">{String(prev)}</span>
                    )}
                    {prev !== undefined && String(prev) !== String(v) && (
                      <span aria-hidden className="font-mono text-xs font-normal text-muted">→</span>
                    )}
                    <span>{String(v)}</span>
                  </span>
                </div>
              ))}
            </div>
          )}
          <span
            className={clsx(
              "font-pixel self-start rounded-md px-2.5 py-0.5 text-[11px] tracking-wider",
              s.kind === "ok" ? "bg-success/15 text-success" : s.kind === "warn" ? "bg-warning/15 text-warning" : "bg-accent/10 text-accent",
            )}
          >
            {s.phase}
          </span>
          <p key={`${sel}-${mi}-${idx}`} className="dm-msg min-h-[3.5em] text-base leading-7" dangerouslySetInnerHTML={{ __html: s.msg }} />
          {/* 代码收起时，「这一步的代码」那一行留在讲解下面，点开后代码单独成一栏 */}
          {text && !showCode && codeHead}
          {method.legend.length > 0 && (
            <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-muted">
              {method.legend.map(([cls, t]) => (
                <span key={cls + t} className="inline-flex items-center gap-1.5">
                  <i className={clsx("dm-sw", `r-${cls}`)} />
                  {t}
                </span>
              ))}
            </div>
          )}
          <span className="hidden text-[11px] text-muted lg:block">
            {isEn ? "Click the demo area, then use ← → to step, Space to play/pause, R to replay." : "点一下演示区域后，可以用 ← → 切换步骤，空格播放 / 暂停，R 键重播本步动画。"}
          </span>
        </div>
        </div>
      </div>
    </div>
  );
}

import { inter, jetbrainsMono, silkscreen } from "@/app/fonts";
import { Providers } from "@/app/providers";
import { OverlayScrollbar } from "@/components/overlay-scrollbar";
import { SiteHeader } from "@/components/site-header";
import type { Locale } from "@/lib/i18n";

export function RootShell({ locale, children }: { locale: Locale; children: React.ReactNode }) {
  const isEn = locale === "en";
  return (
    <html
      suppressHydrationWarning
      className={`${inter.variable} ${jetbrainsMono.variable} ${silkscreen.variable}`}
      lang={isEn ? "en" : "zh-CN"}
    >
      <head>
        {/* 题目页的练习区默认收起（右边一个像素把手，见 practice/workbench.tsx）；用户展开过、或者拖过宽度：首屏前就标上，页面直接按上次的样子画，不会先按默认画再跳 */}
        <script
          dangerouslySetInnerHTML={{
            __html: `var h=document.documentElement;h.dataset.practice="closed";try{if(localStorage.getItem("hot100:practice:dock")==="open")h.dataset.practice="open";var w=Number(localStorage.getItem("hot100:practice:dock-size"));if(w>=0.15&&w<=0.8)h.style.setProperty("--practice-dock",String(w))}catch(e){}`,
          }}
        />
      </head>
      <body className="min-h-screen font-sans text-foreground antialiased">
        <Providers locale={locale}>
          <SiteHeader />
          <main className="mx-auto w-full max-w-6xl px-4 pb-24 sm:px-6">{children}</main>
          <footer className="border-t border-separator bg-background/80 py-8 text-center text-xs text-muted backdrop-blur">
            <span className="font-pixel me-2 text-[11px] tracking-wider">EOF</span>
            {isEn
              ? "CodingDance · Interactive Algorithm Visualizations & Multi-Language Practice"
              : "题面来自力扣，版权归力扣所有 · 数据实时读取自刷题仓库"}
          </footer>
          <OverlayScrollbar />
        </Providers>
      </body>
    </html>
  );
}

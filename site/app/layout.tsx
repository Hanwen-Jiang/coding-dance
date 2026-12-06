import "@/styles/globals.css";

import type { Metadata, Viewport } from "next";

import { inter, jetbrainsMono, silkscreen } from "./fonts";
import { Providers } from "./providers";
import { OverlayScrollbar } from "@/components/overlay-scrollbar";
import { SiteHeader } from "@/components/site-header";
import { OG_IMAGE_URL, SITE_DEFAULT_TITLE, SITE_DESCRIPTION, SITE_NAME, SITE_URL } from "@/lib/seo-data";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  applicationName: SITE_NAME,
  title: { default: SITE_DEFAULT_TITLE, template: `%s · ${SITE_NAME}` },
  description: SITE_DESCRIPTION,
  keywords: [
    "CodingDance",
    "算法动画演示",
    "数据结构与算法",
    "在线刷题",
    "交互式算法学习",
    "多语言题解",
    "在线代码调试",
    "Python题解",
    "Java题解",
    "C++题解",
    "Go题解",
    "热题100",
  ],
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/favicon.svg", type: "image/svg+xml" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  openGraph: {
    type: "website",
    locale: "zh_CN",
    siteName: SITE_NAME,
    title: SITE_DEFAULT_TITLE,
    description: SITE_DESCRIPTION,
    images: [{ url: OG_IMAGE_URL, width: 1200, height: 630, alt: SITE_DEFAULT_TITLE }],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_DEFAULT_TITLE,
    description: SITE_DESCRIPTION,
    images: [OG_IMAGE_URL],
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "white" },
    { media: "(prefers-color-scheme: dark)", color: "black" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // 字体变量要定义在 <html> 上：globals.css 的 --font-sans / --font-mono 也定义在 :root，引用它们
    <html suppressHydrationWarning className={`${inter.variable} ${jetbrainsMono.variable} ${silkscreen.variable}`} lang="zh-CN">
      <head>
        {/* 题目页的练习区默认收起（右边一个像素把手，见 practice/workbench.tsx）；用户展开过、或者拖过宽度：首屏前就标上，页面直接按上次的样子画，不会先按默认画再跳 */}
        <script dangerouslySetInnerHTML={{ __html: `var h=document.documentElement;h.dataset.practice="closed";try{if(localStorage.getItem("hot100:practice:dock")==="open")h.dataset.practice="open";var w=Number(localStorage.getItem("hot100:practice:dock-size"));if(w>=0.15&&w<=0.8)h.style.setProperty("--practice-dock",String(w))}catch(e){}` }} />
      </head>
      <body className="min-h-screen font-sans text-foreground antialiased">
        <Providers>
          <SiteHeader />
          <main className="mx-auto w-full max-w-6xl px-4 pb-24 sm:px-6">{children}</main>
          <footer className="border-t border-separator bg-background/80 py-8 text-center text-xs text-muted backdrop-blur">
            <span className="font-pixel me-2 text-[11px] tracking-wider">EOF</span>
            题面来自力扣，版权归力扣所有 · 数据实时读取自刷题仓库
          </footer>
          <OverlayScrollbar />
        </Providers>
      </body>
    </html>
  );
}

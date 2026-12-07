import NextLink from "next/link";

export default function NotFound() {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center gap-4 py-24 text-center">
      <span className="font-pixel text-xs tracking-[0.2em] text-muted">404 · NOT FOUND</span>
      <h1 className="text-2xl font-bold">页面不存在</h1>
      <p className="text-sm text-muted">你访问的页面可能已移动或尚未收录。</p>
      <div className="flex items-center gap-4 pt-2 text-sm">
        <NextLink className="text-accent no-underline hover:underline" href="/">
          回到中文首页
        </NextLink>
        <NextLink className="text-accent no-underline hover:underline" href="/en/">
          English Home
        </NextLink>
      </div>
    </div>
  );
}

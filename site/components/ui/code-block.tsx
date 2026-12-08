"use client";

import clsx from "clsx";
import { useEffect, useState, type ReactNode } from "react";

const htmlCache = new Map<string, string>();
const MAX_CACHE = 400;

function cacheSet(key: string, value: string) {
  if (htmlCache.size >= MAX_CACHE) {
    const first = htmlCache.keys().next().value;
    if (first !== undefined) htmlCache.delete(first);
  }
  htmlCache.set(key, value);
}

function CodeBlockRoot({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={clsx("code-block", className)} data-slot="code-block">
      {children}
    </div>
  );
}

function CodeBlockHeader({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={clsx("code-block__header", className)} data-slot="code-block-header">
      {children}
    </div>
  );
}

function CodeBlockCopyButton({
  code,
  className,
  "aria-label": ariaLabel = "Copy code",
}: {
  code: string;
  className?: string;
  "aria-label"?: string;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(t);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      return;
    } catch {
      /* 无 Clipboard API 权限时回退到临时文本框复制 */
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = code;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      if (document.execCommand("copy")) setCopied(true);
      document.body.removeChild(ta);
    } catch {
      /* 某些无剪贴板权限环境静默失败 */
    }
  };

  return (
    <button
      aria-label={copied ? "Copied" : ariaLabel}
      className={clsx(
        "button button--ghost button--sm button--icon-only code-block__copy-button",
        copied && "text-success",
        className,
      )}
      data-copied={copied ? "true" : undefined}
      data-slot="code-block-copy-button"
      title={copied ? "已复制" : ariaLabel}
      type="button"
      onClick={copy}
    >
      {copied ? (
        <svg aria-hidden fill="none" height="14" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" viewBox="0 0 24 24" width="14">
          <path d="M20 6 9 17l-5-5" />
        </svg>
      ) : (
        <svg aria-hidden fill="none" height="14" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.9" viewBox="0 0 24 24" width="14">
          <rect height="14" rx="2" width="14" x="8" y="8" />
          <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
        </svg>
      )}
    </button>
  );
}

function CodeBlockCode({
  code,
  language = "plaintext",
  className,
}: {
  code: string;
  language?: string;
  theme?: string;
  className?: string;
}) {
  const cacheKey = `${language}\0${code}`;
  const [html, setHtml] = useState<string | null>(() => htmlCache.get(cacheKey) ?? null);

  useEffect(() => {
    const hit = htmlCache.get(cacheKey);
    if (hit) {
      setHtml(hit);
      return;
    }
    let alive = true;
    import("shiki")
      .then(async ({ codeToHtml }) => {
        const opts = { themes: { light: "github-light", dark: "github-dark" }, defaultColor: false as const };
        let rendered: string;
        try {
          rendered = await codeToHtml(code, { lang: language, ...opts });
        } catch {
          rendered = await codeToHtml(code, { lang: "text", ...opts });
        }
        cacheSet(cacheKey, rendered);
        if (alive) setHtml(rendered);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [cacheKey, code, language]);

  return (
    <div className={clsx("code-block__code", className)} data-slot="code-block-code">
      {html ? (
        <div dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <pre className="shiki">
          <code>{code}</code>
        </pre>
      )}
    </div>
  );
}

export const CodeBlock = Object.assign(CodeBlockRoot, {
  Header: CodeBlockHeader,
  CopyButton: CodeBlockCopyButton,
  Code: CodeBlockCode,
});

"use client";

import { Button } from "@heroui/react";
import clsx from "clsx";
import { AnimatePresence, LazyMotion, domAnimation, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { BundledLanguage, ThemedToken, TokensResult } from "shiki";

const tokenCache = new Map<string, TokensResult>();
const MAX_CACHE = 400;

function cacheSet(key: string, value: TokensResult) {
  if (tokenCache.size >= MAX_CACHE) {
    const first = tokenCache.keys().next().value;
    if (first !== undefined) tokenCache.delete(first);
  }
  tokenCache.set(key, value);
}

function toCamelProp(key: string): string {
  const clean = key.trim();
  if (clean.startsWith("--")) return clean;
  return clean.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

function parseInlineStyle(styleStr: string | false | undefined): CSSProperties | undefined {
  if (!styleStr) return undefined;
  const out: Record<string, string> = {};
  for (const part of styleStr.split(";")) {
    const idx = part.indexOf(":");
    if (idx < 1) continue;
    const key = toCamelProp(part.slice(0, idx));
    const val = part.slice(idx + 1).trim();
    if (key && val) out[key] = val;
  }
  return out as CSSProperties;
}

function tokenStyle(tok: ThemedToken): CSSProperties {
  const style: Record<string, string> = {};
  if (tok.color) style.color = tok.color;
  if (tok.bgColor) style.backgroundColor = tok.bgColor;
  if (tok.fontStyle) {
    if (tok.fontStyle & 1) style.fontStyle = "italic";
    if (tok.fontStyle & 2) style.fontWeight = "bold";
    const dec: string[] = [];
    if (tok.fontStyle & 4) dec.push("underline");
    if (tok.fontStyle & 8) dec.push("line-through");
    if (dec.length) style.textDecoration = dec.join(" ");
  }
  if (tok.htmlStyle) {
    for (const [k, v] of Object.entries(tok.htmlStyle)) {
      if (v) style[toCamelProp(k)] = v;
    }
  }
  return style as CSSProperties;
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
  const timerRef = useRef<number | null>(null);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const markCopied = () => {
    setCopied(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setCopied(false);
      timerRef.current = null;
    }, 2000);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      markCopied();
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
      if (document.execCommand("copy")) markCopied();
      document.body.removeChild(ta);
    } catch {
      /* 某些无剪贴板权限环境静默失败 */
    }
  };

  const motionProps = reducedMotion
    ? {
        initial: { opacity: 0 },
        animate: { opacity: 1 },
        exit: { opacity: 0 },
        transition: { duration: 0.12 },
      }
    : {
        initial: { filter: "blur(4px)", opacity: 0, scale: 0.25 },
        animate: { filter: "blur(0px)", opacity: 1, scale: 1 },
        exit: { filter: "blur(4px)", opacity: 0, scale: 0.25 },
        transition: { bounce: 0, duration: 0.3, type: "spring" as const },
      };

  return (
    <Button
      isIconOnly
      aria-label={ariaLabel}
      className={clsx("code-block__copy-button", className)}
      data-slot="code-block-copy-button"
      size="sm"
      variant="ghost"
      onPress={() => {
        void copy();
      }}
    >
      <LazyMotion features={domAnimation}>
        <AnimatePresence initial={false} mode="popLayout">
          <m.span
            key={copied ? "check" : "copy"}
            className="flex size-3.5 items-center justify-center"
            data-slot="code-block-copy-button-icon-motion"
            {...motionProps}
          >
            {copied ? (
              <svg aria-hidden className="size-3" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" viewBox="0 0 24 24">
                <path d="M20 6 9 17l-5-5" />
              </svg>
            ) : (
              <svg aria-hidden className="size-3" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.9" viewBox="0 0 24 24">
                <rect height="14" rx="2" width="14" x="8" y="8" />
                <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
              </svg>
            )}
          </m.span>
        </AnimatePresence>
      </LazyMotion>
    </Button>
  );
}

function CodeBlockCode({
  code,
  language = "plaintext",
  theme,
  darkTheme,
  className,
}: {
  code: string;
  language?: string;
  theme?: string;
  darkTheme?: string;
  className?: string;
}) {
  const light = theme ?? "github-light";
  const dark = darkTheme ?? (theme ? undefined : "github-dark");
  const cacheKey = `${language}:${light}:${dark ?? "none"}:${code}`;
  const [state, setState] = useState<{ key: string; result: TokensResult } | null>(() => {
    const hit = tokenCache.get(cacheKey);
    return hit ? { key: cacheKey, result: hit } : null;
  });

  useEffect(() => {
    if (!code) {
      setState(null);
      return;
    }
    const hit = tokenCache.get(cacheKey);
    if (hit) {
      setState({ key: cacheKey, result: hit });
      return;
    }
    let alive = true;
    import("shiki")
      .then(async ({ codeToTokens }) => {
        const opts = dark ? { defaultColor: false as const, themes: { dark, light } } : { theme: light };
        let res: TokensResult;
        try {
          res = await codeToTokens(code, { lang: language as BundledLanguage, ...opts });
        } catch {
          res = await codeToTokens(code, { lang: "text", ...opts });
        }
        cacheSet(cacheKey, res);
        if (alive) setState({ key: cacheKey, result: res });
      })
      .catch(() => {
        if (alive) setState(null);
      });
    return () => {
      alive = false;
    };
  }, [cacheKey, code, dark, language, light]);

  if (state?.key === cacheKey) {
    const { result } = state;
    return (
      <div className={clsx("code-block__code", className)} data-slot="code-block-code">
        <pre className={clsx("shiki", result.themeName)} style={parseInlineStyle(result.rootStyle)} tabIndex={0}>
          <code>
            {result.tokens.map((line, i) => (
              <span key={i} className="line">
                {line.map((tok, j) => (
                  <span key={`${tok.offset}-${j}`} style={tokenStyle(tok)}>
                    {tok.content}
                  </span>
                ))}
                {i < result.tokens.length - 1 ? "\n" : null}
              </span>
            ))}
          </code>
        </pre>
      </div>
    );
  }

  return (
    <div className={clsx("code-block__code", className)} data-slot="code-block-code">
      <pre tabIndex={0}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

export const CodeBlock = Object.assign(CodeBlockRoot, {
  Header: CodeBlockHeader,
  CopyButton: CodeBlockCopyButton,
  Code: CodeBlockCode,
});

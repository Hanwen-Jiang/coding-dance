"use client";

import { CodeBlock } from "@/components/ui";

const SHIKI_LANG: Record<string, string> = {
  python: "python", java: "java", go: "go", cpp: "cpp", c: "c", javascript: "javascript", typescript: "typescript",
  rust: "rust", kotlin: "kotlin", swift: "swift", csharp: "csharp", ruby: "ruby", php: "php", scala: "scala", dart: "dart",
};

export function CodePanel({ code, lang, label }: { code: string; lang: string; label: string }) {
  return (
    <CodeBlock className="code-scroll">
      <CodeBlock.Header>
        <span className="font-mono text-xs uppercase tracking-wide text-muted">{label}</span>
        <CodeBlock.CopyButton aria-label="复制代码" code={code} />
      </CodeBlock.Header>
      <CodeBlock.Code code={code} language={SHIKI_LANG[lang] ?? "plaintext"} />
    </CodeBlock>
  );
}

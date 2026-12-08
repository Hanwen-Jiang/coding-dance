"use client";

import clsx from "clsx";

export type BuddyMood = "idle" | "thinking" | "curious" | "celebrate";

/**
 * 站点像素风格的小舞 AI 伴学伙伴头像（8×8 SVG 像素矩阵）。
 * 根据状态切换表情：idle（微笑）、thinking（运算波纹）、curious（提问眨眼）、celebrate（AC 开心）。
 */
export function BuddyAvatar({ mood = "idle", size = 24 }: { mood?: BuddyMood; size?: number }) {
  const accentFill = mood === "celebrate" ? "var(--success)" : mood === "curious" ? "var(--warning)" : "var(--accent)";
  return (
    <span
      aria-hidden
      className={clsx(
        "relative grid shrink-0 place-items-center rounded-lg border border-border bg-surface shadow-xs",
        mood === "thinking" && "animate-pulse",
      )}
      style={{ width: size + 6, height: size + 6 }}
    >
      <svg height={size} viewBox="0 0 8 8" width={size}>
        {/* 天线 */}
        <rect fill={accentFill} height="1" rx="0.2" width="1" x="3.5" y="0.4" />
        {/* 头部方框 */}
        <rect fill="var(--surface-secondary)" height="5.4" rx="1.2" stroke="var(--border)" strokeWidth="0.6" width="6.4" x="0.8" y="1.7" />
        {/* 像素眼睛 */}
        {mood === "celebrate" ? (
          <>
            <path d="M2.2 4.2 2.8 3.6 3.4 4.2" fill="none" stroke={accentFill} strokeLinecap="round" strokeWidth="0.65" />
            <path d="M4.6 4.2 5.2 3.6 5.8 4.2" fill="none" stroke={accentFill} strokeLinecap="round" strokeWidth="0.65" />
          </>
        ) : mood === "thinking" ? (
          <>
            <rect fill={accentFill} height="0.9" rx="0.2" width="1.1" x="2.1" y="3.6" />
            <rect fill={accentFill} height="0.9" rx="0.2" width="1.1" x="4.8" y="3.6" />
          </>
        ) : (
          <>
            <rect fill={accentFill} height="1.1" rx="0.25" width="1.1" x="2.2" y="3.5" />
            <rect fill={accentFill} height={mood === "curious" ? "0.7" : "1.1"} rx="0.25" width="1.1" x="4.7" y={mood === "curious" ? "3.8" : "3.5"} />
          </>
        )}
        {/* 嘴 */}
        <rect
          fill="var(--foreground)"
          height="0.55"
          opacity="0.7"
          rx="0.2"
          width={mood === "celebrate" ? "2.4" : "1.6"}
          x={mood === "celebrate" ? "2.8" : "3.2"}
          y="5.35"
        />
      </svg>
    </span>
  );
}

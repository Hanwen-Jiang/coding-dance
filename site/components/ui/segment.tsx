"use client";

import clsx from "clsx";
import {
  Children,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

export type SegmentSize = "sm" | "md" | "lg";
export type SegmentVariant = "default" | "ghost";

interface SegmentCtx {
  selectedKey: string | undefined;
  size: SegmentSize;
  variant: SegmentVariant;
  select: (id: string) => void;
  focusRelative: (currentId: string, delta: number | "first" | "last") => void;
  register: (id: string, el: HTMLButtonElement | null) => void;
}

const Ctx = createContext<SegmentCtx | null>(null);

export interface SegmentProps {
  "aria-label"?: string;
  "aria-labelledby"?: string;
  className?: string;
  selectedKey?: string;
  defaultSelectedKey?: string;
  size?: SegmentSize;
  variant?: SegmentVariant;
  onSelectionChange?: (key: string) => void;
  children: ReactNode;
}

export interface SegmentItemProps {
  id: string;
  isDisabled?: boolean;
  className?: string;
  children: ReactNode;
}

function collectEnabledIds(children: ReactNode): string[] {
  const ids: string[] = [];
  Children.forEach(children, (child) => {
    if (!isValidElement<SegmentItemProps>(child)) return;
    if (child.props?.id != null && !child.props.isDisabled) {
      ids.push(String(child.props.id));
    }
  });
  return ids;
}

function SegmentRoot({
  className,
  selectedKey,
  defaultSelectedKey,
  size = "md",
  variant = "default",
  onSelectionChange,
  children,
  ...aria
}: SegmentProps) {
  const [innerKey, setInnerKey] = useState(defaultSelectedKey);
  const currentKey = selectedKey !== undefined ? String(selectedKey) : innerKey;

  const listRef = useRef<HTMLDivElement>(null);
  const itemsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const readyRef = useRef(false);
  const [thumb, setThumb] = useState<{ x: number; y: number; w: number; h: number; animate: boolean } | null>(null);

  const select = useCallback(
    (id: string) => {
      if (selectedKey === undefined) setInnerKey(id);
      onSelectionChange?.(id);
    },
    [onSelectionChange, selectedKey],
  );

  const register = useCallback((id: string, el: HTMLButtonElement | null) => {
    if (el) itemsRef.current.set(id, el);
    else itemsRef.current.delete(id);
  }, []);

  const enabledIds = collectEnabledIds(children);

  const focusRelative = useCallback(
    (currentId: string, delta: number | "first" | "last") => {
      if (!enabledIds.length) return;
      const curIdx = enabledIds.indexOf(currentId);
      const nextIdx =
        delta === "first"
          ? 0
          : delta === "last"
            ? enabledIds.length - 1
            : (curIdx + delta + enabledIds.length) % enabledIds.length;
      const targetId = enabledIds[nextIdx];
      if (!targetId) return;
      select(targetId);
      itemsRef.current.get(targetId)?.focus();
    },
    [enabledIds, select],
  );

  const measure = useCallback(() => {
    const list = listRef.current;
    const active = currentKey !== undefined ? itemsRef.current.get(currentKey) : undefined;
    if (!list || !active) {
      setThumb(null);
      return;
    }
    const animate = readyRef.current;
    readyRef.current = true;
    setThumb({
      x: active.offsetLeft,
      y: active.offsetTop,
      w: active.offsetWidth,
      h: active.offsetHeight,
      animate,
    });
  }, [currentKey]);

  useLayoutEffect(() => {
    measure();
  }, [measure, size, variant, children]);

  useEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(list);
    for (const el of itemsRef.current.values()) ro.observe(el);
    return () => ro.disconnect();
  }, [measure, children]);

  return (
    <Ctx.Provider value={{ selectedKey: currentKey, size, variant, select, focusRelative, register }}>
      <div
        ref={listRef}
        aria-orientation="horizontal"
        className={clsx(
          "cd-segment",
          `cd-segment--${size}`,
          variant === "ghost" && "cd-segment--ghost",
          className,
        )}
        data-fallback={thumb ? undefined : "true"}
        data-slot="segment"
        role="radiogroup"
        {...aria}
      >
        {thumb && (
          <span
            aria-hidden
            className={clsx(
              "cd-segment__indicator",
              variant === "ghost" && "cd-segment__indicator--ghost",
              thumb.animate && "cd-segment__indicator--anim",
            )}
            data-slot="segment-indicator"
            style={{
              width: `${thumb.w}px`,
              height: `${thumb.h}px`,
              transform: `translate3d(${thumb.x}px, ${thumb.y}px, 0)`,
            }}
          />
        )}
        {children}
      </div>
    </Ctx.Provider>
  );
}

function SegmentItem({ id, isDisabled = false, className, children }: SegmentItemProps) {
  const ctx = useContext(Ctx);
  const selected = ctx?.selectedKey === String(id);
  const size = ctx?.size ?? "md";
  const variant = ctx?.variant ?? "default";

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!ctx || isDisabled) return;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      ctx.focusRelative(String(id), 1);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      ctx.focusRelative(String(id), -1);
    } else if (e.key === "Home") {
      e.preventDefault();
      ctx.focusRelative(String(id), "first");
    } else if (e.key === "End") {
      e.preventDefault();
      ctx.focusRelative(String(id), "last");
    }
  };

  return (
    <button
      ref={(el) => ctx?.register(String(id), el)}
      aria-checked={selected}
      className={clsx(
        "cd-segment__item",
        `cd-segment__item--${size}`,
        variant === "ghost" && "cd-segment__item--ghost",
        className,
      )}
      data-disabled={isDisabled ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      data-slot="segment-item"
      disabled={isDisabled}
      role="radio"
      tabIndex={selected ? 0 : -1}
      type="button"
      onClick={() => !isDisabled && ctx?.select(String(id))}
      onKeyDown={onKeyDown}
    >
      <span aria-hidden className="cd-segment__separator" />
      {children}
    </button>
  );
}

export const Segment = Object.assign(SegmentRoot, { Item: SegmentItem });

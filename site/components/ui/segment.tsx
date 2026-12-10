"use client";

import clsx from "clsx";
import { createContext, useCallback, useContext, type Key, type ReactNode } from "react";
import { SelectionIndicator } from "react-aria-components/SelectionIndicator";
import { ToggleButton, ToggleButtonGroup } from "react-aria-components/ToggleButtonGroup";

export type SegmentSize = "sm" | "md" | "lg";
export type SegmentVariant = "default" | "ghost";

interface SegmentCtx {
  size: SegmentSize;
  variant: SegmentVariant;
}

const Ctx = createContext<SegmentCtx>({ size: "md", variant: "default" });

export interface SegmentProps {
  "aria-label"?: string;
  "aria-labelledby"?: string;
  className?: string;
  defaultSelectedKey?: Key;
  selectedKey?: Key;
  isDisabled?: boolean;
  size?: SegmentSize;
  variant?: SegmentVariant;
  onSelectionChange?: (key: string) => void;
  children: ReactNode;
}

export interface SegmentItemProps {
  id: Key;
  isDisabled?: boolean;
  className?: string;
  children: ReactNode;
}

export interface SegmentSeparatorProps {
  className?: string;
}

function SegmentRoot({
  children,
  className,
  defaultSelectedKey,
  selectedKey,
  isDisabled,
  size = "md",
  variant = "default",
  onSelectionChange,
  ...aria
}: SegmentProps) {
  const handleChange = useCallback(
    (keys: Set<Key>) => {
      const first = keys.values().next().value;
      if (first != null) onSelectionChange?.(String(first));
    },
    [onSelectionChange],
  );

  return (
    <Ctx.Provider value={{ size, variant }}>
      <ToggleButtonGroup
        className={clsx(
          "segment",
          size === "sm" && "segment--sm",
          size === "lg" && "segment--lg",
          variant === "ghost" && "segment--ghost",
          className,
        )}
        data-slot="segment"
        defaultSelectedKeys={defaultSelectedKey != null ? [String(defaultSelectedKey)] : undefined}
        disallowEmptySelection
        isDisabled={isDisabled}
        orientation="horizontal"
        selectedKeys={selectedKey != null ? [String(selectedKey)] : undefined}
        selectionMode="single"
        onSelectionChange={handleChange}
        {...aria}
      >
        {children}
      </ToggleButtonGroup>
    </Ctx.Provider>
  );
}

function SegmentItem({ id, isDisabled, className, children }: SegmentItemProps) {
  const { size, variant } = useContext(Ctx);
  return (
    <ToggleButton
      className={clsx(
        "segment__item",
        `segment__item--${size}`,
        variant === "ghost" && "segment__item--ghost",
        className,
      )}
      data-slot="segment-item"
      id={String(id)}
      isDisabled={isDisabled}
    >
      <SelectionIndicator
        className={clsx("segment__indicator", variant === "ghost" && "segment__indicator--ghost")}
        data-slot="segment-indicator"
      />
      {children}
    </ToggleButton>
  );
}

function SegmentSeparator({ className }: SegmentSeparatorProps) {
  return <span aria-hidden className={clsx("segment__separator", className)} data-slot="segment-separator" />;
}

export const Segment = Object.assign(SegmentRoot, {
  Item: SegmentItem,
  Separator: SegmentSeparator,
});

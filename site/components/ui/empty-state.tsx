import clsx from "clsx";
import type { ReactNode } from "react";

export type EmptyStateSize = "sm" | "md" | "lg";

function EmptyStateRoot({
  className,
  size = "md",
  children,
}: {
  className?: string;
  size?: EmptyStateSize;
  children: ReactNode;
}) {
  return (
    <div className={clsx("empty-state", `empty-state--${size}`, className)} data-slot="empty-state">
      {children}
    </div>
  );
}

function EmptyStateHeader({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={clsx("empty-state__header", className)} data-slot="empty-state-header">
      {children}
    </div>
  );
}

function EmptyStateMedia({
  className,
  variant = "icon",
  children,
}: {
  className?: string;
  variant?: "icon" | "default";
  children: ReactNode;
}) {
  return (
    <div className={clsx("empty-state__media", className)} data-slot="empty-state-media" data-variant={variant}>
      {children}
    </div>
  );
}

function EmptyStateTitle({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={clsx("empty-state__title", className)} data-slot="empty-state-title">
      {children}
    </div>
  );
}

function EmptyStateDescription({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <p className={clsx("empty-state__description", className)} data-slot="empty-state-description">
      {children}
    </p>
  );
}

function EmptyStateContent({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={clsx("empty-state__content", className)} data-slot="empty-state-content">
      {children}
    </div>
  );
}

export const EmptyState = Object.assign(EmptyStateRoot, {
  Header: EmptyStateHeader,
  Media: EmptyStateMedia,
  Title: EmptyStateTitle,
  Description: EmptyStateDescription,
  Content: EmptyStateContent,
});

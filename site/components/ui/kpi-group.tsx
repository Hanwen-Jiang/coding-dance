import clsx from "clsx";
import type { ReactNode } from "react";

export interface KPIGroupProps {
  className?: string;
  orientation?: "horizontal" | "vertical";
  children: ReactNode;
}

function KPIGroupRoot({ className, orientation = "horizontal", children }: KPIGroupProps) {
  return (
    <div
      className={clsx(
        "kpi-group",
        orientation === "vertical" ? "kpi-group--vertical" : "kpi-group--horizontal",
        className,
      )}
      data-orientation={orientation}
      data-slot="kpi-group"
    >
      {children}
    </div>
  );
}

function KPIGroupSeparator({ className }: { className?: string }) {
  return <div aria-hidden className={clsx("kpi-group__separator", className)} data-slot="kpi-group-separator" role="separator" />;
}

export const KPIGroup = Object.assign(KPIGroupRoot, { Separator: KPIGroupSeparator });

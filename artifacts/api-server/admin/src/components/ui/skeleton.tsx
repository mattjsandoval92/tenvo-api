import type { CSSProperties } from "react";
import { cn } from "./cn";

export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  return <span aria-hidden="true" className={cn("ui-skeleton", className)} style={style} />;
}

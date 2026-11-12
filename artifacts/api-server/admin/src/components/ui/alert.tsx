import type { HTMLAttributes, ReactNode } from "react";
import { AlertTriangle, Info, XCircle } from "lucide-react";
import { cn } from "./cn";

type Tone = "info" | "warning" | "error";
const icons = { info: Info, warning: AlertTriangle, error: XCircle };
export function Alert({ tone = "info", title, children, className, ...p }: Omit<HTMLAttributes<HTMLDivElement>, "title"> & { tone?: Tone; title?: ReactNode }) {
  const Icon = icons[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={cn("ui-alert", `ui-alert--${tone}`, className)} {...p}>
      <Icon size={18} aria-hidden="true" />
      <div>{title && <strong className="ui-alert-title">{title}</strong>}<div className="ui-alert-body">{children}</div></div>
    </div>
  );
}

import type { ReactNode } from "react";

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="ui-empty">
      {icon && <span className="ui-empty-icon" aria-hidden="true">{icon}</span>}
      <h3>{title}</h3>
      {children && <div className="ui-empty-body">{children}</div>}
      {action}
    </div>
  );
}

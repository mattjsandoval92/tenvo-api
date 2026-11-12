import type { HTMLAttributes, TdHTMLAttributes, ThHTMLAttributes } from "react";
import { cn } from "./cn";

/** Scrollable, focusable table region so keyboard users can scroll wide tables. */
export function Table({ className, label, ...p }: HTMLAttributes<HTMLTableElement> & { label: string }) {
  return <div className="ui-table-wrap" role="region" aria-label={label} tabIndex={0}><table className={cn("ui-table", className)} {...p} /></div>;
}
export function TableHeader(p: HTMLAttributes<HTMLTableSectionElement>) { return <thead {...p} />; }
export function TableBody(p: HTMLAttributes<HTMLTableSectionElement>) { return <tbody {...p} />; }
export function TableRow({ className, ...p }: HTMLAttributes<HTMLTableRowElement>) { return <tr className={cn("ui-tr", className)} {...p} />; }
export function TableHead({ className, numeric, ...p }: ThHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean }) {
  return <th scope="col" className={cn(numeric && "ui-num", className)} {...p} />;
}
export function TableCell({ className, numeric, mono, ...p }: TdHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean; mono?: boolean }) {
  return <td className={cn(numeric && "ui-num", mono && "ui-mono", className)} {...p} />;
}

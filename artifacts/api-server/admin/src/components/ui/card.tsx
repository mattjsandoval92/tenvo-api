import type { HTMLAttributes } from "react";
import { cn } from "./cn";

export function Card({ className, ...p }: HTMLAttributes<HTMLElement>) { return <section className={cn("ui-card", className)} {...p} />; }
export function CardHeader({ className, ...p }: HTMLAttributes<HTMLDivElement>) { return <div className={cn("ui-card-header", className)} {...p} />; }
export function CardTitle({ className, ...p }: HTMLAttributes<HTMLHeadingElement>) { return <h2 className={cn("ui-card-title", className)} {...p} />; }
export function CardDescription({ className, ...p }: HTMLAttributes<HTMLParagraphElement>) { return <p className={cn("ui-card-description", className)} {...p} />; }
export function CardContent({ className, ...p }: HTMLAttributes<HTMLDivElement>) { return <div className={cn("ui-card-content", className)} {...p} />; }

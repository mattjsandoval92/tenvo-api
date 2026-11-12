import { forwardRef, type InputHTMLAttributes, type LabelHTMLAttributes, type SelectHTMLAttributes } from "react";
import { cn } from "./cn";

export function Label({ className, ...p }: LabelHTMLAttributes<HTMLLabelElement>) { return <label className={cn("ui-label", className)} {...p} />; }
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...p }, ref) {
  return <input ref={ref} className={cn("ui-input", className)} {...p} />;
});
export const NativeSelect = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function NativeSelect({ className, ...p }, ref) {
  return <select ref={ref} className={cn("ui-input", "ui-select", className)} {...p} />;
});

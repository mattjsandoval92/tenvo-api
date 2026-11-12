import { forwardRef, type ButtonHTMLAttributes } from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "./cn";

export const buttonVariants = cva("ui-btn", {
  variants: {
    variant: { default: "ui-btn--default", outline: "ui-btn--outline", ghost: "ui-btn--ghost", subtle: "ui-btn--subtle" },
    size: { default: "", sm: "ui-btn--sm", icon: "ui-btn--icon" },
  },
  defaultVariants: { variant: "default", size: "default" },
});
export type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>["variant"]>;
export type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>["size"]>;
type Props = ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof buttonVariants> & { asChild?: boolean };

/** shadcn/ui Button (CVA + Radix Slot) on Tenvo tokens. Defaults to type="button". */
export const Button = forwardRef<HTMLButtonElement, Props>(function Button({ className, variant, size, asChild = false, type, ...props }, ref) {
  const Comp = asChild ? Slot : "button";
  return <Comp ref={ref} type={asChild ? type : type ?? "button"} className={cn(buttonVariants({ variant, size }), className)} {...props} />;
});

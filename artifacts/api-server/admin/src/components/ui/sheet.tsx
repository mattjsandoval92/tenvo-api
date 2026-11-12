import { useRef, type ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { Button } from "./button";

/** shadcn/ui Sheet (Radix Dialog): focus trap, Escape, scroll lock, focus return. */
export function Sheet({ open, onOpenChange, title, description, children, footer }: {
  open: boolean; onOpenChange: (open: boolean) => void; title: ReactNode; description?: ReactNode; children: ReactNode; footer?: ReactNode;
}) {
  // Rows/cards open this controlled sheet without a Radix Trigger.
  const returnFocus = useRef<HTMLElement | null>(null);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="ui-sheet-overlay" />
        <DialogPrimitive.Content
          className="ui-sheet"
          onOpenAutoFocus={() => { returnFocus.current = document.activeElement as HTMLElement | null; }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = returnFocus.current?.isConnected ? returnFocus.current : document.getElementById("workspace-main");
            target?.focus();
          }}
        >
          <div className="ui-sheet-header">
            <div>
              <DialogPrimitive.Title className="ui-sheet-title">{title}</DialogPrimitive.Title>
              {description ? <DialogPrimitive.Description className="ui-sheet-description">{description}</DialogPrimitive.Description> : <DialogPrimitive.Description className="sr-only">Details</DialogPrimitive.Description>}
            </div>
            <DialogPrimitive.Close asChild><Button variant="ghost" size="icon" aria-label="Close details"><X size={18} /></Button></DialogPrimitive.Close>
          </div>
          <div className="ui-sheet-body">{children}</div>
          {footer && <div className="ui-sheet-footer">{footer}</div>}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

// A dialog: centred on a computer, rising from the bottom on a phone.
// The browser's own <dialog> handles focus, Escape and the background.
import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { cn } from "../lib/ui";

export function Sheet({ label, onClose, full, children }: { label: string; onClose: () => void; /** Whole screen on phones (search). */ full?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => e.target === ref.current && onClose()}
      className={cn(
        "m-0 w-full max-w-none overflow-y-auto bg-panel p-0 text-fg backdrop:bg-black/55",
        "md:mx-auto md:mt-[10vh] md:mb-auto md:h-auto md:max-h-[78vh] md:max-w-xl md:rounded-2xl md:border md:border-line",
        full ? "h-dvh max-h-none" : "mt-auto max-h-[86dvh] rounded-t-2xl border-t border-line",
      )}
    >
      <div className="p-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] md:pb-4">{children}</div>
    </dialog>
  );
}

export function SheetHeader({ icon, title, text, onClose }: { icon?: ReactNode; title: string; text?: string; onClose: () => void }) {
  return (
    <div className="mb-3 flex items-center gap-3.5">
      {icon}
      <div className="min-w-0 flex-1">
        <h2 className="text-base font-semibold">{title}</h2>
        {text && <p className="text-xs text-muted">{text}</p>}
      </div>
      <button type="button" aria-label="Close" onClick={onClose} className="-mr-2 grid size-10 place-items-center rounded-lg text-muted hover:text-fg">
        <X className="size-5" />
      </button>
    </div>
  );
}

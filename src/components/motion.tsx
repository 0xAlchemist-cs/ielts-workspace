"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { T } from "@/components/i18n";

/* ── ElapsedWait — honest seconds counter for deep-AI waits ─────────────────
 * Live AI calls run 40–180 s; a silently pulsing skeleton reads as "broken".
 * Mounting this starts the clock, so it must render only while waiting. */
export function ElapsedWait({ en, zh }: { en: string; zh: string }) {
  const [s, setS] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setS((v) => v + 1), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <p className="flex items-center gap-2 text-[12px] text-ink-3">
      <span className="font-mono tabular-nums">{s}s</span>
      <T en={en} zh={zh} />
    </p>
  );
}

export function Modal({
  open, onClose, closeLocked = false, className, children, ...attributes
}: Pick<ComponentProps<"dialog">, "aria-label" | "aria-labelledby" | "aria-describedby" | "role" | "style"> & {
  open: boolean;
  onClose: () => void;
  closeLocked?: boolean;
  className: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    const opener = document.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-initial-focus]")?.focus();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);

  return (
    <dialog
      {...attributes}
      ref={ref}
      className={`modal ${className}`}
      onCancel={(event) => { event.preventDefault(); if (!closeLocked) onClose(); }}
      onClick={(event) => {
        if (closeLocked || event.target !== event.currentTarget) return;
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>(
          "a[href], button, input, select, textarea, summary, audio[controls], [tabindex], [contenteditable=true]",
        )].filter((el) => el.tabIndex >= 0 && !el.matches(":disabled") && !el.closest("[inert]") &&
          el.getClientRects().length && getComputedStyle(el).visibility === "visible");
        const first = controls[0];
        const last = controls.at(-1);
        if (!first || !last) {
          event.preventDefault();
          event.currentTarget.focus();
        } else if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }}
    >
      {children}
    </dialog>
  );
}

export function Drawer({
  open, onClose, title, subtitle, children, width = "max-w-xl",
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  width?: string;
}) {
  const heading = useId();
  return (
    <Modal open={open} onClose={onClose} aria-labelledby={title ? heading : undefined} aria-label={title ? undefined : "Details"}
      className={`modal-drawer material-panel w-full ${width} rounded-l-lg`}>
      <div className="flex h-full flex-col">
        <header className="flex items-start justify-between gap-4 border-b border-line px-6 pt-5 pb-4">
          <div className="min-w-0">
            {title && <h2 id={heading} className="text-[17px] font-semibold tracking-[-0.02em] text-ink">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-xs leading-relaxed text-ink-2">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} data-initial-focus aria-label="Close"
            className="press -mr-1 flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-2 text-ink-2 hover:bg-line">
            <svg width="11" height="11" viewBox="0 0 11 11" fill="none">
              <path d="M1 1l9 9M10 1l-9 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
      </div>
    </Modal>
  );
}

/* ── Toast — Sonner-style ───────────────────────────────────────────────────
 * Enter from the bottom edge along its own axis; interruptible transition
 * (not keyframes); auto-dismiss with hover pause kept simple for MVP. */

let toastId = 0;
type Toast = { id: number; message: string; tone: "default" | "success" | "warn" };
const listeners = new Set<(t: Toast[]) => void>();
let toasts: Toast[] = [];

export function toast(message: string, tone: Toast["tone"] = "default") {
  const t = { id: ++toastId, message, tone };
  toasts = [...toasts, t].slice(-3);
  listeners.forEach((l) => l(toasts));
  setTimeout(() => {
    toasts = toasts.filter((x) => x.id !== t.id);
    listeners.forEach((l) => l(toasts));
  }, 2600);
}

export function Toaster() {
  const [items, setItems] = useState<Toast[]>([]);
  useEffect(() => {
    listeners.add(setItems);
    return () => {
      listeners.delete(setItems);
    };
  }, []);
  return (
    <div className="pointer-events-none fixed bottom-5 right-5 z-[60] flex flex-col items-end gap-2">
      {items.map((t) => (
        <div
          role="status"
          key={t.id}
          className="material-panel enter pointer-events-auto flex items-center gap-2.5 rounded-xl px-4 py-2.5 text-[13px] font-medium text-ink"
        >
          {t.tone === "success" && <span className="h-1.5 w-1.5 rounded-full bg-ok" />}
          {t.tone === "warn" && <span className="h-1.5 w-1.5 rounded-full bg-warn" />}
          {t.tone === "default" && <span className="h-1.5 w-1.5 rounded-full bg-accent" />}
          {t.message}
        </div>
      ))}
    </div>
  );
}

/* ── Segmented control — iOS style ────────────────────────────────────────── */

export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  disabled,
}: {
  options: { value: T; label: ReactNode; title?: string }[];
  value: T;
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <div role="group" className="inline-flex rounded-lg bg-surface-2 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          title={o.title}
          disabled={disabled}
          onClick={() => onChange(o.value)}
          className={`press inline-flex min-h-8 items-center gap-1 rounded-md px-3 py-1 text-[12px] font-medium transition-colors duration-200 disabled:opacity-60 ${
            value === o.value
              ? "bg-surface text-ink shadow-sm"
              : "text-ink-2 hover:text-ink"
          }`}
          style={{ transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)" }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* ── Fold — smooth expand/collapse for lab sections ───────────────────────── */

export function Fold({
  title,
  defaultOpen = false,
  children,
}: {
  title: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="rounded-xl bg-surface-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="press flex w-full items-center justify-between px-4 py-2.5 text-left text-[13px] font-medium text-ink"
      >
        {title}
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          className={`text-ink-3 transition-transform duration-200 ${open ? "rotate-180" : ""}`}
          style={{ transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)" }}
        >
          <path d="M1 3l4 4 4-4" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" />
        </svg>
      </button>
      <div
        inert={!open}
        className="grid motion-safe:transition-[grid-template-rows] motion-safe:duration-260"
        style={{ gridTemplateRows: open ? "1fr" : "0fr", transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)" }}
      >
        <div className="overflow-hidden">
          <div className="px-4 pb-3.5 pt-0.5 text-[13px] leading-relaxed text-ink-2">
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

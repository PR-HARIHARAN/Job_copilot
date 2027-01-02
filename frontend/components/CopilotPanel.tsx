"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

export function CopilotPanel({ title, kicker, onDismiss, children }: {
  title: string;
  kicker: string;
  onDismiss: () => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = panel.current!;
    const opener = document.activeElement;
    const overlay = window.matchMedia("(max-width: 860px)");
    function show() {
      // Switching between modal and non-modal requires closing first.
      const focused = dialog.contains(document.activeElement) ? document.activeElement : null;
      if (dialog.open) dialog.close();
      if (overlay.matches) dialog.showModal();
      else dialog.show();
      if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
    }
    function escape(event: KeyboardEvent) {
      // Modal dialogs use the browser's cancel event.
      if (!overlay.matches && event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog:modal")) {
        event.preventDefault();
        onDismiss();
      }
    }
    show();
    overlay.addEventListener("change", show);
    document.addEventListener("keydown", escape);
    return () => {
      overlay.removeEventListener("change", show);
      document.removeEventListener("keydown", escape);
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [onDismiss]);

  return <dialog className="copilot-side-panel" ref={panel} aria-labelledby="panel-title"
    onCancel={event => { event.preventDefault(); onDismiss(); }}>
    <div className="side-panel-header">
      <div><span className="auth-kicker">{kicker}</span><h2 id="panel-title">{title}</h2></div>
      <button type="button" className="icon-button" aria-label="Close panel" onClick={onDismiss}><X size={16}/></button>
    </div>
    <div className="side-panel-body">{children}</div>
  </dialog>;
}

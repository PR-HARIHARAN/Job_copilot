"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Modal, SearchField } from "glisse";

const QUICK_ROUTES = [
  { label: "Overview", href: "/" },
  { label: "Copilot", href: "/copilot" },
  { label: "Discover Opportunities", href: "/scraped" },
  { label: "Application Tracker", href: "/applications" },
  { label: "Global Knowledge Base", href: "/knowledge" },
  { label: "Resume Studio", href: "/resume" },
  { label: "Settings & Live Scraper", href: "/settings" },
];

export function CommandBar({
  open,
  setOpen,
}: {
  open: boolean;
  setOpen: (v: boolean | ((p: boolean) => boolean)) => void;
}) {
  const [query, setQuery] = useState("");
  const router = useRouter();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setOpen]);

  const filtered = QUICK_ROUTES.filter((r) =>
    r.label.toLowerCase().includes(query.toLowerCase())
  );

  return (
    <Modal open={open} onOpenChange={setOpen} size="md" aria-label="Quick navigation">
      <Modal.Header>
        <Modal.Title>Quick Jump (⌘K)</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <div className="space-y-3">
          <SearchField
            autoFocus
            value={query}
            onValueChange={setQuery}
            placeholder="Jump to workspace..."
            aria-label="Jump to workspace"
          />
          <div className="space-y-1">
            {filtered.map((item) => (
              <button
                key={item.href}
                onClick={() => {
                  setOpen(false);
                  setQuery("");
                  router.push(item.href);
                }}
                className="flex w-full items-center justify-between rounded-full px-4 py-2.5 text-left text-sm font-medium text-originInk transition hover:bg-originDeep hover:text-white"
              >
                <span>{item.label}</span>
                <span className="font-mono text-xs opacity-70">{item.href}</span>
              </button>
            ))}
          </div>
        </div>
      </Modal.Body>
    </Modal>
  );
}

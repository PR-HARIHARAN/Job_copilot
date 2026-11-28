"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";

const QUICK_ROUTES = [
  { label: "Dashboard", href: "/" },
  { label: "Companies Scraped", href: "/scraped" },
  { label: "Application Tracker", href: "/applications" },
  { label: "Global Knowledge Base", href: "/knowledge" },
  { label: "Master Resume", href: "/resume" },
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
      } else if (e.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setOpen]);

  const filtered = QUICK_ROUTES.filter((r) =>
    r.label.toLowerCase().includes(query.toLowerCase())
  );

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 pt-24 backdrop-blur-sm"
      onClick={() => setOpen(false)}
    >
      <div
        className="slush-card w-full max-w-lg p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 rounded-full bg-slushBlueTint/60 px-4 py-2.5">
          <Search className="h-4 w-4 text-slushBlueDeep" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to page..."
            className="w-full bg-transparent text-sm font-medium text-black outline-none placeholder:text-slushStone"
          />
        </div>
        <div className="mt-3 space-y-1">
          {filtered.map((item) => (
            <button
              key={item.href}
              onClick={() => {
                setOpen(false);
                setQuery("");
                router.push(item.href);
              }}
              className="flex w-full items-center justify-between rounded-full px-4 py-2.5 text-left text-sm font-semibold text-black transition hover:bg-slushBlue hover:text-white"
            >
              <span>{item.label}</span>
              <span className="text-xs opacity-60">{item.href}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

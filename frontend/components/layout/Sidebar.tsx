"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { LogOut, Search, Command } from "lucide-react";
import { supabase } from "@/lib/supabase";

const NAV_ITEMS = [
  { href: "/", label: "Overview" },
  { href: "/scraped", label: "Discover" },
  { href: "/applications", label: "Tracker" },
  { href: "/knowledge", label: "Knowledge" },
  { href: "/resume", label: "Resume Studio" },
  { href: "/settings", label: "Settings" },
];

export function Sidebar({ onOpenCommand }: { onOpenCommand?: () => void }) {
  const pathname = usePathname();
  const router = useRouter();

  async function handleSignOut() {
    await supabase.auth.signOut();
    router.push("/login");
  }

  return (
    <header className="sticky top-3 z-30 mx-auto mb-6 max-w-[1200px] px-4 sm:px-6">
      <div className="origin-nav flex flex-wrap items-center justify-between gap-3 rounded-full px-5 py-2.5">
        <Link href="/" className="flex items-center gap-2.5 pl-1">
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-originDeep text-xs font-serif font-medium text-white">
            O
          </span>
          <span className="font-serif text-xl font-normal tracking-tight text-originInk">
            Job Copilot
          </span>
        </Link>

        <nav className="hidden items-center gap-1 lg:flex">
          {NAV_ITEMS.map((item) => {
            const active =
              item.href === "/"
                ? pathname === "/"
                : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`origin-pill rounded-full px-3.5 py-1.5 text-[13px] font-medium ${
                  active
                    ? "bg-originDeep text-white shadow-sm"
                    : "text-originSubtle hover:bg-originMist/35 hover:text-originInk"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="flex items-center gap-2">
          {onOpenCommand && (
            <button
              onClick={onOpenCommand}
              className="origin-pill flex items-center gap-2 rounded-full border border-originSlate/25 bg-white px-3.5 py-1.5 text-xs font-medium text-originSubtle hover:border-originCerulean hover:text-originDeep"
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Search</span>
              <kbd className="inline-flex items-center gap-0.5 rounded-full bg-originMist/40 px-1.5 py-0.5 font-mono text-[10px] font-medium text-originDeep">
                <Command className="h-2.5 w-2.5" />K
              </kbd>
            </button>
          )}
          <button
            onClick={handleSignOut}
            className="origin-pill origin-btn-mono flex items-center gap-1.5 rounded-full border border-originSlate/25 bg-transparent px-3.5 py-1.5 text-originSubtle hover:border-originDeep hover:text-originDeep"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Sign Out</span>
          </button>
        </div>
      </div>

      {/* Mobile nav */}
      <nav className="mt-2 flex items-center gap-1.5 overflow-x-auto pb-1 lg:hidden">
        {NAV_ITEMS.map((item) => {
          const active =
            item.href === "/"
              ? pathname === "/"
              : pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium ${
                active
                  ? "bg-originDeep text-white"
                  : "border border-originSlate/25 bg-white text-originSubtle"
              }`}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}

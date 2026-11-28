"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { LogOut, Sparkles, Search, Command } from "lucide-react";
import { supabase } from "@/lib/supabase";

const NAV_ITEMS = [
  { href: "/", label: "Dashboard" },
  { href: "/scraped", label: "Scraped" },
  { href: "/applications", label: "Tracker" },
  { href: "/knowledge", label: "Knowledge" },
  { href: "/resume", label: "Resume" },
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
    <header className="sticky top-3 z-30 mx-auto mb-6 max-w-[1440px] px-4 sm:px-6">
      <div className="slush-nav flex flex-wrap items-center justify-between gap-3 rounded-full px-3 py-2 sm:px-4">
        <Link href="/" className="flex items-center gap-2.5 pl-1">
          <div className="flex h-9 w-9 items-center justify-center rounded-full bg-slushBlue text-white shadow-sm">
            <Sparkles className="h-4 w-4" />
          </div>
          <span className="text-base font-bold tracking-tight text-black">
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
                className={`slush-pill rounded-full px-4 py-2 text-sm font-medium ${
                  active
                    ? "bg-black text-white"
                    : "text-black/80 hover:bg-slushBlueTint hover:text-slushBlueDeep"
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
              className="slush-pill flex items-center gap-2 rounded-full bg-slushBlueTint px-3.5 py-2 text-xs font-semibold text-slushBlueDeep"
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Search</span>
              <kbd className="inline-flex items-center gap-0.5 rounded-full bg-white px-1.5 py-0.5 text-[10px] font-bold text-black">
                <Command className="h-2.5 w-2.5" />K
              </kbd>
            </button>
          )}
          <button
            onClick={handleSignOut}
            className="slush-pill flex items-center gap-1.5 rounded-full border border-black/10 bg-white px-3.5 py-2 text-xs font-semibold text-black hover:bg-black hover:text-white"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Sign Out</span>
          </button>
        </div>
      </div>

      {/* Mobile horizontal pill nav */}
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
              className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold ${
                active
                  ? "bg-black text-white"
                  : "bg-white text-black border border-black/10"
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

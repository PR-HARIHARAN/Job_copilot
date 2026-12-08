"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  LogOut,
  Search,
  LayoutDashboard,
  Radar,
  Kanban,
  BookOpen,
  FileText,
  Settings,
} from "lucide-react";
import { Glass, TabBar, Toolbar } from "glisse";
import { supabase } from "@/lib/supabase";

const NAV_ITEMS = [
  { href: "/", label: "Overview", mobileLabel: "Home", icon: <LayoutDashboard className="h-4 w-4" /> },
  { href: "/scraped", label: "Discover", mobileLabel: "Discover", icon: <Radar className="h-4 w-4" /> },
  { href: "/applications", label: "Tracker", mobileLabel: "Tracker", icon: <Kanban className="h-4 w-4" /> },
  { href: "/knowledge", label: "Knowledge", mobileLabel: "KB", icon: <BookOpen className="h-4 w-4" /> },
  { href: "/resume", label: "Resume", mobileLabel: "Resume", icon: <FileText className="h-4 w-4" /> },
  { href: "/settings", label: "Settings", mobileLabel: "Settings", icon: <Settings className="h-4 w-4" /> },
];

export function Sidebar({ onOpenCommand }: { onOpenCommand?: () => void }) {
  const pathname = usePathname();
  const router = useRouter();

  async function handleSignOut() {
    await supabase.auth.signOut();
    router.push("/login");
  }

  const activeHref =
    NAV_ITEMS.find((item) =>
      item.href === "/" ? pathname === "/" : pathname.startsWith(item.href)
    )?.href || "/";

  const toolbarActions = [
    ...(onOpenCommand
      ? [
          {
            label: "Search ⌘K",
            icon: <Search />,
            onSelect: onOpenCommand,
          },
        ]
      : []),
    {
      label: "Sign Out",
      icon: <LogOut />,
      onSelect: handleSignOut,
    },
  ];

  return (
    <>
      <header className="no-print sticky top-3 z-30 mx-auto mb-6 max-w-[1200px] px-4 sm:px-6">
        <div className="flex items-center justify-between gap-3">
          {/* Brand Pill (non-interactive Glass) */}
          <Link href="/" className="shrink-0">
            <Glass
              interactive
              style={{ borderRadius: 9999 }}
              className="flex items-center gap-2.5 px-4 py-2"
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-originDeep font-serif text-xs font-medium text-white">
                O
              </span>
              <span className="font-serif text-lg font-normal tracking-tight text-originInk">
                Job Copilot
              </span>
            </Glass>
          </Link>

          {/* Desktop Liquid Glass TabBar (springing & hovering lens) */}
          <div className="hidden lg:block">
            <TabBar
              link={Link}
              value={activeHref}
              onValueChange={(val) => router.push(val)}
              items={NAV_ITEMS.map((item) => ({
                value: item.href,
                label: item.label,
                href: item.href,
              }))}
            />
          </div>

          {/* Right Liquid Glass Toolbar */}
          <div className="shrink-0">
            <Toolbar aria-label="Workspace actions" items={[toolbarActions]} />
          </div>
        </div>
      </header>

      {/* Mobile Liquid Glass Spring TabBar */}
      <div className="no-print fixed inset-x-3 bottom-3 z-40 flex justify-center lg:hidden">
        <TabBar
          link={Link}
          value={activeHref}
          onValueChange={(val) => router.push(val)}
          items={NAV_ITEMS.map((item) => ({
            value: item.href,
            label: item.mobileLabel,
            icon: item.icon,
            href: item.href,
          }))}
        />
      </div>
    </>
  );
}

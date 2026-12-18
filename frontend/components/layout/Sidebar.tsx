"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  BarChart2,
  BookOpen,
  Command,
  FileText,
  Inbox,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { supabase } from "@/lib/supabase";

const NAV_ITEMS = [
  { href: "/copilot", label: "Chat", icon: MessageSquare },
  { href: "/scraped", label: "Picks", icon: Inbox },
  { href: "/applications", label: "Tracker", icon: BarChart2 },
  { href: "/resume", label: "Resumes", icon: FileText, hasBadge: true },
  { href: "/settings", label: "Your search", icon: SlidersHorizontal },
];

type RecentThread = {
  id: string;
  title: string;
  company: string;
};

export function Sidebar({ onOpenCommand }: { onOpenCommand?: () => void }) {
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [resumeReviewCount, setResumeReviewCount] = useState<number>(0);
  const [recentJobs, setRecentJobs] = useState<RecentThread[]>([]);
  const [userLabel, setUserLabel] = useState<string>("Account");
  const [userInitial, setUserInitial] = useState<string>("N");

  const active =
    pathname === "/"
      ? "/"
      : pathname.startsWith("/jobs/")
      ? "/copilot"
      : pathname;

  useEffect(() => {
    let mounted = true;
    async function loadSidebarMeta() {
      const { data: authData } = await supabase.auth.getUser();
      const user = authData?.user;
      if (!user || !mounted) return;

      const metaName =
        (user.user_metadata?.full_name as string | undefined) ||
        (user.user_metadata?.name as string | undefined) ||
        user.email?.split("@")[0] ||
        "Account";
      setUserLabel(metaName);
      setUserInitial(metaName.charAt(0).toUpperCase() || "N");

      const [{ data: jobsData }, { count }] = await Promise.all([
        supabase
          .from("job_matches")
          .select("id, title, company")
          .eq("user_id", user.id)
          .order("created_at", { ascending: false })
          .limit(4),
        supabase
          .from("resumes")
          .select("id", { count: "exact", head: true })
          .eq("user_id", user.id)
          .not("job_match_id", "is", null),
      ]);

      if (!mounted) return;
      setRecentJobs((jobsData as RecentThread[]) || []);
      setResumeReviewCount(count || 0);
    }

    loadSidebarMeta();
    return () => {
      mounted = false;
    };
  }, [pathname]);

  async function signOut() {
    await supabase.auth.signOut();
    router.push("/login");
  }

  return (
    <>
      <aside className={`night-sidebar no-print ${collapsed ? "collapsed" : ""}`}>
        <div className="night-sidebar-top">
          <Link href="/copilot" className="night-brand">
            <span className="night-brand-mark">
              <Sparkles size={18} />
            </span>
            {!collapsed && (
              <span>
                Night Shift<span className="night-brand-dot">.</span>
              </span>
            )}
          </Link>
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="night-collapse-btn"
          >
            {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </button>
        </div>

        <nav aria-label="Main navigation" className="night-nav">
          {NAV_ITEMS.map(({ href, label, icon: Icon, hasBadge }) => {
            const isActive = active === href;
            return (
              <Link
                key={href}
                href={href}
                title={label}
                className={`night-nav-link ${isActive ? "active" : ""}`}
                aria-current={isActive ? "page" : undefined}
              >
                <Icon size={17} className="shrink-0" />
                {!collapsed && <span className="flex-1 truncate">{label}</span>}
                {!collapsed && hasBadge && resumeReviewCount > 0 && (
                  <span className="night-nav-badge tabular-nums">
                    {resumeReviewCount}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>

        {!collapsed && recentJobs.length > 0 && (
          <div className="night-sidebar-threads">
            <div className="night-sidebar-label">Today</div>
            <div className="night-thread-list">
              {recentJobs.map((job) => (
                <Link
                  key={job.id}
                  href={`/copilot?job=${job.id}`}
                  className="night-thread-item"
                  title={`${job.company} — ${job.title}`}
                >
                  <span className="truncate">{job.title}</span>
                </Link>
              ))}
            </div>
          </div>
        )}

        <div className="night-sidebar-bottom">
          {!collapsed && (
            <div className="night-secondary-links">
              <Link
                href="/"
                className={`night-side-action ${pathname === "/" ? "text-[#c7f322]" : ""}`}
              >
                <LayoutDashboard size={14} />
                <span>Overview</span>
              </Link>
              <Link
                href="/knowledge"
                className={`night-side-action ${pathname === "/knowledge" ? "text-[#c7f322]" : ""}`}
              >
                <BookOpen size={14} />
                <span>Knowledge Base</span>
              </Link>
              <button
                type="button"
                className="night-side-action"
                onClick={onOpenCommand}
              >
                <Command size={14} />
                <span>Quick search</span>
                <kbd>⌘K</kbd>
              </button>
            </div>
          )}

          <div className="night-user-card">
            <div className="night-user-avatar" aria-hidden="true">
              {userInitial}
            </div>
            {!collapsed && (
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium text-[#f4f4f8]">
                  {userLabel}
                </div>
              </div>
            )}
            <button
              type="button"
              onClick={signOut}
              title="Sign out"
              aria-label="Sign out"
              className="rounded-lg p-1.5 text-[#a9a6b5] hover:bg-[#2a2735] hover:text-[#f5f3fa]"
            >
              <LogOut size={15} />
            </button>
          </div>
        </div>
      </aside>

      <nav className="night-mobile-nav no-print" aria-label="Mobile navigation">
        {NAV_ITEMS.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            aria-label={label}
            aria-current={active === href ? "page" : undefined}
            className={active === href ? "active" : ""}
          >
            <Icon size={19} />
            <span>{label}</span>
          </Link>
        ))}
      </nav>
    </>
  );
}

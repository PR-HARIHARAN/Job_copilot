"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { MessageSquare, Inbox, ChartNoAxesColumnIncreasing, Files, SlidersHorizontal, PanelLeftClose, PanelLeftOpen, LogOut, BookOpen, Plus, LayoutGrid } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { apiFetch } from "@/lib/api";

type Thread = { id: string; title: string; updated_at: string };
const links = [
  { href: "/copilot", label: "Chat", icon: MessageSquare },
  { href: "/scraped", label: "Jobs", icon: Inbox },
  { href: "/applications", label: "Tracker", icon: ChartNoAxesColumnIncreasing },
  { href: "/resume", label: "Resumes", icon: Files },
  { href: "/settings", label: "Your search", icon: SlidersHorizontal },
];

export function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const [closed, setClosed] = useState(false);
  const [name, setName] = useState("Account");
  const [threads, setThreads] = useState<Thread[]>([]);
  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      const user = data.user;
      if (user) setName(user.user_metadata?.full_name || user.user_metadata?.name || user.email?.split("@")[0] || "Account");
    });
    apiFetch<{ conversations: Thread[] }>("/api/copilot/conversations")
      .then((data) => setThreads((data.conversations || []).slice(0, 5)))
      .catch(() => {});
  }, [pathname]);
  const active = pathname.startsWith("/jobs/") ? "/copilot" : pathname;
  return <>
    <aside className={`workspace-sidebar ${closed ? "is-closed" : ""}`}>
      <div className="sidebar-brand-row">
        <Link href="/copilot" className="sidebar-wordmark" aria-label="JobCopilot home">JobCopilot<span>.</span></Link>
        <button className="icon-button collapse-control" type="button" aria-label={closed ? "Expand sidebar" : "Collapse sidebar"} onClick={() => setClosed(!closed)}>{closed ? <PanelLeftOpen size={16}/> : <PanelLeftClose size={16}/>}</button>
      </div>
      <nav className="sidebar-navigation" aria-label="Workspace">
        {links.map(({href,label,icon:Icon}) => <Link href={href} key={href} className={`sidebar-link ${active===href ? "is-active" : ""}`} title={label} aria-current={active===href ? "page" : undefined}><Icon size={16}/><span>{label}</span></Link>)}
      </nav>
      <div className="sidebar-threads">
        <div className="sidebar-section-title"><span>Recent</span><Link href="/copilot?new=1" title="New chat" aria-label="New chat"><Plus size={14}/></Link></div>
        {threads.map(t => <Link className="sidebar-thread" key={t.id} href={`/copilot?conversation=${t.id}`} title={t.title}>{t.title || "New conversation"}</Link>)}
      </div>
      <div className="sidebar-bottom">
        <Link href="/" className={`sidebar-quiet-link ${active==="/" ? "is-active" : ""}`}><LayoutGrid size={15}/><span>Overview</span></Link>
        <Link href="/knowledge" className={`sidebar-quiet-link ${active==="/knowledge" ? "is-active" : ""}`}><BookOpen size={15}/><span>Knowledge</span></Link>
        <div className="sidebar-account"><div className="sidebar-avatar">{name.charAt(0).toUpperCase()}</div><span className="sidebar-account-name">{name}</span><button type="button" className="icon-button" title="Sign out" aria-label="Sign out" onClick={async()=>{await supabase.auth.signOut();router.push("/login")}}><LogOut size={15}/></button></div>
      </div>
    </aside>
    <nav className="workspace-mobile-nav" aria-label="Workspace mobile navigation">{links.map(({href,label,icon:Icon})=><Link href={href} key={href} aria-label={label} className={active===href?"is-active":""}><Icon size={19}/><span>{label}</span></Link>)}</nav>
  </>;
}

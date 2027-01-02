"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { MessageSquare, Inbox, ChartNoAxesColumnIncreasing, Files, SlidersHorizontal, PanelLeftClose, PanelLeftOpen, LogOut, BookOpen, Plus, Trash2, Ellipsis, X } from "lucide-react";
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
  const [selected, setSelected] = useState<Thread | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const more = useRef<HTMLDialogElement>(null);
  const requestId = useRef(0);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 641px)");
    function closeMenu() { more.current?.close(); }
    desktop.addEventListener("change", closeMenu);
    return () => desktop.removeEventListener("change", closeMenu);
  }, []);

  const refreshThreads = useCallback(async () => {
    const id = ++requestId.current;
    try {
      const data = await apiFetch<{ conversations: Thread[] }>("/api/copilot/conversations?limit=5");
      if (id === requestId.current) setThreads(data.conversations || []);
    } catch { /* Keep the last loaded list if refresh fails. */ }
  }, []);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      const user = data.user;
      if (user) setName(user.user_metadata?.full_name || user.user_metadata?.name || user.email?.split("@")[0] || "Account");
    });
    void refreshThreads();
    window.addEventListener("copilot:threads-changed", refreshThreads);
    return () => {
      requestId.current++;
      window.removeEventListener("copilot:threads-changed", refreshThreads);
    };
  }, [pathname, refreshThreads]);

  async function deleteThread() {
    if (!selected || deleting) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await apiFetch(`/api/copilot/conversations/${selected.id}`, { method: "DELETE" });
      requestId.current++;
      setThreads(items => items.filter(thread => thread.id !== selected.id));
      window.dispatchEvent(new CustomEvent("copilot:thread-deleted", { detail: selected.id }));
      dialog.current?.close();
      void refreshThreads();
    } catch (cause) {
      setDeleteError(cause instanceof Error ? cause.message : "Could not delete this chat.");
    } finally {
      setDeleting(false);
    }
  }
  const active = pathname.startsWith("/jobs/") ? "/scraped" : pathname;
  const dismissMore = () => more.current?.close();
  const recentAndAccount = <>
      <div className="sidebar-threads">
        <div className="sidebar-section-title"><span>Recent</span><Link onClick={dismissMore} href="/copilot?new=1" title="New chat" aria-label="New chat"><Plus size={14}/></Link></div>
        {threads.map(thread => <div className="sidebar-thread-row" key={thread.id}>
          <Link onClick={dismissMore} className="sidebar-thread" href={`/copilot?conversation=${thread.id}`} title={thread.title}>{thread.title || "New conversation"}</Link>
          <button type="button" className="icon-button sidebar-thread-delete" aria-label={`Delete chat: ${thread.title || "New conversation"}`} title="Delete chat"
            onClick={() => { setSelected(thread); setDeleteError(""); dialog.current?.showModal(); }}>
            <Trash2 size={13} />
          </button>
        </div>)}
      </div>
      <div className="sidebar-bottom">
        <Link onClick={dismissMore} href="/knowledge" className={`sidebar-quiet-link ${active==="/knowledge" ? "is-active" : ""}`}><BookOpen size={15}/><span>Knowledge</span></Link>
        <div className="sidebar-account"><div className="sidebar-avatar">{name.charAt(0).toUpperCase()}</div><span className="sidebar-account-name">{name}</span><button type="button" className="icon-button" title="Sign out" aria-label="Sign out" onClick={async()=>{dismissMore();await supabase.auth.signOut();router.push("/login")}}><LogOut size={15}/></button></div>
      </div>
  </>;
  return <>
    <aside className={`workspace-sidebar ${closed ? "is-closed" : ""}`}>
      <div className="sidebar-brand-row">
        <Link href="/copilot" className="sidebar-wordmark" aria-label="JobCopilot home">JobCopilot<span>.</span></Link>
        <button className="icon-button collapse-control" type="button" aria-label={closed ? "Expand sidebar" : "Collapse sidebar"} onClick={() => setClosed(!closed)}>{closed ? <PanelLeftOpen size={16}/> : <PanelLeftClose size={16}/>}</button>
      </div>
      <nav className="sidebar-navigation" aria-label="Workspace">
        {links.map(({href,label,icon:Icon}) => <Link href={href} key={href} className={`sidebar-link ${active===href ? "is-active" : ""}`} title={label} aria-current={active===href ? "page" : undefined}><Icon size={16}/><span>{label}</span></Link>)}
      </nav>
      {recentAndAccount}
    </aside>
    <dialog ref={dialog} className="chat-delete-dialog" aria-labelledby="chat-delete-title" aria-describedby="chat-delete-description"
      onClose={() => setSelected(null)} onCancel={event => { if (deleting) event.preventDefault(); }}>
      <h2 id="chat-delete-title">Delete chat?</h2>
      <p id="chat-delete-description">“{selected?.title || "New conversation"}” and its messages will be permanently deleted.</p>
      {deleteError && <p className="chat-delete-error" role="alert">{deleteError}</p>}
      <div className="chat-delete-actions">
        <button type="button" className="subtle-button" autoFocus disabled={deleting} onClick={() => dialog.current?.close()}>Cancel</button>
        <button type="button" className="subtle-button chat-delete-confirm" disabled={deleting} onClick={() => void deleteThread()}>
          {deleting ? "Deleting…" : "Delete chat"}
        </button>
      </div>
    </dialog>
    <nav className="workspace-mobile-nav" aria-label="Workspace mobile navigation">
      {links.filter(link => link.href !== "/settings").map(({href,label,icon:Icon}) =>
        <Link href={href} key={href} aria-current={active === href ? "page" : undefined}
          className={active === href ? "is-active" : ""}><Icon size={19}/><span>{label}</span></Link>
      )}
      <button type="button" aria-haspopup="dialog" aria-controls="workspace-more"
        className={active === "/settings" || active === "/knowledge" ? "is-active" : ""}
        onClick={() => more.current?.showModal()}>
        <Ellipsis size={19}/>More
      </button>
    </nav>
    <dialog ref={more} id="workspace-more" className="mobile-more" aria-labelledby="more-title"
      onClick={event => { if (event.target === event.currentTarget) dismissMore(); }}>
      <div className="mobile-more-body">
        <header>
          <h2 id="more-title">More</h2>
          <button type="button" className="icon-button" aria-label="Close menu" onClick={dismissMore}><X size={18}/></button>
        </header>
        <Link className={active === "/settings" ? "sidebar-link is-active" : "sidebar-link"}
          onClick={dismissMore} href="/settings"><SlidersHorizontal size={16}/>Your search</Link>
        {recentAndAccount}
      </div>
    </dialog>
  </>;
}

"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Button } from "glisse";
import { CheckCircle2, ChevronDown, Menu, MessageSquare, Plus, Send, Sparkles, X } from "lucide-react";
import { apiFetch, resolveCopilotProposal, streamWorkspaceCopilot, type CopilotEvent, type CopilotProposal } from "@/lib/api";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import type { JobMatch } from "@/lib/supabase";

type Conversation = { id: string; title: string; job_match_id: string | null; updated_at: string };
type Activity = Pick<CopilotEvent, "type" | "node" | "tool" | "status" | "detail" | "sources">;
type Turn = { role: "user" | "assistant"; text: string; jobId?: string | null; activity?: Activity[]; proposal?: CopilotProposal; outcome?: string };
type StoredMessage = { role: "user" | "assistant"; content: string; job_match_id?: string | null; activity?: Activity[];
  proposal?: CopilotProposal & { status?: string; expires_at?: string } };

function ActivityLog({ activity, live }: { activity: Activity[]; live: boolean }) {
  const [open, setOpen] = useState(true);
  if (!activity.length) return null;
  return <div className="mb-4 overflow-hidden rounded-2xl border border-originMist bg-white/80 text-sm">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-3 py-2.5 text-left font-medium text-originDeep">
      <Sparkles className="h-4 w-4" /><span className="flex-1">{live ? "Working through your request" : "How this answer was made"}</span>
      <ChevronDown className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} />
    </button>
    {open && <ol className="space-y-1 border-t border-originMist px-3 py-2">
      {activity.map((step, index) => <li key={index} className="flex items-start gap-2 py-1 text-originSubtle">
        <span aria-hidden="true" className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${step.status === "error" ? "bg-originDanger" : step.status === "running" ? `bg-originCerulean ${live && !activity.slice(index + 1).some(next => next.type === step.type && next.node === step.node && next.tool === step.tool) ? "animate-pulse" : ""}` : "bg-originSuccess"}`} />
        <span><span className="font-medium capitalize text-originInk">{step.type === "node" ? `${step.node} node` : `${step.tool} tool`}</span>{step.detail ? ` · ${step.detail}` : ""}
          {step.sources?.length ? <span className="block text-xs">Sources: {step.sources.map(source => source.title).join(", ")}</span> : null}</span>
      </li>)}
    </ol>}
  </div>;
}

export default function CopilotPage() {
  const params = useSearchParams();
  const initialJob = params.get("job");
  const [jobs, setJobs] = useState<JobMatch[]>([]);
  const [jobId, setJobId] = useState<string | null>(initialJob);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [resolving, setResolving] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const scrollRef = useRef<HTMLElement>(null);
  const stickToBottom = useRef(true);
  const activeRef = useRef<string | null>(null);

  async function refreshConversations() {
    const result = await apiFetch<{ conversations: Conversation[] }>("/api/copilot/conversations");
    setConversations(result.conversations || []);
    return result.conversations || [];
  }

  useEffect(() => {
    apiFetch<{ jobs: JobMatch[] }>("/api/jobs").then(result => setJobs(result.jobs || []))
      .catch(err => setError((err as Error).message));
    apiFetch<{ conversations: Conversation[] }>("/api/copilot/conversations").then(result => {
      const items = result.conversations || [];
      setConversations(items);
      if (!initialJob && items.length) void openConversation(items[0]);
    }).catch(err => setError((err as Error).message));
    // Initial history loads once when entering the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (stickToBottom.current && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [turns]);

  async function openConversation(conversation: Conversation) {
    if (busy) return;
    activeRef.current = conversation.id;
    setConversationId(conversation.id);
    setJobId(conversation.job_match_id);
    setTurns([]);
    stickToBottom.current = true;
    setDrawerOpen(false);
    setError("");
    try {
      const result = await apiFetch<{ messages: StoredMessage[] }>(`/api/copilot/conversations/${conversation.id}/messages`);
      if (activeRef.current !== conversation.id) return;
      setTurns((result.messages || []).map(row => ({role: row.role, text: row.content, jobId: row.job_match_id, activity: row.activity || [],
        proposal: row.proposal, outcome: row.proposal?.status && row.proposal.status !== "pending" ? row.proposal.status
          : row.proposal?.expires_at && Date.parse(row.proposal.expires_at) <= Date.now() ? "Expired" : undefined})));
    } catch (err) { setError((err as Error).message); }
  }

  function newChat() {
    if (busy) return;
    activeRef.current = null;
    setConversationId(null);
    setJobId(null);
    setTurns([]);
    stickToBottom.current = true;
    setInput("");
    setError("");
    setDrawerOpen(false);
  }

  async function send(message: string) {
    if (busy || !message.trim()) return;
    setBusy(true);
    stickToBottom.current = true;
    setError("");
    setInput("");
    let currentId = conversationId;
    try {
      if (!currentId) {
        const created = await apiFetch<{ conversation: Conversation }>("/api/copilot/conversations", {
          method: "POST", body: JSON.stringify({job_match_id: jobId}),
        });
        currentId = created.conversation.id;
        activeRef.current = currentId;
        setConversationId(currentId);
        setConversations(previous => [created.conversation, ...previous]);
      }
      const index = turns.length + 1;
      setTurns(previous => [...previous, {role: "user", text: message}, {role: "assistant", text: "", activity: []}]);
      await streamWorkspaceCopilot(message, jobId, currentId, event => {
        if (event.type === "focus" && event.job_match_id) setJobId(event.job_match_id);
        if (["token", "node", "tool", "focus", "proposal"].includes(event.type)) setTurns(previous => previous.map((turn, i) => i !== index ? turn : {
          ...turn,
          text: event.type === "token" ? turn.text + (event.token || "") : turn.text,
          jobId: event.type === "focus" ? event.job_match_id : turn.jobId,
          activity: event.type === "node" || event.type === "tool" ? [...(turn.activity || []), event] : turn.activity,
          proposal: event.type === "proposal" ? event.proposal : turn.proposal,
        }));
      });
      await refreshConversations();
    } catch (err) {
      setError((err as Error).message);
      setTurns(previous => previous.map((turn, i) => i === previous.length - 1 && turn.role === "assistant" && !turn.text
        ? {...turn, text: "The request could not be completed."} : turn));
    } finally { setBusy(false); }
  }

  async function resolve(proposal: CopilotProposal, approve: boolean) {
    setResolving(proposal.id);
    setError("");
    try {
      await resolveCopilotProposal(proposal.id, approve);
      setTurns(previous => previous.map(turn => turn.proposal?.id === proposal.id
        ? {...turn, outcome: approve ? "Applied to this workspace" : "Declined"} : turn));
      if (approve) {
        const refreshed = await apiFetch<{ jobs: JobMatch[] }>("/api/jobs");
        setJobs(refreshed.jobs || []);
      }
    } catch (err) { setError((err as Error).message); }
    finally { setResolving(null); }
  }

  return <div className="mx-auto flex h-[calc(100dvh-11rem)] min-h-[540px] w-full max-w-[1600px] overflow-hidden lg:h-[calc(100dvh-8rem)]">
    {drawerOpen && <button type="button" aria-label="Close chat history" className="fixed inset-0 z-30 bg-originInk/25 lg:hidden" onClick={() => setDrawerOpen(false)} />}
    <aside aria-label="Chat history" className={`${drawerOpen ? "fixed inset-y-0 left-0 z-40 flex w-[280px]" : "hidden"} shrink-0 flex-col border-r border-originMist/60 bg-white/45 px-4 py-6 lg:flex lg:w-[260px] xl:w-[285px]`}>
      <div className="mb-5 flex items-center justify-between gap-2"><span className="font-serif text-2xl text-originInk">Copilot</span>
        <button type="button" className="rounded-lg p-2 text-originSubtle hover:bg-white lg:hidden" aria-label="Close sidebar" onClick={() => setDrawerOpen(false)}><X className="h-5 w-5" /></button></div>
      <Button onClick={newChat} disabled={busy} icon={<Plus className="h-4 w-4" />} className="w-full">New chat</Button>
      <p className="mb-2 mt-7 px-2 text-xs font-semibold uppercase tracking-wider text-originSubtle">Recent chats</p>
      <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto" aria-label="Recent chats">
        {conversations.length === 0 && <p className="px-2 text-sm text-originSubtle">Your chats will appear here.</p>}
        {conversations.map(conversation => <button key={conversation.id} type="button" disabled={busy} onClick={() => void openConversation(conversation)}
          aria-current={conversationId === conversation.id ? "page" : undefined}
          className={`flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm transition-colors ${conversationId === conversation.id ? "bg-white font-semibold text-originDeep shadow-sm" : "text-originInk hover:bg-white/70"}`}>
          <MessageSquare className="h-4 w-4 shrink-0 text-originSubtle" /><span className="truncate">{conversation.title}</span></button>)}
      </nav>
      <div className="border-t border-originMist pt-3 text-xs text-originSubtle">Ask naturally about any role</div>
    </aside>
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex min-h-16 items-center gap-3 px-4 sm:px-8">
        <button type="button" aria-label="Open chat history" className="rounded-lg p-2 text-originDeep lg:hidden" onClick={() => setDrawerOpen(true)}><Menu className="h-5 w-5" /></button>
        <div className="min-w-0 flex-1"><h1 className="truncate font-serif text-xl text-originInk sm:text-2xl">{conversations.find(item => item.id === conversationId)?.title || "New chat"}</h1>
          <p className="text-xs text-originSubtle">Your career workspace</p></div>
      </header>
      <main ref={scrollRef} onScroll={event => { const el = event.currentTarget; stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120; }}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8" aria-live="polite"><div className="mx-auto max-w-[760px] space-y-8">
        {turns.length === 0 && <div className="mx-auto flex min-h-[42vh] max-w-xl flex-col items-center justify-center text-center">
          <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-originSky/60 text-originDeep"><Sparkles className="h-6 w-6" /></span>
          <h2 className="font-serif text-4xl text-originInk">What’s on your mind?</h2>
          <p className="mt-2 text-sm text-originSubtle">Ask about any role, resume detail, or application. I’ll find the context.</p>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            <Button size="sm" onClick={() => void send("Which of my recent matches should I prioritize, and why?")}>Prioritize matches</Button>
            <Button size="sm" onClick={() => void send("What evidence in my resume is strongest for my recent roles?")}>Review my resume</Button>
            <Link href="/scraped" className="rounded-xl border border-originMist px-3 py-2 text-sm text-originDeep">Find a role</Link>
          </div></div>}
        {turns.map((turn, index) => <div key={index} className={turn.role === "user" ? "ml-auto max-w-[85%] rounded-2xl bg-originDeep px-4 py-3 text-white" : "max-w-full text-originInk"}>
          {turn.role === "assistant" && <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-originDeep"><Sparkles className="h-4 w-4" />Copilot</div>}
          {turn.role === "assistant" && turn.jobId && <Link href={`/jobs/${turn.jobId}`} className="mb-3 inline-flex max-w-full items-center gap-1 truncate rounded-full border border-originMist bg-white px-3 py-1 text-xs text-originDeep hover:underline">
            {jobs.find(job => job.id === turn.jobId)?.company || "Application"} · {jobs.find(job => job.id === turn.jobId)?.title || "Open role"}
          </Link>}
          {turn.role === "assistant" && <ActivityLog activity={turn.activity || []} live={busy && index === turns.length - 1} />}
          {turn.text ? <MarkdownRenderer content={turn.text} inverted={turn.role === "user"} /> : busy && index === turns.length - 1 ? <p className="animate-pulse text-sm text-originSubtle">Working…</p> : null}
          {turn.proposal && <div className="mt-4 space-y-3 rounded-2xl border border-originMist bg-white p-4 text-sm">
            <p className="font-semibold">{turn.proposal.detail || (turn.proposal.action === "set_status" ? `Set application status to ${turn.proposal.payload.status}` : "Save answer to application")}</p>
            {turn.proposal.action === "save_answer" && <><p>{turn.proposal.payload.question}</p><p className="whitespace-pre-wrap rounded-xl bg-originCanvas p-3">{turn.proposal.payload.answer}</p></>}
            {turn.outcome ? <p className="flex items-center gap-2 text-originSuccess"><CheckCircle2 className="h-4 w-4" />{turn.outcome}</p> : <div className="flex gap-2">
              <Button variant="filled" loading={resolving === turn.proposal.id} onClick={() => resolve(turn.proposal!, true)}>Approve</Button>
              <Button disabled={Boolean(resolving)} onClick={() => resolve(turn.proposal!, false)}>Decline</Button></div>}
            <Link className="text-originDeep underline" href={`/jobs/${turn.proposal.job_match_id}`}>Open application</Link></div>}
        </div>)}
        {error && <p className="rounded-xl bg-white p-3 text-sm text-originDanger" role="alert">{error}</p>}
      </div></main>
      <div className="bg-gradient-to-t from-originCanvas via-originCanvas/95 to-transparent px-4 pb-5 pt-8 sm:px-8">
        <form className="mx-auto flex max-w-[760px] items-end gap-2 rounded-3xl border border-originMist bg-white p-2 shadow-[0_12px_35px_-18px_rgba(4,89,145,0.45)]" onSubmit={event => { event.preventDefault(); void send(input); }}>
          <textarea aria-label="Ask your copilot" rows={2} className="max-h-36 min-h-12 min-w-0 flex-1 resize-none bg-transparent px-3 py-2 text-sm outline-none" value={input}
            onChange={event => setInput(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(input); } }}
            maxLength={8000} placeholder="Ask about a role, answer, resume, or application status…" />
          <Button variant="filled" loading={busy} disabled={!input.trim()} icon={<Send className="h-4 w-4" />} aria-label="Send request" type="submit" />
        </form><p className="mx-auto mt-2 max-w-[760px] text-center text-xs text-originSubtle">Changes to your applications always need your approval.</p>
      </div>
    </section>
  </div>;
}

"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowUp, BriefcaseBusiness, ChevronDown, Check, Copy, FileText, LoaderCircle, Paperclip, Plus, SlidersHorizontal, Sparkles, X } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { apiFetch, getCopilotWorkspace, resolveCopilotProposal, streamWorkspaceCopilot, type CopilotEvent, type CopilotProposal } from "@/lib/api";
import { supabase, type JobMatch } from "@/lib/supabase";

type Conversation = { id: string; title: string; job_match_id: string | null; updated_at: string };
type Message = { id: string; role: "user" | "assistant"; content: string; job_match_id?: string | null; proposal?: CopilotProposal & { status?: string }; activity?: string; outcome?: string };
type Stored = Omit<Message,"id">;
const actions = [
  { label: "Find jobs", prompt: "Find new matching jobs for my search profile.", icon: BriefcaseBusiness },
  { label: "Review a resume", prompt: "Review my current master resume and highlight gaps.", icon: FileText },
  { label: "Tailor to a job", prompt: "Tailor my resume for my top matched role.", icon: Sparkles },
];

function ChatWorkspace() {
  const params = useSearchParams();
  const requestedJob = params.get("job");
  const requestedConversation = params.get("conversation");
  const newRequested = params.get("new");
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(requestedJob);
  const [jobs, setJobs] = useState<JobMatch[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [actionsOpen, setActionsOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [attachUrl, setAttachUrl] = useState("");
  const [searchLabel, setSearchLabel] = useState("Your search preferences");
  const [copied, setCopied] = useState<string | null>(null);
  const [resolving, setResolving] = useState<string | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const active = useRef<string | null>(null);

  const openConversation = useCallback(async (conversation: Conversation) => {
    active.current = conversation.id;
    setConversationId(conversation.id);
    setJobId(conversation.job_match_id);
    setMessages([]);
    try {
      const result = await apiFetch<{ messages: Stored[] }>(`/api/copilot/conversations/${conversation.id}/messages`);
      if (active.current !== conversation.id) return;
      setMessages((result.messages || []).map((m) => ({ ...m, id: crypto.randomUUID(), outcome: m.proposal?.status && m.proposal.status !== "pending" ? m.proposal.status : undefined })));
    } catch (cause) { setError((cause as Error).message); }
  }, []);

  useEffect(() => {
    let live = true;
    if (newRequested || requestedJob) { active.current = null; setConversationId(null); setJobId(requestedJob); setMessages([]); }
    getCopilotWorkspace().then((workspace) => {
      if (!live) return;
      const list = workspace.conversations || [];
      setConversations(list);
      if (newRequested || requestedJob) return;
      const target = list.find((c) => c.id === requestedConversation) || workspace.default_conversation || list[0];
      if (target) void openConversation(target);
    }).catch((cause) => { if (live) setError((cause as Error).message); });
    apiFetch<{ jobs: JobMatch[] }>("/api/jobs").then((r) => { if (live) setJobs(r.jobs || []); }).catch(() => {});
    supabase.auth.getUser().then(({ data }) => {
      if (!data.user || !live) return;
      supabase.from("user_profiles").select("target_roles, preferred_locations").eq("user_id",data.user.id).maybeSingle().then(({ data: profile }) => {
        if (!profile || !live) return;
        const roles = (profile.target_roles as string[]) || [];
        const places = (profile.preferred_locations as string[]) || [];
        setSearchLabel(`${roles[0] || "Set your role"}${roles.length > 1 ? ` +${roles.length-1}` : ""} · ${places[0] || "Anywhere"}`);
      });
    });
    return () => { live = false; };
  }, [newRequested, requestedConversation, requestedJob, openConversation]);

  useEffect(() => { if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; }, [messages]);
  useEffect(() => { if (editor.current) { editor.current.style.height = "auto"; editor.current.style.height = `${Math.min(editor.current.scrollHeight,140)}px`; } }, [input]);

  function startNew() { active.current = null; setConversationId(null); setJobId(null); setMessages([]); setInput(""); setError(""); editor.current?.focus(); }

  async function send(raw: string) {
    const content = raw.trim();
    if (!content || busy) return;
    setBusy(true); setError(""); setInput(""); setActionsOpen(false);
    const replyId = crypto.randomUUID();
    setMessages((list) => [...list,{ id: crypto.randomUUID(),role:"user",content },{id:replyId,role:"assistant",content:"",activity:"Thinking"}]);
    try {
      let id = conversationId;
      if (!id) {
        const created = await apiFetch<{ conversation: Conversation }>("/api/copilot/conversations",{method:"POST",body:JSON.stringify({job_match_id:jobId})});
        id = created.conversation.id;
        active.current = id; setConversationId(id);
        setConversations((list)=>[created.conversation,...list]);
      }
      await streamWorkspaceCopilot(content,jobId,id,(event:CopilotEvent)=>{
        if (event.type === "focus" && event.job_match_id) setJobId(event.job_match_id);
        setMessages((list)=>list.map((m)=>m.id===replyId ? {
          ...m,
          content: event.type === "token" ? m.content+(event.token||"") : m.content,
          job_match_id: event.type === "focus" ? event.job_match_id : m.job_match_id,
          proposal: event.type === "proposal" ? event.proposal : m.proposal,
          activity: event.type === "node" || event.type === "tool" ? event.detail || event.node || event.tool : m.activity,
        }:m));
      });
      setConversations((list)=>list.map((c)=>c.id===id ? {...c,updated_at:new Date().toISOString(),title:c.title || content.slice(0,42)} : c));
    } catch (cause) {
      setError((cause as Error).message);
      setMessages((list)=>list.map((m)=>m.id===replyId && !m.content ? {...m,content:"I couldn’t finish that request. Please try again."} : m));
    } finally { setBusy(false); }
  }

  async function decide(proposal: CopilotProposal, approve: boolean) {
    setResolving(proposal.id);
    try {
      await resolveCopilotProposal(proposal.id,approve);
      setMessages((list)=>list.map((m)=>m.proposal?.id===proposal.id ? {...m,outcome:approve?"Applied to workspace":"Declined"} : m));
    } catch (cause) { setError((cause as Error).message); }
    finally { setResolving(null); }
  }

  const focused = jobs.find((j)=>j.id===jobId);
  return <div className="chat-page">
    <header className="chat-header">
      <Link href="/settings" className="search-summary" title="Edit your search"><BriefcaseBusiness size={15}/><span>{focused ? `${focused.company} · ${focused.title}` : searchLabel}</span><ChevronDown size={14}/></Link>
      <div className="chat-header-actions"><button type="button" className="subtle-button" onClick={startNew}><Plus size={14}/><span>New chat</span></button><Link href="/applications" className="dark-button">Tracker <ArrowUp size={13} className="rotate-45"/></Link></div>
    </header>
    <div className="chat-history" ref={scroll} aria-live="polite"><div className="chat-column">
      {messages.length === 0 ? <div className="chat-welcome"><div className="welcome-mark"><Sparkles size={17}/></div><h1>What can I help you with?</h1><p>Find jobs that fit, get your application ready, or work through what comes next.</p><div className="welcome-actions">{actions.map(({label,prompt,icon:Icon})=><button type="button" key={label} onClick={()=>void send(prompt)}><Icon size={15}/>{label}</button>)}</div></div> : messages.map((m)=><article key={m.id} className={`chat-message ${m.role}`}>
        {m.role==="user" ? <div className="user-bubble">{m.content}</div> : <div className="assistant-message">
          {m.job_match_id && jobs.find(j=>j.id===m.job_match_id) && <Link href={`/jobs/${m.job_match_id}`} className="inline-job-card"><div className="job-card-avatar">{jobs.find(j=>j.id===m.job_match_id)?.company.slice(0,1)}</div><div><strong>{jobs.find(j=>j.id===m.job_match_id)?.company}</strong><span>{jobs.find(j=>j.id===m.job_match_id)?.title}</span></div><span className="job-card-score">{jobs.find(j=>j.id===m.job_match_id)?.match_score}%</span></Link>}
          {busy && m===messages[messages.length-1] && m.activity && <div className="agent-activity"><span className="activity-dot"/>{m.activity}</div>}
          {m.content ? <div className="assistant-prose"><ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown></div> : <span className="thinking-dots"><i/><i/><i/></span>}
          {m.proposal && <div className="approval-card"><div><span>Review this action</span><strong>{m.proposal.detail || (m.proposal.action==="set_status" ? `Move to ${m.proposal.payload.status}` : "Save application answer")}</strong></div>{m.proposal.action==="save_answer" && <p>{m.proposal.payload.answer}</p>}<div className="approval-footer">{m.outcome ? <span><Check size={14}/>{m.outcome}</span> : <><button type="button" disabled={Boolean(resolving)} onClick={()=>void decide(m.proposal!,true)} className="dark-button">{resolving===m.proposal.id?"Saving…":"Approve"}</button><button type="button" disabled={Boolean(resolving)} onClick={()=>void decide(m.proposal!,false)} className="subtle-button">Decline</button></>}</div></div>}
          {m.content && <button type="button" className="copy-answer" onClick={async()=>{await navigator.clipboard.writeText(m.content);setCopied(m.id);setTimeout(()=>setCopied(null),1200)}}>{copied===m.id?<Check size={13}/>:<Copy size={13}/>} {copied===m.id?"Copied":"Copy"}</button>}
        </div>}
      </article>)}
    </div></div>
    <div className="composer-zone"><div className="composer-column">
      {error && <div className="chat-error" role="alert">{error}<button type="button" aria-label="Dismiss" onClick={()=>setError("")}><X size={14}/></button></div>}
      {attachOpen && <form className="attach-popover" onSubmit={(e)=>{e.preventDefault();if(attachUrl.trim()){void send(`Import and analyze this job link for me: ${attachUrl.trim()}`);setAttachOpen(false);setAttachUrl("")}}}><input type="url" value={attachUrl} onChange={(e)=>setAttachUrl(e.target.value)} placeholder="Paste a job URL" required/><button type="submit">Import</button></form>}
      <form className="chat-composer" onSubmit={(e)=>{e.preventDefault();void send(input)}}><div className="composer-input-row"><textarea ref={editor} value={input} onChange={(e)=>setInput(e.target.value)} onKeyDown={(e)=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();void send(input)}}} placeholder="Message Copilot" aria-label="Message Copilot" rows={1}/><button className="send-button" type="submit" disabled={busy||!input.trim()} aria-label="Send message">{busy?<LoaderCircle className="spin" size={18}/>:<ArrowUp size={18}/>}</button></div><div className="composer-tools"><Link href="/settings"><SlidersHorizontal size={15}/>Your search</Link><div><div className="actions-anchor"><button type="button" className="tool-button" onClick={()=>setActionsOpen(!actionsOpen)}><Sparkles size={15}/>Actions</button>{actionsOpen && <div className="actions-menu">{actions.map(({label,prompt,icon:Icon})=><button type="button" key={label} onClick={()=>void send(prompt)}><Icon size={16}/>{label}</button>)}</div>}</div><button type="button" className="tool-button" onClick={()=>setAttachOpen(!attachOpen)}><Paperclip size={15}/>Attach</button></div></div></form>
    </div></div>
  </div>;
}

export default function CopilotPage(){return <Suspense fallback={<div className="workspace-loading">Opening conversation…</div>}><ChatWorkspace/></Suspense>}

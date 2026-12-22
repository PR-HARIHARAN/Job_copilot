"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowUp, ArrowUpRight, BriefcaseBusiness, ChevronDown, Check, ClipboardList, Copy, FileText, LoaderCircle, Paperclip, Plus, SlidersHorizontal, Sparkles, X } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { apiFetch, getCopilotWorkspace, resolveCopilotProposal, streamWorkspaceCopilot, type CopilotClarification, type CopilotEvent, type CopilotProposal } from "@/lib/api";
import { supabase, type JobMatch } from "@/lib/supabase";
import { AgentTrace, type TraceStep } from "@/components/ui/AgentTrace";

type Conversation = { id: string; title: string; job_match_id: string | null; updated_at: string };
type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  job_match_id?: string | null;
  proposal?: CopilotProposal;
  trace?: TraceStep[];
  outcome?: string;
  suggestions?: boolean;
  clarification?: CopilotClarification;
};
type SearchRun = { status: string; result?: { job_ids?: string[]; jobs_found?: number }; error?: string };
type Stored = Omit<Message, "id"> & {
  artifact_refs?: Array<{type: string; request?: CopilotClarification}>;
};
const actions = [
  { label: "Find jobs", prompt: "Find new matching jobs for my search profile.", icon: BriefcaseBusiness },
  { label: "Review resume", prompt: "Review my current master resume and highlight gaps.", icon: FileText },
  { label: "Review tasks", prompt: "Review my recent tasks.", icon: ClipboardList },
];

function SearchCard({proposal,run,jobs,resolving,onDecision,onOpenSearch,onOpenJob}:{
  proposal:CopilotProposal;run?:SearchRun;jobs:JobMatch[];resolving:boolean;
  onDecision:(approve:boolean)=>void;onOpenSearch:()=>void;onOpenJob:(id:string)=>void;
}){
  const ids=run?.result?.job_ids||[];
  const picks=ids.map(id=>jobs.find(job=>job.id===id)).filter((job):job is JobMatch=>Boolean(job));
  const status=proposal.status||"pending";
  const done=run?.status==="succeeded";
  const stopped=run?.status==="failed"||run?.status==="cancelled";
  const phase=status==="pending"?"Waiting for your approval":status==="rejected"?"Search declined"
    :done?"Search complete":run?.status==="failed"?"Search failed":run?.status==="cancelled"?"Search stopped"
    :run?.status==="running"?"Searching for roles":"Search queued";
  return <div className="search-flow-card">
    <div className="search-flow-step" role="status"><span className={`search-flow-dot ${done?"complete":""}`}/>{phase}</div>
    <button type="button" className="search-filter-card" onClick={onOpenSearch}>
      <span>SEARCH PREFERENCES <ArrowUpRight size={13}/></span>
      <strong>{proposal.payload.target_roles?.join(" · ")||"Your target roles"}</strong>
      <small>{proposal.payload.years_experience||0} years experience · {proposal.payload.preferred_locations?.length?proposal.payload.preferred_locations.join(", "):"Any location"}</small>
      <small>{proposal.payload.min_compensation?`From ${proposal.payload.min_compensation}`:"No compensation floor saved"}</small>
    </button>
    {status==="pending"&&<div className="search-flow-actions"><button type="button" className="dark-button" disabled={resolving} onClick={()=>onDecision(true)}>{resolving?"Starting…":"Looks good · Find jobs"}</button><button type="button" className="subtle-button" disabled={resolving} onClick={()=>onDecision(false)}>Not now</button></div>}
    {status==="applied"&&<>
      {!done && !stopped && <div className="search-flow-step"><span className="search-pixel-loader" aria-hidden="true">{Array.from({length:9},(_,i)=><i key={i}/>)}</span>{run?.status==="running"?"Checking listings against your profile…":"Waiting for the search to start…"}</div>}
      {run?.error&&<p className="search-flow-error">{run.error}</p>}
      {done&&<div className="search-picks"><div className="search-picks-heading"><strong>Your picks</strong><span>{picks.length} roles</span></div>{picks.length?picks.map(job=><button type="button" key={job.id} className="search-pick" onClick={()=>onOpenJob(job.id)}><span className="job-card-avatar">{job.company.slice(0,1)}</span><span><strong>{job.title}</strong><small>{job.company} · {job.compensation||"Pay not listed"}</small><small>{job.why_match||job.summary||"Open to review the match"}</small></span><span className="score-pill">{job.match_score}%</span></button>):<p className="search-empty">No new roles passed the checks this time. Your saved preferences are unchanged.</p>}</div>}
    </>}
  </div>;
}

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
  const [searchRuns, setSearchRuns] = useState<Record<string, SearchRun>>({});
  const [panelJob, setPanelJob] = useState<string | null>(null);
  const [panelSearch, setPanelSearch] = useState<CopilotProposal | null>(null);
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
      setMessages((result.messages || []).map((m) => ({
        ...m,
        id: crypto.randomUUID(),
        outcome: m.proposal?.status && m.proposal.status !== "pending" ? m.proposal.status : undefined,
        suggestions: m.artifact_refs?.some(ref => ref.type === "suggestions"),
        clarification: m.artifact_refs?.find(ref => ref.type === "clarification")?.request,
      })));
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
    apiFetch<{ jobs: JobMatch[] }>("/api/jobs?limit=100&include_jd=true").then((r) => { if (live) setJobs(r.jobs || []); }).catch(() => {});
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

  useEffect(() => {
    const runIds = [...new Set(messages.map(m => m.proposal?.action === "find_jobs" ? m.proposal.payload.run_id : null).filter((id):id is string => Boolean(id)))];
    if (!runIds.length) return;
    let live = true;
    let timer: number | undefined;
    const refresh = async () => {
      const updates = await Promise.all(runIds.map(async id => {
        try { const data = await apiFetch<{run:SearchRun}>(`/api/runs/${id}`); return [id,data.run] as const; }
        catch { return null; }
      }));
      if (!live) return;
      setSearchRuns(prev => ({...prev,...Object.fromEntries(updates.filter((v):v is readonly [string,SearchRun] => Boolean(v)))}));
      if (updates.some(item => item?.[1].status === "succeeded")) {
        apiFetch<{jobs:JobMatch[]}>("/api/jobs?limit=100&include_jd=true").then(data => { if (live) setJobs(data.jobs || []); }).catch(() => {});
      }
      if (updates.every(item => item && ["succeeded","failed","cancelled"].includes(item[1].status)) && timer) window.clearInterval(timer);
    };
    void refresh();
    timer = window.setInterval(() => { void refresh(); }, 3500);
    return () => { live = false; window.clearInterval(timer); };
  }, [messages]);

  function startNew() { active.current = null; setConversationId(null); setJobId(null); setMessages([]); setInput(""); setError(""); editor.current?.focus(); }

  async function send(raw: string) {
    const content = raw.trim();
    if (!content || busy) return;
    setBusy(true); setError(""); setInput(""); setActionsOpen(false);
    const replyId = crypto.randomUUID();
    setMessages((list) => [...list,{ id: crypto.randomUUID(),role:"user",content },{id:replyId,role:"assistant",content:"",trace:[]}]);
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
          suggestions: m.suggestions || event.type === "suggestions",
          clarification: event.type === "clarification" ? event.request : m.clarification,
          trace: event.type === "node" || event.type === "tool" ? (() => {
            const key = `${event.type}:${event.node || event.tool || "step"}`;
            const previous = m.trace || [];
            const step: TraceStep = { key, label: event.detail || event.node || event.tool || "Working", status: event.status === "error" ? "error" : event.status === "done" ? "done" : "running" };
            return previous.some(item => item.key === key) ? previous.map(item => item.key === key ? step : item) : [...previous, step];
          })() : m.trace,
        }:m));
      });
      setConversations((list)=>list.map((c)=>c.id===id ? {...c,updated_at:new Date().toISOString(),title:c.title || content.slice(0,42)} : c));
    } catch (cause) {
      setError((cause as Error).message);
      setMessages((list)=>list.map((m)=>m.id===replyId ? {
        ...m,
        content:m.content || "I couldn’t finish that request. Please try again.",
        trace:(m.trace || []).map(step => step.status === "running" ? {...step,status:"error" as const} : step),
      } : m));
    } finally { setBusy(false); }
  }

  async function decide(proposal: CopilotProposal, approve: boolean) {
    setResolving(proposal.id);
    try {
      const result = await resolveCopilotProposal(proposal.id,approve);
      setMessages((list)=>list.map((m)=>m.proposal?.id===proposal.id ? {...m,proposal:{...m.proposal!,status:approve?"applied":"rejected",payload:{...m.proposal!.payload,...(result.result.run_id?{run_id:result.result.run_id}:{})}},outcome:proposal.action==="find_jobs"?(approve?"Search approved":"Search cancelled"):(approve?"Applied to workspace":"Declined")} : m));
    } catch (cause) { setError((cause as Error).message); }
    finally { setResolving(null); }
  }

  const focused = jobs.find((j)=>j.id===jobId);
  const selectedJob = jobs.find(j => j.id === panelJob);
  return <div className={`chat-page ${panelJob||panelSearch?"with-panel":""}`}>
    <header className="chat-header">
      <Link href="/settings" className="search-summary" title="Edit your search"><BriefcaseBusiness size={15}/><span>{focused ? `${focused.company} · ${focused.title}` : searchLabel}</span><ChevronDown size={14}/></Link>
      <div className="chat-header-actions"><button type="button" className="subtle-button" onClick={startNew}><Plus size={14}/><span>New chat</span></button><Link href="/applications" className="dark-button">Tracker <ArrowUp size={13} className="rotate-45"/></Link></div>
    </header>
    <div className="chat-history" ref={scroll} aria-live="polite"><div className="chat-column">
      {messages.length === 0 ? <div className="chat-welcome"><div className="welcome-mark"><Sparkles size={17}/></div><h1>What can I help you with?</h1><p>Find jobs that fit, get your application ready, or work through what comes next.</p><div className="welcome-actions">{actions.map(({label,prompt,icon:Icon})=><button type="button" key={label} onClick={()=>void send(prompt)}><Icon size={15}/>{label}</button>)}</div></div> : messages.map((m)=><article key={m.id} className={`chat-message ${m.role}`}>
        {m.role==="user" ? <div className="user-bubble">{m.content}</div> : <div className="assistant-message">
          {m.job_match_id && jobs.find(j=>j.id===m.job_match_id) && <Link href={`/jobs/${m.job_match_id}`} className="inline-job-card"><div className="job-card-avatar">{jobs.find(j=>j.id===m.job_match_id)?.company.slice(0,1)}</div><div><strong>{jobs.find(j=>j.id===m.job_match_id)?.company}</strong><span>{jobs.find(j=>j.id===m.job_match_id)?.title}</span></div><span className="job-card-score">{jobs.find(j=>j.id===m.job_match_id)?.match_score}%</span></Link>}
          {(m.trace?.length || (busy && m===messages[messages.length-1])) ? <AgentTrace steps={m.trace || []} working={busy && m===messages[messages.length-1]} /> : null}
          {m.content && !m.clarification ? <div className="assistant-prose"><ReactMarkdown remarkPlugins={[remarkGfm]}>{m.proposal?.action==="find_jobs"&&m.proposal.status==="applied"?(m.proposal.payload.run_id&&searchRuns[m.proposal.payload.run_id]?.status==="succeeded"?"The search is complete. Review your picks below, then open a role to see the evidence and gaps.":"Search approved. I’m checking live roles against your resume and saved preferences."):m.content}</ReactMarkdown></div> : null}
          {m.clarification && <section className="approval-card copilot-clarification">
            <strong>{m.clarification.prompt}</strong>
            {m === messages.at(-1) && <div className="approval-footer">
              {m.clarification.field === "resume"
                ? <Link href="/resume" className="subtle-button">Open Resumes</Link>
                : <button type="button" className="subtle-button" onClick={() => editor.current?.focus()}>Reply in chat</button>}
            </div>}
          </section>}
          {m.suggestions && m === messages.at(-1) && <div className="welcome-actions">
            {actions.map(({label, prompt, icon: Icon}) => <button type="button" key={label} disabled={busy} onClick={() => void send(prompt)}><Icon size={15}/>{label}</button>)}
          </div>}
          {m.proposal?.action==="find_jobs"&&<SearchCard proposal={m.proposal} run={m.proposal.payload.run_id?searchRuns[m.proposal.payload.run_id]:undefined} jobs={jobs} resolving={resolving===m.proposal.id} onDecision={approve=>void decide(m.proposal!,approve)} onOpenSearch={()=>{setPanelJob(null);setPanelSearch(m.proposal!)}} onOpenJob={id=>{setPanelSearch(null);setPanelJob(id)}}/>}
          {m.proposal&&m.proposal.action!=="find_jobs"&&<div className="approval-card"><div><span>Review this action</span><strong>{m.proposal.detail || (m.proposal.action==="set_status" ? `Move to ${m.proposal.payload.status}` : "Save application answer")}</strong></div>{m.proposal.action==="save_answer" && <p>{m.proposal.payload.answer}</p>}<div className="approval-footer">{m.outcome ? <span><Check size={14}/>{m.outcome}</span> : <><button type="button" disabled={Boolean(resolving)} onClick={()=>void decide(m.proposal!,true)} className="dark-button">{resolving===m.proposal.id?"Saving…":"Approve"}</button><button type="button" disabled={Boolean(resolving)} onClick={()=>void decide(m.proposal!,false)} className="subtle-button">Decline</button></>}</div></div>}
          {m.content && <button type="button" className="copy-answer" onClick={async()=>{await navigator.clipboard.writeText(m.content);setCopied(m.id);setTimeout(()=>setCopied(null),1200)}}>{copied===m.id?<Check size={13}/>:<Copy size={13}/>} {copied===m.id?"Copied":"Copy"}</button>}
        </div>}
      </article>)}
    </div></div>
    <div className="composer-zone"><div className="composer-column">
      {error && <div className="chat-error" role="alert">{error}<button type="button" aria-label="Dismiss" onClick={()=>setError("")}><X size={14}/></button></div>}
      {attachOpen && <form className="attach-popover" onSubmit={(e)=>{e.preventDefault();if(attachUrl.trim()){void send(`Import and analyze this job link for me: ${attachUrl.trim()}`);setAttachOpen(false);setAttachUrl("")}}}><input type="url" value={attachUrl} onChange={(e)=>setAttachUrl(e.target.value)} placeholder="Paste a job URL" required/><button type="submit">Import</button></form>}
      <form className="chat-composer" onSubmit={(e)=>{e.preventDefault();void send(input)}}><div className="composer-input-row"><textarea ref={editor} value={input} onChange={(e)=>setInput(e.target.value)} onKeyDown={(e)=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();void send(input)}}} placeholder="Message JobCopilot" aria-label="Message JobCopilot" rows={1}/><button className="send-button" type="submit" disabled={busy||!input.trim()} aria-label="Send message">{busy?<LoaderCircle className="spin" size={18}/>:<ArrowUp size={18}/>}</button></div><div className="composer-tools"><Link href="/settings"><SlidersHorizontal size={15}/>Your search</Link><div><div className="actions-anchor"><button type="button" className="tool-button" onClick={()=>setActionsOpen(!actionsOpen)}><Sparkles size={15}/>Actions</button>{actionsOpen && <div className="actions-menu">{actions.map(({label,prompt,icon:Icon})=><button type="button" key={label} onClick={()=>void send(prompt)}><Icon size={16}/>{label}</button>)}</div>}</div><button type="button" className="tool-button" onClick={()=>setAttachOpen(!attachOpen)}><Paperclip size={15}/>Attach</button></div></div></form>
    </div></div>
    {(panelSearch||selectedJob)&&<aside className="copilot-side-panel" aria-label={panelSearch?"Search preferences":"Role details"}>
      <div className="side-panel-header"><div><span className="auth-kicker">{panelSearch?"REVIEW THE SEARCH":"YOUR PICK"}</span><h2>{panelSearch?"Search preferences":selectedJob?.title}</h2></div><button type="button" className="icon-button" aria-label="Close panel" onClick={()=>{setPanelSearch(null);setPanelJob(null)}}><X size={16}/></button></div>
      <div className="side-panel-body">{panelSearch?<><p className="panel-intro">These are the saved preferences this search will use. Opening this panel does not change them.</p><div className="side-detail"><span>Target roles</span><strong>{panelSearch.payload.target_roles?.join(", ")||"None saved"}</strong></div><div className="side-detail"><span>Locations</span><strong>{panelSearch.payload.preferred_locations?.join(", ")||"Any location"}</strong></div><div className="side-detail"><span>Experience</span><strong>{panelSearch.payload.years_experience||0} years</strong></div><div className="side-detail"><span>Minimum compensation</span><strong>{panelSearch.payload.min_compensation||"No minimum saved"}</strong></div><Link href="/settings" className="subtle-button">Edit saved preferences <ArrowUpRight size={14}/></Link></>:selectedJob&&<><div className="side-company"><span className="job-card-avatar">{selectedJob.company.slice(0,1)}</span><div><strong>{selectedJob.company}</strong><small>{selectedJob.source_ats} · {selectedJob.compensation||"Pay not listed"}</small></div><span className="score-pill">{selectedJob.match_score}% match</span></div><section><h3>Why it fits</h3><p>{selectedJob.why_match||selectedJob.summary||"Review the role to assess the fit."}</p></section>{selectedJob.missing_keywords?.length>0&&<section><h3>Worth checking</h3><p>These requirements are not clearly shown in your resume.</p><div className="chip-list">{selectedJob.missing_keywords.map(k=><span className="chip" key={k}>{k}</span>)}</div></section>}<section><h3>Role summary</h3><div className="assistant-prose"><ReactMarkdown remarkPlugins={[remarkGfm]}>{selectedJob.jd_markdown?.slice(0,2400)||"No description was captured."}</ReactMarkdown></div></section><div className="side-panel-actions"><Link href={`/jobs/${selectedJob.id}`} className="subtle-button">Open workspace</Link><a href={selectedJob.url} target="_blank" rel="noopener noreferrer" className="dark-button">Apply on employer site <ArrowUpRight size={13}/></a></div></>}
      </div>
    </aside>}
  </div>;
}

export default function CopilotPage(){return <Suspense fallback={<div className="workspace-loading">Opening conversation…</div>}><ChatWorkspace/></Suspense>}

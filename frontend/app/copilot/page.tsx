"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowUp, ArrowUpRight, BriefcaseBusiness, Check, ClipboardList, Copy, FileText, LoaderCircle, Paperclip, Plus, SlidersHorizontal, Sparkles, X } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { apiFetch, getCopilotWorkspace, resolveCopilotProposal, streamWorkspaceCopilot, type CopilotClarification, type CopilotEvent, type CopilotProposal } from "@/lib/api";
import type { JobMatch } from "@/lib/supabase";
import { AgentTrace, type TraceStep } from "@/components/ui/AgentTrace";
import { ReplyLoading } from "@/components/ui/ReplyLoading";

type Conversation = { id: string; title: string; job_match_id: string | null; updated_at: string };
type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  job_match_id?: string | null;
  proposal?: CopilotProposal;
  trace?: TraceStep[];
  startedAt?: number;
  outcome?: string;
  clarification?: CopilotClarification;
};
type RunEvent = { id: number; event_type: string; payload: { status?: string; message?: string } };
type SearchRun = { status: string; result?: { job_ids?: string[]; jobs_found?: number }; error?: string; events: RunEvent[] };
type Stored = Omit<Message, "id"> & {
  artifact_refs?: Array<{type: string; request?: CopilotClarification}>;
  activity?: CopilotEvent[];
};

function recordActivity(steps: TraceStep[], event: CopilotEvent): TraceStep[] {
  const name = event.type === "node" ? event.node : event.type === "tool" ? event.tool : undefined;
  if (!name || !event.detail || !["running", "done", "error"].includes(event.status || "")) return steps;
  const key = `${event.type}:${name}`;
  const step = { key, label: event.detail, status: event.status as TraceStep["status"] };
  return [...steps.filter(previous => previous.key !== key
    && (previous.label !== step.label || previous.status !== step.status)), step];
}

function visibleActivity(steps: TraceStep[] = []): TraceStep[] {
  return steps.filter(({ key }) =>
    !["node:candidates", "tool:jobs", "node:route", "tool:route", "node:context",
      "tool:workspace", "node:respond"].includes(key) && !key.startsWith("tool:route:"),
  );
}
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
  const events = run?.events.filter(event => event.payload.message) || [];
  const latestEvent = events.at(-1);
  const phase=status==="pending"?"Waiting for your approval":status==="rejected"?"Search declined"
    :done?"Search complete":run?.status==="failed"?"Search failed":run?.status==="cancelled"?"Search stopped"
    :run ? `Search ${run.status.replaceAll("_", " ")}` : "Search approved";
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
      {latestEvent && <p className="search-flow-step" role="status">{latestEvent.payload.message}</p>}
      {events.length > 1 && <details className="search-run-activity">
        <summary>Search activity · {events.length} events</summary>
        <ol>{events.map(event => <li key={event.id}>
          <span>{event.event_type.replaceAll("_", " ")}{event.payload.status ? ` · ${event.payload.status}` : ""}</span>
          {event.payload.message}
        </li>)}</ol>
      </details>}
      {run?.error&&<p className="search-flow-error">{run.error}</p>}
      {done&&<div className="search-picks"><div className="search-picks-heading"><strong>Your picks</strong><span>{picks.length} roles</span></div>{picks.length?picks.map(job=><button type="button" key={job.id} className="search-pick" onClick={()=>onOpenJob(job.id)}><span className="job-card-avatar">{job.company.slice(0,1)}</span><span><strong>{job.title}</strong><small>{job.company} · {job.compensation||"Pay not listed"}</small><small>{job.why_match||job.summary||"Open to review the match"}</small></span><span className="score-pill">{job.match_score}%</span></button>):<p className="search-empty">No new roles passed the checks this time. Your saved preferences are unchanged.</p>}</div>}
    </>}
  </div>;
}

function ChatWorkspace() {
  const params = useSearchParams();
  const router = useRouter();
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
  const [copied, setCopied] = useState<string | null>(null);
  const [resolving, setResolving] = useState<string | null>(null);
  const [searchRuns, setSearchRuns] = useState<Record<string, SearchRun>>({});
  const [panelJob, setPanelJob] = useState<string | null>(null);
  const [panelSearch, setPanelSearch] = useState<CopilotProposal | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const active = useRef<string | null>(null);
  const turn = useRef<AbortController | null>(null);
  const [loadingConversation, setLoadingConversation] = useState(!newRequested && !requestedJob);

  useEffect(() => () => turn.current?.abort(), []);

  useEffect(() => {
    function onDeleted(event: Event) {
      const id = (event as CustomEvent<string>).detail;
      if (active.current !== id && requestedConversation !== id) return;
      turn.current?.abort();
      active.current = null;
      setConversationId(null);
      setJobId(null);
      setMessages([]);
      setPanelJob(null);
      setPanelSearch(null);
      setError("");
      router.replace("/copilot?new=1");
    }
    window.addEventListener("copilot:thread-deleted", onDeleted);
    return () => window.removeEventListener("copilot:thread-deleted", onDeleted);
  }, [requestedConversation, router]);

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
        clarification: m.artifact_refs?.find(ref => ref.type === "clarification")?.request,
        trace: (m.activity || []).reduce(recordActivity, []),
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
      const target = requestedConversation
        ? list.find(c => c.id === requestedConversation)
        : workspace.default_conversation || list[0];
      return target ? openConversation(target) : undefined;
    }).catch((cause) => { if (live) setError((cause as Error).message); })
      .finally(() => { if (live) setLoadingConversation(false); });
    apiFetch<{ jobs: JobMatch[] }>("/api/jobs?limit=100&include_jd=true").then((r) => { if (live) setJobs(r.jobs || []); }).catch(() => {});
    return () => { live = false; };
  }, [newRequested, requestedConversation, requestedJob, openConversation]);

  useEffect(() => { if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; }, [messages]);
  useEffect(() => { if (editor.current) { editor.current.style.height = "auto"; editor.current.style.height = `${Math.min(editor.current.scrollHeight,140)}px`; } }, [input]);

  const searchRunIds = [...new Set(messages.flatMap(message =>
    message.proposal?.action === "find_jobs" && message.proposal.payload.run_id ? [message.proposal.payload.run_id] : [],
  ))].join(",");

  useEffect(() => {
    if (!searchRunIds) return;
    const runIds = searchRunIds.split(",");
    let live = true;
    let timer: number | undefined;
    const snapshots = new Map<string, SearchRun>();
    const refresh = async () => {
      const updates = await Promise.all(runIds.map(async id => {
        const previous = snapshots.get(id);
        try {
          const cursor = previous?.events.at(-1)?.id ?? 0;
          const data = await apiFetch<{run: Omit<SearchRun, "events">; events: RunEvent[]}>(`/api/runs/${id}/events?after_id=${cursor}`);
          const run: SearchRun = { ...data.run, events: [...(previous?.events || []), ...data.events] };
          snapshots.set(id, run);
          return { id, run, settled: previous?.status === run.status && ["succeeded", "failed", "cancelled"].includes(run.status) && !data.events.length,
            justSucceeded: previous?.status !== "succeeded" && run.status === "succeeded" };
        }
        catch { return null; }
      }));
      if (!live) return;
      setSearchRuns(prev => ({ ...prev, ...Object.fromEntries(snapshots) }));
      if (updates.some(item => item?.justSucceeded)) {
        apiFetch<{jobs:JobMatch[]}>("/api/jobs?limit=100&include_jd=true").then(data => { if (live) setJobs(data.jobs || []); }).catch(() => {});
      }
      if (!updates.every(item => item?.settled)) timer = window.setTimeout(() => void refresh(), 3500);
    };
    void refresh();
    return () => { live = false; window.clearTimeout(timer); };
  }, [searchRunIds]);

  function startNew() {
    turn.current?.abort();
    active.current = null;
    setConversationId(null);
    setJobId(null);
    setMessages([]);
    setInput("");
    setError("");
    setPanelJob(null);
    setPanelSearch(null);
    if (!newRequested) router.push("/copilot?new=1");
    editor.current?.focus();
  }

  async function send(raw: string) {
    const content = raw.trim();
    if (!content || loadingConversation || turn.current) return;
    const request = new AbortController();
    turn.current = request;
    setBusy(true); setError(""); setInput(""); setActionsOpen(false);
    const replyId = crypto.randomUUID();
    const startedAt = performance.now();
    setMessages((list) => [...list,{ id: crypto.randomUUID(),role:"user",content },{id:replyId,role:"assistant",content:"",trace:[],startedAt}]);
    try {
      let id = conversationId;
      if (!id) {
        const created = await apiFetch<{ conversation: Conversation }>("/api/copilot/conversations",{method:"POST",signal:request.signal,body:JSON.stringify({job_match_id:jobId})});
        if (request.signal.aborted) return;
        id = created.conversation.id;
        active.current = id; setConversationId(id);
        setConversations((list)=>[created.conversation,...list]);
      }
      await streamWorkspaceCopilot(content,jobId,id,(event:CopilotEvent)=>{
        if (request.signal.aborted || active.current !== id) return;
        if (event.type === "focus" && event.job_match_id) setJobId(event.job_match_id);
        setMessages((list)=>list.map((m)=>m.id===replyId ? {
          ...m,
          content: event.type === "token" ? m.content+(event.token||"") : m.content,
          job_match_id: event.type === "focus" ? event.job_match_id : m.job_match_id,
          proposal: event.type === "proposal" ? event.proposal : m.proposal,
          clarification: event.type === "clarification" ? event.request : m.clarification,
          trace: recordActivity(m.trace || [], event),
        }:m));
      }, request.signal);
      setConversations((list)=>list.map((c)=>c.id===id ? {...c,updated_at:new Date().toISOString(),title:c.title || content.slice(0,42)} : c));
      window.dispatchEvent(new Event("copilot:threads-changed"));
    } catch (cause) {
      if (request.signal.aborted) return;
      setError((cause as Error).message);
      setMessages((list)=>list.map((m)=>m.id===replyId ? {
        ...m,
        content:m.content || "I couldn’t finish that request. Please try again.",
      } : m));
    } finally {
      if (turn.current === request) {
        turn.current = null;
        setBusy(false);
      }
    }
  }

  async function decide(proposal: CopilotProposal, approve: boolean) {
    setResolving(proposal.id);
    try {
      const result = await resolveCopilotProposal(proposal.id,approve);
      setMessages((list)=>list.map((m)=>m.proposal?.id===proposal.id ? {...m,proposal:{...m.proposal!,status:approve?"applied":"rejected",payload:{...m.proposal!.payload,...(result.result.run_id?{run_id:result.result.run_id}:{})}},outcome:proposal.action==="find_jobs"?(approve?"Search approved":"Search cancelled"):(approve?"Applied to workspace":"Declined")} : m));
    } catch (cause) { setError((cause as Error).message); }
    finally { setResolving(null); }
  }

  const selectedJob = jobs.find(j => j.id === panelJob);
  return <div className={`chat-page ${panelJob||panelSearch?"with-panel":""}`}>
    <header className="chat-header">
      <div className="chat-header-actions"><button type="button" className="subtle-button" onClick={startNew}><Plus size={14}/><span>New chat</span></button><Link href="/applications" className="dark-button">Tracker <ArrowUp size={13} className="rotate-45"/></Link></div>
    </header>
    <div className="chat-history" ref={scroll} aria-live="polite"><div className="chat-column">
      {messages.length === 0 ? <div className="chat-welcome"><div className="welcome-mark"><Sparkles size={17}/></div><h1>What can I help you with?</h1><p>Find jobs that fit, get your application ready, or work through what comes next.</p><div className="welcome-actions">{actions.map(({label,prompt,icon:Icon})=><button type="button" key={label} onClick={()=>void send(prompt)}><Icon size={15}/>{label}</button>)}</div></div> : messages.map((m)=><article key={m.id} className={`chat-message ${m.role}`}>
        {m.role==="user" ? <div className="user-bubble">{m.content}</div> : <div className="assistant-message">
          {m.job_match_id && jobs.find(j=>j.id===m.job_match_id) && <Link href={`/jobs/${m.job_match_id}`} className="inline-job-card"><div className="job-card-avatar">{jobs.find(j=>j.id===m.job_match_id)?.company.slice(0,1)}</div><div><strong>{jobs.find(j=>j.id===m.job_match_id)?.company}</strong><span>{jobs.find(j=>j.id===m.job_match_id)?.title}</span></div><span className="job-card-score">{jobs.find(j=>j.id===m.job_match_id)?.match_score}%</span></Link>}
          <AgentTrace steps={visibleActivity(m.trace)} working={busy && m===messages[messages.length-1]} />
          {busy && m === messages.at(-1) && m.startedAt !== undefined && !m.content
            && !m.proposal && !m.clarification && visibleActivity(m.trace).length === 0
            && <ReplyLoading startedAt={m.startedAt} />}
          {m.content && !m.clarification ? <div className="assistant-prose"><ReactMarkdown remarkPlugins={[remarkGfm]}>{m.proposal?.action==="find_jobs"&&m.proposal.status==="applied" ? "Search approved." : m.content}</ReactMarkdown></div> : null}
          {m.clarification && <section className="approval-card copilot-clarification">
            <strong>{m.clarification.prompt}</strong>
            {m === messages.at(-1) && <div className="approval-footer">
              {m.clarification.field === "resume"
                ? <Link href="/resume" className="subtle-button">Open Resumes</Link>
                : <button type="button" className="subtle-button" onClick={() => editor.current?.focus()}>Reply in chat</button>}
            </div>}
          </section>}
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

function ConversationRoute() {
  const params = useSearchParams();
  return <ChatWorkspace key={params.toString()} />;
}

export default function CopilotPage(){return <Suspense fallback={<div className="workspace-loading">Opening conversation…</div>}><ConversationRoute/></Suspense>}

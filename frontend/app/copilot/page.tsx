"use client";

import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowUp, ArrowUpRight, BriefcaseBusiness, Check, ClipboardList, Copy, FileText, LoaderCircle, Paperclip, Plus, SlidersHorizontal, Sparkles, X } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { apiFetch, resolveCopilotProposal, streamWorkspaceCopilot, type CopilotClarification, type CopilotEvent, type CopilotProposal } from "@/lib/api";
import type { JobMatch } from "@/lib/supabase";
import { AgentTrace, type TraceStep } from "@/components/ui/AgentTrace";
import { ReplyLoading } from "@/components/ui/ReplyLoading";
import { CopilotPanel } from "@/components/CopilotPanel";
import { JobSourceCard } from "@/components/JobSourceCard";
import { PostingLink, ScreenedPostings, type ScreenedPosting } from "@/components/ScreenedPostings";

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
  importRunId?: string;
  tailorRunId?: string;
  searchRunId?: string;
};
type RunEvent = { id: number; event_type: string; payload: {
  attempt?: number; status?: string; message?: string; job_id?: string; provider?: string;
  company?: string; verdict?: string; screened_jobs?: ScreenedPosting[];
  url?: string; discovery_source_url?: string; title?: string; location?: string;
} };
type ReviewJob = Pick<JobMatch, "company" | "title" | "url"> & { location: string };
type SearchRun = {
  leased_until?:string|null; attempt_count?: number; status: string; can_resume?: boolean; error?: string; events: RunEvent[];
  result?: {
    saved_resume?: { id: string; name: string; job_match_id: string };
    job_ids?: string[]; jobs_found?: number; job_id?: string | null; job?: JobMatch | null;
    review_jobs?: ReviewJob[]; filter_counts?: Record<string, number>;
    scoring_counts?: {failed:number;deferred:number};
    screened_jobs?: ScreenedPosting[];
  };
};
type MatchCache = Map<string, {jobs: JobMatch[]; at: number}>;
type RunCache = Map<string, {run: SearchRun; settled: boolean; at: number}>;
type Stored = Omit<Message, "id"> & {
  id: string;
  artifact_refs?: Array<{type: string; request?: CopilotClarification; run_id?: string; workflow_type?: string}>;
  activity?: CopilotEvent[];
};
type HistoryPage = { conversation: Conversation; messages: Stored[]; next_offset: number | null };
type CachedHistory = HistoryPage & { loadedAt: number };
const HISTORY_PAGE_SIZE = 20;
const HISTORY_REUSE_MS = 20_000;

function restoreMessage(message: Stored): Message {
  return {
    ...message,
    outcome: message.proposal?.status && message.proposal.status !== "pending" ? message.proposal.status : undefined,
    clarification: message.artifact_refs?.find(ref => ref.type === "clarification")?.request,
    tailorRunId: message.artifact_refs?.find(ref => ref.type === "run.linked" && ref.workflow_type === "tailor_resume")?.run_id,
    importRunId: message.artifact_refs?.find(ref => ref.type === "run.linked" && ref.workflow_type === "manual_job")?.run_id,
    searchRunId: message.artifact_refs?.find(ref => ref.type === "run.linked" && ref.workflow_type === "daily_pipeline")?.run_id,
    trace: (message.activity || []).reduce(recordActivity, []),
  };
}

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

const searchStages: Record<string, [string, string]> = {
  plan: ["Preparing the search", "Search prepared"],
  discover: ["Finding job postings", "Job sources searched"],
  extract: ["Reading job postings", "Job descriptions collected"],
  filter: ["Checking eligibility", "Eligibility checks finished"],
  analyze: ["Scoring job matches", "Job matches analyzed"],
  email: ["Processing the digest", "Digest step finished"],
};

function searchTrace(run?: SearchRun): TraceStep[] {
  const stages = new Map<string, TraceStep>();
  for (const event of run?.events ?? []) {
    const status = event.payload.status;
    if (event.event_type === "error" && run?.status !== "failed") {
      // A resumed run retains the old events, including waits from the failed attempt.
      for (const [key, stage] of stages) {
        if (stage.status === "running") stages.delete(key);
      }
      continue;
    }
    if (event.event_type === "recovery" || status === "fallback") {
      const key = status === "fallback" ? event.event_type + "-fallback" : "recovery";
      if (event.payload.message) stages.set(key, { key, label: event.payload.message, status: "done" });
      continue;
    }
    if (event.payload.provider === "tavily" && event.payload.message && status) {
      stages.set("tavily", { key: "tavily", label: event.payload.message,
        status: status === "done" ? "done" : status === "thinking" ? "running" : "error" });
      continue;
    }
    const labels = searchStages[event.event_type];
    if (!labels) continue;
    const key = event.event_type;
    if (status === "retrying" && event.payload.message) {
      stages.set(key, { key, label: event.payload.message, status: "running" });
      continue;
    }
    if (status === "done") {
      const summary = ["discover", "extract", "filter", "analyze"].includes(key) && !event.payload.job_id;
      const label = summary && event.payload.message ? event.payload.message : labels[1];
      stages.set(key, { key, label: event.payload.job_id ? "Saved a verified match" : label, status });
    }
    else if (status === "thinking" || status === "running" || status === "started") {
      stages.set(key, { key, label: labels[0], status: "running" });
    } else if (status === "error" || status === "failed") {
      stages.set(key, { key, label: `${labels[0]} failed`, status: "error" });
    }
  }
  if (run?.status === "queued") {
    const label = run.leased_until ? "Model cooldown until " + new Date(run.leased_until).toLocaleTimeString() : "Waiting for a worker";
    stages.set("queued", {key:"queued", label, status:"running"});
  }
  if (run?.status === "succeeded") {
    for (const [key, stage] of stages) if (stage.status === "running") stages.delete(key);
    stages.set("complete", { key: "complete", label: run.result?.scoring_counts ? "Partial results" : "Search complete", status: "done" });
  } else stages.delete("complete");
  if (run?.status === "failed" || run?.status === "cancelled") {
    for (const [key, stage] of stages) {
      if (stage.status === "running") stages.set(key, { key, label: searchStages[key]?.[0] ?? stage.label, status: "error" });
    }
    stages.set("stopped", { key: "stopped", label: run.status === "failed" ? "Search failed" : "Search stopped", status: "error" });
  }
  return [...stages.values()];
}

function workspaceLink(id: string, conversation?: string | null, resume?: string) {
  const query = [
    resume && `resume=${encodeURIComponent(resume)}`,
    conversation && `from=chat&conversation=${encodeURIComponent(conversation)}`,
  ].filter(Boolean).join("&");
  return `/jobs/${encodeURIComponent(id)}${query ? "?" + query : ""}`;
}

type JobCardProps = {
  run?: SearchRun;
  conversationId?: string | null;
  restoreFocus?: (element: HTMLElement | null) => void;
};

function TailorCard({run, conversationId, restoreFocus}: JobCardProps) {
  const active = run?.status === "queued" || run?.status === "running";
  const saved = run?.status === "succeeded" ? run.result?.saved_resume : undefined;
  const ready = saved?.id && saved.job_match_id;
  const progress = run?.events.findLast(event =>
    event.payload.message && (!event.payload.attempt || event.payload.attempt === run.attempt_count)
    && !["error","complete","cancelled"].includes(event.event_type)
  )?.payload.message;
  const label = {
    queued: "Resume tailoring queued",
    running: "Tailoring resume",
    failed: "Resume tailoring failed",
    cancelled: "Resume tailoring cancelled",
    succeeded: ready ? "Tailored resume saved" : "No resume was saved",
  }[run?.status ?? ""] ?? "Checking resume status…";
  return <section className="search-flow-card">
    <div className="search-flow-step" role="status">
      <span className={`search-flow-dot ${active ? "active" : ready ? "complete" : ""}`}/>{label}
    </div>
    {active && progress && <p className="search-empty">{progress}</p>}
    {run?.status === "failed" && <p className="search-flow-error">{run.error || "Try tailoring again from the job page."}</p>}
    {ready && saved && <Link className="inline-job-card" ref={restoreFocus} data-job={saved.job_match_id} href={workspaceLink(saved.job_match_id, conversationId, saved.id)}>
      <div><strong>{saved.name}</strong><span>Review resume</span></div>
    </Link>}
  </section>;
}

function JobImportCard({run, conversationId, restoreFocus}: JobCardProps) {
  const saved = run?.result?.job;
  const jobId = run?.result?.job_id;
  const active = run?.status === "queued" || run?.status === "running";
  const progress = run?.events.findLast(event =>
    event.event_type !== "complete" && event.payload.message &&
    !(run.status === "running" && event.event_type === "retry")
  )?.payload.message;
  const label = {
    queued: "Waiting for a worker",
    running: "Analyzing job",
    succeeded: jobId ? "Job ready" : "No match saved",
    failed: "Job import failed",
    cancelled: "Job import cancelled",
  }[run?.status ?? ""] ?? "Checking job import status…";
  return <section className="search-flow-card">
    <div className="search-flow-step" role="status">
      <span className={`search-flow-dot ${active ? "active" : jobId ? "complete" : ""}`}/>{label}
    </div>
    {run?.status === "failed" && run.error
      ? <p className="search-flow-error">{run.error}</p>
      : !jobId && progress && <p className="search-empty">{progress}</p>}
    {jobId && <Link className="inline-job-card" ref={restoreFocus} data-job={jobId} href={workspaceLink(jobId, conversationId)}>
      <div><strong>{saved?.title || "Open job"}</strong>{saved?.company && <span>{saved.company}</span>}</div>
      {saved?.match_score != null && <span className="job-card-score">{saved.match_score}% match</span>}
    </Link>}
  </section>;
}

function SearchCard({proposal,resolving,onDecision,onOpenSearch}:{
  proposal:CopilotProposal;resolving:boolean;
  onDecision:(approve:boolean)=>void;onOpenSearch:()=>void;
}){
  const status=proposal.status||"pending";
  if (status==="applied") return <button type="button" className="subtle-button" aria-haspopup="dialog" onClick={onOpenSearch}>
    <SlidersHorizontal size={14}/> Search preferences <ArrowUpRight size={13}/>
  </button>;
  return <div className="search-flow-card">
    <div className="search-flow-step" role="status"><span className="search-flow-dot"/>
      {status==="pending"?"Waiting for your approval":"Search declined"}
    </div>
    <button type="button" className="search-filter-card" aria-haspopup="dialog" onClick={onOpenSearch}>
      <span>SEARCH PREFERENCES <ArrowUpRight size={13}/></span>
      <strong>{proposal.payload.target_roles?.join(" · ")||"Your target roles"}</strong>
      <small>{proposal.payload.years_experience ?? 0} {proposal.payload.years_experience === 1 ? "year" : "years"} of experience · {proposal.payload.preferred_locations?.length?proposal.payload.preferred_locations.join(", "):"Any location"}</small>
      <small>{proposal.payload.min_compensation?`Preferred pay: ${proposal.payload.min_compensation} (informational)`:"No pay preference saved"}</small>
    </button>
    {status==="pending"&&<div className="search-flow-actions"><button type="button" className="dark-button" disabled={resolving} onClick={()=>onDecision(true)}>{resolving?"Starting…":"Looks good · Find jobs"}</button><button type="button" className="subtle-button" disabled={resolving} onClick={()=>onDecision(false)}>Not now</button></div>}
  </div>;
}

const filterReasons: Record<string, string> = {
  closed: "closed", unsafe: "flagged for safety", listing: "incomplete or generic",
  role: "role mismatch", experience: "experience mismatch", location: "location mismatch",
  duplicate: "already seen", failed: "checks failed", uncertain: "availability unclear", excluded: "previously excluded",
};

function ScreeningSummary({run}: {run: SearchRun}) {
  const counts = run.result?.filter_counts;
  if (!counts || !Object.keys(counts).length) {
    // Older searches stored the verification total only in the final filter event.
    const summary = run.events.findLast(e => e.event_type === "filter" && e.payload.status === "done");
    return <p className="search-empty">{summary?.payload.message || "No new matches were saved."}</p>;
  }
  const checked = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const reasons = Object.entries(filterReasons).filter(([key]) => counts[key])
    .map(([key, label]) => `${counts[key]} ${label}`);
  return <div className="search-empty">
    <p>{checked} checked · {counts.open ?? 0} passed verification</p>
    {reasons.length > 0 && <p>{reasons.join(" · ")}</p>}
  </div>;
}

function otherPostings(run: SearchRun, matches: JobMatch[]): ScreenedPosting[] {
  const screened = run.result?.screened_jobs ??
    run.events.findLast(e => e.event_type === "filter" && e.payload.screened_jobs)?.payload.screened_jobs;
  if (screened) {
    return screened.filter(posting => !posting.job_id &&
      !(posting.verdict === "open" && matches.some(job => job.url === posting.url)));
  }
  // Older searches saved links only for uncertain roles. Reuse recorded reasons without inventing URLs.
  const review = (run.result?.review_jobs ?? []).map(job => ({ ...job, verdict: "uncertain" }));
  const rejected = run.events.flatMap(({event_type, payload}) =>
    event_type === "filter" && payload.status === "reject" && payload.verdict
      ? [{company: payload.company ?? "", verdict: payload.verdict, reason: payload.message,
          title: payload.title, location: payload.location, url: payload.url,
          discovery_source_url: payload.discovery_source_url}]
      : []);
  return [...review, ...rejected];
}

function SearchResults({run,onBatch,onOpenJob,matchCache,restoreFocus}:JobCardProps & {matchCache:MatchCache;onBatch:(group:"failed"|"deferred")=>Promise<void>;onOpenJob:(job:JobMatch)=>void}){
  const ids = run?.result?.job_ids ?? [...new Set(
    run?.events.flatMap(event => event.event_type === "analyze" && event.payload.job_id && event.payload.status === "done"
      ? [event.payload.job_id] : []) ?? [],
  )];
  const resultKey = ids.join(",");
  const [loaded, setLoaded] = useState<{ key: string; jobs: JobMatch[]; failed?: boolean } | undefined>(() => {
    const saved = matchCache.get(resultKey);
    return saved ? {key:resultKey, jobs:saved.jobs} : undefined;
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!resultKey) return;
    const saved = matchCache.get(resultKey);
    if (saved && Date.now() - saved.at < HISTORY_REUSE_MS) {
      setLoaded({key:resultKey, jobs:saved.jobs});
      return;
    }
    const controller = new AbortController();
    const query = new URLSearchParams({ job_ids: resultKey, limit: "100", include_jd: "true" });
    apiFetch<{ jobs: JobMatch[] }>(`/api/jobs?${query}`, { signal: controller.signal })
      .then(data => {
        if (controller.signal.aborted) return;
        if (data.jobs.length === resultKey.split(",").length) {
          matchCache.set(resultKey, {jobs:data.jobs, at:Date.now()});
          if (matchCache.size > 12) matchCache.delete(matchCache.keys().next().value!);
        } else matchCache.delete(resultKey);
        setLoaded({ key: resultKey, jobs: data.jobs });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded(previous => ({ key: resultKey, jobs: previous?.jobs ?? [], failed: true }));
      });
    return () => controller.abort();
  }, [resultKey, attempt, matchCache]);
  const picks = ids.map(id => loaded?.jobs.find(job => job.id === id)).filter((job): job is JobMatch => Boolean(job));
  const done=run?.status==="succeeded";
  const counts=done ? run?.result?.scoring_counts : undefined;
  const [retrying,setRetrying]=useState(false);
  async function score(group:"failed"|"deferred"){
    setRetrying(true);
    try { await onBatch(group); } finally { setRetrying(false); }
  }
  const other = run && (done || run.status === "failed") ? otherPostings(run, picks) : [];
  const steps = searchTrace(run);
  const working = run?.status === "running" || run?.status === "queued";
  return <div className="search-flow-card">
      {!steps.length && <p role="status">Checking search progress…</p>}
      {working && steps.length > 0 && <AgentTrace steps={steps} working countLabel="stage" />}
      {run?.status==="failed" && <p className="search-flow-error">{run.error}
        {run.can_resume && <> Your progress is saved. Reply <strong>continue</strong> to retry this search.</>}
      </p>}
      {counts && <div className="search-flow-actions">
        {counts.failed>0 && <button className="subtle-button" disabled={retrying} onClick={()=>void score("failed")}>Retry scoring ({counts.failed})</button>}
        {counts.deferred>0 && <button className="subtle-button" disabled={retrying} onClick={()=>void score("deferred")}>Score next {Math.min(5,counts.deferred)} of {counts.deferred}</button>}
      </div>}
      {(done || picks.length > 0) && <div className="search-picks">
        <div className="search-picks-heading"><strong>Matching jobs</strong><span>{ids.length} {ids.length === 1 ? "role" : "roles"}</span></div>
        {picks.map(job => <article key={job.id} className="search-result-card">
          <button type="button" className="search-pick" aria-haspopup="dialog" ref={restoreFocus} data-job={job.id} onClick={() => onOpenJob(job)}>
            <span className="job-card-avatar">{job.company.slice(0, 1)}</span>
            <span>
              <strong>{job.company}</strong>
              <span>{job.title}</span>
              <small>{job.compensation || "Compensation not mentioned"}</small>
              <small>{job.why_match || job.summary || "Open to review the match"}</small>
            </span>
            <span className="score-pill">{job.match_score}% estimated fit</span>
          </button>
          <div className="match-actions">
            <JobSourceCard job={job} />
            <PostingLink viewOnly={job.source_only} url={job.source_only ? job.discovery_source_url : job.url} name={`${job.company} ${job.title}`} />
          </div>
        </article>)}
        {done && (!ids.length || run.result?.filter_counts) && <ScreeningSummary run={run} />}
        {ids.length > picks.length && (loaded?.key !== resultKey
          ? <p className="search-empty" role="status">Loading saved matches…</p>
          : <p className="search-empty" role="status">{loaded.failed ? "Couldn’t load the saved matches." : "Some matches are no longer available."}{" "}
              <button type="button" className="subtle-button" onClick={() => { matchCache.delete(resultKey); setLoaded(undefined); setAttempt(value => value + 1); }}>Retry</button>
            </p>)}
      </div>}
      <ScreenedPostings postings={other} />
      {!working && steps.length > 0 && <AgentTrace steps={steps} working={false} countLabel="stage" />}
  </div>;
}

type SearchFilters = {
  target_roles: string[];
  preferred_locations: string[];
  years_experience: number;
  min_compensation: string;
};

function SearchPreferencesPanel({ proposal, busy, save }: {
  proposal: CopilotProposal;
  busy: boolean;
  save: (filters: SearchFilters) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [roles, setRoles] = useState("");
  const [locations, setLocations] = useState("");
  const [experience, setExperience] = useState("");
  const [pay, setPay] = useState("");
  const [error, setError] = useState("");
  const { payload } = proposal;
  const pending = !proposal.status || proposal.status === "pending";

  if (editing && pending) return (
    <form className="copilot-search-form" onSubmit={async event => {
      event.preventDefault();
      setError("");
      try {
        await save({
          target_roles: roles.split("\n").map(role => role.trim()).filter(Boolean),
          preferred_locations: locations.split("\n").map(location => location.trim()).filter(Boolean),
          years_experience: Number(experience),
          min_compensation: pay.trim(),
        });
        setEditing(false);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Could not update this search.");
      }
    }}>
      <p className="panel-intro">These edits apply only to this search. Enter one role or location per line.</p>
      <div className="preference-row"><label htmlFor="run-roles">Target roles</label><textarea id="run-roles" rows={3} value={roles} onChange={event => setRoles(event.target.value)} required disabled={busy} /></div>
      <div className="preference-row"><label htmlFor="run-locations">Locations</label><textarea id="run-locations" rows={3} value={locations} onChange={event => setLocations(event.target.value)} placeholder="Any location if left blank" disabled={busy} /></div>
      <div className="preference-row"><label htmlFor="run-experience">Years of experience</label><input id="run-experience" type="number" min={0} max={60} value={experience} onChange={event => setExperience(event.target.value)} required disabled={busy} /></div>
      <div className="preference-row"><label htmlFor="run-pay">Preferred compensation (informational)</label><input id="run-pay" value={pay} onChange={event => setPay(event.target.value)} maxLength={200} disabled={busy} /></div>
      {error && <p className="search-flow-error" role="alert">{error}</p>}
      <div className="side-panel-actions">
        <button type="submit" className="dark-button" disabled={busy || !roles.trim()}>{busy ? "Saving…" : "Save for this search"}</button>
        <button type="button" className="subtle-button" disabled={busy} onClick={() => setEditing(false)}>Cancel</button>
      </div>
    </form>
  );

  return <>
    <p className="panel-intro">{pending ? "Review or edit the filters for this search before approving it." : "Filters saved for this search."}</p>
    <div className="side-detail"><span>Target roles</span><strong>{payload.target_roles?.join(", ") || "None saved"}</strong></div>
    <div className="side-detail"><span>Locations</span><strong>{payload.preferred_locations?.join(", ") || "Any location"}</strong></div>
    <div className="side-detail"><span>Experience</span><strong>{payload.years_experience ?? 0} {payload.years_experience === 1 ? "year" : "years"}</strong></div>
    <div className="side-detail"><span>Preferred compensation (informational)</span><strong>{payload.min_compensation || "No pay preference saved"}</strong></div>
    {pending && <button type="button" className="subtle-button" disabled={busy} onClick={() => {
      setRoles(payload.target_roles?.join("\n") ?? "");
      setLocations(payload.preferred_locations?.join("\n") ?? "");
      setExperience(String(payload.years_experience ?? 0));
      setPay(payload.min_compensation ?? "");
      setError("");
      setEditing(true);
    }}>Edit preferences</button>}
  </>;
}

function ChatWorkspace({ cached, rememberHistory, forgetHistory, runCache, matchCache }: {
  matchCache: MatchCache;
  runCache: RunCache;
  cached?: CachedHistory;
  rememberHistory: (key: string, page: HistoryPage) => void;
  forgetHistory: (id: string) => void;
}) {
  const params = useSearchParams();
  const router = useRouter();
  const requestedJob = params.get("job");
  const requestedConversation = params.get("conversation");
  const newRequested = params.get("new");
  const historyKey = requestedJob ? "job:"+requestedJob : requestedConversation ?? "default";
  const [conversationId, setConversationId] = useState<string | null>(cached?.conversation.id ?? null);
  const [jobId, setJobId] = useState<string | null>(requestedJob ?? cached?.conversation.job_match_id ?? null);
  const [jobs, setJobs] = useState<JobMatch[]>([]);
  const [messages, setMessages] = useState<Message[]>(() => cached?.messages.map(restoreMessage) ?? []);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [actionsOpen, setActionsOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [attachUrl, setAttachUrl] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const [resolving, setResolving] = useState<string | null>(null);
  const [searchRuns, setSearchRuns] = useState<Record<string, SearchRun>>(() =>
    Object.fromEntries(Array.from(runCache, ([id, entry]) => [id, entry.run])));
  const [disconnected,setDisconnected] = useState<string[]>([]);
  const following = useRef(true);
  const [panelJob, setPanelJob] = useState<string | null>(null);
  const [panelSearchId, setPanelSearch] = useState<string | null>(null);
  const dismissPanel = useCallback(() => {
    setPanelSearch(null);
    setPanelJob(null);
  }, []);
  // Search result buttons can arrive after the rest of the conversation.
  const returningTo = useRef(params.get("returnJob"));
  const restoreFocus = useCallback((element: HTMLElement | null) => {
    if (!element || !returningTo.current || element.dataset.job !== returningTo.current) return;
    returningTo.current = null;
    following.current = false;
    element.focus({ preventScroll: true });
    element.scrollIntoView({ block: "center" });
  }, []);
  const panelSearch = messages.find(message => message.proposal?.id === panelSearchId)?.proposal;
  const scroll = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const active = useRef<string | null>(cached?.conversation.id ?? null);
  const turn = useRef<AbortController | null>(null);
  const historyRequest = useRef<AbortController | null>(null);
  const olderRequest = useRef<AbortController | null>(null);
  const [nextOffset, setNextOffset] = useState<number | null>(cached?.next_offset ?? null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const preserveScroll = useRef<{ height: number; top: number } | null>(null);
  const [reuseHistory] = useState(() => Boolean(cached && Date.now() - cached.loadedAt < HISTORY_REUSE_MS));
  const [loadingConversation, setLoadingConversation] = useState(!newRequested && !reuseHistory);
  const [historyError, setHistoryError] = useState("");
  const [historyAttempt, setHistoryAttempt] = useState(0);

  useEffect(() => () => {
    turn.current?.abort();
    olderRequest.current?.abort();
  }, []);

  useEffect(() => {
    function onDeleted(event: Event) {
      const id = (event as CustomEvent<string>).detail;
      forgetHistory(id);
      if (active.current !== id && requestedConversation !== id) return;
      historyRequest.current?.abort();
      olderRequest.current?.abort();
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
  }, [requestedConversation, router, forgetHistory]);

  useEffect(() => {
    if (newRequested || reuseHistory) return;
    const request = new AbortController();
    historyRequest.current = request;
    const path = requestedJob ? `/api/copilot/jobs/${encodeURIComponent(requestedJob)}/history` : requestedConversation
      ? `/api/copilot/conversations/${encodeURIComponent(requestedConversation)}/messages`
      : "/api/copilot/default-conversation/messages";
    apiFetch<HistoryPage>(`${path}?limit=${HISTORY_PAGE_SIZE}`, { signal: request.signal })
      .then(page => {
        if (request.signal.aborted || !page) return;
        const { conversation, messages: history } = page;
        active.current = conversation.id;
        setConversationId(conversation.id);
        setJobId(conversation.job_match_id);
        setMessages(history.map(restoreMessage));
        setNextOffset(page.next_offset);
        rememberHistory(historyKey, page);
      })
      .catch((cause: Error) => { if (!request.signal.aborted) setHistoryError(cause.message); })
      .finally(() => {
        if (historyRequest.current === request) historyRequest.current = null;
        if (!request.signal.aborted) setLoadingConversation(false);
      });
    return () => request.abort();
  }, [newRequested, requestedConversation, requestedJob, historyAttempt, historyKey, rememberHistory, reuseHistory]);

  async function loadOlder() {
    if (nextOffset == null || !conversationId || loadingConversation || olderRequest.current) return;
    const request = new AbortController();
    olderRequest.current = request;
    setLoadingOlder(true);
    setError("");
    try {
      const path = `/api/copilot/conversations/${encodeURIComponent(conversationId)}/messages`;
      const page = await apiFetch<HistoryPage>(`${path}?limit=${HISTORY_PAGE_SIZE}&offset=${nextOffset}`, { signal: request.signal });
      if (request.signal.aborted) return;
      const container = scroll.current;
      if (container) preserveScroll.current = { height: container.scrollHeight, top: container.scrollTop };
      setMessages(previous => {
        const ids = new Set(previous.map(message => message.id));
        return [...page.messages.filter(message => !ids.has(message.id)).map(restoreMessage), ...previous];
      });
      setNextOffset(page.next_offset);
    } catch (cause) {
      if (!request.signal.aborted) setError((cause as Error).message);
    } finally {
      if (olderRequest.current === request) olderRequest.current = null;
      if (!request.signal.aborted) setLoadingOlder(false);
    }
  }

  const linkedJobIds = [...new Set([...(jobId && !jobs.some(job=>job.id===jobId) ? [jobId] : []),...messages.flatMap(message =>
    message.job_match_id && !jobs.some(job => job.id === message.job_match_id) ? [message.job_match_id] : [],
  )])].join(",");
  useEffect(() => {
    if (!linkedJobIds) return;
    const request = new AbortController();
    const ids = linkedJobIds.split(",");
    for (let offset = 0; offset < ids.length; offset += 100) {
      const query = new URLSearchParams({ job_ids: ids.slice(offset, offset + 100).join(","), limit: "100" });
      apiFetch<{ jobs: JobMatch[] }>(`/api/jobs?${query}`, { signal: request.signal }).then(data => {
        if (!request.signal.aborted && data.jobs.length) {
          setJobs(previous => [...previous, ...data.jobs.filter(job => !previous.some(item => item.id === job.id))]);
        }
      }).catch(() => {});
    }
    return () => request.abort();
  }, [linkedJobIds]);

  useLayoutEffect(() => {
    const container = scroll.current;
    if (!container) return;
    const anchor = preserveScroll.current;
    preserveScroll.current = null;
    if (!anchor && !following.current) return;
    container.scrollTop = anchor ? anchor.top + container.scrollHeight - anchor.height : container.scrollHeight;
  }, [messages, searchRuns]);
  useEffect(() => { if (editor.current) { editor.current.style.height = "auto"; editor.current.style.height = `${Math.min(editor.current.scrollHeight,140)}px`; } }, [input]);

  // A new link to a previously settled run restarts polling, even when the ID is unchanged.
  const [pollVersion,setPollVersion]=useState(0);
  async function scoreBatch(id:string, group:"failed"|"deferred") {
    const run=searchRuns[id];
    if (!run?.attempt_count) return;
    try {
      await apiFetch("/api/runs/"+id+"/score/"+group+"?attempt="+run.attempt_count,{method:"POST"});
      runCache.set(id, {run, settled:false, at:Date.now()});
      setSearchRuns(prev=>({...prev,[id]:{...run,status:"queued"}}));
    } catch(cause){setError((cause as Error).message)}
    setPollVersion(v=>v+1);
  }
  const searchRunIds = messages.flatMap(message => [
    message.importRunId, message.tailorRunId, message.searchRunId,
    message.proposal?.action === "find_jobs" ? message.proposal.payload.run_id : undefined,
  ]).filter(Boolean).join(",");

  useEffect(() => {
    setDisconnected([]);
    if (!searchRunIds) return;
    const ids = [...new Set(searchRunIds.split(","))];
    const controller = new AbortController();
    const { signal } = controller;
    const timers = new Set<number>();
    const schedule = (id:string, delay:number, failures:number) => {
      const timer = window.setTimeout(() => {
        timers.delete(timer);
        void refresh(id, failures);
      }, delay);
      timers.add(timer);
    };
    async function refresh(id:string, failures = 0) {
      const previous = runCache.get(id);
      if (previous?.settled && Date.now() - previous.at < 300_000) {
        setSearchRuns(prev => prev[id] === previous.run ? prev : {...prev, [id]:previous.run});
        return;
      }
      if (document.hidden) return;
      const cursor = previous?.run.events.at(-1)?.id ?? 0;
      try {
        const data = await apiFetch<{run: Omit<SearchRun, "events">; events: RunEvent[]}>(`/api/runs/${id}/events?after_id=${cursor}`, {signal});
        if (signal.aborted) return;
        const run: SearchRun = { ...data.run, events: [...(previous?.run.events ?? []), ...data.events] };
        if (!run.result?.job_ids && ["queued","running"].includes(run.status)) {
          run.result = previous?.run.result;
        }
        const more = data.events.length >= 100;
        const terminal = ["succeeded","failed","cancelled"].includes(run.status);
        const settled = !more && terminal && (previous?.run.status === run.status ||
          data.events.some(event => (!event.payload.attempt || event.payload.attempt === run.attempt_count)
            && ["complete","error","cancelled"].includes(event.event_type)));
        runCache.delete(id);
        runCache.set(id, {run, settled, at:Date.now()});
        if (runCache.size > 64) runCache.delete(runCache.keys().next().value!);
        setSearchRuns(prev => ({ ...prev, [id]:run }));
        setDisconnected(prev => prev.filter(key => key !== id));
        if (!settled) schedule(id, more ? 0 : 3500, 0);
      } catch {
        if (signal.aborted) return;
        setDisconnected(prev => prev.includes(id) ? prev : [...prev,id]);
        if (failures < 4) schedule(id, 3500 * 2 ** failures, failures + 1);
      }
    }
    ids.forEach(id => void refresh(id));
    const resume = () => { if (!document.hidden) setPollVersion(v=>v+1); };
    document.addEventListener("visibilitychange", resume);
    return () => {
      controller.abort();
      timers.forEach(timer => window.clearTimeout(timer));
      document.removeEventListener("visibilitychange", resume);
    };
  }, [searchRunIds,pollVersion,runCache]);

  function startNew() {
    historyRequest.current?.abort();
    olderRequest.current?.abort();
    turn.current?.abort();
    active.current = null;
    setConversationId(null);
    setJobId(null);
    following.current = true;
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
    if (!content || loadingConversation || historyError || turn.current) return;
    if (conversationId) forgetHistory(conversationId);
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
      }
      await streamWorkspaceCopilot(content,jobId,id,(event:CopilotEvent)=>{
        if (request.signal.aborted || active.current !== id) return;
        if (event.type === "run.linked" && event.workflow_type === "daily_pipeline" && event.run_id && event.status === "queued") {
          const runId = event.run_id;
          const existing = runCache.get(runId);
          if (existing) existing.settled = false;
          setPollVersion(v=>v+1);
          setSearchRuns(prev => ({ ...prev, [runId]: { status: "queued", events: prev[runId]?.events ?? [] } }));
        }
        if (event.type === "focus" && event.job_match_id) setJobId(event.job_match_id);
        setMessages((list)=>list.map((m)=>m.id===replyId ? {
          ...m,
          content: event.type === "token" ? m.content+(event.token||"") : m.content,
          job_match_id: event.type === "focus" ? event.job_match_id : m.job_match_id,
          proposal: event.type === "proposal" ? event.proposal : m.proposal,
          clarification: event.type === "clarification" ? event.request : m.clarification,
          tailorRunId: event.type === "run.linked" && event.workflow_type === "tailor_resume" ? event.run_id : m.tailorRunId,
          importRunId: event.type === "run.linked" && event.workflow_type === "manual_job" ? event.run_id : m.importRunId,
          searchRunId: event.type === "run.linked" && event.workflow_type === "daily_pipeline" ? event.run_id : m.searchRunId,
          trace: recordActivity(m.trace || [], event),
        }:m));
      }, request.signal);
      window.dispatchEvent(new Event("copilot:threads-changed"));
    } catch (cause) {
      if (request.signal.aborted) return;
      setError((cause as Error).message);
      setMessages((list)=>list.map((m)=>m.id===replyId ? {
        ...m,
        content:m.content ? m.content+"\n\n[Reply interrupted]" : "I couldn’t finish that request. Please try again.",
      } : m));
    } finally {
      if (turn.current === request) {
        turn.current = null;
        setBusy(false);
      }
    }
  }

  async function saveSearchFilters(id: string, filters: SearchFilters) {
    if (resolving) return;
    if (conversationId) forgetHistory(conversationId);
    setResolving(id);
    try {
      const { payload } = await apiFetch<{ payload: CopilotProposal["payload"] }>(
        `/api/copilot/proposals/${id}/search-preferences`,
        { method: "PATCH", body: JSON.stringify(filters) },
      );
      setMessages(items => items.map(message => message.proposal?.id === id
        ? { ...message, proposal: { ...message.proposal, payload } } : message));
    } finally {
      setResolving(null);
    }
  }

  async function decide(proposal: CopilotProposal, approve: boolean) {
    if (loadingConversation || resolving) return;
    if (conversationId) forgetHistory(conversationId);
    setResolving(proposal.id);
    try {
      const result = await resolveCopilotProposal(proposal.id,approve);
      setMessages((list)=>list.map((m)=>m.proposal?.id===proposal.id ? {...m,proposal:{...m.proposal!,status:approve?"applied":"rejected",payload:{...m.proposal!.payload,...(result.result.run_id?{run_id:result.result.run_id}:{})}},outcome:proposal.action==="find_jobs"?(approve?"Search approved":"Search cancelled"):(approve?"Applied to workspace":"Declined")} : m));
    } catch (cause) { setError((cause as Error).message); }
    finally { setResolving(null); }
  }

  const latestLink = new Map<string, string>();
  for (const message of messages) {
    const id = message.searchRunId ?? (message.proposal?.action === "find_jobs" ? message.proposal.payload.run_id : undefined);
    if (id) latestLink.set(id, message.id);
  }
  const resultsByMessage = new Map([...latestLink].map(([runId, messageId]) => [messageId, runId]));

  const selectedJob = jobs.find(j => j.id === panelJob);
  return <div className={`chat-page ${panelJob||panelSearch?"with-panel":""}`}>
    <header className="chat-header">
      <div className="chat-header-actions"><button type="button" className="subtle-button" aria-label="New chat" onClick={startNew}><Plus size={14}/><span>New chat</span></button><Link href="/applications" className="dark-button">Tracker <ArrowUp size={13} className="rotate-45"/></Link></div>
    </header>
    <div className="chat-history" ref={scroll} onScroll={event=>{
      const el = event.currentTarget;
      following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    }} aria-live="polite"><div className="chat-column">
      {nextOffset != null && !loadingConversation && (
        <button type="button" className="subtle-button load-older-messages" disabled={loadingOlder || busy} onClick={() => void loadOlder()}>
          {loadingOlder ? "Loading older messages…" : "Load older messages"}
        </button>
      )}
      {loadingConversation && messages.length === 0 ? (
        <div className="chat-reply-loading conversation-loading" role="status">
          <span className="search-pixel-loader" aria-hidden="true">{Array.from({ length: 9 }, (_, index) => <i key={index} />)}</span>
          <span>Opening conversation…</span>
        </div>
      ) : historyError && !messages.length ? (
        <div className="chat-welcome">
          <p role="alert">{historyError}</p>
          <button className="subtle-button" type="button" onClick={() => {
            setHistoryError("");
            setLoadingConversation(true);
            setHistoryAttempt(attempt => attempt + 1);
          }}>Retry</button>
        </div>
      ) : messages.length === 0 ? <div className="chat-welcome"><div className="welcome-mark"><Sparkles size={17}/></div><h1>What can I help you with?</h1><p>Find jobs that fit, get your application ready, or work through what comes next.</p><div className="welcome-actions">{actions.map(({label,prompt,icon:Icon})=><button type="button" key={label} onClick={()=>void send(prompt)}><Icon size={15}/>{label}</button>)}</div></div> : messages.map((m)=><article key={m.id} className={`chat-message ${m.role}`}>
        {m.role==="user" ? <div className="user-bubble">{m.content}</div> : <div className="assistant-message">
          {m.job_match_id && jobs.find(j=>j.id===m.job_match_id) && <Link ref={restoreFocus} data-job={m.job_match_id} href={workspaceLink(m.job_match_id, conversationId)} className="inline-job-card"><div className="job-card-avatar">{jobs.find(j=>j.id===m.job_match_id)?.company.slice(0,1)}</div><div><strong>{jobs.find(j=>j.id===m.job_match_id)?.company}</strong><span>{jobs.find(j=>j.id===m.job_match_id)?.title}</span></div><span className="job-card-score">{jobs.find(j=>j.id===m.job_match_id)?.match_score}%</span></Link>}
          {!m.importRunId && !m.tailorRunId && !m.searchRunId && m.proposal?.action!=="find_jobs" && <AgentTrace steps={visibleActivity(m.trace)} working={busy && m===messages[messages.length-1]} />}
          {busy && m === messages.at(-1) && m.startedAt !== undefined && !m.content
            && !m.proposal && !m.clarification && !m.importRunId && !m.tailorRunId && visibleActivity(m.trace).length === 0
            && <ReplyLoading startedAt={m.startedAt} />}
          {m.content && !m.clarification && !m.importRunId && !m.tailorRunId && !(m.proposal?.action==="find_jobs" && m.proposal.status!=="pending") ? <div className="assistant-prose"><ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown></div> : null}
          {m.tailorRunId && <TailorCard conversationId={conversationId} restoreFocus={restoreFocus} run={searchRuns[m.tailorRunId]} />}
          {m.importRunId && <JobImportCard conversationId={conversationId} restoreFocus={restoreFocus} run={searchRuns[m.importRunId]} />}
          {m.clarification && <section className="approval-card copilot-clarification">
            <strong>{m.clarification.prompt}</strong>
            {m === messages.at(-1) && <div className="approval-footer">
              {m.clarification.field === "resume"
                ? <Link href="/resume" className="subtle-button">Open Resumes</Link>
                : <button type="button" className="subtle-button" onClick={() => editor.current?.focus()}>Reply in chat</button>}
            </div>}
          </section>}
          {m.proposal?.action==="find_jobs"&&<SearchCard proposal={m.proposal} resolving={resolving===m.proposal.id} onDecision={approve=>void decide(m.proposal!,approve)} onOpenSearch={()=>{setPanelJob(null);setPanelSearch(m.proposal!.id)}}/>}
          {resultsByMessage.has(m.id) && <SearchResults restoreFocus={restoreFocus} matchCache={matchCache} onBatch={group=>scoreBatch(resultsByMessage.get(m.id)!,group)} run={searchRuns[resultsByMessage.get(m.id)!]} onOpenJob={job=>{setJobs(items=>[job,...items.filter(item=>item.id!==job.id)]);setPanelSearch(null);setPanelJob(job.id);setJobId(job.id)}}/>}
          {m.proposal&&m.proposal.action!=="find_jobs"&&<div className="approval-card"><div><span>Review this action</span><strong>{m.proposal.detail || (m.proposal.action==="set_status" ? `Move to ${m.proposal.payload.status}` : "Save application answer")}</strong></div>{m.proposal.action==="save_answer" && <p>{m.proposal.payload.answer}</p>}<div className="approval-footer">{m.outcome ? <span><Check size={14}/>{m.outcome}</span> : <><button type="button" disabled={Boolean(resolving)} onClick={()=>void decide(m.proposal!,true)} className="dark-button">{resolving===m.proposal.id?"Saving…":"Approve"}</button><button type="button" disabled={Boolean(resolving)} onClick={()=>void decide(m.proposal!,false)} className="subtle-button">Decline</button></>}</div></div>}
          {m.content && !m.importRunId && !m.tailorRunId && !(m.proposal?.action==="find_jobs" && m.proposal.status!=="pending") && <button type="button" className="copy-answer" onClick={async()=>{await navigator.clipboard.writeText(m.content);setCopied(m.id);setTimeout(()=>setCopied(null),1200)}}>{copied===m.id?<Check size={13}/>:<Copy size={13}/>} {copied===m.id?"Copied":"Copy"}</button>}
        </div>}
      </article>)}
    </div></div>
    <div className="composer-zone"><div className="composer-column">
      {disconnected.length > 0 && <p role="alert" className="search-flow-error">
        Couldn’t refresh progress. Showing the last available update.{" "}
        <button type="button" className="subtle-button" onClick={()=>setPollVersion(v=>v+1)}>Retry</button>
      </p>}

      {historyError && messages.length>0 && <div role="alert" className="chat-error">
        Showing cached messages. Refresh to send a reply.
        <button type="button" onClick={()=>{setHistoryError("");setLoadingConversation(true);setHistoryAttempt(n=>n+1)}}>Retry</button>
      </div>}
      {error && <div className="chat-error" role="alert">{error}<button type="button" aria-label="Dismiss" onClick={()=>setError("")}><X size={14}/></button></div>}
      {attachOpen && <form className="attach-popover" onSubmit={(e)=>{e.preventDefault();if(attachUrl.trim()){void send(`Import and analyze this job link for me: ${attachUrl.trim()}`);setAttachOpen(false);setAttachUrl("")}}}><input type="url" value={attachUrl} onChange={(e)=>setAttachUrl(e.target.value)} placeholder="Paste a job URL" required/><button type="submit">Import</button></form>}
      {jobId && <button className="chip" type="button" onClick={()=>setJobId(null)} title="Clear selected job">
        Discussing {jobs.find(job=>job.id===jobId)?.company || "selected job"} {jobs.find(job=>job.id===jobId)?.title}
        <X size={13} aria-label="Clear selected job"/>
      </button>}
      <form className="chat-composer" onSubmit={(e)=>{e.preventDefault();void send(input)}}><div className="composer-input-row"><textarea ref={editor} value={input} onChange={(e)=>setInput(e.target.value)} onKeyDown={(e)=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();void send(input)}}} placeholder="Message JobCopilot" aria-label="Message JobCopilot" rows={1}/><button className="send-button" type="submit" disabled={busy || loadingConversation || Boolean(historyError) || !input.trim()} aria-label="Send message">{busy?<LoaderCircle className="spin" size={18}/>:<ArrowUp size={18}/>}</button></div><div className="composer-tools"><Link href="/settings"><SlidersHorizontal size={15}/>Your search</Link><div><div className="actions-anchor"><button type="button" className="tool-button" onClick={()=>setActionsOpen(!actionsOpen)}><Sparkles size={15}/>Actions</button>{actionsOpen && <div className="actions-menu">{actions.map(({label,prompt,icon:Icon})=><button type="button" key={label} onClick={()=>void send(prompt)}><Icon size={16}/>{label}</button>)}</div>}</div><button type="button" className="tool-button" onClick={()=>setAttachOpen(!attachOpen)}><Paperclip size={15}/>Attach</button></div></div></form>
    </div></div>
    {(panelSearch || selectedJob) && <CopilotPanel
      key={panelSearch?.id ?? selectedJob?.id}
      title={panelSearch ? "Search preferences" : selectedJob?.title || "Role details"}
      kicker={panelSearch ? "REVIEW THE SEARCH" : "MATCHING JOB"}
      onDismiss={dismissPanel}>
      {panelSearch?<SearchPreferencesPanel key={panelSearch.id} proposal={panelSearch} busy={Boolean(resolving)} save={filters => saveSearchFilters(panelSearch.id, filters)} />:selectedJob&&<><div className="side-company"><span className="job-card-avatar">{selectedJob.company.slice(0,1)}</span><div><strong>{selectedJob.company}</strong><small>{selectedJob.source_ats} · {selectedJob.compensation||"Pay not listed"}</small></div><span className="score-pill">{selectedJob.match_score}% match</span></div><section><h3>Why it fits</h3><p>{selectedJob.why_match||selectedJob.summary||"Review the role to assess the fit."}</p></section>{selectedJob.missing_keywords?.length>0&&<section><h3>Worth checking</h3><p>These requirements are not clearly shown in your resume.</p><div className="chip-list">{selectedJob.missing_keywords.map(k=><span className="chip" key={k}>{k}</span>)}</div></section>}<section><h3>Role summary</h3><div className="assistant-prose"><ReactMarkdown remarkPlugins={[remarkGfm]}>{selectedJob.jd_markdown?.slice(0,2400)||"No description was captured."}</ReactMarkdown></div></section><div className="side-panel-actions"><Link href={workspaceLink(selectedJob.id, conversationId)} className="subtle-button">Open workspace</Link><PostingLink viewOnly={selectedJob.source_only} url={selectedJob.source_only ? selectedJob.discovery_source_url : selectedJob.url} name={selectedJob.company}/></div></>}
    </CopilotPanel>}
  </div>;
}

function ConversationRoute() {
  const params = useSearchParams();
  const [matchCache] = useState<MatchCache>(()=>new Map());
  const [runCache] = useState<RunCache>(()=>new Map());
  const [history, setHistory] = useState<Record<string, CachedHistory>>({});
  const rememberHistory = useCallback((key: string, page: HistoryPage) => {
    const entry = { ...page, loadedAt: Date.now() };
    setHistory(previous => {
      const entries = Object.entries(previous).filter(([id]) => id !== key);
      return Object.fromEntries([[key, entry] as const, ...entries].slice(0, 8));
    });
  }, []);
  const forgetHistory = useCallback((id: string) => {
    setHistory(previous => Object.fromEntries(
      Object.entries(previous).filter(([, page]) => page.conversation.id !== id),
    ));
  }, []);
  const cached = params.has("new") ? undefined : history[params.has("job") ? "job:"+params.get("job") : params.get("conversation") ?? "default"];
  return <ChatWorkspace key={params.toString()} runCache={runCache} matchCache={matchCache} cached={cached} rememberHistory={rememberHistory} forgetHistory={forgetHistory} />;
}

export default function CopilotPage(){return <Suspense fallback={<div className="workspace-loading">Opening conversation…</div>}><ConversationRoute/></Suspense>}

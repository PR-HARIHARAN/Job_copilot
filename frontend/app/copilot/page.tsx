"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BarChart3,
  BookOpen,
  Briefcase,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  FileCheck2,
  FileText,
  Kanban,
  LayoutDashboard,
  Loader2,
  Menu,
  MessageSquare,
  PenLine,
  Plus,
  Radar,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Target,
  X,
  XCircle,
} from "lucide-react";
import { Button } from "glisse";
import {
  apiFetch,
  resolveCopilotProposal,
  streamWorkspaceCopilot,
  type CopilotEvent,
  type CopilotProposal,
} from "@/lib/api";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { WaveBars, type WaveBarsAnimation } from "@/components/ui/wave-bars";
import type { JobMatch } from "@/lib/supabase";

type Conversation = {
  id: string;
  title: string;
  job_match_id: string | null;
  created_at?: string;
  updated_at: string;
};

type Activity = Pick<
  CopilotEvent,
  "type" | "node" | "tool" | "status" | "detail" | "sources"
>;

type Turn = {
  id: string;
  role: "user" | "assistant";
  text: string;
  jobId?: string | null;
  activity?: Activity[];
  proposal?: CopilotProposal;
  outcome?: string;
};

type StoredMessage = {
  role: "user" | "assistant";
  content: string;
  job_match_id?: string | null;
  activity?: Activity[];
  proposal?: CopilotProposal & { status?: string; expires_at?: string };
};

const NODE_LABELS: Record<string, string> = {
  candidates: "Scanning applications",
  route: "Understanding intent",
  context: "Loading resume & knowledge",
  propose: "Preparing action review",
  answer: "Drafting response",
};

const TOOL_LABELS: Record<string, string> = {
  jobs: "Application portfolio",
  route: "Intent router",
  workspace: "Workspace context",
  kb: "Knowledge base",
  propose: "Action proposal",
};

const STARTER_PROMPTS = [
  {
    title: "Prioritize top matches",
    description: "Rank recent roles by score, skills fit, and urgency.",
    prompt: "Which of my recent matches should I prioritize applying to first, and why?",
    icon: Target,
  },
  {
    title: "Audit my resume fit",
    description: "Surface strongest project proof and key skill gaps.",
    prompt: "What evidence in my resume is strongest for my recent roles, and what gaps stand out?",
    icon: FileCheck2,
  },
  {
    title: "Draft custom answers",
    description: "Generate grounded responses from your Knowledge Base.",
    prompt: "Which saved project best supports answers for my open applications?",
    icon: PenLine,
  },
  {
    title: "Review pipeline status",
    description: "Summarize tracked roles and suggest stage updates.",
    prompt: "Give me a quick status summary of my tracked applications and what needs follow-up.",
    icon: BarChart3,
  },
] as const;

function formatStepLabel(step: Activity): string {
  if (step.type === "node") {
    return NODE_LABELS[step.node || ""] || `${step.node || "Workspace"} step`;
  }
  return TOOL_LABELS[step.tool || ""] || `${step.tool || "Context"} lookup`;
}

function mapActivityToWave(activity: Activity[]): WaveBarsAnimation {
  const latest = [...activity].reverse().find((s) => s.status === "running");
  if (!latest) return "think";
  if (latest.tool === "kb" || latest.node === "candidates") return "search";
  if (latest.tool === "workspace" || latest.node === "context") return "read";
  if (latest.node === "route") return "plan";
  if (latest.node === "propose") return "reason";
  return "write";
}

function getDateBucket(iso?: string): "Today" | "Yesterday" | "Earlier" {
  if (!iso) return "Earlier";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Earlier";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  const ts = date.getTime();
  if (ts >= startOfToday) return "Today";
  if (ts >= startOfYesterday) return "Yesterday";
  return "Earlier";
}

function formatShortTime(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const diffDays = Math.floor((now.getTime() - date.getTime()) / 86_400_000);
  if (diffDays <= 0) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function ReasoningTrace({
  activity,
  live,
}: {
  activity: Activity[];
  live: boolean;
}) {
  const [userToggled, setUserToggled] = useState<boolean | null>(null);
  if (!activity.length) return null;

  // Expand automatically while live; collapse gently once complete unless toggled by the user.
  const open = userToggled !== null ? userToggled : live;
  const sources = activity.flatMap((step) => step.sources || []);
  const uniqueSources = Array.from(
    new Map(sources.map((s) => [s.id, s])).values()
  );
  const latestRunning = [...activity].reverse().find((s) => s.status === "running");
  const summaryLabel = live
    ? latestRunning?.detail || formatStepLabel(latestRunning || activity[activity.length - 1])
    : `Completed ${activity.length} context step${activity.length === 1 ? "" : "s"}`;

  return (
    <div className="mb-3 overflow-hidden rounded-xl border border-originMist/60 bg-originCanvas/70 text-xs">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setUserToggled(!open)}
        className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-white/75"
      >
        {live ? (
          <WaveBars
            animation={mapActivityToWave(activity)}
            bars={4}
            barWidth={2}
            gap={2}
            minHeight={4}
            maxHeight={12}
            size={16}
            color="#045991"
            label="Copilot working"
          />
        ) : (
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-originSuccess" />
        )}
        <span className="min-w-0 flex-1 truncate font-medium text-originDeep">
          {summaryLabel}
        </span>
        {uniqueSources.length > 0 && !open && (
          <span className="hidden rounded-full bg-white px-2 py-0.5 text-[10px] font-medium text-originSubtle sm:inline">
            {uniqueSources.length} source{uniqueSources.length === 1 ? "" : "s"}
          </span>
        )}
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-originSubtle transition-transform ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && (
        <div className="border-t border-originMist/50 bg-white/65 px-3 py-2.5">
          <ol className="space-y-1.5">
            {activity.map((step, index) => {
              const isActive =
                live &&
                step.status === "running" &&
                !activity
                  .slice(index + 1)
                  .some(
                    (next) =>
                      next.type === step.type &&
                      next.node === step.node &&
                      next.tool === step.tool
                  );
              return (
                <li key={index} className="flex items-start gap-2 text-[12px]">
                  <span
                    aria-hidden="true"
                    className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                      step.status === "error"
                        ? "bg-originDanger"
                        : step.status === "running"
                          ? `bg-originCerulean ${isActive ? "animate-pulse" : ""}`
                          : "bg-originSuccess"
                    }`}
                  />
                  <div className="min-w-0 flex-1 text-originSubtle">
                    <span className="font-medium text-originInk">
                      {formatStepLabel(step)}
                    </span>
                    {step.detail ? ` — ${step.detail}` : ""}
                  </div>
                </li>
              );
            })}
          </ol>

          {uniqueSources.length > 0 && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-originMist/40 pt-2">
              <span className="text-[11px] font-medium text-originSlate">
                Sources:
              </span>
              {uniqueSources.map((src) => (
                <Link
                  key={src.id}
                  href={`/knowledge#entry-${encodeURIComponent(src.id)}`}
                  className="inline-flex items-center gap-1 rounded-full border border-originMist/70 bg-white px-2.5 py-0.5 text-[11px] font-medium text-originDeep transition-colors hover:border-originCerulean hover:bg-originCanvas"
                >
                  {src.title}
                </Link>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CopilotWorkspace() {
  const params = useSearchParams();
  const initialJob = params.get("job");
  const [jobs, setJobs] = useState<JobMatch[]>([]);
  const [jobId, setJobId] = useState<string | null>(initialJob);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [threadFilter, setThreadFilter] = useState("");
  const [input, setInput] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [resolving, setResolving] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const stickToBottom = useRef(true);
  const activeRef = useRef<string | null>(null);

  const jobsById = useMemo(
    () => new Map(jobs.map((job) => [job.id, job])),
    [jobs]
  );

  const focusedJob = jobId ? jobsById.get(jobId) || null : null;
  const activeConversation = conversations.find((c) => c.id === conversationId);

  const groupedConversations = useMemo(() => {
    const q = threadFilter.trim().toLowerCase();
    const filtered = q
      ? conversations.filter((c) => {
          const linked = c.job_match_id ? jobsById.get(c.job_match_id) : undefined;
          const haystack = `${c.title} ${linked?.company || ""} ${linked?.title || ""}`.toLowerCase();
          return haystack.includes(q);
        })
      : conversations;

    const groups: Record<"Today" | "Yesterday" | "Earlier", Conversation[]> = {
      Today: [],
      Yesterday: [],
      Earlier: [],
    };
    for (const c of filtered) {
      groups[getDateBucket(c.updated_at || c.created_at)].push(c);
    }
    return (["Today", "Yesterday", "Earlier"] as const)
      .filter((label) => groups[label].length > 0)
      .map((label) => ({ label, items: groups[label] }));
  }, [conversations, threadFilter, jobsById]);

  async function refreshConversations() {
    const result = await apiFetch<{ conversations: Conversation[] }>(
      "/api/copilot/conversations"
    );
    setConversations(result.conversations || []);
    return result.conversations || [];
  }

  useEffect(() => {
    apiFetch<{ jobs: JobMatch[] }>("/api/jobs")
      .then((result) => setJobs(result.jobs || []))
      .catch((err) => setError((err as Error).message));

    apiFetch<{ conversations: Conversation[] }>("/api/copilot/conversations")
      .then((result) => {
        const items = result.conversations || [];
        setConversations(items);
        if (!initialJob && items.length) {
          void openConversation(items[0]);
        }
      })
      .catch((err) => setError((err as Error).message));
    // Initial workspace history loads once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!scrollRef.current) return;
    if (turns.length === 0 && !error) {
      scrollRef.current.scrollTop = 0;
      return;
    }
    if (stickToBottom.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [turns, error]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 44), 168)}px`;
  }, [input]);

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
      const result = await apiFetch<{ messages: StoredMessage[] }>(
        `/api/copilot/conversations/${conversation.id}/messages`
      );
      if (activeRef.current !== conversation.id) return;
      setTurns(
        (result.messages || []).map((row) => ({
          id: crypto.randomUUID(),
          role: row.role,
          text: row.content,
          jobId: row.job_match_id,
          activity: row.activity || [],
          proposal: row.proposal,
          outcome:
            row.proposal?.status && row.proposal.status !== "pending"
              ? row.proposal.status
              : row.proposal?.expires_at &&
                  Date.parse(row.proposal.expires_at) <= Date.now()
                ? "Expired"
                : undefined,
        }))
      );
    } catch (err) {
      setError((err as Error).message);
    }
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
    const trimmed = message.trim();
    if (busy || !trimmed) return;
    setBusy(true);
    stickToBottom.current = true;
    setError("");
    setInput("");

    let currentId = conversationId;
    const assistantTurnId = crypto.randomUUID();
    const userTurnId = crypto.randomUUID();

    setTurns((previous) => [
      ...previous,
      { id: userTurnId, role: "user", text: trimmed },
      { id: assistantTurnId, role: "assistant", text: "", activity: [] },
    ]);

    try {
      if (!currentId) {
        const created = await apiFetch<{ conversation: Conversation }>(
          "/api/copilot/conversations",
          {
            method: "POST",
            body: JSON.stringify({ job_match_id: jobId }),
          }
        );
        currentId = created.conversation.id;
        activeRef.current = currentId;
        setConversationId(currentId);
        setConversations((previous) => [created.conversation, ...previous]);
      }

      await streamWorkspaceCopilot(trimmed, jobId, currentId, (event) => {
        if (event.type === "focus" && event.job_match_id) {
          setJobId(event.job_match_id);
        }
        if (["token", "node", "tool", "focus", "proposal"].includes(event.type)) {
          setTurns((previous) =>
            previous.map((turn) =>
              turn.id !== assistantTurnId
                ? turn
                : {
                    ...turn,
                    text:
                      event.type === "token"
                        ? turn.text + (event.token || "")
                        : turn.text,
                    jobId:
                      event.type === "focus" ? event.job_match_id : turn.jobId,
                    activity:
                      event.type === "node" || event.type === "tool"
                        ? [...(turn.activity || []), event]
                        : turn.activity,
                    proposal:
                      event.type === "proposal" ? event.proposal : turn.proposal,
                  }
            )
          );
        }
      });

      await refreshConversations();
    } catch (err) {
      setError((err as Error).message);
      setTurns((previous) =>
        previous.map((turn) =>
          turn.id === assistantTurnId && !turn.text
            ? { ...turn, text: "The request could not be completed. Please retry." }
            : turn
        )
      );
    } finally {
      setBusy(false);
    }
  }

  async function resolve(proposal: CopilotProposal, approve: boolean) {
    setResolving(proposal.id);
    setError("");
    try {
      await resolveCopilotProposal(proposal.id, approve);
      setTurns((previous) =>
        previous.map((turn) =>
          turn.proposal?.id === proposal.id
            ? {
                ...turn,
                outcome: approve ? "Applied to workspace" : "Declined",
              }
            : turn
        )
      );
      if (approve) {
        const refreshed = await apiFetch<{ jobs: JobMatch[] }>("/api/jobs");
        setJobs(refreshed.jobs || []);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setResolving(null);
    }
  }

  async function copyReply(turnId: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTurnId(turnId);
      setTimeout(() => setCopiedTurnId(null), 1600);
    } catch {
      setError("Clipboard access unavailable in this browser.");
    }
  }

  const WORKSPACE_LINKS = [
    { href: "/", label: "Overview", icon: LayoutDashboard },
    { href: "/scraped", label: "Discover", icon: Radar },
    { href: "/applications", label: "Tracker", icon: Kanban },
    { href: "/knowledge", label: "Knowledge", icon: BookOpen },
    { href: "/resume", label: "Resume", icon: FileText },
    { href: "/settings", label: "Settings", icon: Settings },
  ];

  const sidebarBody = (
    <>
      <div className="flex items-center justify-between gap-2 pb-4">
        <Link href="/" className="group flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-originDeep font-serif text-xs font-medium text-white transition-transform group-hover:scale-105">
            O
          </span>
          <span className="font-serif text-base font-medium tracking-tight text-originInk">
            Job Copilot
          </span>
        </Link>
        <div className="flex items-center gap-1.5">
          <Link
            href="/"
            className="inline-flex items-center gap-1 rounded-full border border-originMist/70 bg-white/85 px-2.5 py-1 text-[11px] font-medium text-originDeep transition-colors hover:border-originCerulean hover:bg-white"
          >
            <ArrowLeft className="h-3 w-3" />
            Home
          </Link>
          <button
            type="button"
            className="rounded-lg p-1.5 text-originSubtle hover:bg-white lg:hidden"
            aria-label="Close sidebar"
            onClick={() => setDrawerOpen(false)}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <p className="pb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-originSlate">
        Conversations
      </p>

      <Button
        variant="filled"
        onClick={newChat}
        disabled={busy}
        icon={<Plus />}
        className="w-full"
      >
        New conversation
      </Button>

      {conversations.length > 3 && (
        <div className="relative mt-3">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-originSlate" />
          <input
            id="copilot-thread-filter"
            name="threadFilter"
            type="search"
            aria-label="Filter conversations"
            value={threadFilter}
            onChange={(e) => setThreadFilter(e.target.value)}
            placeholder="Filter threads…"
            className="w-full rounded-xl border border-originMist/70 bg-white/85 py-1.5 pl-8 pr-3 text-xs text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
          />
        </div>
      )}

      <nav
        className="mt-4 min-h-0 flex-1 space-y-4 overflow-y-auto pr-0.5"
        aria-label="Recent conversations"
      >
        {groupedConversations.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-originMist/80 bg-white/55 px-3.5 py-4 text-center">
            <MessageSquare className="mx-auto mb-1.5 h-4 w-4 text-originSlate" />
            <p className="text-xs font-medium text-originInk">
              {threadFilter.trim() ? "No matching threads" : "No saved chats yet"}
            </p>
            <p className="mt-0.5 text-[11px] text-originSubtle">
              {threadFilter.trim()
                ? "Try another company or keyword."
                : "Start a prompt on the right to create a thread."}
            </p>
          </div>
        ) : (
          groupedConversations.map((group) => (
            <div key={group.label} className="space-y-1">
              <p className="px-2 text-[11px] font-semibold uppercase tracking-wider text-originSlate">
                {group.label}
              </p>
              {group.items.map((conversation) => {
                const active = conversationId === conversation.id;
                const linkedJob = conversation.job_match_id
                  ? jobsById.get(conversation.job_match_id)
                  : undefined;
                const timeLabel = formatShortTime(
                  conversation.updated_at || conversation.created_at
                );
                return (
                  <button
                    key={conversation.id}
                    type="button"
                    disabled={busy}
                    onClick={() => void openConversation(conversation)}
                    aria-current={active ? "page" : undefined}
                    className={`group flex w-full flex-col gap-0.5 rounded-xl px-3 py-2 text-left transition-all ${
                      active
                        ? "bg-white text-originDeep shadow-[0_2px_10px_-3px_rgba(4,89,145,0.18)] ring-1 ring-originDeep/15"
                        : "text-originInk hover:bg-white/75"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`truncate text-[13px] ${
                          active ? "font-semibold" : "font-medium"
                        }`}
                      >
                        {conversation.title || "Untitled conversation"}
                      </span>
                      {timeLabel && (
                        <span className="shrink-0 text-[10px] tabular-nums text-originSlate">
                          {timeLabel}
                        </span>
                      )}
                    </div>
                    {linkedJob && (
                      <span className="truncate text-[11px] text-originSubtle">
                        {linkedJob.company} · {linkedJob.title}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))
        )}
      </nav>

      <div className="mt-3 space-y-2.5 border-t border-originMist/60 pt-3">
        <div className="grid grid-cols-6 gap-1 rounded-xl bg-white/65 p-1 ring-1 ring-originMist/50">
          {WORKSPACE_LINKS.map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                title={item.label}
                aria-label={item.label}
                className="flex h-7 items-center justify-center rounded-lg text-originSubtle transition-colors hover:bg-white hover:text-originDeep"
              >
                <Icon className="h-3.5 w-3.5" />
              </Link>
            );
          })}
        </div>
        <div className="flex items-center justify-between text-[11px] text-originSubtle">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <span className="h-1.5 w-1.5 rounded-full bg-originSuccess" />
            <span className="tabular-nums">{jobs.length} roles indexed</span>
          </span>
          <Link
            href="/scraped"
            className="font-semibold text-originDeep hover:underline"
          >
            Discover →
          </Link>
        </div>
      </div>
    </>
  );

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-white">
      {/* Mobile History Drawer */}
      {drawerOpen && (
        <button
          type="button"
          aria-label="Close chat history"
          className="fixed inset-0 z-30 bg-originInk/25 backdrop-blur-[2px] lg:hidden"
          onClick={() => setDrawerOpen(false)}
        />
      )}
      <aside
        aria-label="Chat history"
        className={`${
          drawerOpen ? "fixed inset-y-0 left-0 z-40 flex w-[290px] max-w-[85vw] bg-[#eff6fc] shadow-2xl" : "hidden"
        } shrink-0 flex-col border-r border-originMist/60 bg-[#eff6fc] p-4 lg:flex lg:w-[272px]`}
      >
        {sidebarBody}
      </aside>

      {/* Main Executive Chat Studio */}
      <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-white">
        {/* Clean Contextual Top Bar */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-originMist/50 bg-white/95 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              aria-label="Open chat history"
              className="rounded-xl border border-originMist/70 bg-white p-2 text-originDeep hover:bg-originCanvas lg:hidden"
              onClick={() => setDrawerOpen(true)}
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate font-serif text-lg font-normal text-originInk sm:text-xl">
                  {activeConversation?.title || "Career Copilot"}
                </h1>
                {focusedJob && (
                  <Link
                    href={`/jobs/${focusedJob.id}`}
                    className="hidden items-center gap-1.5 rounded-full border border-originMist bg-originCanvas px-2.5 py-0.5 text-[11px] font-medium text-originDeep transition-colors hover:border-originCerulean sm:inline-flex"
                  >
                    <Briefcase className="h-3 w-3 shrink-0" />
                    <span className="max-w-[180px] truncate">
                      {focusedJob.company}
                    </span>
                    <span className="tabular-nums text-originSuccess">
                      {focusedJob.match_score}%
                    </span>
                  </Link>
                )}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <span className="hidden items-center gap-1.5 rounded-full border border-originMist/60 bg-originCanvas/85 px-3 py-1 text-[11px] font-medium text-originSubtle md:inline-flex">
              <ShieldCheck className="h-3.5 w-3.5 text-originCerulean" />
              Approval-gated actions
            </span>
            <button
              type="button"
              onClick={newChat}
              disabled={busy}
              className="inline-flex items-center gap-1 rounded-full border border-originMist bg-white px-2.5 py-1.5 text-xs font-medium text-originDeep hover:bg-originCanvas disabled:opacity-50 lg:hidden"
            >
              <Plus className="h-3.5 w-3.5" />
              New
            </button>
          </div>
        </header>

        {/* Scrollable Message Viewport */}
        <div
          ref={scrollRef}
          onScroll={(event) => {
            const el = event.currentTarget;
            stickToBottom.current =
              el.scrollHeight - el.scrollTop - el.clientHeight < 120;
          }}
          className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8"
          aria-live="polite"
        >
          <div className="mx-auto max-w-[740px] space-y-6">
            {turns.length === 0 && (
              <div className="mx-auto flex w-full flex-col items-center py-3 text-center sm:py-10">
                <div className="mb-3.5 flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-originDeep to-originCerulean text-white shadow-[0_10px_24px_-8px_rgba(4,89,145,0.55)] sm:mb-4 sm:h-12 sm:w-12">
                  <Sparkles className="h-5 w-5" />
                </div>

                {focusedJob && (
                  <Link
                    href={`/jobs/${focusedJob.id}`}
                    className="mb-3 inline-flex max-w-full items-center gap-2 rounded-full border border-originCerulean/25 bg-originCanvas px-3.5 py-1 text-xs font-medium text-originDeep hover:border-originCerulean"
                  >
                    <Briefcase className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">
                      Focused on {focusedJob.company} — {focusedJob.title} ({focusedJob.match_score}%)
                    </span>
                    <ArrowRight className="h-3 w-3 shrink-0" />
                  </Link>
                )}

                <h2 className="font-serif text-2xl font-normal tracking-tight text-originInk sm:text-4xl">
                  How can I help with your search?
                </h2>
                <p className="mt-1.5 max-w-lg text-xs leading-relaxed text-originSubtle sm:mt-2 sm:text-sm">
                  Query across your matched applications, inspect resume alignment against your Knowledge Base, and prepare tailored responses.
                </p>

                <div className="mt-5 grid w-full max-w-2xl gap-2.5 text-left sm:mt-7 sm:grid-cols-2">
                  {STARTER_PROMPTS.map((item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.title}
                        type="button"
                        disabled={busy}
                        onClick={() => void send(item.prompt)}
                        className="group flex w-full items-start gap-3 rounded-2xl border border-originMist/75 bg-white p-3 text-left shadow-[0_2px_10px_-6px_rgba(11,25,38,0.08)] transition-all hover:-translate-y-0.5 hover:border-originCerulean/45 hover:bg-originCanvas/60 hover:shadow-[0_10px_24px_-14px_rgba(4,89,145,0.28)] disabled:opacity-50 sm:p-3.5"
                      >
                        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-originCanvas text-originDeep ring-1 ring-originMist/60 group-hover:bg-originDeep group-hover:text-white">
                          <Icon className="h-4 w-4" />
                        </span>
                        <div className="min-w-0 flex-1 text-left">
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[13px] font-semibold text-originInk">
                              {item.title}
                            </span>
                            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-originSlate opacity-0 transition-opacity group-hover:opacity-100" />
                          </div>
                          <p className="mt-0.5 text-xs leading-snug text-originSubtle">
                            {item.description}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {turns.map((turn, index) => {
              const turnJob = turn.jobId ? jobsById.get(turn.jobId) : undefined;
              const isStreamingTurn = busy && index === turns.length - 1;
              return (
                <div
                  key={turn.id}
                  className={
                    turn.role === "user"
                      ? "flex justify-end"
                      : "group flex flex-col items-start"
                  }
                >
                  {turn.role === "user" ? (
                    <div className="max-w-[82%] rounded-2xl rounded-br-md bg-originDeep px-4 py-3 text-white shadow-[0_4px_14px_-6px_rgba(4,89,145,0.45)] sm:max-w-[75%]">
                      <MarkdownRenderer content={turn.text} inverted />
                    </div>
                  ) : (
                    <div className="w-full">
                      <div className="mb-2 flex flex-wrap items-center gap-2">
                        <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-originDeep/10 text-originDeep">
                          <Sparkles className="h-3.5 w-3.5" />
                        </span>
                        <span className="text-xs font-semibold text-originInk">
                          Copilot
                        </span>
                        {turn.jobId && turn.jobId !== jobId && (
                          <Link
                            href={`/jobs/${turn.jobId}`}
                            className="inline-flex max-w-full items-center gap-1.5 truncate rounded-full border border-originMist bg-originCanvas px-2.5 py-0.5 text-[11px] font-medium text-originDeep hover:border-originCerulean hover:underline"
                          >
                            <Briefcase className="h-3 w-3 shrink-0" />
                            <span className="truncate">
                              {turnJob
                                ? `${turnJob.company} · ${turnJob.title}`
                                : "Linked application"}
                            </span>
                            {turnJob && (
                              <span className="tabular-nums text-originSuccess">
                                {turnJob.match_score}%
                              </span>
                            )}
                          </Link>
                        )}
                      </div>

                      <div className="pl-0 sm:pl-8">
                        <ReasoningTrace
                          activity={turn.activity || []}
                          live={isStreamingTurn}
                        />

                        {turn.text ? (
                          <div className="text-[15px] leading-relaxed text-originInk">
                            <MarkdownRenderer content={turn.text} />
                          </div>
                        ) : isStreamingTurn ? (
                          <div className="inline-flex items-center gap-2 text-xs font-medium text-originSubtle">
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-originCerulean" />
                            <span>Composing grounded response…</span>
                          </div>
                        ) : null}

                        {turn.proposal && (
                          <div className="mt-4 overflow-hidden rounded-2xl border border-originCerulean/25 bg-[#f7fafd] text-sm shadow-sm">
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-originMist/60 bg-white/80 px-4 py-2.5">
                              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-originDeep">
                                <ShieldCheck className="h-4 w-4 text-originCerulean" />
                                {turn.proposal.detail ||
                                  (turn.proposal.action === "set_status"
                                    ? `Update stage to "${turn.proposal.payload.status}"`
                                    : "Save application answer")}
                              </span>
                              <span
                                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                                  turn.outcome === "Applied to workspace"
                                    ? "bg-teal-50 text-originSuccess"
                                    : turn.outcome
                                      ? "bg-originCanvas text-originSubtle"
                                      : "bg-amber-50 text-originWarn"
                                }`}
                              >
                                {turn.outcome || "Pending approval"}
                              </span>
                            </div>

                            <div className="space-y-3 p-4">
                              {turn.proposal.action === "set_status" && (
                                <p className="text-xs text-originSubtle">
                                  Target status:{" "}
                                  <span className="rounded-full bg-white px-2.5 py-0.5 font-semibold capitalize text-originInk ring-1 ring-originMist">
                                    {turn.proposal.payload.status}
                                  </span>
                                </p>
                              )}

                              {turn.proposal.action === "save_answer" && (
                                <div className="space-y-2">
                                  <p className="text-xs font-semibold text-originInk">
                                    {turn.proposal.payload.question}
                                  </p>
                                  <div className="whitespace-pre-wrap rounded-xl border border-originMist/60 bg-white p-3 text-xs leading-relaxed text-originInk">
                                    {turn.proposal.payload.answer}
                                  </div>
                                </div>
                              )}

                              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                {turn.outcome ? (
                                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-originInk">
                                    {turn.outcome === "Applied to workspace" ? (
                                      <CheckCircle2 className="h-4 w-4 text-originSuccess" />
                                    ) : (
                                      <XCircle className="h-4 w-4 text-originSubtle" />
                                    )}
                                    {turn.outcome}
                                  </span>
                                ) : (
                                  <div className="flex flex-wrap items-center gap-2">
                                    <Button
                                      size="sm"
                                      variant="filled"
                                      loading={resolving === turn.proposal.id}
                                      onClick={() => resolve(turn.proposal!, true)}
                                    >
                                      Approve &amp; Apply
                                    </Button>
                                    <Button
                                      size="sm"
                                      disabled={Boolean(resolving)}
                                      onClick={() => resolve(turn.proposal!, false)}
                                    >
                                      Decline
                                    </Button>
                                  </div>
                                )}

                                <Link
                                  className="text-xs font-semibold text-originDeep hover:underline"
                                  href={`/jobs/${turn.proposal.job_match_id}`}
                                >
                                  Open workspace →
                                </Link>
                              </div>
                            </div>
                          </div>
                        )}

                        {turn.text && !isStreamingTurn && (
                          <div className="mt-2 flex items-center gap-3 opacity-90 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
                            <button
                              type="button"
                              onClick={() => void copyReply(turn.id, turn.text)}
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-originSlate hover:bg-originCanvas hover:text-originDeep"
                            >
                              {copiedTurnId === turn.id ? (
                                <>
                                  <Check className="h-3 w-3 text-originSuccess" />
                                  Copied
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3 w-3" />
                                  Copy
                                </>
                              )}
                            </button>
                            {turn.jobId && (
                              <Link
                                href={`/jobs/${turn.jobId}`}
                                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-originSlate hover:bg-originCanvas hover:text-originDeep"
                              >
                                Workspace →
                              </Link>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

          </div>
        </div>

        {/* Floating Two-Zone Executive Composer */}
        <div className="shrink-0 bg-gradient-to-t from-white via-white/95 to-transparent px-4 pb-4 pt-2 sm:px-8 sm:pb-5">
          {error && (
            <div
              role="alert"
              className="mx-auto mb-2.5 flex max-w-[740px] items-start justify-between gap-2 rounded-2xl border border-red-200 bg-red-50/95 px-4 py-2.5 text-xs font-medium text-originDanger"
            >
              <span className="flex items-start gap-2">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </span>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => setError("")}
                className="rounded-lg p-0.5 text-originDanger/70 hover:bg-red-100 hover:text-originDanger"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          <form
            className="mx-auto max-w-[740px] rounded-[20px] border border-originMist bg-white shadow-[0_10px_34px_-14px_rgba(4,89,145,0.22)] transition-shadow focus-within:border-originDeep/50 focus-within:ring-2 focus-within:ring-originDeep/10"
            onSubmit={(event) => {
              event.preventDefault();
              void send(input);
            }}
          >
            <textarea
              id="copilot-composer-input"
              name="message"
              ref={textareaRef}
              aria-label="Ask your copilot"
              rows={1}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void send(input);
                }
              }}
              maxLength={8000}
              placeholder="Ask about a role, resume fit, or application…"
              className="w-full resize-none bg-transparent px-4 pb-2 pt-3 text-sm leading-relaxed text-originInk outline-none placeholder:text-originSlate"
            />

            <div className="flex items-center justify-between gap-2 border-t border-originMist/45 px-3 py-2">
              <div className="flex min-w-0 items-center gap-2">
                {focusedJob ? (
                  <span className="inline-flex max-w-[220px] items-center gap-1 rounded-full bg-originCanvas px-2.5 py-1 text-[11px] font-medium text-originDeep ring-1 ring-originMist/70">
                    <Briefcase className="h-3 w-3 shrink-0" />
                    <span className="truncate">{focusedJob.company}</span>
                    {turns.length === 0 && (
                      <button
                        type="button"
                        aria-label="Clear focused role"
                        onClick={() => setJobId(null)}
                        className="ml-0.5 rounded-full p-0.5 text-originSlate hover:bg-white hover:text-originInk"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-originCanvas px-2.5 py-1 text-[11px] font-medium text-originSubtle">
                    <Sparkles className="h-3 w-3 text-originCerulean" />
                    <span className="tabular-nums">
                      All {jobs.length} roles
                    </span>
                  </span>
                )}
                <span className="hidden text-[11px] text-originSlate sm:inline">
                  Approval required for workspace edits
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {input.length > 6500 && (
                  <span className="text-[11px] tabular-nums text-originWarn">
                    {input.length}/8000
                  </span>
                )}
                <span className="hidden text-[11px] text-originSlate md:inline">
                  Enter to send · Shift+Enter new line
                </span>
                <button
                  type="submit"
                  disabled={busy || !input.trim()}
                  aria-label="Send request"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-originDeep text-white shadow-sm transition-all hover:bg-originCerulean disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {busy ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ArrowUp className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>
          </form>
        </div>
      </section>
    </div>
  );
}

export default function CopilotPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-dvh w-full items-center justify-center bg-white/85">
          <Loader2 className="h-6 w-6 animate-spin text-originCerulean" />
        </div>
      }
    >
      <CopilotWorkspace />
    </Suspense>
  );
}

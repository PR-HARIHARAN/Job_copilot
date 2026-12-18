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
  Paperclip,
  PenLine,
  Plus,
  Radar,
  Search,
  Send,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Target,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import { Button } from "glisse";
import {
  apiFetch,
  getCopilotWorkspace,
  resolveCopilotProposal,
  streamWorkspaceCopilot,
  type CopilotEvent,
  type CopilotProposal,
} from "@/lib/api";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { WaveBars, type WaveBarsAnimation } from "@/components/ui/wave-bars";
import { supabase, type JobMatch } from "@/lib/supabase";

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
    <div className="mb-3 overflow-hidden rounded-xl border border-[#353142] bg-[#211f2a] text-xs">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setUserToggled(!open)}
        className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-[#2a2736]"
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
            color="#c7f322"
            label="Copilot working"
          />
        ) : (
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#9fe6bc]" />
        )}
        <span className="min-w-0 flex-1 truncate font-medium text-[#f5f3fa]">
          {summaryLabel}
        </span>
        {uniqueSources.length > 0 && !open && (
          <span className="hidden rounded-full bg-[#2b2836] px-2 py-0.5 text-[10px] font-medium text-[#a9a6b5] sm:inline">
            {uniqueSources.length} source{uniqueSources.length === 1 ? "" : "s"}
          </span>
        )}
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[#a9a6b5] transition-transform ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && (
        <div className="border-t border-[#353142] bg-[#1a1922] px-3 py-2.5">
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
  const [input, setInput] = useState(() =>
    typeof window !== "undefined" ? window.localStorage.getItem("nightshift-copilot-draft") || "" : ""
  );
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [resolving, setResolving] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [attachUrl, setAttachUrl] = useState("");
  const [searchSummary, setSearchSummary] = useState("Your search · Preferences");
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
    getCopilotWorkspace()
      .then((ws) => {
        const items = ws.conversations || [];
        setConversations(items);
        if (!initialJob) {
          const target = ws.default_conversation || items[0];
          if (target) {
            void openConversation(target);
          }
        }
      })
      .catch(() => {
        apiFetch<{ conversations: Conversation[] }>("/api/copilot/conversations")
          .then((result) => {
            const items = result.conversations || [];
            setConversations(items);
            if (!initialJob && items.length) {
              void openConversation(items[0]);
            }
          })
          .catch((err) => setError((err as Error).message));
      });

    apiFetch<{ jobs: JobMatch[] }>("/api/jobs")
      .then((result) => setJobs(result.jobs || []))
      .catch((err) => setError((err as Error).message));
    // Initial workspace history loads once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem("nightshift-copilot-draft", input);
    }
  }, [input]);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      if (!data?.user) return;
      supabase
        .from("user_profiles")
        .select("target_roles, preferred_locations")
        .eq("user_id", data.user.id)
        .maybeSingle()
        .then(({ data: profile }) => {
          if (!profile) return;
          const roles = (profile.target_roles as string[]) || [];
          const locs = (profile.preferred_locations as string[]) || [];
          const rolePart =
            roles.length > 1
              ? `${roles[0]} +${roles.length - 1}`
              : roles[0] || "Set target roles";
          const locPart =
            locs.length > 1
              ? `${locs[0]} +${locs.length - 1} places`
              : locs[0] || "Any location";
          setSearchSummary(`${rolePart} · ${locPart}`);
        });
    });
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
    <div className="night-panel-shell">
      {/* Top Bar matching reference: Search summary pill on left, Tracker CTA on right */}
      <header className="night-panel-header shrink-0">
        <div className="flex min-w-0 items-center gap-2.5">
          <Link
            href="/settings"
            className="inline-flex min-w-0 items-center gap-2 rounded-full border border-[#363244] bg-[#22212b] px-3.5 py-1.5 text-xs font-medium text-[#e4e1ee] transition-colors hover:border-[#c7f322]/60 hover:text-white"
          >
            <Briefcase className="h-3.5 w-3.5 shrink-0 text-[#a78bfa]" />
            <span className="truncate">
              {focusedJob
                ? `${focusedJob.company} · ${focusedJob.title}`
                : searchSummary}
            </span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#8d8998]" />
          </Link>

          {conversations.length > 1 && (
            <button
              type="button"
              onClick={() => setDrawerOpen((o) => !o)}
              className="hidden items-center gap-1.5 rounded-full border border-[#363244] bg-[#22212b] px-3 py-1.5 text-xs font-medium text-[#a9a6b5] hover:text-white sm:inline-flex"
            >
              <MessageSquare className="h-3 w-3" />
              <span>Threads ({conversations.length})</span>
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={newChat}
            disabled={busy}
            className="inline-flex items-center gap-1 rounded-full border border-[#363244] bg-[#22212b] px-3 py-1.5 text-xs font-medium text-[#d7d2dc] hover:border-[#555068] hover:text-white disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">New chat</span>
          </button>
          <Link
            href="/applications"
            className="inline-flex items-center gap-1.5 rounded-full bg-[#c7f322] px-3.5 py-1.5 text-xs font-bold text-[#151515] transition-colors hover:bg-[#dcff63]"
          >
            <Send className="h-3.5 w-3.5" />
            <span>Tracker</span>
          </Link>
        </div>
      </header>

      {/* Optional compact thread switcher drawer when user has multiple conversations */}
      {drawerOpen && (
        <div className="border-b border-[#2b2835] bg-[#16151d] px-4 py-3">
          <div className="mx-auto flex max-w-[740px] flex-wrap items-center gap-2">
            {conversations.slice(0, 8).map((conv) => (
              <button
                key={conv.id}
                type="button"
                onClick={() => {
                  setDrawerOpen(false);
                  void openConversation(conv);
                }}
                className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                  conv.id === conversationId
                    ? "bg-[#c7f322] text-[#151515] font-semibold"
                    : "border border-[#363244] bg-[#22212b] text-[#b5b2bf] hover:text-white"
                }`}
              >
                {conv.title || "Workspace chat"}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Main Master Chat Viewport */}
      <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-[#15151c]">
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
              <div className="mx-auto flex w-full flex-col items-start py-12 sm:py-20">
                {focusedJob && (
                  <Link
                    href={`/jobs/${focusedJob.id}`}
                    className="mb-4 inline-flex max-w-full items-center gap-2 rounded-full border border-white/10 bg-[#1b1b24] px-3.5 py-1 text-xs font-medium text-[#e4e1ee] hover:border-[#c7f322]/60"
                  >
                    <Briefcase className="h-3.5 w-3.5 shrink-0 text-[#a78bfa]" />
                    <span className="truncate">
                      {focusedJob.company} — {focusedJob.title} ({focusedJob.match_score}%)
                    </span>
                    <ArrowRight className="h-3 w-3 shrink-0" />
                  </Link>
                )}

                <h2 className="text-xl font-semibold tracking-tight text-[#f4f4f8] sm:text-2xl">
                  hi, i&apos;m your copilot.
                </h2>
                <p className="mt-2 max-w-lg text-sm leading-relaxed text-[#a1a1b2]">
                  i&apos;ll help you find roles, tailor your resume, and keep track of every application. ask naturally below or pick an action.
                </p>

                <div className="mt-5 flex flex-wrap gap-2">
                  {[
                    { label: "Find jobs", prompt: "Find new matching jobs for my search profile." },
                    { label: "Review a resume", prompt: "Review my current master resume and highlight gaps." },
                    { label: "Tailor to a job", prompt: focusedJob ? `Tailor my resume for ${focusedJob.company} — ${focusedJob.title}.` : "Tailor my resume for my top matched role." },
                  ].map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      disabled={busy}
                      onClick={() => void send(chip.prompt)}
                      className="rounded-full border border-white/10 bg-[#1b1b24] px-3.5 py-1.5 text-xs font-medium text-[#d7d2dc] hover:border-[#c7f322]/60 hover:text-white disabled:opacity-50"
                    >
                      {chip.label}
                    </button>
                  ))}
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
                    <div className="max-w-[82%] rounded-2xl rounded-br-md border border-[#3c384b] bg-[#2a2736] px-4 py-3 text-[#f5f3fa] sm:max-w-[75%]">
                      <MarkdownRenderer content={turn.text} inverted />
                    </div>
                  ) : (
                    <div className="w-full space-y-3">
                      {turnJob && (
                        <Link
                          href={`/jobs/${turnJob.id}`}
                          className="inline-flex w-full max-w-md items-center gap-3 rounded-2xl border border-[#363244] bg-[#22212b] p-3.5 transition-colors hover:border-[#c7f322]/50"
                        >
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#322c44] text-sm font-extrabold text-[#c7f322]">
                            {(turnJob.company || "J").charAt(0).toUpperCase()}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 text-xs text-[#a9a6b5]">
                              <span className="truncate font-semibold text-[#f5f3fa]">
                                {turnJob.company}
                              </span>
                              <span>·</span>
                              <span className="truncate uppercase">{turnJob.source_ats}</span>
                            </div>
                            <div className="truncate text-sm font-semibold text-[#f5f3fa]">
                              {turnJob.title}
                            </div>
                          </div>
                          <span className="rounded-full bg-[#2c3221] px-2.5 py-0.5 text-[11px] font-bold tabular-nums text-[#c7f322]">
                            {turnJob.match_score}%
                          </span>
                        </Link>
                      )}

                      <div>
                        <ReasoningTrace
                          activity={turn.activity || []}
                          live={isStreamingTurn}
                        />

                        {turn.text ? (
                          <div className="text-[15px] leading-relaxed text-[#e8e5f2]">
                            <MarkdownRenderer content={turn.text} inverted />
                          </div>
                        ) : isStreamingTurn ? (
                          <div className="inline-flex items-center gap-2 text-xs font-medium text-[#a9a6b5]">
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#c7f322]" />
                            <span>Composing grounded response…</span>
                          </div>
                        ) : null}

                        {turn.proposal && (
                          <div className="mt-4 overflow-hidden rounded-2xl border border-[#3a3648] bg-[#211f2a] text-sm">
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#322f3f] bg-[#262331] px-4 py-2.5">
                              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#f5f3fa]">
                                <ShieldCheck className="h-4 w-4 text-[#c7f322]" />
                                {turn.proposal.detail ||
                                  (turn.proposal.action === "set_status"
                                    ? `Update stage to "${turn.proposal.payload.status}"`
                                    : "Save application answer")}
                              </span>
                              <span
                                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                                  turn.outcome === "Applied to workspace"
                                    ? "bg-[#21332a] text-[#9fe6bc]"
                                    : turn.outcome
                                      ? "bg-[#2b2836] text-[#a9a6b5]"
                                      : "bg-[#352c22] text-[#ffd18d]"
                                }`}
                              >
                                {turn.outcome || "Pending approval"}
                              </span>
                            </div>

                            <div className="space-y-3 p-4">
                              {turn.proposal.action === "set_status" && (
                                <p className="text-xs text-[#a9a6b5]">
                                  Target status:{" "}
                                  <span className="rounded-full border border-[#444054] bg-[#2a2736] px-2.5 py-0.5 font-semibold capitalize text-[#f5f3fa]">
                                    {turn.proposal.payload.status}
                                  </span>
                                </p>
                              )}

                              {turn.proposal.action === "save_answer" && (
                                <div className="space-y-2">
                                  <p className="text-xs font-semibold text-[#f5f3fa]">
                                    {turn.proposal.payload.question}
                                  </p>
                                  <div className="whitespace-pre-wrap rounded-xl border border-[#363244] bg-[#191820] p-3 text-xs leading-relaxed text-[#d7d2dc]">
                                    {turn.proposal.payload.answer}
                                  </div>
                                </div>
                              )}

                              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                {turn.outcome ? (
                                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#f5f3fa]">
                                    {turn.outcome === "Applied to workspace" ? (
                                      <CheckCircle2 className="h-4 w-4 text-[#9fe6bc]" />
                                    ) : (
                                      <XCircle className="h-4 w-4 text-[#a9a6b5]" />
                                    )}
                                    {turn.outcome}
                                  </span>
                                ) : (
                                  <div className="flex flex-wrap items-center gap-2">
                                    <button
                                      type="button"
                                      disabled={resolving === turn.proposal.id}
                                      onClick={() => resolve(turn.proposal!, true)}
                                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#c7f322] px-3.5 py-1.5 text-xs font-bold text-[#151515] hover:bg-[#dcff63] disabled:opacity-50"
                                    >
                                      {resolving === turn.proposal.id ? "Applying…" : "Approve & Apply"}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={Boolean(resolving)}
                                      onClick={() => resolve(turn.proposal!, false)}
                                      className="inline-flex items-center gap-1.5 rounded-xl border border-[#3f3b4d] bg-[#2a2736] px-3.5 py-1.5 text-xs font-semibold text-[#d7d2dc] hover:text-white disabled:opacity-50"
                                    >
                                      Decline
                                    </button>
                                  </div>
                                )}

                                <Link
                                  className="text-xs font-semibold text-[#c7f322] hover:underline"
                                  href={`/jobs/${turn.proposal.job_match_id}`}
                                >
                                  Open job →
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
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-[#8d8998] hover:bg-[#25232e] hover:text-[#f5f3fa]"
                            >
                              {copiedTurnId === turn.id ? (
                                <>
                                  <Check className="h-3 w-3 text-[#9fe6bc]" />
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
                                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-[#8d8998] hover:bg-[#25232e] hover:text-[#f5f3fa]"
                              >
                                Job detail →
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

        {/* Bottom Persistent Composer matching reference 01 & 14 */}
        <div className="shrink-0 border-t border-[#282633] bg-[#191820] px-4 pb-4 pt-3 sm:px-8 sm:pb-5">
          {error && (
            <div
              role="alert"
              className="mx-auto mb-2.5 flex max-w-[740px] items-start justify-between gap-2 rounded-2xl border border-[#5d2d37] bg-[#2a1a1f] px-4 py-2.5 text-xs font-medium text-[#ffb4be]"
            >
              <span className="flex items-start gap-2">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </span>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => setError("")}
                className="rounded-lg p-0.5 text-[#ffb4be]/80 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {attachOpen && (
            <div className="mx-auto mb-2.5 flex max-w-[740px] items-center gap-2 rounded-2xl border border-[#3a3647] bg-[#211f2a] px-3 py-2">
              <input
                type="url"
                value={attachUrl}
                onChange={(e) => setAttachUrl(e.target.value)}
                placeholder="Paste a job URL or JD link to import into chat…"
                className="min-w-0 flex-1 bg-transparent text-xs text-[#f5f3fa] outline-none placeholder:text-[#8d8998]"
              />
              <button
                type="button"
                onClick={() => {
                  if (!attachUrl.trim()) return;
                  const url = attachUrl.trim();
                  setAttachUrl("");
                  setAttachOpen(false);
                  void send(`Import and analyze this job link for me: ${url}`);
                }}
                className="rounded-xl bg-[#c7f322] px-3 py-1 text-xs font-bold text-[#151515] hover:bg-[#dcff63]"
              >
                Import
              </button>
              <button
                type="button"
                onClick={() => setAttachOpen(false)}
                aria-label="Close attach"
                className="rounded-lg p-1 text-[#8d8998] hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <form
            className="relative mx-auto max-w-[740px] rounded-[20px] border border-[#3a3647] bg-[#211f2a] shadow-[0_12px_32px_rgba(0,0,0,0.3)] transition-colors focus-within:border-[#c7f322]/60"
            onSubmit={(event) => {
              event.preventDefault();
              void send(input);
            }}
          >
            {actionsMenuOpen && (
              <div className="absolute bottom-14 right-3 z-20 w-56 rounded-2xl border border-[#3f3b4f] bg-[#24222f] p-1.5 shadow-2xl">
                <button
                  type="button"
                  onClick={() => {
                    setActionsMenuOpen(false);
                    void send("Find new matching jobs for my search profile.");
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-[#f5f3fa] hover:bg-[#312d40]"
                >
                  <Briefcase className="h-3.5 w-3.5 text-[#c7f322]" />
                  Find jobs
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActionsMenuOpen(false);
                    void send("Review my current master resume and highlight gaps.");
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-[#f5f3fa] hover:bg-[#312d40]"
                >
                  <FileText className="h-3.5 w-3.5 text-[#a78bfa]" />
                  Review a resume
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActionsMenuOpen(false);
                    void send(
                      focusedJob
                        ? `Tailor my resume for ${focusedJob.company} — ${focusedJob.title}.`
                        : "Tailor my resume for my top matched role."
                    );
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-[#f5f3fa] hover:bg-[#312d40]"
                >
                  <Target className="h-3.5 w-3.5 text-[#9fe6bc]" />
                  Tailor to a job
                </button>
              </div>
            )}

            <textarea
              id="copilot-composer-input"
              name="message"
              ref={textareaRef}
              aria-label="Message Copilot"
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
              placeholder="Message Copilot…"
              className="w-full resize-none bg-transparent px-4 pb-2 pt-3 text-sm leading-relaxed text-[#f5f3fa] outline-none placeholder:text-[#8d8998]"
            />

            <div className="flex items-center justify-between gap-2 border-t border-[#2f2c3a] px-3 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <Link
                  href="/settings"
                  className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium text-[#a9a6b5] hover:bg-[#2a2736] hover:text-white"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5 text-[#a78bfa]" />
                  <span>Your search</span>
                </Link>
                {focusedJob && (
                  <span className="inline-flex max-w-[180px] items-center gap-1 rounded-full border border-[#3c384b] bg-[#2a2736] px-2.5 py-0.5 text-[11px] font-medium text-[#f5f3fa]">
                    <span className="truncate">{focusedJob.company}</span>
                    {turns.length === 0 && (
                      <button
                        type="button"
                        aria-label="Clear focused role"
                        onClick={() => setJobId(null)}
                        className="rounded-full p-0.5 text-[#a9a6b5] hover:text-white"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActionsMenuOpen((o) => !o)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#3c384b] bg-[#272434] px-3 py-1.5 text-xs font-medium text-[#e4e1ee] hover:border-[#c7f322]/60 hover:text-white"
                >
                  <Zap className="h-3.5 w-3.5 text-[#c7f322]" />
                  <span>Actions</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAttachOpen((o) => !o)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#3c384b] bg-[#272434] px-3 py-1.5 text-xs font-medium text-[#e4e1ee] hover:border-[#a78bfa]/70 hover:text-white"
                >
                  <Paperclip className="h-3.5 w-3.5 text-[#a78bfa]" />
                  <span>Attach</span>
                </button>
                <button
                  type="submit"
                  disabled={busy || !input.trim()}
                  aria-label="Send request"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-[#c7f322] text-[#151515] transition-all hover:bg-[#dcff63] disabled:cursor-not-allowed disabled:opacity-40"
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
        <div className="flex h-full w-full items-center justify-center bg-[#191820]">
          <Loader2 className="h-6 w-6 animate-spin text-[#c7f322]" />
        </div>
      }
    >
      <CopilotWorkspace />
    </Suspense>
  );
}

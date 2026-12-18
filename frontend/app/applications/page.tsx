"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, Maximize2, Plus, Search, X } from "lucide-react";
import { supabase, type JobMatch, type JobStatus } from "@/lib/supabase";
import { apiFetch } from "@/lib/api";

const STAGES: {
  key: JobStatus;
  label: string;
  emptyHint: string;
  pillClass: string;
}[] = [
  {
    key: "saved",
    label: "Saved",
    emptyHint: "Jobs you save show up here.",
    pillClass: "border-white/10 bg-[#22222d] text-[#a1a1b2]",
  },
  {
    key: "ready_to_apply",
    label: "Ready to apply",
    emptyHint: "Jobs with a tailored résumé wait here.",
    pillClass: "border-[#5d4726] bg-[#2a2114] text-[#ffd18d]",
  },
  {
    key: "applied",
    label: "Applied",
    emptyHint: "Confirmed submissions appear here.",
    pillClass: "border-[#2a4a6d] bg-[#162334] text-[#8ec5ff]",
  },
  {
    key: "interview",
    label: "Interview",
    emptyHint: "Active interview loops.",
    pillClass: "border-[#4b3869] bg-[#241b35] text-[#d2b8ff]",
  },
  {
    key: "offer",
    label: "Offer",
    emptyHint: "Offers received.",
    pillClass: "border-[#2b5440] bg-[#162920] text-[#9fe6bc]",
  },
  {
    key: "closed",
    label: "Closed",
    emptyHint: "Closed or archived applications.",
    pillClass: "border-[#5b2e38] bg-[#29171c] text-[#ffb4be]",
  },
];

function daysSince(iso?: string | null): number {
  if (!iso) return 0;
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return 0;
  return Math.max(0, Math.floor((Date.now() - ts) / 86_400_000));
}

function normalizeStage(status: JobStatus): JobStatus {
  if (status === "shortlisted") return "interview";
  if (status === "rejected") return "closed";
  if (status === "new") return "saved";
  return status;
}

export default function ApplicationsPage() {
  const router = useRouter();
  const [jobs, setJobs] = useState<JobMatch[]>([]);
  const [view, setView] = useState<"board" | "list">("board");
  const [search, setSearch] = useState("");
  const [needsYouOnly, setNeedsYouOnly] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<JobStatus | null>(null);

  useEffect(() => {
    supabase
      .from("job_matches")
      .select("*")
      .order("created_at", { ascending: false })
      .then(({ data }) => setJobs((data as JobMatch[]) || []));
  }, []);

  async function updateStatus(jobId: string, status: JobStatus) {
    const prevJobs = jobs;
    setJobs((prev) => prev.map((j) => (j.id === jobId ? { ...j, status } : j)));
    try {
      await apiFetch(`/api/jobs/${jobId}`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
    } catch {
      setJobs(prevJobs);
    }
  }

  function handleDrop(targetStage: JobStatus) {
    if (!draggingId) return;
    const dragged = jobs.find((j) => j.id === draggingId);
    setDragOverStage(null);
    setDraggingId(null);
    if (!dragged || normalizeStage(dragged.status) === targetStage) return;
    void updateStatus(dragged.id, targetStage);
  }

  const needsYouCount = useMemo(
    () => jobs.filter((j) => j.status === "ready_to_apply" || j.status === "saved").length,
    [jobs]
  );

  const visibleJobs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return jobs.filter((j) => {
      if (needsYouOnly && j.status !== "ready_to_apply" && j.status !== "saved") {
        return false;
      }
      if (q && !`${j.company} ${j.title}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [jobs, search, needsYouOnly]);

  return (
    <div className="space-y-5">
      {/* Header matching references 05 & 06 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold tracking-tight text-[#f4f4f8] sm:text-2xl">
          Tracker
        </h1>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6e6e80]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search companies"
              className="w-44 rounded-xl border border-white/10 bg-[#121218] py-1.5 pl-8 pr-3 text-xs text-[#f4f4f8] outline-none placeholder:text-[#6e6e80] focus:border-[#c7f322]/60 sm:w-56"
            />
          </div>
          <Link
            href="/scraped"
            aria-label="Open Picks"
            title="Open Picks"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[#8e8ea0] hover:bg-[#1f1f29] hover:text-[#f4f4f8]"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </Link>
          <Link
            href="/copilot"
            aria-label="Back to Chat"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[#8e8ea0] hover:bg-[#1f1f29] hover:text-[#f4f4f8]"
          >
            <X className="h-4 w-4" />
          </Link>
        </div>
      </div>

      {/* Sub-toolbar: Board | List + Needs you · N */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="inline-flex rounded-xl border border-white/10 bg-[#121218] p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setView("board")}
            className={`rounded-lg px-3 py-1 font-medium transition-colors ${
              view === "board"
                ? "bg-[#22222e] text-[#f4f4f8]"
                : "text-[#8e8ea0] hover:text-[#d7d2dc]"
            }`}
          >
            Board
          </button>
          <button
            type="button"
            onClick={() => setView("list")}
            className={`rounded-lg px-3 py-1 font-medium transition-colors ${
              view === "list"
                ? "bg-[#22222e] text-[#f4f4f8]"
                : "text-[#8e8ea0] hover:text-[#d7d2dc]"
            }`}
          >
            List
          </button>
        </div>

        <button
          type="button"
          onClick={() => setNeedsYouOnly((v) => !v)}
          className={`rounded-xl border px-3 py-1 text-xs font-medium transition-colors ${
            needsYouOnly
              ? "border-[#c7f322]/50 bg-[#252b1a] text-[#c7f322]"
              : "border-white/10 bg-[#181820] text-[#8e8ea0] hover:text-[#f4f4f8]"
          }`}
        >
          Needs you · <span className="tabular-nums">{needsYouCount}</span>
        </button>
      </div>

      {view === "board" ? (
        /* Horizontal Kanban Board matching reference 05 with Drag & Drop + Column Scroll */
        <div className="flex items-start gap-3 overflow-x-auto pb-3">
          {STAGES.map((stage) => {
            const colJobs = visibleJobs.filter(
              (j) => normalizeStage(j.status) === stage.key
            );
            const isOver = dragOverStage === stage.key;
            return (
              <div
                key={stage.key}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  if (dragOverStage !== stage.key) setDragOverStage(stage.key);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                    setDragOverStage((prev) => (prev === stage.key ? null : prev));
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  handleDrop(stage.key);
                }}
                className={`flex max-h-[calc(100dvh-215px)] w-[264px] shrink-0 flex-col gap-3 rounded-2xl border p-3.5 transition-colors ${
                  isOver
                    ? "border-[#c7f322]/60 bg-[#1e1f28]"
                    : "border-white/8 bg-[#181820]"
                }`}
              >
                <div className="flex shrink-0 items-center gap-2 px-0.5">
                  <span className="text-[13px] font-semibold text-[#f4f4f8]">
                    {stage.label}
                  </span>
                  <span className="rounded-md bg-[#22222d] px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-[#8e8ea0]">
                    {colJobs.length}
                  </span>
                </div>

                {colJobs.length === 0 ? (
                  <div className="flex min-h-[86px] items-center justify-center rounded-xl border border-dashed border-white/10 bg-[#14141b] px-4 py-5 text-center text-xs leading-relaxed text-[#7c7c8e]">
                    {isOver ? "Drop here to move" : stage.emptyHint}
                  </div>
                ) : (
                  <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
                    {colJobs.map((job) => {
                      const days = daysSince(job.applied_at || job.created_at);
                      const isDragging = draggingId === job.id;
                      return (
                        <div
                          key={job.id}
                          draggable
                          onDragStart={(e) => {
                            setDraggingId(job.id);
                            e.dataTransfer.effectAllowed = "move";
                            e.dataTransfer.setData("text/plain", job.id);
                          }}
                          onDragEnd={() => {
                            setDraggingId(null);
                            setDragOverStage(null);
                          }}
                          onClick={() => {
                            if (!draggingId) router.push(`/jobs/${job.id}`);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              router.push(`/jobs/${job.id}`);
                            }
                          }}
                          role="button"
                          tabIndex={0}
                          className={`cursor-grab rounded-xl border border-white/8 bg-[#1f1f29] p-3.5 transition-all hover:border-white/20 active:cursor-grabbing ${
                            isDragging ? "opacity-45 ring-1 ring-[#c7f322]/60" : ""
                          }`}
                        >
                          <div className="flex items-start gap-2.5">
                            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#2b273a] text-xs font-bold text-[#c7f322]">
                              {(job.company || "J").charAt(0).toUpperCase()}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13px] font-semibold text-[#f4f4f8]">
                                {job.company}
                              </div>
                              <div className="line-clamp-2 text-xs leading-snug text-[#a1a1b2]">
                                {job.title}
                              </div>
                            </div>
                          </div>
                          <div className="mt-3 text-[11px] text-[#7c7c8e]">
                            Waiting · {days}d
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <Link
                  href="/scraped"
                  className="inline-flex shrink-0 items-center gap-1.5 px-1 py-0.5 text-xs font-medium text-[#8e8ea0] hover:text-[#f4f4f8]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add application
                </Link>
              </div>
            );
          })}
        </div>
      ) : (
        /* Clean Stage List View matching reference 06 */
        <div className="space-y-2.5">
          {STAGES.map((stage) => {
            const stageJobs = visibleJobs.filter(
              (j) => normalizeStage(j.status) === stage.key
            );
            if (stageJobs.length === 0) {
              return (
                <div
                  key={stage.key}
                  className="flex items-center justify-between rounded-2xl border border-white/8 bg-[#181820] px-4 py-3"
                >
                  <div className="flex items-center gap-3">
                    <span className="h-8 w-8 rounded-lg border border-dashed border-white/10 bg-[#14141b]" />
                    <span className="text-xs text-[#6e6e80]">— — —</span>
                  </div>
                  <span
                    className={`rounded-full border px-3 py-0.5 text-[11px] font-medium ${stage.pillClass}`}
                  >
                    {stage.label}
                  </span>
                </div>
              );
            }
            return (
              <div
                key={stage.key}
                className="overflow-hidden rounded-2xl border border-white/8 bg-[#181820]"
              >
                {stageJobs.map((job) => {
                  const days = daysSince(job.applied_at || job.created_at);
                  return (
                    <div
                      key={job.id}
                      className="flex flex-wrap items-center justify-between gap-3 border-b border-white/6 px-4 py-3.5"
                    >
                      <Link
                        href={`/jobs/${job.id}`}
                        className="flex min-w-0 flex-1 items-center gap-3"
                      >
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#2b273a] text-xs font-bold text-[#c7f322]">
                          {(job.company || "J").charAt(0).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="truncate text-[13px] font-semibold text-[#f4f4f8]">
                            {job.company}
                          </div>
                          <div className="truncate text-xs text-[#a1a1b2]">
                            {job.title}
                          </div>
                          <div className="text-[11px] text-[#7c7c8e]">
                            No reply in {days} days.
                          </div>
                        </div>
                      </Link>
                      <div className="flex items-center gap-2">
                        <select
                          aria-label={`Change stage for ${job.company}`}
                          value={job.status}
                          onChange={(e) =>
                            updateStatus(job.id, e.target.value as JobStatus)
                          }
                          className={`cursor-pointer rounded-full border px-3 py-0.5 text-[11px] font-medium outline-none ${stage.pillClass}`}
                        >
                          {STAGES.map((s) => (
                            <option key={s.key} value={s.key}>
                              {s.label}
                            </option>
                          ))}
                        </select>
                        <Link
                          href={`/jobs/${job.id}`}
                          className="rounded-lg p-1 text-[#6e6e80] hover:text-[#f4f4f8]"
                          aria-label={`Open ${job.company}`}
                        >
                          <ChevronRight className="h-4 w-4" />
                        </Link>
                      </div>
                    </div>
                  );
                })}
                <Link
                  href="/scraped"
                  className="flex items-center gap-1.5 px-4 py-2.5 text-xs font-medium text-[#8e8ea0] hover:text-[#f4f4f8]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add application
                </Link>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

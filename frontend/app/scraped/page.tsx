"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ExternalLink,
  Inbox,
  Link2,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { supabase, type JobMatch } from "@/lib/supabase";
import { apiFetch, streamManualJobSubmission, type PipelineEvent } from "@/lib/api";
import { WaveBars } from "@/components/ui/wave-bars";

export default function ScrapedPage() {
  const router = useRouter();
  const [jobs, setJobs] = useState<JobMatch[]>([]);
  const [atsFilter, setAtsFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("active");
  const [minScore, setMinScore] = useState<number>(0);
  const [search, setSearch] = useState("");

  const [showAddForm, setShowAddForm] = useState(false);
  const [applicationUrl, setApplicationUrl] = useState("");
  const [jdUrl, setJdUrl] = useState("");
  const [pastedJdText, setPastedJdText] = useState("");
  const [submittingManual, setSubmittingManual] = useState(false);
  const [manualEvents, setManualEvents] = useState<PipelineEvent[]>([]);
  const [manualJobId, setManualJobId] = useState<string | null>(null);

  async function loadJobs() {
    const { data } = await supabase
      .from("job_matches")
      .select("*")
      .order("created_at", { ascending: false });
    setJobs((data as JobMatch[]) || []);
  }

  useEffect(() => {
    loadJobs();
  }, []);

  async function handleManualSubmit(e: React.FormEvent) {
    e.preventDefault();
    const appLink = applicationUrl.trim();
    const jdLink = jdUrl.trim();
    const jdBody = pastedJdText.trim();
    if ((!appLink && !jdLink && !jdBody) || submittingManual) return;

    setSubmittingManual(true);
    setManualEvents([]);
    setManualJobId(null);

    try {
      await streamManualJobSubmission(
        {
          application_url: appLink || undefined,
          jd_url: jdLink || undefined,
          jd_text: jdBody || undefined,
        },
        (evt) => {
          setManualEvents((prev) => [...prev, evt]);
          if (evt.job_id) {
            setManualJobId(evt.job_id);
          }
          if (evt.job) {
            const saved = evt.job;
            setJobs((prev) => [saved, ...prev.filter((j) => j.id !== saved.id)]);
          }
        }
      );
      await loadJobs();
      setApplicationUrl("");
      setJdUrl("");
      setPastedJdText("");
    } catch (err) {
      setManualEvents((prev) => [
        ...prev,
        { step: "error", status: "error", message: (err as Error).message },
      ]);
    } finally {
      setSubmittingManual(false);
    }
  }

  async function updateJobStatus(jobId: string, status: JobMatch["status"]) {
    await apiFetch(`/api/jobs/${jobId}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
    setJobs((prev) =>
      prev.map((j) => (j.id === jobId ? { ...j, status } : j))
    );
  }

  async function deleteJob(jobId: string) {
    await apiFetch(`/api/jobs/${jobId}`, { method: "DELETE" });
    setJobs((prev) => prev.filter((j) => j.id !== jobId));
  }

  const filtered = jobs.filter((j) => {
    if (statusFilter === "active" && j.status === "rejected") return false;
    if (statusFilter === "rejected" && j.status !== "rejected") return false;
    if (statusFilter === "applied" && j.status !== "applied") return false;
    if (atsFilter !== "all" && j.source_ats !== atsFilter) return false;
    if (j.match_score < minScore) return false;
    if (
      search &&
      !`${j.title} ${j.company}`.toLowerCase().includes(search.toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#f4f4f8] sm:text-2xl">
            Your picks
          </h1>
          <p className="mt-0.5 text-xs text-[#8e8ea0]">
            {filtered.length > 0
              ? `${filtered.length} matched role(s) ready for review`
              : "Daily & on-demand matches curated for your search"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAddForm((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#c7f322] px-3.5 py-1.5 text-xs font-bold text-[#151515] hover:bg-[#dcff63]"
          >
            {showAddForm ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
            {showAddForm ? "Close" : "Add job link"}
          </button>
          <Link
            href="/copilot"
            aria-label="Back to Chat"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[#8e8ea0] hover:bg-[#1f1f29] hover:text-[#f4f4f8]"
          >
            <X className="h-4 w-4" />
          </Link>
        </div>
      </div>

      {/* Found an Opportunity Yourself? */}
      {showAddForm && (
        <form onSubmit={handleManualSubmit} className="origin-card space-y-4 p-6">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-2 font-serif text-2xl font-normal text-originInk">
                <Link2 className="h-5 w-5 text-originCerulean" />
                Found an Opportunity Yourself?
              </h2>
              <p className="mt-0.5 text-xs text-originSubtle">
                Paste the Application Form link, the Job Description link, or both. Compare the role with your resume and projects, then review the match and its application questions.
              </p>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <label className="origin-btn-mono block text-originSlate">
                Application Form Link (Optional)
              </label>
              <input
                type="url"
                value={applicationUrl}
                onChange={(e) => setApplicationUrl(e.target.value)}
                placeholder="https://boards.greenhouse.io/... or https://forms.gle/..."
                className="w-full rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2.5 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
              />
            </div>

            <div className="space-y-1.5">
              <label className="origin-btn-mono block text-originSlate">
                Job Description Link (Optional)
              </label>
              <input
                type="url"
                value={jdUrl}
                onChange={(e) => setJdUrl(e.target.value)}
                placeholder="https://www.linkedin.com/jobs/... or careers page"
                className="w-full rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2.5 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="origin-btn-mono block text-originSlate">
              JD / Form Questions Text (Optional fallback if link blocks scrapers)
            </label>
            <textarea
              rows={3}
              value={pastedJdText}
              onChange={(e) => setPastedJdText(e.target.value)}
              placeholder="Paste the job description or custom form questions here if the link requires login..."
              className="w-full rounded-2xl border border-originSlate/25 bg-originCanvas p-3.5 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-originSlate">
              Provide either link (or paste text if login-walled).
            </span>
            <button
              type="submit"
              disabled={submittingManual || (!applicationUrl.trim() && !jdUrl.trim() && !pastedJdText.trim())}
              className="origin-pill origin-btn-mono inline-flex items-center gap-2 rounded-full bg-originDeep px-6 py-2.5 text-white hover:bg-originCerulean disabled:opacity-50"
            >
              {submittingManual ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {submittingManual ? "Extracting & Scoring..." : "Analyze & Match"}
            </button>
          </div>

          {manualEvents.length > 0 && (
            <div className="origin-surface space-y-2 p-4 font-mono text-xs">
              {submittingManual && (
                <div className="flex items-center gap-2 pb-1 text-originDeep">
                  <WaveBars
                    animation="search"
                    bars={7}
                    barWidth={3}
                    gap={2}
                    minHeight={5}
                    maxHeight={16}
                    size={24}
                    color="#045991"
                    label="Extracting & Matching Opportunity"
                  />
                  <span className="text-[11px] font-medium">
                    Preparing your application workspace…
                  </span>
                </div>
              )}
              {manualEvents.map((evt, idx) => (
                <div key={idx} className="flex items-start gap-2">
                  {evt.status === "error" || evt.status === "warning" || evt.status === "reject" ? (
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-originWarn" />
                  ) : evt.status === "done" || evt.status === "keep" ? (
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-originSuccess" />
                  ) : (
                    <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-originCerulean" />
                  )}
                  <span className="text-originSubtle">
                    <strong className="uppercase text-originInk">[{evt.step}]</strong> {evt.message}
                  </span>
                </div>
              ))}
              {manualJobId && (
                <div className="pt-2">
                  <Link
                    href={`/jobs/${manualJobId}`}
                    className="origin-pill origin-btn-mono inline-flex items-center gap-1.5 rounded-full bg-originSuccess px-5 py-2 text-white"
                  >
                    Open Copilot Workspace <ArrowUpRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              )}
            </div>
          )}
        </form>
      )}

      {/* Filters */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter by company or title..."
          className="w-full flex-1 rounded-xl border border-white/10 bg-[#121218] px-3.5 py-2 text-xs text-[#f4f4f8] outline-none placeholder:text-[#6e6e80] focus:border-[#c7f322]/60 sm:min-w-[220px]"
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="w-full rounded-xl border border-white/10 bg-[#121218] px-3.5 py-2 text-xs font-medium text-[#d7d2dc] outline-none sm:w-auto"
        >
          <option value="active">Active (Hide Rejected)</option>
          <option value="all">All Statuses</option>
          <option value="applied">Applied Only</option>
          <option value="rejected">Rejected Only</option>
        </select>
        <select
          value={atsFilter}
          onChange={(e) => setAtsFilter(e.target.value)}
          className="w-full rounded-xl border border-white/10 bg-[#121218] px-3.5 py-2 text-xs font-medium text-[#d7d2dc] outline-none sm:w-auto"
        >
          <option value="all">All Sources</option>
          <option value="greenhouse">Greenhouse</option>
          <option value="lever">Lever</option>
          <option value="ashby">Ashby</option>
          <option value="other">Social / Startup</option>
        </select>
        <select
          value={minScore}
          onChange={(e) => setMinScore(Number(e.target.value))}
          className="w-full rounded-xl border border-white/10 bg-[#121218] px-3.5 py-2 text-xs font-medium text-[#d7d2dc] outline-none sm:w-auto"
        >
          <option value={0}>Any Match %</option>
          <option value={60}>60%+ Match</option>
          <option value={80}>80%+ Match</option>
        </select>
      </div>

      {/* Job Feed */}
      <div className="space-y-3">
        {filtered.map((job) => (
          <div
            key={job.id}
            role="link"
            tabIndex={0}
            onClick={() => router.push(`/jobs/${job.id}`)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                router.push(`/jobs/${job.id}`);
              }
            }}
            className={`flex cursor-pointer flex-col justify-between gap-4 rounded-2xl border border-white/8 bg-[#181820] p-5 transition-colors hover:border-[#c7f322]/45 lg:flex-row lg:items-center ${
              job.status === "rejected" ? "opacity-50" : ""
            }`}
          >
            <div className="min-w-0 flex-1 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#2b273a] text-xs font-bold text-[#c7f322]">
                  {(job.company || "J").charAt(0).toUpperCase()}
                </div>
                <span className="text-xs font-semibold text-[#f4f4f8]">
                  {job.company}
                </span>
                <span className="rounded-full border border-white/10 bg-[#22222d] px-2.5 py-0.5 text-[11px] font-medium capitalize text-[#a1a1b2]">
                  {job.source_ats}
                </span>
                <span
                  className={`tabular-nums rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                    job.match_score >= 80
                      ? "border-[#2b5440] bg-[#162920] text-[#9fe6bc]"
                      : job.match_score >= 60
                      ? "border-[#464f27] bg-[#232818] text-[#c7f322]"
                      : "border-[#5d4726] bg-[#2a2114] text-[#ffd18d]"
                  }`}
                >
                  {job.match_score}% Match
                </span>
                {job.status === "rejected" && (
                  <span className="rounded-full border border-[#5b2e38] bg-[#29171c] px-2.5 py-0.5 text-[11px] font-medium text-[#ffb4be]">
                    Rejected
                  </span>
                )}
              </div>

              <div className="text-base font-semibold tracking-tight text-[#f4f4f8]">
                {job.title}
              </div>
              <p className="text-xs leading-relaxed text-[#a1a1b2]">
                {job.why_match || job.summary}
              </p>

              {(job.missing_keywords || []).length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {(job.missing_keywords || []).slice(0, 5).map((kw) => (
                    <span
                      key={kw}
                      className="rounded-full border border-[#5d4726]/80 bg-[#241d14] px-2.5 py-0.5 text-[11px] font-medium text-[#ffd18d]"
                    >
                      + {kw}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div
              className="flex shrink-0 flex-wrap items-center gap-2"
              onClick={(e) => e.stopPropagation()}
            >
              {/^https?:\/\//i.test(job.url) && (
                <a
                  href={job.url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label="Open original posting"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-white/10 bg-[#1f1f29] text-[#a1a1b2] hover:border-white/20 hover:text-[#f4f4f8]"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
              <button
                type="button"
                onClick={() => updateJobStatus(job.id, "saved")}
                disabled={job.status === "saved"}
                className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-[#1f1f29] px-3 py-1.5 text-xs font-medium text-[#d7d2dc] hover:border-white/20 hover:text-white disabled:opacity-45"
              >
                <Check className="h-3.5 w-3.5 text-[#9fe6bc]" />
                {job.status === "saved" ? "Saved" : "Save"}
              </button>
              <button
                type="button"
                onClick={() => updateJobStatus(job.id, "rejected")}
                disabled={job.status === "rejected"}
                className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-[#1f1f29] px-3 py-1.5 text-xs font-medium text-[#a1a1b2] hover:border-[#5b2e38] hover:text-[#ffb4be] disabled:opacity-45"
              >
                <XCircle className="h-3.5 w-3.5" />
                Pass
              </button>
              <button
                type="button"
                onClick={() => deleteJob(job.id)}
                aria-label="Delete permanently"
                className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-white/10 bg-[#1f1f29] text-[#8e8ea0] hover:border-[#5b2e38] hover:text-[#ffb4be]"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        ))}
        {filtered.length === 0 && (
          <div className="origin-card flex min-h-[320px] flex-col items-center justify-center gap-2.5 p-10 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[#363244] bg-[#22212b] text-[#a9a6b5]">
              <Inbox className="h-5 w-5" />
            </div>
            <h2 className="text-base font-semibold text-[#f5f3fa]">
              {jobs.length === 0 ? "No picks yet" : "No picks match your filters"}
            </h2>
            <p className="max-w-sm text-xs text-[#a9a6b5]">
              {jobs.length === 0
                ? "When Copilot finds jobs for you, they show up here."
                : "Try clearing one of your source, status, or match score filters."}
            </p>
            {jobs.length === 0 && (
              <Link
                href="/copilot"
                className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-[#c7f322] px-4 py-2 text-xs font-bold text-[#151515] hover:bg-[#dcff63]"
              >
                Ask Copilot to find jobs
              </Link>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

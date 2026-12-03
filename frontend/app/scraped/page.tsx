"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ExternalLink,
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

export default function ScrapedPage() {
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
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-serif text-4xl font-light tracking-tight text-originInk">
            Discover Opportunities
          </h1>
          <p className="mt-1 text-sm text-originSubtle">
            Verified roles across ATS boards, LinkedIn, X.com, and startups.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="origin-btn-mono rounded-full border border-originMist bg-white px-4 py-1.5 text-originDeep">
            {filtered.length} Role(s)
          </span>
          <button
            type="button"
            onClick={() => setShowAddForm((prev) => !prev)}
            className="origin-pill origin-btn-mono inline-flex items-center gap-1.5 rounded-full bg-originDeep px-4 py-2 text-white hover:bg-originCerulean"
          >
            {showAddForm ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
            {showAddForm ? "Close" : "Add Opportunity Link"}
          </button>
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
                Paste the Application Form link, the Job Description link, or both. The agent extracts, verifies, scores against your Resume &amp; Knowledge Base, and drafts answers.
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
      <div className="origin-card flex flex-col gap-3 p-4 sm:flex-row sm:flex-wrap sm:items-center">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter by company or title..."
          className="w-full flex-1 rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep sm:min-w-[220px]"
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="w-full rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-sm font-medium text-originInk outline-none sm:w-auto"
        >
          <option value="active">Active (Hide Rejected)</option>
          <option value="all">All Statuses</option>
          <option value="applied">Applied Only</option>
          <option value="rejected">Rejected Only</option>
        </select>
        <select
          value={atsFilter}
          onChange={(e) => setAtsFilter(e.target.value)}
          className="w-full rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-sm font-medium text-originInk outline-none sm:w-auto"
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
          className="w-full rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-sm font-medium text-originInk outline-none sm:w-auto"
        >
          <option value={0}>Any Match %</option>
          <option value={60}>60%+ Match</option>
          <option value={80}>80%+ Match</option>
        </select>
      </div>

      {/* Job Feed */}
      <div className="space-y-4">
        {filtered.map((job) => (
          <div
            key={job.id}
            className={`origin-card flex flex-col justify-between gap-4 p-6 sm:flex-row sm:items-center ${
              job.status === "rejected" ? "opacity-55" : ""
            }`}
          >
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="origin-btn-mono rounded-full border border-originMist bg-originCanvas px-3 py-1 text-originSlate">
                  {job.company}
                </span>
                <span className="origin-btn-mono rounded-full bg-originMist/45 px-3 py-1 text-originDeep">
                  {job.source_ats}
                </span>
                <span
                  className={`tabular-nums rounded-full px-3 py-1 font-mono text-xs font-medium ${
                    job.match_score >= 80
                      ? "bg-teal-50 text-originSuccess"
                      : job.match_score >= 60
                      ? "bg-originMist/45 text-originDeep"
                      : "bg-amber-50 text-originWarn"
                  }`}
                >
                  {job.match_score}% Match
                </span>
                {job.status === "rejected" && (
                  <span className="origin-btn-mono rounded-full bg-red-50 px-3 py-1 text-originDanger">
                    Rejected
                  </span>
                )}
              </div>
              <h3 className="font-serif text-2xl font-normal tracking-tight text-originInk">
                {job.title}
              </h3>
              <p className="text-sm text-originSubtle">{job.summary}</p>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {(job.missing_keywords || []).slice(0, 5).map((kw) => (
                  <span
                    key={kw}
                    className="rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-[11px] font-medium text-originWarn"
                  >
                    + {kw}
                  </span>
                ))}
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <a
                href={job.url}
                target="_blank"
                rel="noreferrer"
                className="origin-pill rounded-full border border-originSlate/25 p-2.5 text-originSubtle hover:border-originDeep hover:text-originDeep"
                title="Open original posting"
              >
                <ExternalLink className="h-4 w-4" />
              </a>
              <button
                onClick={() => updateJobStatus(job.id, "applied")}
                disabled={job.status === "applied"}
                className="origin-pill flex items-center gap-1.5 rounded-full border border-originSlate/25 px-4 py-2 text-xs font-medium text-originInk hover:border-originSuccess hover:bg-teal-50 disabled:opacity-45"
              >
                <Check className="h-3.5 w-3.5 text-originSuccess" />
                {job.status === "applied" ? "Applied" : "Mark Applied"}
              </button>
              <button
                onClick={() => updateJobStatus(job.id, "rejected")}
                disabled={job.status === "rejected"}
                className="origin-pill flex items-center gap-1.5 rounded-full border border-originSlate/25 px-3.5 py-2 text-xs font-medium text-originSubtle hover:border-originWarn hover:text-originWarn disabled:opacity-45"
                title="Reject company/role"
              >
                <XCircle className="h-3.5 w-3.5 text-originWarn" />
                Reject
              </button>
              <button
                onClick={() => deleteJob(job.id)}
                className="origin-pill rounded-full border border-originSlate/25 p-2.5 text-originSlate hover:border-originDanger hover:text-originDanger"
                title="Delete permanently"
              >
                <Trash2 className="h-4 w-4" />
              </button>
              <Link
                href={`/jobs/${job.id}`}
                className="origin-pill origin-btn-mono flex items-center gap-1 rounded-full bg-originDeep px-5 py-2 text-white hover:bg-originCerulean"
              >
                Open Copilot <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
        ))}
        {filtered.length === 0 && (
          <div className="origin-card p-10 text-center text-sm text-originSubtle">
            No jobs match your current filters.
          </div>
        )}
      </div>
    </div>
  );
}

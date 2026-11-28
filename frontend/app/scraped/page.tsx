"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Check, ExternalLink, Trash2, XCircle } from "lucide-react";
import { supabase, type JobMatch } from "@/lib/supabase";
import { apiFetch } from "@/lib/api";

export default function ScrapedPage() {
  const [jobs, setJobs] = useState<JobMatch[]>([]);
  const [atsFilter, setAtsFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("active");
  const [minScore, setMinScore] = useState<number>(0);
  const [search, setSearch] = useState("");

  useEffect(() => {
    supabase
      .from("job_matches")
      .select("*")
      .order("created_at", { ascending: false })
      .then(({ data }) => setJobs((data as JobMatch[]) || []));
  }, []);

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
          <h1 className="text-4xl font-bold tracking-[-0.03em] text-black">
            Companies Scraped
          </h1>
          <p className="mt-1 text-sm text-slushStone">
            Verified roles discovered across Greenhouse, Lever, Ashby, and startups.
          </p>
        </div>
        <span className="rounded-full bg-slushBlueTint px-4 py-1.5 text-xs font-bold text-slushBlueDeep">
          {filtered.length} Role(s)
        </span>
      </div>

      {/* Filters */}
      <div className="slush-card flex flex-wrap items-center gap-3 p-4">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter by company or title..."
          className="min-w-[220px] flex-1 rounded-full border border-black/15 bg-slushBlueTint/30 px-4 py-2.5 text-sm font-medium outline-none focus:border-slushBlue"
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-full border border-black/15 bg-white px-4 py-2.5 text-sm font-semibold outline-none"
        >
          <option value="active">Active (Hide Rejected)</option>
          <option value="all">All Statuses</option>
          <option value="applied">Applied Only</option>
          <option value="rejected">Rejected Only</option>
        </select>
        <select
          value={atsFilter}
          onChange={(e) => setAtsFilter(e.target.value)}
          className="rounded-full border border-black/15 bg-white px-4 py-2.5 text-sm font-semibold outline-none"
        >
          <option value="all">All ATS</option>
          <option value="greenhouse">Greenhouse</option>
          <option value="lever">Lever</option>
          <option value="ashby">Ashby</option>
          <option value="other">Startup / Other</option>
        </select>
        <select
          value={minScore}
          onChange={(e) => setMinScore(Number(e.target.value))}
          className="rounded-full border border-black/15 bg-white px-4 py-2.5 text-sm font-semibold outline-none"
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
            className={`slush-card flex flex-col justify-between gap-4 p-6 sm:flex-row sm:items-center ${
              job.status === "rejected" ? "opacity-65" : ""
            }`}
          >
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-slushBlueTint px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-slushBlueDeep">
                  {job.company}
                </span>
                <span className="rounded-full bg-slushVioletTint px-3 py-1 text-[11px] font-bold uppercase text-slushPurple">
                  {job.source_ats}
                </span>
                <span
                  className={`tabular-nums rounded-full px-3 py-1 text-xs font-bold ${
                    job.match_score >= 80
                      ? "bg-slushGreen text-black"
                      : job.match_score >= 60
                      ? "bg-slushBlue text-white"
                      : "bg-slushYellow text-black"
                  }`}
                >
                  {job.match_score}% Match
                </span>
                {job.status === "rejected" && (
                  <span className="rounded-full bg-slushOrange px-3 py-1 text-[11px] font-bold uppercase text-white">
                    Rejected
                  </span>
                )}
              </div>
              <h3 className="text-xl font-bold tracking-tight text-black">
                {job.title}
              </h3>
              <p className="text-sm text-slushStone">{job.summary}</p>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {(job.missing_keywords || []).slice(0, 5).map((kw) => (
                  <span
                    key={kw}
                    className="rounded-full bg-slushYellowTint px-3 py-1 text-[11px] font-semibold text-black"
                  >
                    Missing: {kw}
                  </span>
                ))}
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <a
                href={job.url}
                target="_blank"
                rel="noreferrer"
                className="slush-pill rounded-full border border-black/15 p-2.5 text-black hover:bg-slushBlueTint"
                title="Open original posting"
              >
                <ExternalLink className="h-4 w-4" />
              </a>
              <button
                onClick={() => updateJobStatus(job.id, "applied")}
                disabled={job.status === "applied"}
                className="slush-pill flex items-center gap-1.5 rounded-full border border-black/15 px-4 py-2.5 text-xs font-semibold text-black hover:bg-slushGreenTint disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                {job.status === "applied" ? "Applied" : "Mark Applied"}
              </button>
              <button
                onClick={() => updateJobStatus(job.id, "rejected")}
                disabled={job.status === "rejected"}
                className="slush-pill flex items-center gap-1.5 rounded-full border border-black/15 px-3.5 py-2.5 text-xs font-semibold text-black hover:bg-slushYellowTint disabled:opacity-50"
                title="Reject company/role"
              >
                <XCircle className="h-3.5 w-3.5 text-slushOrange" />
                Reject
              </button>
              <button
                onClick={() => deleteJob(job.id)}
                className="slush-pill rounded-full border border-black/15 p-2.5 text-slushStone hover:bg-slushOrange/10 hover:text-slushOrange"
                title="Delete permanently"
              >
                <Trash2 className="h-4 w-4" />
              </button>
              <Link
                href={`/jobs/${job.id}`}
                className="slush-pill flex items-center gap-1 rounded-full bg-black px-5 py-2.5 text-xs font-semibold text-white hover:bg-slushBlue"
              >
                Open Copilot <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
        ))}
        {filtered.length === 0 && (
          <div className="slush-card p-10 text-center text-sm text-slushStone">
            No jobs match your current filters.
          </div>
        )}
      </div>
    </div>
  );
}

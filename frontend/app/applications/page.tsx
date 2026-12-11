"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Trash2 } from "lucide-react";
import { supabase, type JobMatch, type JobStatus } from "@/lib/supabase";
import { apiFetch } from "@/lib/api";

const STATUSES: { key: JobStatus; label: string; badge: string }[] = [
  { key: "new", label: "New", badge: "bg-originMist/45 text-originDeep" },
  { key: "saved", label: "Saved", badge: "bg-sky-100 text-originCerulean" },
  { key: "applied", label: "Applied", badge: "bg-amber-50 text-originWarn" },
  { key: "shortlisted", label: "Shortlisted", badge: "bg-teal-50 text-originSuccess" },
  { key: "interview", label: "Interview", badge: "bg-originDeep text-white" },
  { key: "rejected", label: "Rejected", badge: "bg-red-50 text-originDanger" },
];

export default function ApplicationsPage() {
  const [jobs, setJobs] = useState<JobMatch[]>([]);

  useEffect(() => {
    supabase
      .from("job_matches")
      .select("*")
      .order("created_at", { ascending: false })
      .then(({ data }) => setJobs((data as JobMatch[]) || []));
  }, []);

  async function updateStatus(jobId: string, status: JobStatus) {
    await apiFetch(`/api/jobs/${jobId}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
    setJobs((prev) =>
      prev.map((j) => (j.id === jobId ? { ...j, status } : j))
    );
  }

  async function updateNotes(jobId: string, notes: string) {
    await apiFetch(`/api/jobs/${jobId}`, {
      method: "PATCH",
      body: JSON.stringify({ notes }),
    });
  }

  async function deleteSession(jobId: string) {
    const confirmed = window.confirm(
      "Delete this job session? This will permanently remove the job, chat history, draft answers, and any tailored resume mapped to it."
    );
    if (!confirmed) return;
    await apiFetch(`/api/jobs/${jobId}`, { method: "DELETE" });
    setJobs((prev) => prev.filter((j) => j.id !== jobId));
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-serif text-3xl font-light tracking-tight text-originInk sm:text-4xl">
          Application Tracker
        </h1>
        <p className="mt-1 text-sm text-originSubtle">
          Update statuses and notes to drive your Overview funnel KPIs.
        </p>
      </div>

      <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        {STATUSES.map((col) => {
          const colJobs = jobs.filter((j) => j.status === col.key);
          return (
            <div key={col.key} className="origin-card space-y-3 p-5">
              <div className="flex items-center justify-between">
                <span className={`origin-btn-mono rounded-full px-3.5 py-1 ${col.badge}`}>
                  {col.label}
                </span>
                <span className="tabular-nums font-serif text-xl font-normal text-originSlate">
                  {colJobs.length}
                </span>
              </div>

              <div className="space-y-3">
                {colJobs.map((job) => (
                  <div
                    key={job.id}
                    className="origin-surface space-y-2.5 p-4"
                  >
                    <div className="flex items-center justify-between">
                      <span className="origin-btn-mono text-originSlate">
                        {job.company}
                      </span>
                      <span className="tabular-nums rounded-full bg-white px-2.5 py-0.5 font-mono text-xs font-medium text-originDeep">
                        {job.match_score}%
                      </span>
                    </div>
                    <Link
                      href={`/jobs/${job.id}`}
                      className="block font-serif text-lg font-normal text-originInk hover:text-originDeep"
                    >
                      {job.title}
                    </Link>

                    <div className="flex items-center gap-2">
                      <select
                        value={job.status}
                        onChange={(e) =>
                          updateStatus(job.id, e.target.value as JobStatus)
                        }
                        className="flex-1 rounded-full border border-originSlate/25 bg-white px-3 py-1.5 text-xs font-medium text-originInk outline-none"
                      >
                        {STATUSES.map((s) => (
                          <option key={s.key} value={s.key}>
                            {s.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => deleteSession(job.id)}
                        className="origin-pill inline-flex items-center gap-1 rounded-full border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] font-medium text-originDanger hover:bg-originDanger hover:text-white"
                        title="Delete session & mapped resume"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {job.status === "rejected" ? "Delete" : ""}
                      </button>
                    </div>

                    <input
                      defaultValue={job.notes}
                      onBlur={(e) => updateNotes(job.id, e.target.value)}
                      placeholder="Add interview/referral notes..."
                      className="w-full rounded-full border border-originSlate/20 bg-white px-3 py-1.5 text-xs text-originInk outline-none placeholder:text-originSlate"
                    />
                  </div>
                ))}
                {colJobs.length === 0 && (
                  <p className="py-6 text-center text-xs text-originSlate">
                    No applications
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

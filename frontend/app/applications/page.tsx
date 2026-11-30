"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Trash2 } from "lucide-react";
import { supabase, type JobMatch, type JobStatus } from "@/lib/supabase";
import { apiFetch } from "@/lib/api";

const STATUSES: { key: JobStatus; label: string; badge: string }[] = [
  { key: "new", label: "New", badge: "bg-slushBlueTint text-slushBlueDeep" },
  { key: "saved", label: "Saved", badge: "bg-slushBlue text-white" },
  { key: "applied", label: "Applied", badge: "bg-slushYellow text-black" },
  { key: "shortlisted", label: "Shortlisted", badge: "bg-slushGreen text-black" },
  { key: "interview", label: "Interview", badge: "bg-slushPurple text-white" },
  { key: "rejected", label: "Rejected", badge: "bg-slushOrange text-white" },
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
        <h1 className="text-4xl font-bold tracking-[-0.03em] text-black">
          Application Tracker
        </h1>
        <p className="mt-1 text-sm text-slushStone">
          Update statuses and notes to drive your Dashboard funnel KPIs.
        </p>
      </div>

      <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        {STATUSES.map((col) => {
          const colJobs = jobs.filter((j) => j.status === col.key);
          return (
            <div key={col.key} className="slush-card space-y-3 p-5">
              <div className="flex items-center justify-between">
                <span className={`rounded-full px-3.5 py-1 text-xs font-bold ${col.badge}`}>
                  {col.label}
                </span>
                <span className="tabular-nums text-sm font-bold text-slushStone">
                  {colJobs.length}
                </span>
              </div>

              <div className="space-y-3">
                {colJobs.map((job) => (
                  <div
                    key={job.id}
                    className="space-y-2.5 rounded-[22px] border border-black/10 bg-slushBlueTint/20 p-4"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase text-slushStone">
                        {job.company}
                      </span>
                      <span className="tabular-nums rounded-full bg-white px-2.5 py-0.5 text-xs font-bold text-slushBlueDeep">
                        {job.match_score}%
                      </span>
                    </div>
                    <Link
                      href={`/jobs/${job.id}`}
                      className="block text-sm font-bold text-black hover:text-slushBlue"
                    >
                      {job.title}
                    </Link>

                    <div className="flex items-center gap-2">
                      <select
                        value={job.status}
                        onChange={(e) =>
                          updateStatus(job.id, e.target.value as JobStatus)
                        }
                        className="flex-1 rounded-full border border-black/10 bg-white px-3 py-1.5 text-xs font-semibold outline-none"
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
                        className="slush-pill inline-flex items-center gap-1 rounded-full border border-slushOrange/30 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slushOrange hover:bg-slushOrange hover:text-white"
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
                      className="w-full rounded-full bg-white px-3 py-1.5 text-xs outline-none"
                    />
                  </div>
                ))}
                {colJobs.length === 0 && (
                  <p className="py-6 text-center text-xs font-medium text-slushStone">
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

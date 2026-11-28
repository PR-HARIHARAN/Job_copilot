"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Briefcase, CheckCircle2, Radar, Sparkles, Play } from "lucide-react";
import { supabase, type JobMatch } from "@/lib/supabase";
import { LandingView } from "@/components/LandingView";

export default function DashboardPage() {
  const [jobs, setJobs] = useState<JobMatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);

  useEffect(() => {
    async function load() {
      const { data: sessionResp } = await supabase.auth.getSession();
      if (!sessionResp.session) {
        setIsAuthenticated(false);
        setLoading(false);
        return;
      }
      setIsAuthenticated(true);
      const { data } = await supabase
        .from("job_matches")
        .select("*")
        .order("created_at", { ascending: false });
      setJobs((data as JobMatch[]) || []);
      setLoading(false);
    }
    load();
  }, []);

  if (isAuthenticated === false) {
    return <LandingView />;
  }

  if (isAuthenticated === null) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="h-7 w-7 animate-spin rounded-full border-4 border-slushBlue border-t-transparent" />
      </div>
    );
  }

  const todayStr = new Date().toISOString().slice(0, 10);
  const scrapedToday = jobs.filter((j) => j.created_at.startsWith(todayStr)).length;
  const totalApplied = jobs.filter((j) =>
    ["applied", "shortlisted", "interview"].includes(j.status)
  ).length;
  const shortlisted = jobs.filter((j) =>
    ["shortlisted", "interview"].includes(j.status)
  ).length;
  const interviews = jobs.filter((j) => j.status === "interview").length;
  const avgScore = jobs.length
    ? Math.round(jobs.reduce((acc, j) => acc + (j.match_score || 0), 0) / jobs.length)
    : 0;

  const topMatches = [...jobs]
    .sort((a, b) => b.match_score - a.match_score)
    .slice(0, 3);

  const funnel = [
    { label: "Scraped", count: jobs.length, bar: "bg-slushBlue", chip: "bg-slushBlueTint text-slushBlueDeep" },
    { label: "Applied", count: totalApplied, bar: "bg-slushYellow", chip: "bg-slushYellowTint text-black" },
    { label: "Shortlisted", count: shortlisted, bar: "bg-slushGreen", chip: "bg-slushGreenTint text-black" },
    { label: "Interview", count: interviews, bar: "bg-slushPurple", chip: "bg-slushViolet text-slushPurple" },
  ];

  return (
    <div className="space-y-8">
      {/* Slush Marquee Hero */}
      <section className="slush-hero relative overflow-hidden p-7 text-white sm:p-10">
        <div className="pointer-events-none absolute -right-16 -top-16 h-64 w-64 rounded-full bg-slushBlueSky/40 blur-2xl" />
        <div className="pointer-events-none absolute bottom-0 right-1/4 h-40 w-40 rounded-full bg-white/15 blur-xl" />

        <div className="relative z-10 flex flex-col justify-between gap-8 lg:flex-row lg:items-end">
          <div className="max-w-2xl space-y-4">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/20 px-4 py-1.5 text-xs font-bold uppercase tracking-wider backdrop-blur-sm">
              <Sparkles className="h-3.5 w-3.5" /> Daily AI Job Pipeline
            </span>
            <h1 className="text-4xl font-bold leading-[1.02] tracking-[-0.03em] sm:text-5xl">
              Land your next role with zero manual busywork.
            </h1>
            <p className="max-w-xl text-sm text-white/85 sm:text-base">
              Verified postings, experience-matched roles, ATS gap detection, and RAG-drafted custom answers ready in one workspace.
            </p>
            <div className="flex flex-wrap gap-3 pt-2">
              <Link
                href="/settings"
                className="slush-pill inline-flex items-center gap-2 rounded-full bg-black px-6 py-3 text-sm font-semibold text-white"
              >
                <Play className="h-4 w-4 fill-current" /> Run Live Scraper
              </Link>
              <Link
                href="/scraped"
                className="slush-pill inline-flex items-center gap-2 rounded-full bg-white px-6 py-3 text-sm font-semibold text-black"
              >
                Browse {jobs.length} Roles <ArrowUpRight className="h-4 w-4" />
              </Link>
            </div>
          </div>

          {/* Hero KPI Pills */}
          <div className="grid grid-cols-2 gap-3 sm:w-auto">
            <div className="rounded-[22px] bg-white/95 p-4 text-black shadow-lg">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase text-slushStone">
                <Radar className="h-3.5 w-3.5 text-slushBlue" /> Scraped Today
              </div>
              <div className="tabular-nums mt-1 text-3xl font-bold tracking-tight">
                {scrapedToday}
              </div>
            </div>
            <div className="rounded-[22px] bg-white/95 p-4 text-black shadow-lg">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase text-slushStone">
                <Briefcase className="h-3.5 w-3.5 text-slushOrange" /> Applied
              </div>
              <div className="tabular-nums mt-1 text-3xl font-bold tracking-tight">
                {totalApplied}
              </div>
            </div>
            <div className="rounded-[22px] bg-white/95 p-4 text-black shadow-lg">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase text-slushStone">
                <CheckCircle2 className="h-3.5 w-3.5 text-slushGreen" /> Shortlisted
              </div>
              <div className="tabular-nums mt-1 text-3xl font-bold tracking-tight">
                {shortlisted}
              </div>
            </div>
            <div className="rounded-[22px] bg-slushYellow p-4 text-black shadow-lg">
              <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase text-black/70">
                <Sparkles className="h-3.5 w-3.5" /> Avg Match
              </div>
              <div className="tabular-nums mt-1 text-3xl font-bold tracking-tight">
                {avgScore}%
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Conversion Funnel */}
      <section className="slush-card p-6 sm:p-8">
        <div className="mb-5 flex items-center justify-between">
          <h2 className="text-xl font-bold tracking-tight">Conversion Funnel</h2>
          <span className="rounded-full bg-slushBlueTint px-3 py-1 text-xs font-semibold text-slushBlueDeep">
            Live Pipeline
          </span>
        </div>
        <div className="grid grid-cols-2 gap-5 sm:grid-cols-4">
          {funnel.map((stage) => {
            const pct = jobs.length ? Math.round((stage.count / jobs.length) * 100) : 0;
            return (
              <div key={stage.label} className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className={`rounded-full px-3 py-1 text-xs font-bold ${stage.chip}`}>
                    {stage.label}
                  </span>
                  <span className="tabular-nums text-lg font-bold">{stage.count}</span>
                </div>
                <div className="h-3 w-full overflow-hidden rounded-full bg-black/5">
                  <div
                    className={`h-full rounded-full ${stage.bar}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Top 3 Matches */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-2xl font-bold tracking-tight">Today&apos;s Top Matches</h2>
          <Link
            href="/scraped"
            className="slush-pill rounded-full bg-black px-4 py-2 text-xs font-semibold text-white"
          >
            View All &rarr;
          </Link>
        </div>

        {loading ? (
          <div className="slush-card p-10 text-center text-sm text-slushStone">
            Loading matches...
          </div>
        ) : topMatches.length === 0 ? (
          <div className="slush-card p-10 text-center text-sm text-slushStone">
            No job matches yet. Head to{" "}
            <Link href="/settings" className="font-bold text-slushBlue underline">
              Settings
            </Link>{" "}
            and click <strong>Run Scraper Now</strong>.
          </div>
        ) : (
          <div className="grid gap-5 md:grid-cols-3">
            {topMatches.map((job) => (
              <div
                key={job.id}
                className="slush-card flex flex-col justify-between p-6"
              >
                <div>
                  <div className="mb-3 flex items-center justify-between">
                    <span className="rounded-full bg-slushBlueTint px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-slushBlueDeep">
                      {job.company || "Company"}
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
                  </div>
                  <h3 className="text-lg font-bold tracking-tight text-black">
                    {job.title}
                  </h3>
                  <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-slushStone">
                    {job.summary}
                  </p>
                </div>

                <div className="mt-5 flex items-center justify-between border-t border-black/5 pt-4">
                  <span className="text-xs font-semibold text-slushStone">
                    {job.compensation || "Not listed"}
                  </span>
                  <Link
                    href={`/jobs/${job.id}`}
                    className="slush-pill inline-flex items-center gap-1 rounded-full bg-black px-4 py-2 text-xs font-semibold text-white hover:bg-slushBlue"
                  >
                    Open Copilot <ArrowUpRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

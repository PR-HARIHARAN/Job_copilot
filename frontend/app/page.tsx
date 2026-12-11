"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, Briefcase, CheckCircle2, Radar, Sparkles, Play } from "lucide-react";
import { Button, Glass } from "glisse";
import { supabase, type JobMatch } from "@/lib/supabase";
import { LandingView } from "@/components/LandingView";

export default function DashboardPage() {
  const [jobs, setJobs] = useState<JobMatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("code") || params.get("error")) {
      window.location.replace(`/auth/callback${window.location.search}`);
      return;
    }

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

    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session) {
        load();
      }
    });
    return () => listener.subscription.unsubscribe();
  }, []);

  if (isAuthenticated === false) {
    return <LandingView />;
  }

  if (isAuthenticated === null) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-originCanvas">
        <div className="h-7 w-7 animate-spin rounded-full border-4 border-originCerulean border-t-transparent" />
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
    { label: "Scraped", count: jobs.length, bar: "bg-originCerulean", chip: "bg-originCerulean/10 text-originDeep" },
    { label: "Applied", count: totalApplied, bar: "bg-originWarn", chip: "bg-amber-50 text-originWarn" },
    { label: "Shortlisted", count: shortlisted, bar: "bg-originSuccess", chip: "bg-teal-50 text-originSuccess" },
    { label: "Interview", count: interviews, bar: "bg-originSky", chip: "bg-originMist/45 text-originDeep" },
  ];

  return (
    <div className="space-y-8">
      {/* Cerulean Sky Hero + KPI Grid */}
      <section
        data-glisse-backdrop=""
        className="origin-sky-hero grid items-center gap-6 p-5 text-white sm:gap-8 sm:p-7 lg:grid-cols-12 lg:p-10"
      >
        <div className="space-y-4 sm:space-y-5 lg:col-span-7">
          <span className="origin-btn-mono inline-flex items-center gap-1.5 rounded-full border border-white/30 bg-white/15 px-3.5 py-1 text-white backdrop-blur-md">
            <Sparkles className="h-3.5 w-3.5" /> Daily Opportunity Studio
          </span>
          <h1 className="font-serif text-3xl font-light leading-[1.08] tracking-tight text-white sm:text-5xl">
            High-signal roles, verified and tailored.
          </h1>
          <p className="max-w-xl text-sm leading-relaxed text-white/85 sm:text-base">
            ATS boards, LinkedIn hiring posts, and X.com opportunities ranked against your Knowledge Base and 1-page A4 resume.
          </p>
          <div className="flex flex-wrap gap-3 pt-1">
            <Link
              href="/settings"
              className="origin-pill origin-btn-mono inline-flex items-center gap-2 rounded-full bg-white px-6 py-3 text-originDeep shadow-md hover:bg-originMist"
            >
              <Play className="h-3 w-3 fill-current" /> Run Live Scraper
            </Link>
            <Link
              href="/scraped"
              className="origin-pill origin-btn-mono inline-flex items-center gap-2 rounded-full border border-white/35 bg-white/10 px-6 py-3 text-white hover:bg-white/20"
            >
              Browse {jobs.length} Roles <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        {/* Right: 2x2 Glisse Liquid Glass KPI Grid */}
        <div className="grid grid-cols-2 gap-3.5 lg:col-span-5">
          <Glass variant="clear" style={{ borderRadius: 18 }} className="p-4 text-white">
            <div className="origin-btn-mono flex items-center gap-1.5 text-white/80">
              <Radar className="h-3.5 w-3.5" /> Scraped Today
            </div>
            <div className="tabular-nums mt-1.5 font-serif text-4xl font-normal text-white">
              {scrapedToday}
            </div>
          </Glass>
          <Glass variant="clear" style={{ borderRadius: 18 }} className="p-4 text-white">
            <div className="origin-btn-mono flex items-center gap-1.5 text-white/80">
              <Briefcase className="h-3.5 w-3.5" /> Applied
            </div>
            <div className="tabular-nums mt-1.5 font-serif text-4xl font-normal text-white">
              {totalApplied}
            </div>
          </Glass>
          <Glass variant="clear" style={{ borderRadius: 18 }} className="p-4 text-white">
            <div className="origin-btn-mono flex items-center gap-1.5 text-white/80">
              <CheckCircle2 className="h-3.5 w-3.5" /> Shortlisted
            </div>
            <div className="tabular-nums mt-1.5 font-serif text-4xl font-normal text-white">
              {shortlisted}
            </div>
          </Glass>
          <Glass variant="clear" style={{ borderRadius: 18 }} className="p-4 text-white">
            <div className="origin-btn-mono flex items-center gap-1.5 text-white/80">
              <Sparkles className="h-3.5 w-3.5" /> Avg Match
            </div>
            <div className="tabular-nums mt-1.5 font-serif text-4xl font-normal text-white">
              {avgScore}%
            </div>
          </Glass>
        </div>
      </section>

      {/* Conversion Funnel */}
      <section className="origin-card p-6 sm:p-8">
        <div className="mb-5 flex items-center justify-between">
          <h2 className="font-serif text-2xl font-normal tracking-tight text-originInk">
            Conversion Funnel
          </h2>
          <span className="origin-btn-mono rounded-full border border-originMist bg-originCanvas px-3.5 py-1 text-originSlate">
            Live Pipeline
          </span>
        </div>
        <div className="grid grid-cols-2 gap-5 sm:grid-cols-4">
          {funnel.map((stage) => {
            const pct = jobs.length ? Math.round((stage.count / jobs.length) * 100) : 0;
            return (
              <div key={stage.label} className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className={`rounded-full px-3 py-1 text-xs font-medium ${stage.chip}`}>
                    {stage.label}
                  </span>
                  <span className="tabular-nums font-serif text-2xl font-normal text-originInk">
                    {stage.count}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-originMist/40">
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
          <h2 className="font-serif text-3xl font-light tracking-tight text-originInk">
            Top Matches
          </h2>
          <Link
            href="/scraped"
            className="origin-pill origin-btn-mono rounded-full border border-originSlate/30 bg-white px-4 py-1.5 text-originDeep hover:border-originDeep"
          >
            View All &rarr;
          </Link>
        </div>

        {loading ? (
          <div className="origin-card p-10 text-center text-sm text-originSubtle">
            Loading matches...
          </div>
        ) : topMatches.length === 0 ? (
          <div className="origin-card p-10 text-center text-sm text-originSubtle">
            No job matches yet. Head to{" "}
            <Link href="/settings" className="font-medium text-originDeep underline">
              Settings
            </Link>{" "}
            and click <strong>Run Scraper Now</strong>.
          </div>
        ) : (
          <div className="grid gap-5 md:grid-cols-3">
            {topMatches.map((job) => (
              <div
                key={job.id}
                className="origin-card flex flex-col justify-between p-6"
              >
                <div>
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <span className="origin-btn-mono rounded-full border border-originMist bg-originCanvas px-3 py-1 text-originSlate">
                      {job.company || "Company"}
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
                  </div>
                  <h3 className="font-serif text-2xl font-normal leading-snug text-originInk">
                    {job.title}
                  </h3>
                  <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-originSubtle">
                    {job.summary}
                  </p>
                </div>

                <div className="mt-5 flex items-center justify-between border-t border-originMist/50 pt-4">
                  <span className="text-xs font-medium text-originSlate">
                    {job.compensation || "Not listed"}
                  </span>
                  <Link href={`/jobs/${job.id}`}>
                    <Button size="sm" variant="filled" icon={<ArrowUpRight />}>
                      Open Copilot
                    </Button>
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

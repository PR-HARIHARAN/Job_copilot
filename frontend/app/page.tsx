"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, Briefcase, CircleCheck, Radar, Sparkles, Search } from "lucide-react";
import { supabase, type JobMatch } from "@/lib/supabase";
import { LandingView } from "@/components/LandingView";

export default function DashboardPage() {
  const [jobs,setJobs] = useState<JobMatch[]>([]);
  const [loading,setLoading] = useState(true);
  const [authenticated,setAuthenticated] = useState<boolean|null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("code") || params.get("error")) { window.location.replace(`/auth/callback${window.location.search}`); return; }
    let alive = true;
    async function load() {
      const {data} = await supabase.auth.getSession();
      if (!alive) return;
      setAuthenticated(Boolean(data.session));
      if (data.session) {
        const {data: rows} = await supabase.from("job_matches").select("*").order("created_at",{ascending:false});
        if (alive) setJobs((rows as JobMatch[]) || []);
      }
      if (alive) setLoading(false);
    }
    load();
    const {data: listener} = supabase.auth.onAuthStateChange(() => load());
    return () => { alive=false; listener.subscription.unsubscribe(); };
  },[]);
  if (authenticated === false) return <LandingView/>;
  if (authenticated === null) return <div className="flex min-h-dvh items-center justify-center text-originSlate">Loading your workspace…</div>;
  const today = new Date().toISOString().slice(0,10);
  const applied = jobs.filter(j => ["applied","shortlisted","interview"].includes(j.status)).length;
  const shortlisted = jobs.filter(j => ["shortlisted","interview"].includes(j.status)).length;
  const interviews = jobs.filter(j => j.status === "interview").length;
  const avg = jobs.length ? Math.round(jobs.reduce((n,j)=>n+(j.match_score||0),0)/jobs.length) : 0;
  const top = [...jobs].sort((a,b)=>b.match_score-a.match_score).slice(0,5);
  const stats = [
    {label:"Matched today",value:jobs.filter(j=>j.created_at.startsWith(today)).length,icon:Radar},
    {label:"Applied",value:applied,icon:Briefcase},
    {label:"Shortlisted",value:shortlisted,icon:CircleCheck},
    {label:"Average match",value:`${avg}%`,icon:Sparkles},
  ];
  return <div className="night-dashboard">
    <header className="night-page-header"><div><div className="night-eyebrow"><span className="night-status-pulse"/> YOUR CAREER AGENT IS ON</div><h1>Find your next <em>great move.</em></h1><p>Your daily opportunities, explained and ready to act on.</p></div><Link href="/scraped" className="night-primary">Explore matches <ArrowRight size={17}/></Link></header>
    <section className="night-stats" aria-label="Application overview">{stats.map(({label,value,icon:Icon})=><div className="night-stat" key={label}><div><span>{label}</span><Icon size={18}/></div><strong>{value}</strong></div>)}</section>
    <div className="night-dashboard-grid">
      <section className="night-match-section"><div className="night-section-head"><div><span className="night-kicker">CURATED FOR YOU</span><h2>Top matches</h2><p>Roles ranked against your resume, knowledge, and goals.</p></div><Link href="/scraped">View all <ArrowUpRight size={15}/></Link></div>
        <div className="night-match-list">{loading ? <p className="night-empty">Loading matches…</p> : top.length === 0 ? <div className="night-empty"><Search size={24}/><h3>Your matches will appear here</h3><p>Set your preferences and run discovery to find roles that fit.</p><Link href="/settings" className="night-primary">Set up discovery <ArrowRight size={16}/></Link></div> : top.map(job=><Link className="night-match-row" href={`/jobs/${job.id}`} key={job.id}><div className="night-company-avatar">{(job.company||"J").slice(0,1).toUpperCase()}</div><div className="night-match-copy"><strong>{job.title}</strong><span>{job.company||"Company"} · {job.compensation||"Compensation not listed"}</span></div><div className="night-match-score">{job.match_score}% match</div><ArrowUpRight size={17}/></Link>)}</div>
      </section>
      <aside className="night-next-panel"><div className="night-next-icon"><Sparkles size={21}/></div><span className="night-kicker">YOUR NEXT STEP</span><h2>Make every application count.</h2><p>Open a match to understand the fit, check missing keywords, review drafted answers, and tailor your resume with the copilot.</p><div className="night-steps"><span><b>01</b> Explore the match</span><span><b>02</b> Review your answers</span><span><b>03</b> Tailor your resume</span><span><b>04</b> Apply with confidence</span></div><Link href={top[0] ? `/jobs/${top[0].id}` : "/scraped"} className="night-next-link">Open copilot <ArrowRight size={17}/></Link></aside>
    </div>
    <section className="night-pipeline"><div><span className="night-kicker">PROGRESS AT A GLANCE</span><h2>Application pipeline</h2></div><div className="night-pipeline-stages">{[["Discovered",jobs.length],["Applied",applied],["Shortlisted",shortlisted],["Interview",interviews]].map(([label,count])=><div key={label}><strong>{count}</strong><span>{label}</span></div>)}</div><Link href="/applications">Open tracker <ArrowRight size={16}/></Link></section>
  </div>;
}

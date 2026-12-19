"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, ChartNoAxesColumnIncreasing, Plus, X } from "lucide-react";
import { supabase, type JobMatch, type JobStatus } from "@/lib/supabase";
import { apiFetch } from "@/lib/api";

const stages:{key:JobStatus;label:string;empty:string}[]=[
  {key:"saved",label:"Saved",empty:"Jobs you save show up here."},
  {key:"ready_to_apply",label:"Ready to apply",empty:"Jobs with a tailored resume wait here."},
  {key:"applied",label:"Applied",empty:"Confirmed applications appear here."},
  {key:"interview",label:"Interview",empty:"Active interview loops appear here."},
  {key:"offer",label:"Offer",empty:"Your offers appear here."},
  {key:"closed",label:"Closed",empty:"Archived applications appear here."},
];
const stageOf=(s:JobStatus):JobStatus=>s==="new"?"saved":s==="shortlisted"?"interview":s==="rejected"?"closed":s;

export default function TrackerPage(){
  const [jobs,setJobs]=useState<JobMatch[]>([]);
  const [view,setView]=useState<"board"|"list">("board");
  const [search,setSearch]=useState("");
  const [needsOnly,setNeedsOnly]=useState(false);
  const [dragged,setDragged]=useState<string|null>(null);
  const [error,setError]=useState("");
  useEffect(()=>{supabase.from("job_matches").select("*").order("created_at",{ascending:false}).then(({data,error})=>{if(error)setError(error.message);else setJobs((data as JobMatch[])||[])})},[]);
  const visible=useMemo(()=>jobs.filter(j=>(!needsOnly||["saved","ready_to_apply","new"].includes(j.status))&&`${j.company} ${j.title}`.toLowerCase().includes(search.toLowerCase())),[jobs,needsOnly,search]);
  const needsCount=jobs.filter(j=>["saved","ready_to_apply","new"].includes(j.status)).length;
  async function move(id:string,status:JobStatus){const before=jobs;setJobs(v=>v.map(j=>j.id===id?{...j,status}:j));try{await apiFetch(`/api/jobs/${id}`,{method:"PATCH",body:JSON.stringify({status})})}catch(cause){setJobs(before);setError((cause as Error).message)}}
  const card=(job:JobMatch)=><div key={job.id} className="board-card" draggable onDragStart={()=>setDragged(job.id)} onDragEnd={()=>setDragged(null)}><div className="job-card-avatar">{job.company.slice(0,1).toUpperCase()}</div><Link href={`/jobs/${job.id}`} className="board-card-main"><strong>{job.company}</strong><small>{job.title}</small><small style={{marginTop:5}}>{job.match_score}% match</small></Link></div>;
  return <div className="panel-page"><header className="panel-header"><h1>Tracker</h1><div className="panel-header-actions"><input className="panel-search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search companies" aria-label="Search companies"/><Link className="icon-button" href="/copilot" aria-label="Back to chat"><X size={16}/></Link></div></header>
    {error&&<div className="chat-error" role="alert">{error}<button onClick={()=>setError("")} aria-label="Dismiss"><X size={14}/></button></div>}
    <div className="panel-toolbar"><div className="segmented"><button type="button" className={view==="board"?"is-active":""} onClick={()=>setView("board")}>Board</button><button type="button" className={view==="list"?"is-active":""} onClick={()=>setView("list")}>List</button></div><button type="button" className={`subtle-button ${needsOnly?"is-active":""}`} onClick={()=>setNeedsOnly(!needsOnly)}>Needs you · {needsCount}</button></div>
    {jobs.length===0?<div className="panel-empty"><ChartNoAxesColumnIncreasing size={21}/><h2>Your tracker is ready</h2><p>Save a role from Picks and it will appear here.</p><Link className="dark-button" href="/scraped"><Plus size={13}/> Browse picks</Link></div>:view==="board"?<div className="board-grid">{stages.map(stage=><section key={stage.key} className="board-column" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();if(dragged){void move(dragged,stage.key);setDragged(null)}}}><div className="board-column-head">{stage.label}<span className="count-badge">{visible.filter(j=>stageOf(j.status)===stage.key).length}</span></div>{visible.filter(j=>stageOf(j.status)===stage.key).length?visible.filter(j=>stageOf(j.status)===stage.key).map(card):<div className="board-column-empty">{stage.empty}</div>}</section>)}</div>:<div className="list-stack">{visible.map(job=><div className="list-row" key={job.id}><div className="job-card-avatar">{job.company.slice(0,1).toUpperCase()}</div><Link href={`/jobs/${job.id}`} className="list-row-main"><strong>{job.company}</strong><small>{job.title}</small></Link><span className="score-pill">{job.match_score}%</span><select aria-label={`Status for ${job.company}`} className="stage-select" value={stageOf(job.status)} onChange={e=>void move(job.id,e.target.value as JobStatus)}>{stages.map(s=><option key={s.key} value={s.key}>{s.label}</option>)}</select><Link href={`/jobs/${job.id}`} aria-label="Open job"><ArrowUpRight size={16}/></Link></div>)}</div>}
  </div>
}

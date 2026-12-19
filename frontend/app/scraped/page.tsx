"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Inbox, Plus, Search, X, LoaderCircle, Trash2, Bookmark } from "lucide-react";
import { supabase, type JobMatch } from "@/lib/supabase";
import { apiFetch, streamManualJobSubmission, type PipelineEvent } from "@/lib/api";

export default function PicksPage() {
  const [jobs,setJobs]=useState<JobMatch[]>([]);
  const [search,setSearch]=useState("");
  const [filter,setFilter]=useState("all");
  const [adding,setAdding]=useState(false);
  const [url,setUrl]=useState("");
  const [description,setDescription]=useState("");
  const [working,setWorking]=useState(false);
  const [progress,setProgress]=useState("");
  const [error,setError]=useState("");
  const load=async()=>{const {data,error}=await supabase.from("job_matches").select("*").order("created_at",{ascending:false});if(error)setError(error.message);else setJobs((data as JobMatch[])||[])};
  useEffect(()=>{void load()},[]);
  const visible=useMemo(()=>jobs.filter(j=>(filter==="all"||j.status===filter)&&`${j.company} ${j.title}`.toLowerCase().includes(search.toLowerCase())),[jobs,filter,search]);
  async function add(e:React.FormEvent){e.preventDefault();if(!url.trim()&&!description.trim())return;setWorking(true);setError("");setProgress("Reading the opportunity…");try{await streamManualJobSubmission({application_url:url||undefined,jd_text:description||undefined},(evt:PipelineEvent)=>{setProgress(evt.message);if(evt.job)setJobs(v=>[evt.job!,...v.filter(j=>j.id!==evt.job!.id)])});await load();setAdding(false);setUrl("");setDescription("")}catch(cause){setError((cause as Error).message)}finally{setWorking(false)}}
  async function save(job:JobMatch){const status=job.status==="saved"?"new":"saved";try{await apiFetch(`/api/jobs/${job.id}`,{method:"PATCH",body:JSON.stringify({status})});setJobs(list=>list.map(j=>j.id===job.id?{...j,status}:j))}catch(cause){setError((cause as Error).message)}}
  async function remove(job:JobMatch){if(!window.confirm(`Remove ${job.company} from your picks?`))return;try{await apiFetch(`/api/jobs/${job.id}`,{method:"DELETE"});setJobs(list=>list.filter(j=>j.id!==job.id))}catch(cause){setError((cause as Error).message)}}
  return <div className="panel-page"><header className="panel-header"><h1>Your picks</h1><div className="panel-header-actions"><button type="button" className="subtle-button" onClick={()=>setAdding(!adding)}>{adding?<X size={14}/>:<Plus size={14}/>} {adding?"Close":"Add job"}</button><Link className="icon-button" href="/copilot" aria-label="Back to chat"><X size={16}/></Link></div></header>
    {adding&&<form className="preference-card" onSubmit={add}><h2>Add an opportunity</h2><div className="preference-row"><label htmlFor="job-url">Job or application link</label><input id="job-url" type="url" value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://company.com/careers/…"/></div><div className="preference-row"><label htmlFor="job-description">Description or questions</label><textarea id="job-description" rows={4} value={description} onChange={e=>setDescription(e.target.value)} placeholder="Paste text if the site requires a login"/></div><button className="dark-button" type="submit" disabled={working}>{working?<LoaderCircle size={14} className="spin"/>:<Plus size={14}/>} {working?"Analyzing…":"Add to picks"}</button>{working&&<p className="panel-intro" style={{margin:"10px 0 0"}}>{progress}</p>}</form>}
    {error&&<div className="chat-error" role="alert">{error}<button onClick={()=>setError("")} aria-label="Dismiss"><X size={14}/></button></div>}
    <div className="panel-toolbar"><div className="segmented">{[["all","All"],["new","New"],["saved","Saved"]].map(([key,label])=><button type="button" key={key} className={filter===key?"is-active":""} onClick={()=>setFilter(key)}>{label}</button>)}</div><input className="panel-search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search roles or companies" aria-label="Search picks"/></div>
    {visible.length===0?<div className="panel-empty"><Inbox size={20}/><h2>{jobs.length?"No matching picks":"No picks yet"}</h2><p>{jobs.length?"Try another search or filter.":"Jobs your agent finds for you appear here."}</p>{!jobs.length&&<button className="dark-button" onClick={()=>setAdding(true)}>Add a job</button>}</div>:<div className="pick-stack">{visible.map(job=><div className="pick-card" key={job.id}><div className="job-card-avatar">{job.company.slice(0,1).toUpperCase()}</div><Link className="list-row-main" href={`/jobs/${job.id}`}><strong>{job.title}</strong><small>{job.company} · {job.compensation||"Compensation not listed"}</small></Link><span className="score-pill">{job.match_score}% match</span><button type="button" className="icon-button" onClick={()=>void save(job)} title={job.status==="saved"?"Unsave":"Save"} aria-label={job.status==="saved"?"Unsave":"Save"}><Bookmark size={15} fill={job.status==="saved"?"currentColor":"none"}/></button><button type="button" className="icon-button" onClick={()=>void remove(job)} title="Remove" aria-label="Remove"><Trash2 size={15}/></button><Link className="icon-button" href={`/jobs/${job.id}`} aria-label={`Open ${job.title}`}><ArrowUpRight size={16}/></Link></div>)}</div>}
  </div>
}

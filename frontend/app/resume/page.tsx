"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, Download, Eye, FileText, Plus, Trash2, Upload, X } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { type ResumeSummary, openResumePdf, activateResumeVersion, createResumeVersion, deleteResumeVersion, listResumes, reviewTailoredResume, uploadResumeFile } from "@/lib/api";

export default function ResumesPage(){
  const [resumes,setResumes]=useState<ResumeSummary[]>([]);
  const [tab,setTab]=useState<"original"|"tailored">("original");
  const [uploading,setUploading]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [text,setText]=useState("");
  const [editing,setEditing]=useState(false);
  const [saving,setSaving]=useState(false);
  const fileRef=useRef<HTMLInputElement>(null);
  const load=async(refreshText=false)=>{
    try {
      if(!refreshText){setResumes(await listResumes());return;}
      const {data}=await supabase.auth.getUser();
      if(!data.user) throw new Error("Sign in to view your resumes");
      const [versions,profile]=await Promise.all([
        listResumes(),
        supabase.from("user_profiles").select("resume_text").eq("user_id",data.user.id).maybeSingle()
      ]);
      setResumes(versions);
      if(profile.error) throw profile.error;
      setText(profile.data?.resume_text||"");
    } catch(cause){setError((cause as Error).message)}
  };
  useEffect(()=>{void load(true)},[]);
  const visible=resumes.filter(r=>tab==="tailored"?Boolean(r.job_match_id):!r.job_match_id);
  async function upload(file:File){setUploading(true);setError("");try{const extracted=await uploadResumeFile(file);await createResumeVersion({name:file.name,extracted_text:extracted.text,pdf_file:file.name.toLowerCase().endsWith(".pdf")?file:undefined,tex_file:file.name.toLowerCase().endsWith(".tex")?file:undefined,set_active:true});await load(true);setNotice("Resume added") }catch(cause){setError((cause as Error).message)}finally{setUploading(false);if(fileRef.current)fileRef.current.value=""}}
  async function activate(id:string){try{await activateResumeVersion(id);await load(true);setNotice("Default resume updated")}catch(cause){setError((cause as Error).message)}}
  async function review(id:string,decision:"approve"|"reject"){try{await reviewTailoredResume(id,decision);await load();setNotice(decision==="approve"?"Resume approved":"Resume rejected")}catch(cause){setError((cause as Error).message)}}
  async function remove(id:string){if(!window.confirm("Delete this resume?"))return;try{await deleteResumeVersion(id);await load(resumes.some(r=>r.id===id&&r.is_active))}catch(cause){setError((cause as Error).message)}}
  async function saveText(){
    setSaving(true);setError("");
    try{
      await createResumeVersion({name:"Master resume · text",extracted_text:text,set_active:true});
      await load();setNotice("Master resume saved");setEditing(false);
    }catch(cause){setError((cause as Error).message)}finally{setSaving(false)}
  }
  return <div className="panel-page"><header className="panel-header"><h1>Resumes</h1><div className="panel-header-actions"><input ref={fileRef} type="file" accept=".pdf,.tex,.txt" hidden onChange={e=>{const file=e.target.files?.[0];if(file)void upload(file)}}/><button className="subtle-button" type="button" disabled={uploading} onClick={()=>fileRef.current?.click()}><Upload size={14}/>{uploading?"Uploading…":"Upload resume"}</button><Link href="/copilot" className="icon-button" aria-label="Back to chat"><X size={16}/></Link></div></header>
    {error&&<div className="chat-error" role="alert">{error}<button onClick={()=>setError("")} aria-label="Dismiss"><X size={14}/></button></div>}{notice&&<div className="panel-notice">{notice}</div>}
    <div className="panel-toolbar"><div className="segmented"><button type="button" className={tab==="original"?"is-active":""} onClick={()=>setTab("original")}>Original</button><button type="button" className={tab==="tailored"?"is-active":""} onClick={()=>setTab("tailored")}>Tailored</button></div></div>
    {visible.length===0?<div className="panel-empty"><FileText size={21}/><h2>{tab==="tailored"?"No tailored resumes yet":"No original resume yet"}</h2><p>{tab==="tailored"?"Tailor a resume to a job in Chat or Jobs. It will wait here for review.":"Upload your main resume to help the agent understand your experience."}</p>{tab==="original"&&<button className="dark-button" onClick={()=>fileRef.current?.click()}><Plus size={13}/>Add resume</button>}</div>:<div className="resume-stack">{visible.map(r=><div className="resume-row" key={r.id}><div className="job-card-avatar"><FileText size={16}/></div><div className="list-row-main"><strong>{r.name}</strong><small>{r.job_match_id?`Tailored · ${r.review_status||"Draft"}`:r.is_active?"Default resume":"Original"} · {new Date(r.created_at).toLocaleDateString()}</small></div>{r.review_status==="needs_review"&&<span className="status-pill">Ready to review</span>}{r.has_pdf&&<><button type="button" className="subtle-button" onClick={()=>openResumePdf(r.id).catch(e=>setError(e.message))}><Eye size={13}/>Preview</button><button type="button" className="icon-button" aria-label="Download" onClick={()=>openResumePdf(r.id,true).catch(e=>setError(e.message))}><Download size={15}/></button></>}{r.job_match_id&&r.review_status==="needs_review"&&<><button className="dark-button" onClick={()=>void review(r.id,"approve")}>Review · approve</button><button className="icon-button" title="Reject" aria-label="Reject" onClick={()=>void review(r.id,"reject")}><X size={15}/></button></>}{!r.job_match_id&&!r.is_active&&<button className="subtle-button" onClick={()=>void activate(r.id)}><Check size={13}/>Use this</button>}<button className="icon-button" title="Delete" aria-label="Delete" onClick={()=>void remove(r.id)}><Trash2 size={15}/></button></div>)}</div>}
    <section className="preference-card resume-text-card"><div className="text-card-head"><div><h2>Master resume text</h2><p>The agent uses this as context when comparing roles and drafting answers.</p></div><button type="button" className="subtle-button" onClick={()=>setEditing(!editing)}>{editing?"Close":"Edit text"}</button></div>{editing&&<><textarea value={text} onChange={e=>setText(e.target.value)} rows={13} aria-label="Master resume text"/><button type="button" className="dark-button" disabled={saving} onClick={()=>void saveText()}>{saving?"Saving…":"Save changes"}</button></>}</section>
  </div>
}

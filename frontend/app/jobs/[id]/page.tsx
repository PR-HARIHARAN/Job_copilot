"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { jobReturnTarget, nextStages, stageLabel } from "@/lib/job-list";
import styles from "@/components/JobList.module.css";
import { ArrowUpRight, BriefcaseBusiness, Check, FileText, MessageSquare, Plus, Sparkles, X } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { apiFetch, listJobAnswers, openResumePdf, approveApplicationPacket, createApplicationPacket, recordApplicationOutcome, reviewTailoredResume, streamTailorResume, type ApplicationPacket, type TailorEvent, type WorkflowRun } from "@/lib/api";
import type { ApplicationAnswer, ChatMessage, JobMatch, ResumeVersion } from "@/lib/supabase";

export default function JobPage(){const {id}=useParams<{id:string}>();return <JobPanel key={id} id={id}/>}

function JobPanel({id}:{id:string}){
  const [back, setBack] = useState(() => jobReturnTarget(id, new URLSearchParams()));
  useEffect(() => { setBack(jobReturnTarget(id, new URLSearchParams(window.location.search))); }, [id]);
  const [job,setJob]=useState<JobMatch|null>(null);
  const [answers,setAnswers]=useState<ApplicationAnswer[]>([]);
  const [resume,setResume]=useState<ResumeVersion|null>(null);
  const [packet,setPacket]=useState<ApplicationPacket|null>(null);
  const [tab,setTab]=useState<"overview"|"answers"|"resume"|"apply">("overview");
  const [editing,setEditing]=useState<string|null>(null);
  const [answerText,setAnswerText]=useState("");
  const [newQuestion,setNewQuestion]=useState("");
  const [busy,setBusy]=useState(false),[tailoring,setTailoring]=useState(false);
  const [progress,setProgress]=useState("");
  const [notice,setNotice]=useState(""),[error,setError]=useState("");
  const [draftStatus, setDraftStatus] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [draftAttempt, setDraftAttempt] = useState(0);
  const load=async()=>{try{const version=new URLSearchParams(window.location.search).get("resume");const data=await apiFetch<{job:JobMatch;answers:ApplicationAnswer[];messages:ChatMessage[];mapped_resume:ResumeVersion|null;packet?:ApplicationPacket|null}>(`/api/jobs/${id}${version?"?resume_id="+encodeURIComponent(version):""}`);if(version&&!data.mapped_resume)setError("This resume version is no longer available.");const allAnswers=await listJobAnswers(id,data);setJob(data.job);setAnswers(allAnswers);setResume(data.mapped_resume);setPacket(data.packet??null)}catch(cause){setError((cause as Error).message)}};
  useEffect(()=>{if(new URLSearchParams(window.location.search).has("resume"))setTab("resume");void load()},[id]);
  const [destination,setDestination] = useState("");
  const pasted = job?.url?.startsWith("manual://");
  // The backend deduplicates automatic checks per job, independently of saved answers.
  const needsDrafts = !job?.source_only && !!job?.url?.match(/^https?:\/\//i) && packet?.status !== "submitted";
  useEffect(() => {
    if (!needsDrafts) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;

    async function watch(run: WorkflowRun) {
      if (signal.aborted) return;
      if (run.status === "queued" || run.status === "running") {
        setDraftStatus(run.status === "queued" ? "Waiting to check the application form…" : "Checking the form and drafting answers…");
        timer = window.setTimeout(() => {
          void apiFetch<{ run: WorkflowRun }>(`/api/runs/${run.id}/events`, { signal })
            .then(data => watch(data.run)).catch(showError);
        }, 3000);
        return;
      }
      if (run.status === "succeeded") {
        const data = { answers: await listJobAnswers(id, undefined, signal) };
        if (signal.aborted) return;
        setAnswers(current => [...current, ...data.answers.filter(answer => !current.some(saved => saved.id === answer.id))]);
        setPacket(current => current && current.answers_snapshot.length !== data.answers.length ? null : current);
        setDraftStatus(data.answers.length ? "Drafts are ready for review." : "No draftable questions were found on the public application page.");
      } else {
        setDraftStatus(run.error || "Couldn’t draft answers for this job.");
      }
      setDrafting(false);
    }

    function showError(cause: unknown) {
      if (signal.aborted) return;
      setDraftStatus((cause as Error).message || "Couldn’t check the application form.");
      setDrafting(false);
    }

    setDrafting(true);
    setDraftStatus("Checking the application form…");
    void apiFetch<{ run: WorkflowRun | null; cached?: boolean }>(
      `/api/jobs/${id}/answers/draft${draftAttempt ? "?retry=true" : ""}`, { method: "POST", signal },
    ).then(data => {
      if (signal.aborted) return;
      if (data.cached) {
        setDraftStatus("Application form already checked.");
        setDrafting(false);
        return;
      }
      if (data.run) return watch(data.run);
      if (!signal.aborted) {
        setDraftStatus("This job has no public application link.");
        setDrafting(false);
      }
    }).catch(showError);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [id, needsDrafts, draftAttempt]);
  async function setStatus(status: JobMatch["status"]) {
    if (!job || busy || !nextStages(job.status).includes(status)) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const { job: updated } = await apiFetch<{ job: JobMatch }>(`/api/jobs/${id}`, {
        method: "PATCH", body: JSON.stringify({ status, expected_status: job.status }),
      });
      setJob({ ...updated, source_only: job.source_only });
      setNotice(`Moved to ${stageLabel[updated.status]}`);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function saveAnswer(){if(!answerText.trim()||(!editing&&!newQuestion.trim()))return;setBusy(true);try{const existing=answers.find(a=>a.id===editing);const data=await apiFetch<{answer:ApplicationAnswer}>(existing?`/api/answers/${existing.id}`:`/api/jobs/${id}/answers`,{method:existing?"PATCH":"POST",body:JSON.stringify(existing?{final_answer:answerText.trim()}:{id:crypto.randomUUID(),question:newQuestion.trim(),final_answer:answerText.trim()})});setAnswers(list=>existing?list.map(a=>a.id===existing.id?data.answer:a):[...list,data.answer]);setEditing(null);setNewQuestion("");setAnswerText("");setNotice("Answer saved")}catch(cause){setError((cause as Error).message)}finally{setBusy(false)}}
  async function tailor(){setTailoring(true);setNotice("");setProgress("Preparing your resume…");setError("");try{await streamTailorResume(id,[],[],(evt:TailorEvent)=>{setProgress(evt.message);if(evt.saved_resume)setResume(evt.saved_resume)});setNotice("Tailored resume ready for review")}catch(cause){setError((cause as Error).message)}finally{setTailoring(false)}}
  async function review(decision:"approve"|"reject"){if(!resume)return;setBusy(true);try{const result=await reviewTailoredResume(resume.id,decision);setResume(current=>({...current,...result.resume}));setNotice(decision==="approve"?"Resume approved":"Resume rejected")}catch(cause){setError((cause as Error).message)}finally{setBusy(false)}}
  async function preparePacket(){setError("");setNotice("");setBusy(true);try{const result=await createApplicationPacket(id,{resume_id:resume?.id,destination_url:pasted?destination.trim():undefined});setPacket(result.packet);setNotice("Application prepared for review")}catch(cause){setError((cause as Error).message)}finally{setBusy(false)}}
  async function approvePacket(){if(!packet)return;setBusy(true);try{const result=await approveApplicationPacket(packet.id);setPacket(result.packet);await load();setNotice("Application approved. Submit it at the destination, then record the outcome.")}catch(cause){setError((cause as Error).message)}finally{setBusy(false)}}
  async function outcome(value:"submitted"|"not_submitted"|"needs_follow_up"){if(!packet)return;setBusy(true);try{await recordApplicationOutcome(packet.id,{outcome:value});await load();setNotice(value==="submitted"?"Submission recorded":"Outcome recorded")}catch(cause){setError((cause as Error).message)}finally{setBusy(false)}}
  if(!job)return <div className="panel-page"><div className="panel-empty"><BriefcaseBusiness size={22}/><h2>{error?"Couldn’t open this role":"Opening job…"}</h2><p>{error||"Loading the role and its application details."}</p><Link className="subtle-button" href={back.href} replace>Back to {back.label}</Link></div></div>;
  return <div className="panel-page job-page">
    <header className={`panel-header ${styles.detailHeader}`}>
      <div>
        <Link href={back.href} replace className="eyebrow-link">← {back.label}</Link>
        <h1>{job.title}</h1>
        <p className="panel-intro">{job.company} · {job.compensation || "Compensation not listed"} · {job.source_ats}</p>
      </div>
      <div className="panel-header-actions">
        <Link className="subtle-button" href={`/copilot?job=${id}`}><MessageSquare size={14}/> Chat about this</Link>
        <Link className="icon-button" href={back.href} replace aria-label={`Back to ${back.label}`}><X size={16}/></Link>
      </div>
    </header>
    {error&&<div className="chat-error" role="alert">{error}<button aria-label="Dismiss error" onClick={()=>setError("")}><X size={14}/></button></div>}{notice&&<div className="panel-notice" role="status"><Check size={13}/> {notice}</div>}
    <div className={`panel-toolbar ${styles.toolbar}`}>
      <div className="segmented">
        {[["overview","Overview"],["answers","Answers"],["resume","Resume"],["apply","Apply"]].map(([key,label]) => <button
          key={key} className={tab === key ? "is-active" : ""} aria-pressed={tab === key}
          type="button" onClick={() => setTab(key as typeof tab)}>{label}</button>)}
      </div>
      <span className="score-pill">{job.match_score}% match</span><span className="status-pill">{stageLabel[job.status]}</span>
    </div>
    {tab==="overview"&&<div className="job-detail-grid"><div><section className="preference-card"><h2>Copilot’s take</h2><p className="job-summary">{job.why_match||job.summary||"Review the details and ask Copilot how this role fits."}</p>{job.why_match && job.summary && job.summary!==job.why_match && <p className="panel-intro">{job.summary}</p>}{job.missing_keywords?.length>0&&<><h3>Keywords to address</h3><div className="chip-list">{job.missing_keywords.map(k=><span className="chip" key={k}>{k}</span>)}</div></>}</section><section className="preference-card"><h2>Job description</h2><div className="assistant-prose job-description"><ReactMarkdown remarkPlugins={[remarkGfm]}>{job.jd_markdown||"No description was captured."}</ReactMarkdown></div></section></div><aside className="job-side"><section className="preference-card"><h2>Next step</h2><p className="panel-intro">Review the role, tailor your resume, then approve the application before submitting.</p><button className="dark-button" type="button" onClick={()=>setTab("resume")}><FileText size={14}/> Prepare resume</button></section><section className="preference-card"><h2>Track this role</h2>
        <div className="chip-list">
          {nextStages(job.status).map(status => <button key={status} className="chip"
            onClick={() => void setStatus(status)} disabled={busy}>
            {status === "saved" ? "Save" : stageLabel[status]}
          </button>)}
          {job.status !== "new" && <Link href={`/applications?returnJob=${encodeURIComponent(id)}`} className="subtle-button">Open Tracker</Link>}
        </div>
      </section>{(!pasted && (!job.source_only || job.discovery_source_url)) && <a className="subtle-button" href={job.source_only ? job.discovery_source_url! : job.url} target="_blank" rel="noopener noreferrer">Original posting <ArrowUpRight size={14}/></a>}</aside></div>}
    {tab==="answers"&&<div className="job-narrow"><div className="section-row"><div><h2>Application answers</h2><p>Review every draft before using it.</p></div><button className="subtle-button" onClick={()=>{setEditing("");setNewQuestion("");setAnswerText("")}}><Plus size={14}/> Add question</button></div>{answers.length>0 && needsDrafts && <div className="panel-header-actions">
      <span role="status">{draftStatus}</span>
      {!drafting && <button className="subtle-button" onClick={()=>setDraftAttempt(n=>n+1)}>Check form again</button>}
    </div>}{answers.length===0&&<div className="panel-empty small"><FileText size={20}/><h2>{drafting ? "Preparing answers" : "No answers yet"}</h2><p role="status">{draftStatus || "Add a question or ask Copilot to draft an answer."}</p>{needsDrafts && !drafting && draftStatus && <button type="button" className="subtle-button" onClick={()=>setDraftAttempt(attempt=>attempt+1)}>Check form again</button>}</div>}{answers.map(a=><div className="preference-card" key={a.id}><h2>{a.question}</h2><p className="job-summary">{a.final_answer||a.draft_answer||"No draft yet"}</p><button className="subtle-button" onClick={()=>{setEditing(a.id);setNewQuestion(a.question);setAnswerText(a.final_answer||a.draft_answer)}}>Edit answer</button></div>)}{editing!==null&&<div className="preference-card"><h2>{editing?"Edit answer":"Add question"}</h2>{!editing&&<div className="preference-row"><label>Question</label><input value={newQuestion} onChange={e=>setNewQuestion(e.target.value)} placeholder="Paste the application question"/></div>}<div className="preference-row"><label>Answer</label><textarea rows={8} value={answerText} onChange={e=>setAnswerText(e.target.value)} placeholder="Draft your answer"/></div><div className="panel-header-actions"><button className="dark-button" disabled={busy} onClick={()=>void saveAnswer()}>Save answer</button><button className="subtle-button" onClick={()=>setEditing(null)}>Cancel</button></div></div>}</div>}
    {tab==="resume"&&<div className="job-narrow"><section className="preference-card"><h2>Tailored resume</h2><p className="panel-intro">Copilot rewrites relevant sections using only your existing experience and knowledge.</p>{resume?<div className="resume-row"><div className="job-card-avatar"><FileText size={16}/></div><div className="list-row-main"><strong>{resume.name}</strong><small>{resume.review_status||"Draft"}</small></div>{(resume.has_pdf||resume.pdf_storage_path)&&<button type="button" className="subtle-button" onClick={()=>openResumePdf(resume.id).catch(e=>setError(e.message))}>Preview</button>}</div>:<p className="job-summary">No tailored resume for this role yet.</p>}{resume?.review_status==="needs_review"&&<div className="panel-header-actions" style={{marginTop:12}}><button className="dark-button" disabled={busy} onClick={()=>void review("approve")}>Approve resume</button><button className="subtle-button" disabled={busy} onClick={()=>void review("reject")}>Reject</button></div>}<button className="subtle-button" disabled={tailoring} style={{marginTop:14}} onClick={()=>void tailor()}><Sparkles size={14}/>{tailoring?"Tailoring…":resume?"Tailor again":"Tailor my resume"}</button>{tailoring&&<p className="panel-intro" style={{margin:"10px 0 0"}}>{progress}</p>}</section><Link className="subtle-button" href="/resume">View all resumes <ArrowUpRight size={14}/></Link></div>}
    {tab==="apply"&&<div className="job-narrow"><section className="preference-card"><h2>Your application</h2><p className="panel-intro">Review the resume and answers. You control the final submission.</p><div className="application-summary"><div><span>Role</span><strong>{job.title} at {job.company}</strong></div><div><span>Resume</span><strong>{packet?.resume_name||resume?.name||"Active resume"}</strong></div><div><span>Answers</span><strong>{packet?.answers_snapshot.length ?? answers.length}</strong></div><div><span>Status</span><strong>{packet?.status||"Not prepared"}</strong></div></div>
      {packet && <>
        {packet.resume_updated_at && <p>Resume version from {new Date(packet.resume_updated_at).toLocaleString()}</p>}
        <p style={{overflowWrap:"anywhere"}}>{packet.destination_url}</p>
        {packet.answers_snapshot.map(answer=><section key={answer.id} className="preference-card">
          <h3>{answer.question}</h3>
          <p style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{answer.answer || "Unanswered"}</p>
        </section>)}
        {packet.status!=="submitted" && <button className="subtle-button" disabled={busy || drafting || Boolean(pasted && !destination.trim())} onClick={()=>void preparePacket()}>Prepare updated version</button>}
      </>}
      {pasted && !packet && <label className="preference-row">Application link
        <input type="url" value={destination} placeholder="https://…" onChange={e=>setDestination(e.target.value)}/>
      </label>}
      {packet?.status==="submitted"?<p>Submission recorded.</p>:job.source_only?<p>Import the individual posting first. The application link could not be verified.</p>:resume && resume.review_status!=="approved"?<button className="subtle-button" onClick={()=>setTab("resume")}>Review resume first</button>:!packet?<button className="dark-button" disabled={busy} onClick={()=>void preparePacket()}>Prepare application</button>:!packet.approved_at?<button className="dark-button" disabled={busy} onClick={()=>void approvePacket()}>Approve application</button>:<div className="application-actions"><a className="dark-button" href={packet.destination_url} target="_blank" rel="noopener noreferrer">Open application <ArrowUpRight size={14}/></a><button className="subtle-button" disabled={busy} onClick={()=>void outcome("submitted")}>I submitted it</button><button className="subtle-button" disabled={busy} onClick={()=>void outcome("needs_follow_up")}>Needs follow up</button></div>}</section></div>}
  </div>
}

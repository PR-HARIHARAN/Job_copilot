"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { JobListFeedback, useJobList } from "@/components/JobList";
import styles from "@/components/JobList.module.css";
import { bookmarkChange, stageLabel } from "@/lib/job-list";
import { JobSourceCard } from "@/components/JobSourceCard";
import { ArrowUpRight, Inbox, Plus, Search, X, LoaderCircle, Trash2, Bookmark } from "lucide-react";
import { apiFetch, type JobSummary as JobMatch, streamManualJobSubmission, type PipelineEvent } from "@/lib/api";

export default function JobsPage() {
  const { jobs, setJobs, loading, loadError, load, panel, jobLink, search, setSearch, filter, setFilter } = useJobList("jobs");
  const [saving, setSaving] = useState<string[]>([]);
  const [adding,setAdding]=useState(false);
  const [url,setUrl]=useState("");
  const [description,setDescription]=useState("");
  const [working,setWorking]=useState(false);
  const [progress,setProgress]=useState("");
  const [error,setError]=useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [deleteTargets, setDeleteTargets] = useState<JobMatch[]>([]);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [notice, setNotice] = useState("");
  const confirmDialog = useRef<HTMLDialogElement>(null);
  const selectAll = useRef<HTMLInputElement>(null);
  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    return jobs.filter(job => (filter === "all" || job.status === filter)
      && `${job.company} ${job.title}`.toLowerCase().includes(query));
  }, [jobs, filter, search]);
  async function add(e:React.FormEvent){e.preventDefault();if(!url.trim()&&!description.trim())return;setWorking(true);setError("");setProgress("Reading the opportunity…");try{await streamManualJobSubmission({application_url:url||undefined,jd_text:description||undefined},(evt:PipelineEvent)=>{setProgress(evt.message);if(evt.job)setJobs(v=>[evt.job!,...v.filter(j=>j.id!==evt.job!.id)])});await load();setAdding(false);setUrl("");setDescription("")}catch(cause){setError((cause as Error).message)}finally{setWorking(false)}}
  async function save(job: JobMatch) {
    const change = bookmarkChange(job.status);
    if (!change || saving.includes(job.id)) return;
    setSaving(ids => [...ids, job.id]);
    setError("");
    try {
      const { job: updated } = await apiFetch<{ job: JobMatch }>(`/api/jobs/${job.id}`, {
        method: "PATCH", body: JSON.stringify(change),
      });
      setJobs(list => list.map(item => item.id === job.id ? updated : item));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update the bookmark.");
    } finally {
      setSaving(ids => ids.filter(id => id !== job.id));
    }
  }
  const selectedJobs = visible.filter(job => selected.includes(job.id));
  const allSelected = visible.length > 0 && selectedJobs.length === visible.length;
  const someSelected = selectedJobs.length > 0 && !allSelected;
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = someSelected;
  }, [someSelected]);

  function requestDelete(targets: JobMatch[]) {
    if (!targets.length || deleting) return;
    setDeleteTargets(targets);
    setDeleteError("");
    confirmDialog.current?.showModal();
  }

  async function confirmDelete() {
    if (deleting || !deleteTargets.length) return;
    setDeleting(true);
    setDeleteError("");
    setNotice("");
    const removed = new Set<string>();
    const failed: JobMatch[] = [];
    let failure = "";
    for (const job of deleteTargets) {
      try {
        await apiFetch(`/api/jobs/${job.id}`, { method: "DELETE" });
        removed.add(job.id);
      } catch (cause) {
        failed.push(job);
        failure = cause instanceof Error ? cause.message : "Request failed.";
      }
    }
    setJobs(list => list.filter(job => !removed.has(job.id)));
    setSelected(ids => ids.filter(id => !removed.has(id)));
    if (removed.size) setNotice(`Deleted ${removed.size} ${removed.size === 1 ? "job" : "jobs"}.`);
    setDeleteTargets(failed);
    if (failed.length) setDeleteError(`Could not delete ${failed.length} ${failed.length === 1 ? "job" : "jobs"}. ${failure}`);
    else confirmDialog.current?.close();
    setDeleting(false);
  }
  return <div ref={panel} className="panel-page"><header className="panel-header"><h1>Jobs</h1><div className="panel-header-actions"><button type="button" className="subtle-button" onClick={()=>setAdding(!adding)}>{adding?<X size={14}/>:<Plus size={14}/>} {adding?"Close":"Add job"}</button><Link className="icon-button" href="/copilot" aria-label="Back to chat"><X size={16}/></Link></div></header>
    {adding&&<form className="preference-card" onSubmit={add}><h2>Add an opportunity</h2><div className="preference-row"><label htmlFor="job-url">Job or application link</label><input id="job-url" type="url" value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://company.com/careers/…"/></div><div className="preference-row"><label htmlFor="job-description">Description or questions</label><textarea id="job-description" rows={4} value={description} onChange={e=>setDescription(e.target.value)} placeholder="Paste text if the site requires a login"/></div><button className="dark-button" type="submit" disabled={working}>{working?<LoaderCircle size={14} className="spin"/>:<Plus size={14}/>} {working?"Analyzing…":"Add job"}</button>{working&&<p className="panel-intro" style={{margin:"10px 0 0"}}>{progress}</p>}</form>}
    {error&&<div className="chat-error" role="alert">{error}<button onClick={()=>setError("")} aria-label="Dismiss"><X size={14}/></button></div>}
    <div className={`panel-toolbar ${styles.toolbar}`}>
      <div className="segmented">
        {[["all","All"],["new","New"],["saved","Saved"]].map(([key,label]) => <button
          type="button" key={key} aria-pressed={filter === key} className={filter === key ? "is-active" : ""}
          onClick={() => { setFilter(key); setSelected([]); }}>{label}</button>)}
      </div>
      <input className="panel-search" value={search} onChange={event => { setSearch(event.target.value); setSelected([]); }}
        placeholder="Search roles or companies" aria-label="Search jobs"/>
    </div>
    {notice && <p className="panel-notice" role="status">{notice}</p>}
    {!loading && !loadError && visible.length > 0 && <div className="jobs-selection">
      <label><input ref={selectAll} type="checkbox" checked={allSelected}
        onChange={() => setSelected(allSelected ? [] : visible.map(job => job.id))} /> Select all shown</label>
      {selectedJobs.length > 0 && <>
        <span aria-live="polite">{selectedJobs.length} selected</span>
        <button type="button" className="subtle-button" onClick={() => setSelected([])}>Clear</button>
        <button type="button" className="subtle-button chat-delete-confirm" disabled={working}
          onClick={() => requestDelete(selectedJobs)}><Trash2 size={14} /> Delete selected</button>
      </>}
    </div>}
    {loading || loadError ? <JobListFeedback loading={loading} error={loadError} retry={load} />
      : !visible.length ? <div className="panel-empty">
        <Inbox size={20}/><h2>{jobs.length ? "No matching jobs" : "No jobs yet"}</h2>
        <p>{jobs.length ? "Try another search or filter." : "Jobs your agent finds for you appear here."}</p>
        {jobs.length ? <button className="subtle-button" onClick={() => {
          setSearch(""); setFilter("all"); setSelected([]);
        }}>Clear filters</button> : !adding && <button className="dark-button" onClick={() => setAdding(true)}>Add a job</button>}
      </div> : <div className={`pick-stack ${styles.jobs}`}>
        {visible.map(job => <div className={`pick-card ${styles.jobRow} ${selected.includes(job.id) ? "is-selected" : ""}`} key={job.id}>
          <input type="checkbox" className="jobs-row-checkbox" aria-label={`Select ${job.title} at ${job.company}`}
            checked={selected.includes(job.id)}
            onChange={e => {
              const checked = e.target.checked;
              setSelected(ids => checked ? [...ids, job.id] : ids.filter(id => id !== job.id));
            }}/>
          <div className="job-card-avatar">{job.company.slice(0, 1).toUpperCase()}</div>
          <div className="list-row-main job-list-details">
            <Link id={`job-${job.id}`} {...jobLink(job.id)}>
              <strong>{job.title}</strong><small>{job.company} · {job.compensation || "Compensation not listed"}</small>
            </Link>
            <JobSourceCard job={job} />
          </div>
          <div className={styles.stage}>
            <span className="score-pill">{job.match_score}% match</span>
            {bookmarkChange(job.status) ? <button type="button" className="icon-button"
              onClick={() => void save(job)} disabled={saving.includes(job.id) || working}
              title={job.status === "saved" ? "Unsave" : "Save"}
              aria-label={`Bookmark ${job.title} at ${job.company}`} aria-pressed={job.status === "saved"}>
              <Bookmark size={15} fill={job.status === "saved" ? "currentColor" : "none"}/>
            </button> : <span className="status-pill">{stageLabel[job.status]}</span>}
          </div>
          <button type="button" className="icon-button" disabled={working || saving.includes(job.id)}
            onClick={() => requestDelete([job])} title="Delete job" aria-label={`Delete ${job.title} at ${job.company}`}>
            <Trash2 size={15}/>
          </button>
          <Link className="icon-button" {...jobLink(job.id)} aria-label={`Open ${job.title}`}><ArrowUpRight size={16}/></Link>
        </div>)}
      </div>}
    <dialog ref={confirmDialog} className="chat-delete-dialog" aria-labelledby="jobs-delete-title"
      aria-describedby="jobs-delete-description" onCancel={event => { if (deleting) event.preventDefault(); }}>
      <h2 id="jobs-delete-title">{deleteTargets.length === 1 ? "Delete job?" : `Delete ${deleteTargets.length} jobs?`}</h2>
      <p id="jobs-delete-description">
        {deleteTargets.length === 1 ? `“${deleteTargets[0].title}” at ${deleteTargets[0].company} will be permanently deleted. ` : "The selected jobs will be permanently deleted. "}
        Related application records, tailored resumes, and job chats may also be removed.
      </p>
      {deleteError && <p className="chat-delete-error" role="alert">{deleteError}</p>}
      <div className="chat-delete-actions">
        <button type="button" className="subtle-button" autoFocus disabled={deleting} onClick={() => confirmDialog.current?.close()}>Cancel</button>
        <button type="button" className="subtle-button chat-delete-confirm" disabled={deleting || !deleteTargets.length}
          onClick={() => void confirmDelete()}>{deleting ? "Deleting…" : "Delete"}</button>
      </div>
    </dialog>
  </div>
}

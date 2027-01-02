"use client";

import { useRef, useState, type DragEvent } from "react";
import Link from "next/link";
import { ChartNoAxesColumnIncreasing, GripVertical, Plus, X } from "lucide-react";
import { JobListFeedback, useJobList } from "@/components/JobList";
import styles from "@/components/JobList.module.css";
import { needsAttention, stageLabel, tracked } from "@/lib/job-list";
import { type JobStatus } from "@/lib/supabase";
import { apiFetch, type JobSummary as JobMatch } from "@/lib/api";

const boardStages: { key: JobStatus; empty: string; hideWhenEmpty?: boolean }[] = [
  { key: "saved", empty: "Jobs you save show up here." },
  { key: "ready_to_apply", empty: "Jobs with a tailored resume wait here." },
  { key: "applied", empty: "Confirmed applications appear here." },
  { key: "shortlisted", empty: "Shortlisted applications appear here.", hideWhenEmpty: true },
  { key: "interview", empty: "Active interview loops appear here." },
  { key: "offer", empty: "Your offers appear here." },
  { key: "closed", empty: "Archived applications appear here." },
  { key: "rejected", empty: "Rejected applications appear here.", hideWhenEmpty: true },
];

const dragType = "application/x-jobcopilot-job";

export default function TrackerPage() {
  const { jobs: allJobs, setJobs, loading, loadError, load, panel, jobLink,
    search, setSearch, needsOnly, setNeedsOnly, view, chooseView } = useJobList("tracker");
  const jobs = allJobs.filter(tracked);
  const stages = boardStages.filter(stage => !stage.hideWhenEmpty || jobs.some(job => job.status === stage.key));
  const [dragged, setDragged] = useState<string | null>(null);
  const [dropStage, setDropStage] = useState<JobStatus | null>(null);
  const [saving, setSaving] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const activeDrag = useRef<string | null>(null);
  const pending = useRef(new Set<string>());

  const visible = jobs.filter(job =>
    (!needsOnly || needsAttention(job)) &&
    `${job.company} ${job.title}`.toLowerCase().includes(search.trim().toLowerCase()),
  );

  async function move(job: JobMatch, status: JobStatus) {
    if (job.status === status || pending.current.has(job.id)) return;
    pending.current.add(job.id);
    setSaving(ids => [...ids, job.id]);
    setError("");
    setAnnouncement("");
    setJobs(items => items.map(item => item.id === job.id ? { ...item, status } : item));
    try {
      const { job: updated } = await apiFetch<{ job: JobMatch }>(`/api/jobs/${job.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status, expected_status: job.status }),
      });
      setJobs(items => items.map(item => item.id === job.id ? updated : item));
      setAnnouncement(`${job.company} moved to ${stageLabel[status]}.`);
    } catch (cause) {
      setJobs(items => items.map(item => item.id === job.id ? job : item));
      setError(cause instanceof Error ? cause.message : "Could not move this job. Try again.");
    } finally {
      pending.current.delete(job.id);
      setSaving(ids => ids.filter(id => id !== job.id));
    }
  }

  function startDrag(event: DragEvent, job: JobMatch) {
    activeDrag.current = job.id;
    setDragged(job.id);
    event.dataTransfer.clearData();
    event.dataTransfer.setData(dragType, job.id);
    event.dataTransfer.effectAllowed = "move";
  }

  function endDrag() {
    activeDrag.current = null;
    setDragged(null);
    setDropStage(null);
  }

  function dropJob(event: DragEvent, status: JobStatus) {
    if (!activeDrag.current || !event.dataTransfer.types.includes(dragType)) return;
    event.preventDefault();
    const id = event.dataTransfer.getData(dragType);
    const job = jobs.find(item => item.id === id && id === activeDrag.current);
    endDrag();
    if (job) void move(job, status);
  }

  function stagePicker(job: JobMatch) {
    return <select
      aria-label={`Move ${job.title} at ${job.company} to a stage`}
      className="stage-select"
      value={job.status}
      disabled={saving.includes(job.id)}
      onChange={event => void move(job, event.target.value as JobStatus)}
    >
      {boardStages.map(stage => <option key={stage.key} value={stage.key}>{stageLabel[stage.key]}</option>)}
    </select>;
  }

  return <div ref={panel} className="panel-page tracker-page">
    <header className="panel-header">
      <h1>Tracker</h1>
      <div className="panel-header-actions">
        <input className="panel-search" value={search} onChange={event => setSearch(event.target.value)}
          placeholder="Search companies or roles" aria-label="Search companies or roles" />
        <Link className="icon-button" href="/copilot" aria-label="Back to chat"><X size={16} /></Link>
      </div>
    </header>
    <p className="sr-only" role="status">{announcement}</p>
    {error && <div className="chat-error" role="alert">{error}<button onClick={() => setError("")} aria-label="Dismiss"><X size={14} /></button></div>}
    <div className="panel-toolbar">
      <div className="segmented">
        <button type="button" className={view === "board" ? "is-active" : ""} aria-pressed={view === "board"} onClick={() => chooseView("board")}>Board</button>
        <button type="button" className={view === "list" ? "is-active" : ""} aria-pressed={view === "list"} onClick={() => chooseView("list")}>List</button>
      </div>
      <button type="button" className="subtle-button" aria-pressed={needsOnly} onClick={() => setNeedsOnly(value => !value)}>
        Needs you{!loading && !loadError && ` · ${jobs.filter(needsAttention).length}`}
      </button>
    </div>
    {loading || loadError ? <JobListFeedback loading={loading} error={loadError} retry={load} />
      : jobs.length === 0 ? <div className="panel-empty">
      <ChartNoAxesColumnIncreasing size={21} /><h2>Your tracker is ready</h2>
      <p>Save a role from Jobs and it will appear here.</p>
      <Link className="dark-button" href="/scraped"><Plus size={13} /> Browse jobs</Link>
    </div> : !visible.length ? <div className="panel-empty">
      <h2>No jobs match these filters</h2>
      <button className="subtle-button" onClick={() => { setSearch(""); setNeedsOnly(false); }}>Clear filters</button>
    </div> : view === "board" ? <div className={`board-grid ${styles.trackerBoard}`}
      style={{ gridTemplateColumns: `repeat(${stages.length}, minmax(var(--column-width), 1fr))` }}>
      {stages.map(stage => {
        const cards = visible.filter(job => job.status === stage.key);
        return <section key={stage.key} className={`board-column ${dropStage === stage.key ? "is-drop-target" : ""}`}
          onDragOver={event => {
            if (!activeDrag.current || !event.dataTransfer.types.includes(dragType)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setDropStage(stage.key);
          }}
          onDragLeave={event => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
              setDropStage(current => current === stage.key ? null : current);
            }
          }}
          onDrop={event => dropJob(event, stage.key)}>
          <h2 className="board-column-head">{stageLabel[stage.key]}<span className="count-badge">{cards.length}</span></h2>
          <div className="board-column-cards" role="region" aria-label={`${stageLabel[stage.key]} jobs`} tabIndex={cards.length ? 0 : undefined}>
          {cards.map(job => <article key={job.id} className={`board-card ${dragged === job.id ? "is-dragging" : ""}`}>
            <div className="tracker-drag-area" draggable={!saving.includes(job.id)}
              onDragStart={event => startDrag(event, job)} onDragEnd={endDrag}>
              <GripVertical size={15} className="tracker-grip" aria-hidden="true" />
              <div className="job-card-avatar">{job.company.slice(0, 1).toUpperCase()}</div>
              <Link id={`job-${job.id}`} {...jobLink(job.id)} className="board-card-main" draggable={false}>
                <strong>{job.company}</strong><small>{job.title}</small><small>{job.match_score}% match</small>
              </Link>
            </div>
            {stagePicker(job)}
          </article>)}
          {!cards.length && <div className="board-column-empty">{stage.empty}</div>}
          </div>
        </section>;
      })}
    </div> : <div className={`list-stack ${styles.trackerList}`}>
      {visible.map(job => <div className="list-row" key={job.id}>
        <div className="job-card-avatar">{job.company.slice(0, 1).toUpperCase()}</div>
        <Link id={`job-${job.id}`} {...jobLink(job.id)} className="list-row-main"><strong>{job.company}</strong><small>{job.title}</small></Link>
        <span className="score-pill">{job.match_score}%</span>
        {stagePicker(job)}
      </div>)}
    </div>}
  </div>;
}

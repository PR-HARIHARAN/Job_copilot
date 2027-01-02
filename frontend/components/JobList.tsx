"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { listJobSummaries, type JobSummary } from "@/lib/api";
import { trackerView, viewPreference, type JobOrigin, type TrackerView } from "@/lib/job-list";
import styles from "./JobList.module.css";

type ListState = {
  origin: JobOrigin; id: string; search: string; filter?: string;
  view?: TrackerView; needsOnly?: boolean; top: number; left: number; columnTop: number;
};

const snapshotKey = "jobcopilot.jobReturn";

export function useJobList(origin: JobOrigin) {
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [needsOnly, setNeedsOnly] = useState(false);
  const [view, setView] = useState<TrackerView>("board");
  const pending = useRef<AbortController | null>(null);
  const restoring = useRef<{ id: string; snapshot?: ListState } | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoadError("");
    setLoading(true);
    try {
      const data = await listJobSummaries(controller.signal);
      if (!controller.signal.aborted) setJobs(data);
    } catch (cause) {
      if (!controller.signal.aborted) setLoadError(cause instanceof Error ? cause.message : "Unable to load jobs.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (origin === "tracker") {
      let saved = null;
      try { saved = localStorage.getItem(viewPreference); } catch { /* Storage may be disabled. */ }
      setView(trackerView(saved, window.matchMedia("(max-width: 640px)").matches));
    }
    // Opening a second role after a return leaves the first role's ID in the URL.
    // The history entry records the most recently opened role for browser Back.
    const id = window.history.state?.returnJob || new URLSearchParams(window.location.search).get("returnJob");
    if (id) {
      restoring.current = { id };
      try {
        const saved: ListState | null = JSON.parse(sessionStorage.getItem(snapshotKey) || "null");
        if (saved && saved.origin === origin && saved.id === id) {
          restoring.current.snapshot = saved;
          setSearch(saved.search);
          setFilter(saved.filter || "all");
          setNeedsOnly(Boolean(saved.needsOnly));
          if (saved.view) setView(saved.view);
        }
      } catch { /* The originating tab may no longer be available. */ }
    }
    void load();
    return () => pending.current?.abort();
  }, [origin, load]);

  useEffect(() => {
    if (!restoring.current || loading || loadError || !panel.current) return;
    const { id, snapshot } = restoring.current;
    restoring.current = null;
    const link = document.getElementById("job-" + id);
    if (snapshot) {
      const list = panel.current.querySelector(".list-stack") ?? panel.current;
      const board = panel.current.querySelector(".board-grid");
      const column = link?.closest(".board-column-cards");
      list.scrollTop = snapshot.top;
      if (board) board.scrollLeft = snapshot.left;
      if (column) column.scrollTop = snapshot.columnTop;
      try { sessionStorage.removeItem(snapshotKey); } catch { /* Optional storage. */ }
    }
    link?.focus({ preventScroll: true });
    link?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [loading, loadError]);

  function chooseView(next: TrackerView) {
    setView(next);
    try { localStorage.setItem(viewPreference, next); } catch { /* Still applies to this view. */ }
  }

  function jobLink(id: string) {
    return {
      href: `/jobs/${id}?from=${origin}`,
      onNavigate() {
        // Return by browser Back or by the detail page link. Keep search text out of shared URLs.
        const root = panel.current;
        if (!root) return;
        const column = document.getElementById("job-" + id)?.closest(".board-column-cards");
        const snapshot: ListState = {
          origin, id, search, filter, view, needsOnly,
          top: (root.querySelector(".list-stack") ?? root).scrollTop,
          left: root.querySelector(".board-grid")?.scrollLeft ?? 0,
          columnTop: column?.scrollTop ?? 0,
        };
        try { window.history.replaceState({ ...window.history.state, returnJob: id }, ""); }
        catch { /* Still allow the link to open. */ }
        try { sessionStorage.setItem(snapshotKey, JSON.stringify(snapshot)); }
        catch { /* Focus can still be restored when storage is disabled. */ }
      },
    };
  }

  return { jobs, setJobs, load, loading, loadError, search, setSearch, filter, setFilter,
    needsOnly, setNeedsOnly, view, chooseView, panel, jobLink };
}

export function JobListFeedback({ loading, error, retry }: {
  loading: boolean; error: string; retry: () => void;
}) {
  if (loading) return <div className={styles.skeleton} role="status">
    <span className="sr-only">Loading jobs…</span>
    <div /><div /><div />
  </div>;
  return <div className="panel-empty" role="alert">
    <h2>Couldn’t load jobs</h2><p>{error}</p>
    <button className="subtle-button" type="button" onClick={retry}>Retry</button>
  </div>;
}

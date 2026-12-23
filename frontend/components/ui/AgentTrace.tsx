"use client";

import { useState } from "react";
import { Check, ChevronDown, LoaderCircle, Sparkles } from "lucide-react";

export type TraceStep = { key: string; label: string; status: "running" | "done" | "error" };

/** Adapted from Beautiful UI's Thinking primitive for real Copilot stream events. */
export function AgentTrace({ steps, working, countLabel = "event" }: {
  steps: TraceStep[];
  working: boolean;
  countLabel?: string;
}) {
  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null);
  const expanded = manualExpanded ?? working;
  const current = (working ? [...steps].reverse().find(step => step.status === "running") : undefined) || steps.at(-1);
  if (!current) return null;
  return <div className="agent-trace">
    <button type="button" className="agent-trace-trigger" aria-expanded={expanded} onClick={() => setManualExpanded(!expanded)}>
      <span className={`agent-trace-mark ${working ? "working" : "complete"}`}><Sparkles size={13} /></span>
      <span aria-live="polite" className={working ? "agent-trace-shimmer" : undefined}>{current.label}</span>
      <span className="agent-trace-count">{steps.length} {countLabel}{steps.length === 1 ? "" : "s"}</span>
      <ChevronDown size={14} className={expanded ? "agent-trace-chevron open" : "agent-trace-chevron"} />
    </button>
    <div className={`agent-trace-reveal ${expanded ? "open" : ""}`} aria-hidden={!expanded}>
      <div className="agent-trace-reveal-inner">
        <ol className="agent-trace-list">{steps.map((step, index) => <li key={step.key} className={`agent-trace-row ${step.status}`} style={{ animationDelay: `${Math.min(index, 5) * 55}ms` }}>
          <span className="agent-trace-row-icon">{step.status === "running" ? <LoaderCircle size={12} className={working ? "spin" : undefined} /> : step.status === "done" ? <Check size={12} /> : "!"}</span>
          <span>{step.label}</span>
        </li>)}</ol>
      </div>
    </div>
  </div>;
}

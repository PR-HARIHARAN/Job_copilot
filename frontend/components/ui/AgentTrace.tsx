"use client";

import { useState } from "react";
import { Check, ChevronDown, LoaderCircle, Sparkles } from "lucide-react";

export type TraceStep = { key: string; label: string; status: "running" | "done" | "error" };

/** Adapted from Beautiful UI's Thinking primitive for real Copilot stream events. */
export function AgentTrace({ steps, working }: { steps: TraceStep[]; working: boolean }) {
  const [expanded, setExpanded] = useState(false);
  if (!steps.length && !working) return null;
  const current = [...steps].reverse().find(step => step.status === "running") || steps.at(-1);
  const label = working ? current?.label || "Thinking" : current?.status === "error" ? "Needs attention" : "Work complete";
  return <div className="agent-trace">
    <button type="button" className="agent-trace-trigger" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      <span className={`agent-trace-mark ${working ? "working" : "complete"}`}><Sparkles size={13} /></span>
      <span className={working ? "agent-trace-shimmer" : ""}>{label}</span>
      <span className="agent-trace-count">{steps.length ? `${steps.length} steps` : "Starting"}</span>
      <ChevronDown size={14} className={expanded ? "agent-trace-chevron open" : "agent-trace-chevron"} />
    </button>
    <div className={`agent-trace-reveal ${expanded ? "open" : ""}`}>
      <div className="agent-trace-reveal-inner">
        <ol className="agent-trace-list">{steps.map((step, index) => <li key={step.key} className={`agent-trace-row ${step.status}`} style={{ animationDelay: `${Math.min(index, 5) * 55}ms` }}>
          <span className="agent-trace-row-icon">{step.status === "running" ? <LoaderCircle size={12} className="spin" /> : step.status === "done" ? <Check size={12} /> : "!"}</span>
          <span>{step.label}</span>
        </li>)}</ol>
      </div>
    </div>
  </div>;
}

import type { JobStatus } from "./supabase";

export const stageLabel: Record<JobStatus, string> = {
  new: "New", saved: "Saved", ready_to_apply: "Ready to apply", applied: "Applied",
  shortlisted: "Shortlisted", interview: "Interview", offer: "Offer", closed: "Closed", rejected: "Rejected",
};

export function bookmarkChange(status: JobStatus) {
  if (status !== "new" && status !== "saved") return null;
  return { expected_status: status, status: status === "saved" ? "new" : "saved" };
}

// The Tracker is the only surface for deliberately moving an application backwards.
export function nextStages(status: JobStatus): JobStatus[] {
  if (status === "new") return ["saved", "ready_to_apply", "applied"];
  if (status === "saved") return ["ready_to_apply", "applied"];
  if (status === "ready_to_apply") return ["applied"];
  return [];
}

export const tracked = (job: { status: JobStatus }) => job.status !== "new";
export const needsAttention = (job: { status: JobStatus }) =>
  job.status === "saved" || job.status === "ready_to_apply";

export type TrackerView = "board" | "list";
export const viewPreference = "jobcopilot.trackerView";
export function trackerView(saved: string | null, narrow: boolean): TrackerView {
  return saved === "board" || saved === "list" ? saved : narrow ? "list" : "board";
}

export type JobOrigin = "jobs" | "tracker";
export function jobReturnTarget(id: string, query: URLSearchParams) {
  const from = query.get("from");
  const params = new URLSearchParams();
  if (from === "chat" && query.get("conversation")) params.set("conversation", query.get("conversation")!);
  if (from === "chat" || from === "jobs" || from === "tracker") params.set("returnJob", id);
  const path = from === "tracker" ? "/applications" : from === "chat" ? "/copilot" : "/scraped";
  return {
    label: from === "tracker" ? "Tracker" : from === "chat" ? "Chat" : "Jobs",
    href: params.size ? path + "?" + params : path,
  };
}

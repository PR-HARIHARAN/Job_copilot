import { supabase, type ResumeVersion } from "./supabase";
import { reportClientError } from "./telemetry";

const BACKEND_URL = (
  process.env.NEXT_PUBLIC_BACKEND_URL || "http://localhost:8000"
).replace(/\/+$/, "");

async function getAuthHeaders(): Promise<Record<string, string>> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  return {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

function _extractErrorMessage(errText: string, status: number): string {
  if (!errText) return `Request failed (${status})`;
  try {
    const parsed = JSON.parse(errText) as { detail?: unknown; message?: unknown };
    if (typeof parsed.detail === "string" && parsed.detail) return parsed.detail;
    if (typeof parsed.message === "string" && parsed.message) return parsed.message;
  } catch {
    // non-JSON body
  }
  return errText;
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const method = (options.method || "GET").toUpperCase();
  const maxAttempts = method === "GET" ? 2 : 1;
  let refreshedOnce = false;
  for (let attempt = 0; attempt < maxAttempts + 1; attempt++) {
    const headers = await getAuthHeaders();
    const res = await fetch(`${BACKEND_URL}${path}`, {
      ...options,
      headers: {
        ...headers,
        ...(options.headers || {}),
      },
    });
    if (res.ok) {
      return res.json() as Promise<T>;
    }
    const errText = await res.text().catch(() => "");
    const message = _extractErrorMessage(errText, res.status);
    const isTransient =
      res.status === 503 ||
      (res.status === 401 && /Errno 11|temporarily unavailable/i.test(message));
    if (isTransient && attempt < maxAttempts - 1) {
      await new Promise((r) => setTimeout(r, 350));
      continue;
    }
    if (res.status === 401 && !refreshedOnce) {
      refreshedOnce = true;
      const { data, error } = await supabase.auth.refreshSession();
      if (!error && data.session?.access_token) {
        continue;
      }
      throw new Error("Session expired — please sign in again.");
    }
    if (res.status >= 500) {
      reportClientError("api_fetch", message, res.status);
    }
    throw new Error(message);
  }
  throw new Error("Request failed");
}

export interface ChatToolEvent {
  tool: string;
  status: "running" | "done" | "error";
  detail: string;
  sources?: { id: string; title: string }[];
}

export interface CopilotProposal {
  id: string;
    job_match_id: string | null;
    action: "set_status" | "save_answer" | "find_jobs";
  detail: string;
    status?: "pending" | "applied" | "rejected";
    payload: { status?: string; question?: string; answer?: string; target_roles?: string[]; preferred_locations?: string[]; years_experience?: number; min_compensation?: string; search_preferences?: Record<string, unknown>; run_id?: string };
}

export type CopilotClarification = {
  field: "target_roles" | "resume" | "job" | "job_url" | "stage" | "answer";
  prompt: string;
};

export interface CopilotEvent {
  type: "node" | "tool" | "focus" | "token" | "proposal" | "run.linked" | "job.card" | "suggestions" | "clarification" | "done" | "error";
  conversation_id?: string;
  turn_id?: string;
  sequence?: number;
  run_id?: string;
  workflow_type?: string;
  job_match_id?: string;
  company?: string;
  title?: string;
  node?: string;
  tool?: string;
  status?: string;
  detail?: string;
  token?: string;
  sources?: { id: string; title: string }[];
  proposal?: CopilotProposal;
  request?: CopilotClarification;
  job?: import("./supabase").JobMatch;
  error?: string;
}

export interface ApplicationPacket {
  id: string;
  user_id: string;
  job_match_id: string;
  resume_id: string | null;
  resume_name?: string;
  resume_updated_at?: string;
  answers_snapshot: Array<{ id: string; question: string; answer: string }>;
  destination_url: string;
  packet_hash: string;
  status: "draft" | "ready" | "submitted" | "needs_follow_up" | "not_submitted";
  approved_at?: string | null;
  created_at: string;
}

export async function getCopilotWorkspace(): Promise<{
  default_conversation: { id: string; title: string; job_match_id: string | null; updated_at: string };
  conversations: Array<{ id: string; title: string; job_match_id: string | null; created_at?: string; updated_at: string }>;
  recent_cards: import("./supabase").JobMatch[];
  active_runs: WorkflowRun[];
  pending_proposals: CopilotProposal[];
}> {
  return apiFetch("/api/copilot/workspace");
}

export async function getResumeChanges(resumeId: string): Promise<{
  resume: import("./supabase").ResumeVersion;
  original: import("./supabase").ResumeVersion | null;
  change_set: Array<{ section: string; before: string; after: string; evidence: string; confidence: string }>;
  review_status: string;
}> {
  return apiFetch(`/api/resumes/${encodeURIComponent(resumeId)}/changes`);
}

export async function reviewTailoredResume(
  resumeId: string,
  decision: "approve" | "reject"
): Promise<{ resume: import("./supabase").ResumeVersion }> {
  return apiFetch(`/api/resumes/${encodeURIComponent(resumeId)}/review`, {
    method: "POST",
    body: JSON.stringify({ decision }),
  });
}

export async function createApplicationPacket(
  jobId: string,
  payload?: { resume_id?: string; destination_url?: string }
): Promise<{ packet: ApplicationPacket }> {
  return apiFetch(`/api/jobs/${encodeURIComponent(jobId)}/application-packet`, {
    method: "POST",
    body: JSON.stringify(payload || {}),
  });
}

export async function approveApplicationPacket(
  packetId: string
): Promise<{ packet: ApplicationPacket }> {
  return apiFetch(`/api/application-packets/${encodeURIComponent(packetId)}/approve`, {
    method: "POST",
  });
}

export async function recordApplicationOutcome(
  packetId: string,
  payload: { outcome: "submitted" | "not_submitted" | "needs_follow_up"; receipt_url?: string; note?: string }
): Promise<{ outcome: string; job_status: string }> {
  return apiFetch(`/api/application-packets/${encodeURIComponent(packetId)}/outcome`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function streamWorkspaceCopilot(
  message: string, jobId: string | null, conversationId: string,
  onEvent: (event: CopilotEvent) => void, signal?: AbortSignal,
): Promise<void> {
  const headers = await getAuthHeaders();
  const response = await fetch(`${BACKEND_URL}/api/copilot/stream`, {
    method: "POST", headers, signal, body: JSON.stringify({message, job_match_id: jobId, conversation_id: conversationId}),
  });
  if (!response.ok) throw new Error(_extractErrorMessage(await response.text(), response.status));
  let completed = false;
  await _readSseEvents<CopilotEvent>(response, event => {
    if (event.type === "error") throw new Error(event.error || "Copilot request failed");
    if (event.type === "done") completed = true;
    onEvent(event);
  });
  if (!completed) throw new Error("The connection ended before the copilot finished.");
}

export async function resolveCopilotProposal(id: string, approve: boolean): Promise<{result:{status:string;run_id?:string}}> {
    return apiFetch(`/api/copilot/proposals/${encodeURIComponent(id)}/resolve`, {
    method: "POST", body: JSON.stringify({approve}),
  });
}

interface ChatStreamPacket {
  sources?: ChatToolEvent["sources"];
  type?: "tool" | "token" | "done" | "error";
  tool?: string;
  status?: "running" | "done" | "error";
  detail?: string;
  token?: string;
  error?: string;
}

export async function streamJobChat(
  payload: {
    job_match_id: string;
    message: string;
    custom_question?: string;
  },
  onToken: (token: string) => void,
  onTool?: (toolEvent: ChatToolEvent) => void
): Promise<void> {
  const headers = await getAuthHeaders();
  const res = await fetch(`${BACKEND_URL}/api/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Chat request failed (${res.status})`);
  }

  let completed = false;
  await _readSseEvents<ChatStreamPacket>(res, (parsed) => {
    if (parsed.type === "done") completed = true;
    if (parsed.error) {
      throw new Error(parsed.error);
    }
    if (parsed.type === "tool" && parsed.tool && onTool) {
      onTool({
        tool: parsed.tool,
        status: parsed.status || "running",
        detail: parsed.detail || "",
        sources: parsed.sources,
      });
    }
    if (parsed.token) {
      onToken(parsed.token);
    }
  });
  if (!completed) throw new Error("Connection interrupted. Reload the workspace to check your saved reply.");
}

export interface PipelineEvent {
  step: "plan" | "discover" | "extract" | "filter" | "analyze" | "email" | "complete" | "error" | "cancelled";
  status: string;
  message: string;
  run_id?: string;
  event_id?: number;
  company?: string;
  company_verified?: boolean;
  posting_year?: string;
  experience_matches?: boolean;
  jobs_found?: number;
  email_status?: string;
  job_id?: string | null;
  job?: import("./supabase").JobMatch | null;
}

export interface WorkflowRun {
  id: string;
  workflow_type: "daily_pipeline" | "manual_job" | "github_import" | "tailor_resume";
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  error: string;
  attempt_count: number;
  max_attempts: number;
  payload?: Record<string, unknown>;
  result?: Record<string, unknown>;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
}

async function _readSseEvents<T>(
  res: Response,
  onEvent: (event: T) => void,
  state?: { runId?: string | null; lastEventId: number; terminal: boolean }
): Promise<void> {
  if (!res.body) {
    throw new Error(`Stream response missing body (${res.status})`);
  }
  const headerRunId = res.headers.get("X-Run-Id");
  if (state && headerRunId && !state.runId) {
    state.runId = headerRunId;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const processFrame = (frame: string) => {
    const dataLines: string[] = [];
    for (const rawLine of frame.split(/\r?\n/)) {
      if (!rawLine || rawLine.startsWith(":")) continue;
      if (rawLine.startsWith("id:")) {
        const parsedId = Number(rawLine.slice(3).trim());
        if (state && Number.isFinite(parsedId) && parsedId > state.lastEventId) {
          state.lastEventId = parsedId;
        }
        continue;
      }
      if (rawLine.startsWith("data:")) {
        dataLines.push(rawLine.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const jsonStr = dataLines.join("\n").trim();
    if (!jsonStr) return;
    try {
      const parsed = JSON.parse(jsonStr) as Record<string, unknown>;
      if (state) {
        if (typeof parsed.run_id === "string" && parsed.run_id) {
          state.runId = parsed.run_id;
        }
        if (typeof parsed.event_id === "number" && parsed.event_id > state.lastEventId) {
          state.lastEventId = parsed.event_id;
        }
        const step = parsed.step;
        const type = parsed.type;
        if (
          step === "complete" ||
          step === "error" ||
          step === "cancelled" ||
          type === "done"
        ) {
          state.terminal = true;
        }
      }
      onEvent(parsed as unknown as T);
    } catch (e) {
      if (e instanceof SyntaxError) return;
      throw e;
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop() || "";
    for (const frame of frames) {
      processFrame(frame);
    }
  }
  if (buffer.trim()) {
    processFrame(buffer);
  }
}

async function _readDurableSseStream<T>(
  initialRes: Response,
  onEvent: (event: T) => void
): Promise<void> {
  const state: { runId: string | null; lastEventId: number; terminal: boolean } = {
    runId: initialRes.headers.get("X-Run-Id"),
    lastEventId: 0,
    terminal: false,
  };

  let lastErr: unknown = null;
  try {
    await _readSseEvents<T>(initialRes, onEvent, state);
  } catch (err) {
    lastErr = err;
  }

  for (let attempt = 0; !state.terminal && state.runId && attempt < 6; attempt++) {
    await new Promise((r) => setTimeout(r, Math.min(4000, 800 * (attempt + 1))));
    try {
      const baseHeaders = await getAuthHeaders();
      const headers = new Headers(baseHeaders);
      if (state.lastEventId > 0) {
        headers.set("Last-Event-ID", String(state.lastEventId));
      }
      const res = await fetch(
        `${BACKEND_URL}/api/runs/${encodeURIComponent(state.runId)}/stream?after_id=${state.lastEventId}`,
        { headers }
      );
      if (!res.ok) {
        if (res.status === 404 || res.status === 401 || res.status === 403) break;
        continue;
      }
      await _readSseEvents<T>(res, onEvent, state);
      lastErr = null;
    } catch (err) {
      lastErr = err;
    }
  }

  if (!state.terminal && lastErr) {
    throw lastErr;
  }
}

export async function listWorkflowRuns(workflowType?: string): Promise<WorkflowRun[]> {
  const q = workflowType ? `?workflow_type=${encodeURIComponent(workflowType)}` : "";
  const res = await apiFetch<{ runs: WorkflowRun[] }>(`/api/runs${q}`);
  return res.runs || [];
}

export async function resumeWorkflowRunStream<T>(
  runId: string,
  onEvent: (event: T) => void,
  afterId = 0
): Promise<void> {
  const baseHeaders = await getAuthHeaders();
  const headers = new Headers(baseHeaders);
  if (afterId > 0) {
    headers.set("Last-Event-ID", String(afterId));
  }
  const res = await fetch(
    `${BACKEND_URL}/api/runs/${encodeURIComponent(runId)}/stream?after_id=${afterId}`,
    { headers }
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(_extractErrorMessage(errText, res.status));
  }
  await _readDurableSseStream<T>(res, onEvent);
}

export async function cancelWorkflowRun(runId: string): Promise<WorkflowRun> {
  const res = await apiFetch<{ run: WorkflowRun }>(`/api/runs/${encodeURIComponent(runId)}/cancel`, {
    method: "POST",
  });
  return res.run;
}

export async function streamPipelineRun(
  onEvent: (event: PipelineEvent) => void,
  channels: string[] = ["tavily", "linkedin", "x"]
): Promise<void> {
  const headers = await getAuthHeaders();
  const res = await fetch(`${BACKEND_URL}/api/jobs/run-pipeline/stream`, {
    method: "POST",
    headers,
    body: JSON.stringify({ channels }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(_extractErrorMessage(errText, res.status));
  }
  await _readDurableSseStream<PipelineEvent>(res, onEvent);
}

export async function streamManualJobSubmission(
  payload: { application_url?: string; jd_url?: string; jd_text?: string },
  onEvent: (event: PipelineEvent) => void
): Promise<void> {
  const headers = await getAuthHeaders();
  const res = await fetch(`${BACKEND_URL}/api/jobs/submit-manual/stream`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(errText || `Manual job analysis failed (${res.status})`);
  }
  await _readDurableSseStream<PipelineEvent>(res, onEvent);
}

export async function uploadResumeFile(
  file: File
): Promise<{ filename: string; text: string; characters: number }> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const formData = new FormData();
  formData.append("file", file);

  const res = await fetch(`${BACKEND_URL}/api/resume/extract`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: formData,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(_extractErrorMessage(errText, res.status));
  }

  return res.json();
}

export async function listResumes(): Promise<ResumeVersion[]> {
  const res = await apiFetch<{ resumes: ResumeVersion[] }>("/api/resumes");
  return res.resumes;
}

export async function createResumeVersion(payload: {
  name: string;
  latex_content?: string;
  extracted_text?: string;
  set_active?: boolean;
  pdf_file?: File;
  tex_file?: File;
}): Promise<ResumeVersion> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const formData = new FormData();
  formData.append("name", payload.name);
  formData.append("latex_content", payload.latex_content || "");
  formData.append("extracted_text", payload.extracted_text || "");
  formData.append("set_active", String(payload.set_active ?? true));
  if (payload.pdf_file) formData.append("pdf_file", payload.pdf_file);
  if (payload.tex_file) formData.append("tex_file", payload.tex_file);

  const res = await fetch(`${BACKEND_URL}/api/resumes`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: formData,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(_extractErrorMessage(errText, res.status));
  }
  const json = (await res.json()) as { resume: ResumeVersion };
  return json.resume;
}

export async function activateResumeVersion(id: string): Promise<ResumeVersion> {
  const res = await apiFetch<{ resume: ResumeVersion }>(`/api/resumes/${id}/activate`, {
    method: "PATCH",
  });
  return res.resume;
}

export async function deleteResumeVersion(id: string): Promise<void> {
  await apiFetch(`/api/resumes/${id}`, { method: "DELETE" });
}

export type RenderCVTheme =
  | "engineeringresumes"
  | "classic"
  | "engineeringclassic"
  | "sb2nov"
  | "harvard";

export interface StructuredEducation {
  institution: string;
  area: string;
  degree: string;
  date: string;
  location: string;
  highlights: string[];
}

export interface StructuredExperience {
  company: string;
  position: string;
  date: string;
  location: string;
  highlights: string[];
}

export interface StructuredProject {
  name: string;
  github_url: string;
  live_url: string;
  tech_stack: string;
  date: string;
  summary: string;
  highlights: string[];
}

export interface StructuredSkillRow {
  label: string;
  details: string;
}

export interface StructuredResumeData {
  name: string;
  headline: string;
  location: string;
  email: string;
  phone: string;
  website: string;
  github_username: string;
  linkedin_username: string;
  extra_links: string[];
  education: StructuredEducation[];
  experience: StructuredExperience[];
  projects: StructuredProject[];
  achievements_and_opensource: string[];
  skills: StructuredSkillRow[];
}

export interface KBProjectItem {
  id: string;
  title: string;
  category: string;
  content: string;
  github_url?: string;
}

export interface MasterResumeResponse {
  has_master_cv: boolean;
  name: string;
  theme: RenderCVTheme;
  data: StructuredResumeData | null;
  pdf_url: string | null;
  extracted_text: string;
  kb_projects: KBProjectItem[];
}

export interface KBResumeAdvice {
  skills_to_add: string[];
  bullet_improvements: string[];
  recommended_projects: StructuredProject[];
}

export async function getMasterResume(): Promise<MasterResumeResponse> {
  return apiFetch("/api/resumes/master");
}

export async function saveMasterResume(payload: {
  name: string;
  theme: RenderCVTheme;
  data: StructuredResumeData;
}): Promise<{ resume: ResumeVersion; page_count: number; theme: RenderCVTheme }> {
  return apiFetch("/api/resumes/master", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function renderRendercvPreview(payload: {
  data: StructuredResumeData;
  theme: RenderCVTheme;
  compact?: boolean;
}): Promise<{ blob: Blob; pageCount: number }> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const res = await fetch(`${BACKEND_URL}/api/resumes/render-preview`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(_extractErrorMessage(errText, res.status));
  }
  const pageCount = Number(res.headers.get("X-Page-Count") || "1") || 1;
  return { blob: await res.blob(), pageCount };
}

export async function prefillMasterResume(
  pdfFile?: File
): Promise<{ data: StructuredResumeData }> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const form = new FormData();
  if (pdfFile) form.append("pdf_file", pdfFile);
  const res = await fetch(`${BACKEND_URL}/api/resumes/prefill-master`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(_extractErrorMessage(errText, res.status));
  }
  return res.json();
}

export async function getResumeKbSuggestions(
  data: StructuredResumeData
): Promise<KBResumeAdvice> {
  return apiFetch("/api/resumes/kb-suggestions", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export interface TailorEvent {
  step: "retrieve" | "edit" | "verify_groundedness" | "compile_a4" | "store" | "complete" | "error" | "cancelled";
  status: string;
  message: string;
  run_id?: string;
  event_id?: number;
  saved_resume?: ResumeVersion;
}

export async function fetchJobResumeSuggestions(
  jobId: string
): Promise<{ suggestions: string[]; low_weight_skills: string[] }> {
  const res = await apiFetch<{ suggestions?: string[]; low_weight_skills?: string[] }>(
    `/api/jobs/${jobId}/resume-suggestions`,
    { method: "POST" }
  );
  return {
    suggestions: res.suggestions || [],
    low_weight_skills: res.low_weight_skills || [],
  };
}

export async function streamTailorResume(
  jobId: string,
  skillsToAdd: string[],
  skillsToRemove: string[],
  onEvent: (event: TailorEvent) => void,
  theme: RenderCVTheme = "engineeringresumes"
): Promise<void> {
  const headers = await getAuthHeaders();
  const res = await fetch(`${BACKEND_URL}/api/jobs/${jobId}/tailor-resume/stream`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      skills_to_add: skillsToAdd,
      skills_to_remove: skillsToRemove,
      theme,
    }),
  });
  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => "");
    throw new Error(_extractErrorMessage(errText, res.status));
  }

  await _readDurableSseStream<TailorEvent>(res, onEvent);
}

export interface GitHubRepo {
  id: number;
  name: string;
  full_name: string;
  html_url: string;
  description: string;
  language: string;
  topics: string[];
  stargazers_count: number;
  forks_count?: number;
  private: boolean;
  updated_at: string;
}

export interface GitHubImportEvent {
  step: "fetch_readme" | "synthesize" | "store_kb" | "complete" | "error" | "cancelled";
  status: string;
  message: string;
  run_id?: string;
  event_id?: number;
  repo?: string;
  item?: import("./supabase").KnowledgeBaseItem;
  saved_items?: import("./supabase").KnowledgeBaseItem[];
}

export async function getGitHubStatus(): Promise<{
  connected: boolean;
  github_username: string;
  has_token: boolean;
  oauth_configured?: boolean;
}> {
  return apiFetch("/api/github/status");
}

export async function getGitHubOAuthUrl(
  redirectUri: string,
  includePrivate = false
): Promise<{ url: string }> {
  return apiFetch(
    `/api/github/oauth/url?redirect_uri=${encodeURIComponent(redirectUri)}&include_private=${includePrivate ? "true" : "false"}`
  );
}

export async function completeGitHubOAuth(
  code: string,
  state: string,
  redirectUri: string
): Promise<{
  connected: boolean;
  github_username: string;
  has_token: boolean;
  repos: GitHubRepo[];
}> {
  return apiFetch("/api/github/oauth/callback", {
    method: "POST",
    body: JSON.stringify({ code, state, redirect_uri: redirectUri }),
  });
}

export async function connectGitHubAndListRepos(payload: {
  github_username?: string;
  github_token?: string;
}): Promise<{
  connected: boolean;
  github_username: string;
  has_token: boolean;
  repos: GitHubRepo[];
}> {
  return apiFetch("/api/github/connect", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function disconnectGitHub(): Promise<void> {
  await apiFetch("/api/github/disconnect", { method: "POST" });
}

export async function streamGitHubImport(
  payload: {
    github_username?: string;
    github_token?: string;
    repos: Array<
      Pick<
        GitHubRepo,
        "full_name" | "name" | "html_url" | "description" | "language" | "topics"
      > & { user_notes: string }
    >;
  },
  onEvent: (event: GitHubImportEvent) => void
): Promise<void> {
  const headers = await getAuthHeaders();
  const res = await fetch(`${BACKEND_URL}/api/github/import/stream`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(_extractErrorMessage(errText, res.status));
  }
  await _readDurableSseStream<GitHubImportEvent>(res, (evt) => {
    onEvent(evt);
    if (evt.step === "error" || evt.step === "cancelled" || evt.status === "error") {
      throw new Error(evt.message || "GitHub project import failed");
    }
  });
}

export interface KeyFieldStatus {
  configured: boolean;
  server_fallback: boolean;
  masked: string;
}

export interface UserKeysStatus {
  permanent_digest_hour_utc: number;
  permanent_digest_minute_utc?: number;
  groq_model: string;
  email_provider: "smtp" | "resend";
  smtp_email: string;
  from_email: string;
  upstash_vector_rest_url: string;
  s3_endpoint_url?: string;
  s3_bucket?: string;
  s3_region?: string;
  keys: {
    groq_api_key: KeyFieldStatus;
    tavily_api_key: KeyFieldStatus;
    voyage_api_key: KeyFieldStatus;
    apify_api_token: KeyFieldStatus;
    upstash_vector_rest_token: KeyFieldStatus;
    smtp_app_password: KeyFieldStatus;
    resend_api_key: KeyFieldStatus;
    s3_access_key_id?: KeyFieldStatus;
    s3_secret_access_key?: KeyFieldStatus;
  };
  updated_at: string | null;
}

export interface UserKeysUpdatePayload {
  groq_api_key?: string;
  groq_model?: string;
  tavily_api_key?: string;
  voyage_api_key?: string;
  apify_api_token?: string;
  upstash_vector_rest_url?: string;
  upstash_vector_rest_token?: string;
  email_provider?: "smtp" | "resend";
  smtp_email?: string;
  smtp_app_password?: string;
  resend_api_key?: string;
  from_email?: string;
  s3_endpoint_url?: string;
  s3_bucket?: string;
  s3_region?: string;
  s3_access_key_id?: string;
  s3_secret_access_key?: string;
}

export async function getUserKeys(): Promise<UserKeysStatus> {
  return apiFetch("/api/keys");
}

export async function saveUserKeys(
  payload: UserKeysUpdatePayload
): Promise<UserKeysStatus> {
  return apiFetch("/api/keys", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function clearUserKey(keyName: string): Promise<UserKeysStatus> {
  return apiFetch(`/api/keys/${encodeURIComponent(keyName)}`, {
    method: "DELETE",
  });
}

export interface GroqModelOption {
  id: string;
  label: string;
  tag: string;
  summary: string;
  higher_limit: boolean;
  context_window: number;
}

export async function fetchGroqModels(groqApiKey?: string): Promise<{
  models: GroqModelOption[];
  recommended_model: string;
}> {
  const cleanKey = (groqApiKey || "").trim();
  return apiFetch("/api/keys/groq-models", {
    method: "POST",
    body: JSON.stringify({ groq_api_key: cleanKey }),
  });
}

export type KeyTestProvider =
  | "groq"
  | "apify"
  | "tavily"
  | "voyage"
  | "upstash"
  | "resend"
  | "s3";

export interface KeyTestPayload {
  provider: KeyTestProvider;
  groq_api_key?: string;
  groq_model?: string;
  apify_api_token?: string;
  tavily_api_key?: string;
  voyage_api_key?: string;
  upstash_vector_rest_url?: string;
  upstash_vector_rest_token?: string;
  resend_api_key?: string;
  from_email?: string;
  test_to_email?: string;
  s3_endpoint_url?: string;
  s3_bucket?: string;
  s3_region?: string;
  s3_access_key_id?: string;
  s3_secret_access_key?: string;
}

export interface KeyTestResponse {
  ok: boolean;
  provider: string;
  message: string;
  models?: GroqModelOption[];
  recommended_model?: string;
}

export async function testUserKey(payload: KeyTestPayload): Promise<KeyTestResponse> {
  return apiFetch("/api/keys/test", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

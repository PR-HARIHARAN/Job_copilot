import { supabase, type ResumeVersion } from "./supabase";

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
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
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
  job_match_id: string;
  action: "set_status" | "save_answer";
  detail: string;
  payload: { status?: string; question?: string; answer?: string };
}

export interface CopilotEvent {
  type: "node" | "tool" | "focus" | "token" | "proposal" | "done" | "error";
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
  error?: string;
}

export async function streamWorkspaceCopilot(
  message: string, jobId: string | null, conversationId: string,
  onEvent: (event: CopilotEvent) => void
): Promise<void> {
  const headers = await getAuthHeaders();
  const response = await fetch(`${BACKEND_URL}/api/copilot/stream`, {
    method: "POST", headers, body: JSON.stringify({message, job_match_id: jobId, conversation_id: conversationId}),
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

export async function resolveCopilotProposal(id: string, approve: boolean): Promise<void> {
  await apiFetch(`/api/copilot/proposals/${encodeURIComponent(id)}/resolve`, {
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
  step: "plan" | "discover" | "extract" | "filter" | "analyze" | "email" | "complete" | "error";
  status: string;
  message: string;
  company?: string;
  company_verified?: boolean;
  posting_year?: string;
  experience_matches?: boolean;
  jobs_found?: number;
  email_status?: string;
  job_id?: string | null;
  job?: import("./supabase").JobMatch | null;
}

async function _readSseEvents<T>(res: Response, onEvent: (event: T) => void): Promise<void> {
  if (!res.body) {
    throw new Error(`Stream response missing body (${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n\n");
    buffer = lines.pop() || "";

    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      const jsonStr = line.slice(6).trim();
      if (!jsonStr) continue;
      try {
        onEvent(JSON.parse(jsonStr) as T);
      } catch (e) {
        if (e instanceof SyntaxError) continue;
        throw e;
      }
    }
  }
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
  await _readSseEvents<PipelineEvent>(res, onEvent);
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
  await _readSseEvents<PipelineEvent>(res, onEvent);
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
    throw new Error(errText || `Resume extraction failed (${res.status})`);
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
  step: "retrieve" | "edit" | "verify_groundedness" | "compile_a4" | "store" | "complete" | "error";
  status: string;
  message: string;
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

  await _readSseEvents<TailorEvent>(res, onEvent);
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
  private: boolean;
  updated_at: string;
}

export interface GitHubImportEvent {
  step: "fetch_readme" | "synthesize" | "store_kb" | "complete" | "error";
  status: string;
  message: string;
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
  redirectUri: string
): Promise<{ url: string }> {
  return apiFetch(
    `/api/github/oauth/url?redirect_uri=${encodeURIComponent(redirectUri)}`
  );
}

export async function completeGitHubOAuth(
  code: string,
  redirectUri: string
): Promise<{
  connected: boolean;
  github_username: string;
  has_token: boolean;
  repos: GitHubRepo[];
}> {
  return apiFetch("/api/github/oauth/callback", {
    method: "POST",
    body: JSON.stringify({ code, redirect_uri: redirectUri }),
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
  await _readSseEvents<GitHubImportEvent>(res, (evt) => {
    onEvent(evt);
    if (evt.step === "error" || evt.status === "error") {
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

const GROQ_GUIDANCE_CLIENT: Record<
  string,
  { label: string; tag: string; summary: string; higher_limit: boolean; priority: number }
> = {
  "llama-3.1-8b-instant": {
    label: "Llama 3.1 8B Instant",
    tag: "Highest Free Limit",
    summary: "Fastest replies with the most generous daily request allowance on Groq.",
    higher_limit: true,
    priority: 1,
  },
  "openai/gpt-oss-20b": {
    label: "OpenAI GPT-OSS 20B",
    tag: "Higher Free Limit · Recommended",
    summary: "Lighter & faster — uses fewer tokens per turn so you avoid limit errors on free tier.",
    higher_limit: true,
    priority: 2,
  },
  "qwen/qwen3.8-27b": {
    label: "Qwen 3.8 27B",
    tag: "Higher Throughput",
    summary: "Fast compact reasoning model with strong structured output for job workflows.",
    higher_limit: true,
    priority: 3,
  },
  "qwen/qwen3-32b": {
    label: "Qwen 3 32B",
    tag: "High Request Limit",
    summary: "Fast 32B reasoning model with generous RPM limits.",
    higher_limit: true,
    priority: 4,
  },
  "meta-llama/llama-4-scout-17b-16e-instruct": {
    label: "Llama 4 Scout 17B",
    tag: "Higher TPM",
    summary: "Fast modern Llama 4 model with generous token throughput.",
    higher_limit: true,
    priority: 5,
  },
  "allam-2-7b": {
    label: "ALLaM 2 7B",
    tag: "Compact 7B",
    summary: "Lightweight 7B model with fast responses.",
    higher_limit: true,
    priority: 6,
  },
  "llama-3.3-70b-versatile": {
    label: "Llama 3.3 70B Versatile",
    tag: "Balanced",
    summary: "Strong writing and structured output across everyday job workflows.",
    higher_limit: false,
    priority: 7,
  },
  "openai/gpt-oss-120b": {
    label: "OpenAI GPT-OSS 120B",
    tag: "Best Quality",
    summary: "Deepest reasoning for tricky resumes & tailored answers (~8K TPM free limit).",
    higher_limit: false,
    priority: 8,
  },
};

const NON_CHAT_GROQ_TOKENS = ["whisper", "tts", "playai", "orpheus", "guard", "safeguard", "prompt-guard"];

async function _fetchGroqModelsDirect(cleanKey: string): Promise<{
  models: GroqModelOption[];
  recommended_model: string;
}> {
  const resp = await fetch("https://api.groq.com/openai/v1/models", {
    headers: { Authorization: `Bearer ${cleanKey}` },
  });
  if (resp.status === 401 || resp.status === 403) {
    throw new Error("Groq rejected this API key. Check that you copied the full gsk_... key.");
  }
  if (!resp.ok) {
    throw new Error(`Could not load models from Groq (HTTP ${resp.status}).`);
  }
  const body = (await resp.json()) as {
    data?: Array<{ id?: string; active?: boolean; owned_by?: string; context_window?: number }>;
  };
  const ranked: Array<GroqModelOption & { _priority: number }> = [];
  for (const item of body.data || []) {
    if (item.active === false) continue;
    const id = (item.id || "").trim();
    if (!id) continue;
    const lower = id.toLowerCase();
    if (NON_CHAT_GROQ_TOKENS.some((tok) => lower.includes(tok))) continue;
    const guide = GROQ_GUIDANCE_CLIENT[id];
    const ctx = Number(item.context_window || 0);
    const higher = guide
      ? guide.higher_limit
      : lower.includes("7b") ||
        lower.includes("8b") ||
        lower.includes("20b") ||
        lower.includes("27b") ||
        lower.includes("32b") ||
        lower.includes("scout");
    ranked.push({
      id,
      label: guide?.label || id,
      tag: guide?.tag || (higher ? "Higher Throughput" : "Available"),
      summary:
        guide?.summary ||
        `Context window: ${ctx.toLocaleString()} tokens · Provider: ${item.owned_by || "Groq"}.`,
      higher_limit: higher,
      context_window: ctx,
      _priority: guide?.priority ?? (higher ? 10 : 20),
    });
  }
  ranked.sort((a, b) => a._priority - b._priority || a.id.localeCompare(b.id));
  const models: GroqModelOption[] = ranked.map(({ _priority: _ignored, ...rest }) => rest);
  const recommended =
    models.find((m) => m.higher_limit)?.id || models[0]?.id || "openai/gpt-oss-120b";
  return { models, recommended_model: recommended };
}

export async function fetchGroqModels(groqApiKey?: string): Promise<{
  models: GroqModelOption[];
  recommended_model: string;
}> {
  const cleanKey = (groqApiKey || "").trim();
  try {
    return await apiFetch("/api/keys/groq-models", {
      method: "POST",
      body: JSON.stringify({ groq_api_key: cleanKey }),
    });
  } catch (err) {
    // Fallback directly to Groq browser CORS API if backend hasn't deployed /api/keys/groq-models yet
    if (cleanKey) {
      return _fetchGroqModelsDirect(cleanKey);
    }
    throw err;
  }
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
  try {
    return await apiFetch("/api/keys/test", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  } catch (err) {
    // Graceful direct Groq fallback if backend lacks /api/keys/test
    if (payload.provider === "groq" && payload.groq_api_key?.trim()) {
      const cleanKey = payload.groq_api_key.trim();
      const info = await _fetchGroqModelsDirect(cleanKey);
      const selected = payload.groq_model?.trim() || info.recommended_model;
      const chatResp = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cleanKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: selected,
          messages: [{ role: "user", content: "Reply with OK" }],
          max_tokens: 4,
          temperature: 0,
        }),
      });
      if (!chatResp.ok) {
        const text = await chatResp.text().catch(() => "");
        return {
          ok: false,
          provider: "groq",
          message: _extractErrorMessage(text, chatResp.status),
          models: info.models,
          recommended_model: info.recommended_model,
        };
      }
      return {
        ok: true,
        provider: "groq",
        message: `Working! Verified Groq key and tested ${selected} (${info.models.length} models ready).`,
        models: info.models,
        recommended_model: info.recommended_model,
      };
    }
    throw err;
  }
}

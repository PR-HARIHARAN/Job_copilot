import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://placeholder.supabase.co";
const supabaseAnonKey =
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  "placeholder-anon-key";

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    flowType: "pkce",
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

export type JobStatus =
  | "new"
  | "saved"
  | "ready_to_apply"
  | "applied"
  | "shortlisted"
  | "interview"
  | "offer"
  | "closed"
  | "rejected";

export interface JobMatch {
  id: string;
  user_id: string;
  url: string;
  source_ats: "greenhouse" | "lever" | "ashby" | "other";
  source_only?: boolean;
  discovery_source_url?: string | null;
  company: string;
  title: string;
  compensation: string;
  compensation_confidence?: "verified" | "estimated" | "unknown";
  why_match?: string;
  dealbreaker_reasons?: string[];
  jd_markdown: string;
  match_score: number;
  missing_keywords: string[];
  resume_suggestions?: string[] | { suggestions: string[]; low_weight_skills?: string[] };
  summary: string;
  status: JobStatus;
  applied_at: string | null;
  notes: string;
  created_at: string;
}

export interface ApplicationAnswer {
  id: string;
  job_match_id: string;
  user_id: string;
  question: string;
  draft_answer: string;
  final_answer: string;
  updated_at: string;
}

export interface ChatMessage {
  id: string;
  job_match_id: string;
  user_id: string;
  role: "user" | "assistant";
  content: string;
  created_at: string;
}

export interface KnowledgeBaseItem {
  id: string;
  title: string;
  category: "project" | "story" | "skill" | "failure";
  content: string;
  created_at: string;
  embedded: boolean;
}

export interface UserProfile {
  user_id: string;
  email: string;
  target_roles: string[];
  preferred_locations?: string[];
  years_experience: number;
  min_compensation: string;
  resume_text: string;
  email_hour_utc: number;
  onboarding_completed: boolean;
  updated_at: string;
}

export interface ResumeVersion {
  has_pdf?: boolean;
  id: string;
  user_id: string;
  job_match_id?: string | null;
  source_resume_id?: string | null;
  review_status?: "draft" | "needs_review" | "approved" | "rejected";
  change_set?: Array<{ section: string; before: string; after: string; evidence: string; confidence: string }>;
  approved_at?: string | null;
  name: string;
  pdf_storage_path: string | null;
  tex_storage_path: string | null;
  pdf_url?: string | null;
  latex_content: string;
  extracted_text: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface DigestLog {
  id: string;
  user_id: string;
  jobs_found: number;
  email_status: string;
  sent_at: string;
}

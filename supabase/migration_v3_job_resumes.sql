-- Run this in Supabase SQL Editor to map tailored resumes to job sessions & cache resume suggestions

alter table public.resumes
  add column if not exists job_match_id uuid references public.job_matches(id) on delete set null;

create index if not exists resumes_job_match_idx
  on public.resumes (job_match_id);

alter table public.job_matches
  add column if not exists resume_suggestions jsonb not null default '[]'::jsonb;

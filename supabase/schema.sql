-- Enable pgvector extension
create extension if not exists vector;

-- 1. user_profiles
create table if not exists public.user_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null default '',
  target_roles text[] not null default '{}',
  preferred_locations text[] not null default '{}',
  years_experience int not null default 0,
  min_compensation text not null default '',
  resume_text text not null default '',
  email_hour_utc int not null default 3,
  onboarding_completed boolean not null default false,
  github_username text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.user_profiles enable row level security;

create policy "Users can view own profile"
  on public.user_profiles for select
  using (auth.uid() = user_id);

create policy "Users can insert own profile"
  on public.user_profiles for insert
  with check (auth.uid() = user_id);

create policy "Users can update own profile"
  on public.user_profiles for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 2. knowledge_base_items
create table if not exists public.knowledge_base_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  category text not null check (category in ('project', 'story', 'skill', 'failure')),
  content text not null,
  embedding vector(512),
  created_at timestamptz not null default now()
);

alter table public.knowledge_base_items enable row level security;

create policy "Users can manage own KB items"
  on public.knowledge_base_items for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create index if not exists kb_items_embedding_hnsw_idx
  on public.knowledge_base_items
  using hnsw (embedding vector_cosine_ops);

create index if not exists kb_items_user_id_idx
  on public.knowledge_base_items (user_id);

-- RPC function for semantic similarity search
create or replace function public.match_kb_chunks(
  query_embedding vector(512),
  match_user_id uuid,
  match_count int default 3
)
returns table (
  id uuid,
  title text,
  category text,
  content text,
  similarity float
)
language sql stable
as $$
  select
    kb.id,
    kb.title,
    kb.category,
    kb.content,
    1 - (kb.embedding <=> query_embedding) as similarity
  from public.knowledge_base_items kb
  where kb.user_id = match_user_id
    and kb.embedding is not null
  order by kb.embedding <=> query_embedding
  limit match_count;
$$;

-- 3. job_matches
create table if not exists public.job_matches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  url text not null,
  source_ats text not null default 'other' check (source_ats in ('greenhouse', 'lever', 'ashby', 'other')),
  company text not null default '',
  title text not null default '',
  compensation text not null default '',
  jd_markdown text not null default '',
  match_score int not null default 0 check (match_score >= 0 and match_score <= 100),
  missing_keywords text[] not null default '{}',
  resume_suggestions jsonb not null default '[]'::jsonb,
  summary text not null default '',
  status text not null default 'new' check (status in ('new', 'saved', 'applied', 'shortlisted', 'interview', 'rejected')),
  applied_at timestamptz,
  notes text not null default '',
  created_at timestamptz not null default now(),
  unique (user_id, url)
);

alter table public.job_matches enable row level security;

create policy "Users can manage own job matches"
  on public.job_matches for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create index if not exists job_matches_user_created_idx
  on public.job_matches (user_id, created_at desc);

-- 4. application_answers
create table if not exists public.application_answers (
  id uuid primary key default gen_random_uuid(),
  job_match_id uuid not null references public.job_matches(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  question text not null,
  draft_answer text not null default '',
  final_answer text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.application_answers enable row level security;

create policy "Users can manage own application answers"
  on public.application_answers for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create index if not exists app_answers_job_idx
  on public.application_answers (job_match_id);

-- 5. chat_messages
create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  job_match_id uuid not null references public.job_matches(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  created_at timestamptz not null default now()
);

alter table public.chat_messages enable row level security;

create policy "Users can manage own chat messages"
  on public.chat_messages for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create index if not exists chat_messages_job_created_idx
  on public.chat_messages (job_match_id, created_at asc);

-- 6. digest_logs
create table if not exists public.digest_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  jobs_found int not null default 0,
  email_status text not null default 'pending',
  sent_at timestamptz not null default now()
);

alter table public.digest_logs enable row level security;

create policy "Users can view own digest logs"
  on public.digest_logs for select
  using (auth.uid() = user_id);

create policy "Users can insert own digest logs"
  on public.digest_logs for insert
  with check (auth.uid() = user_id);

-- 7. resumes (multi-resume versions backed by Supabase Storage bucket 'resumes')
create table if not exists public.resumes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  job_match_id uuid references public.job_matches(id) on delete set null,
  name text not null default 'Untitled Resume',
  pdf_storage_path text,
  tex_storage_path text,
  latex_content text not null default '',
  extracted_text text not null default '',
  is_active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.resumes enable row level security;

create policy "Users can manage own resumes"
  on public.resumes for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create index if not exists resumes_user_active_idx
  on public.resumes (user_id, is_active desc, created_at desc);

-- 8. user_api_keys (encrypted per-user BYOK API keys & email settings)
create table if not exists public.user_api_keys (
  user_id uuid primary key references auth.users(id) on delete cascade,
  groq_api_key_enc text not null default '',
  groq_model text not null default 'openai/gpt-oss-120b',
  tavily_api_key_enc text not null default '',
  voyage_api_key_enc text not null default '',
  apify_api_token_enc text not null default '',
  upstash_vector_rest_url text not null default '',
  upstash_vector_rest_token_enc text not null default '',
  email_provider text not null default 'smtp' check (email_provider in ('smtp', 'resend')),
  smtp_email text not null default '',
  smtp_app_password_enc text not null default '',
  resend_api_key_enc text not null default '',
  from_email text not null default '',
  s3_endpoint_url text not null default '',
  s3_bucket text not null default '',
  s3_region text not null default 'auto',
  s3_access_key_id_enc text not null default '',
  s3_secret_access_key_enc text not null default '',
  github_token_enc text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.user_api_keys enable row level security;

create policy "Users can view own API key metadata"
  on public.user_api_keys for select
  using (auth.uid() = user_id);

create policy "Users can insert own API keys"
  on public.user_api_keys for insert
  with check (auth.uid() = user_id);

create policy "Users can update own API keys"
  on public.user_api_keys for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "Users can delete own API keys"
  on public.user_api_keys for delete
  using (auth.uid() = user_id);

revoke all on public.user_api_keys from anon;
revoke select, insert, update on public.user_api_keys from authenticated;

grant select (
  user_id,
  groq_model,
  upstash_vector_rest_url,
  email_provider,
  smtp_email,
  from_email,
  s3_endpoint_url,
  s3_bucket,
  s3_region,
  updated_at
) on public.user_api_keys to authenticated;

create or replace view public.user_api_key_metadata
with (security_invoker = true) as
select
  user_id,
  groq_model,
  upstash_vector_rest_url,
  email_provider,
  smtp_email,
  from_email,
  s3_endpoint_url,
  s3_bucket,
  s3_region,
  updated_at
from public.user_api_keys;

grant select on public.user_api_key_metadata to authenticated;

-- 9. github_oauth_states (single-use cryptographic state for OAuth CSRF prevention)
create table if not exists public.github_oauth_states (
  state text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  redirect_uri text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists github_oauth_states_expires_idx
  on public.github_oauth_states (expires_at);

alter table public.github_oauth_states enable row level security;
revoke all on public.github_oauth_states from public, anon, authenticated;
grant all on public.github_oauth_states to service_role;

-- 10. Child table job_match_id ownership trigger
create or replace function public.enforce_job_match_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.job_match_id is not null then
    if not exists (
      select 1
      from public.job_matches jm
      where jm.id = new.job_match_id
        and jm.user_id = new.user_id
    ) then
      raise exception 'job_match_id does not belong to user_id';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_application_answers_owner on public.application_answers;
create trigger trg_application_answers_owner
  before insert or update on public.application_answers
  for each row execute function public.enforce_job_match_owner();

drop trigger if exists trg_chat_messages_owner on public.chat_messages;
create trigger trg_chat_messages_owner
  before insert or update on public.chat_messages
  for each row execute function public.enforce_job_match_owner();

drop trigger if exists trg_resumes_owner on public.resumes;
create trigger trg_resumes_owner
  before insert or update on public.resumes
  for each row execute function public.enforce_job_match_owner();

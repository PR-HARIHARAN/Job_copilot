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

create unique index if not exists app_answers_job_question_uidx
  on public.application_answers (user_id, job_match_id, md5(lower(trim(question))));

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
  run_id uuid,
  idempotency_key text not null default '',
  jobs_found int not null default 0,
  email_status text not null default 'pending',
  sent_at timestamptz not null default now()
);

create unique index if not exists digest_logs_user_idemp_sent_idx
  on public.digest_logs (user_id, idempotency_key)
  where idempotency_key <> '' and email_status like 'sent%';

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
  run_id uuid,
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

create unique index if not exists resumes_user_run_unique_idx
  on public.resumes (user_id, run_id)
  where run_id is not null;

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

-- 11. Durable workflow run queue, persisted SSE event log, lease claim RPC
create table if not exists public.workflow_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  workflow_type text not null check (
    workflow_type in ('daily_pipeline', 'manual_job', 'github_import', 'tailor_resume')
  ),
  status text not null default 'queued' check (
    status in ('queued', 'running', 'succeeded', 'failed', 'cancelled')
  ),
  idempotency_key text not null default '',
  active_dedup_key text not null default '',
  trigger_source text not null default 'user' check (trigger_source in ('user', 'cron')),
  payload jsonb not null default '{}'::jsonb,
  result jsonb not null default '{}'::jsonb,
  error text not null default '',
  attempt_count int not null default 0,
  max_attempts int not null default 3,
  lease_owner text not null default '',
  leased_until timestamptz,
  heartbeat_at timestamptz,
  deadline_at timestamptz not null default (now() + interval '15 minutes'),
  cancel_requested boolean not null default false,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists workflow_runs_active_unique_idx
  on public.workflow_runs (user_id, active_dedup_key)
  where status in ('queued', 'running') and active_dedup_key <> '';

create unique index if not exists workflow_runs_idempotency_idx
  on public.workflow_runs (user_id, workflow_type, idempotency_key)
  where status <> 'cancelled' and idempotency_key <> '';

create index if not exists workflow_runs_claim_idx
  on public.workflow_runs (status, leased_until, created_at asc);

create index if not exists workflow_runs_user_created_idx
  on public.workflow_runs (user_id, created_at desc);

alter table public.workflow_runs enable row level security;
create policy "Users can view own workflow runs"
  on public.workflow_runs for select using (auth.uid() = user_id);
revoke insert, update, delete on public.workflow_runs from public, anon, authenticated;
grant all on public.workflow_runs to service_role;

create table if not exists public.workflow_run_events (
  id bigint generated always as identity primary key,
  run_id uuid not null references public.workflow_runs(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  event_type text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists workflow_run_events_run_cursor_idx
  on public.workflow_run_events (run_id, id asc);

alter table public.workflow_run_events enable row level security;
create policy "Users can view own workflow run events"
  on public.workflow_run_events for select using (auth.uid() = user_id);
revoke insert, update, delete on public.workflow_run_events from public, anon, authenticated;
grant all on public.workflow_run_events to service_role;

create or replace function public.append_workflow_run_event(
  p_run_id uuid,
  p_user_id uuid,
  p_event_type text,
  p_payload jsonb,
  p_max_events int default 200
)
returns table (
  id bigint,
  run_id uuid,
  user_id uuid,
  event_type text,
  payload jsonb,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_keep int := greatest(coalesce(p_max_events, 200), 20);
  v_row public.workflow_run_events%rowtype;
begin
  insert into public.workflow_run_events (run_id, user_id, event_type, payload)
  values (p_run_id, p_user_id, p_event_type, coalesce(p_payload, '{}'::jsonb))
  returning * into v_row;

  delete from public.workflow_run_events ev
  where ev.run_id = p_run_id
    and ev.id < (
      select sub.id
      from public.workflow_run_events sub
      where sub.run_id = p_run_id
      order by sub.id desc
      offset (v_keep - 1)
      limit 1
    );

  return query select v_row.id, v_row.run_id, v_row.user_id, v_row.event_type, v_row.payload, v_row.created_at;
end;
$$;

revoke all on function public.append_workflow_run_event(uuid, uuid, text, jsonb, int) from public, anon, authenticated;
grant execute on function public.append_workflow_run_event(uuid, uuid, text, jsonb, int) to service_role;

create or replace function public.claim_next_workflow_run(
  p_worker_id text,
  p_lease_seconds int default 60
)
returns setof public.workflow_runs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run_id uuid;
  v_lease int := greatest(coalesce(p_lease_seconds, 60), 15);
  v_expired record;
begin
  for v_expired in
    select r.id, r.user_id, r.deadline_at
    from public.workflow_runs r
    where (
      (r.status = 'running' and r.leased_until is not null and r.leased_until <= now()
        and (r.attempt_count >= r.max_attempts or r.deadline_at <= now()))
      or (r.status in ('queued', 'running') and r.deadline_at <= now())
    )
    for update skip locked
  loop
    update public.workflow_runs
    set
      status = 'failed',
      error = case
        when v_expired.deadline_at <= now()
          then 'Run exceeded execution deadline before completing.'
        else 'Run exhausted maximum retry attempts after worker interruption.'
      end,
      leased_until = null,
      finished_at = now(),
      updated_at = now()
    where id = v_expired.id;

    perform public.append_workflow_run_event(
      v_expired.id,
      v_expired.user_id,
      'error',
      jsonb_build_object(
        'step', 'error',
        'status', 'error',
        'run_id', v_expired.id::text,
        'message', case
          when v_expired.deadline_at <= now()
            then 'Run exceeded execution deadline before completing.'
          else 'Run exhausted maximum retry attempts after worker interruption.'
        end
      ),
      200
    );
  end loop;

  select r.id into v_run_id
  from public.workflow_runs r
  where not r.cancel_requested
    and r.deadline_at > now()
    and (
      r.status = 'queued'
      or (
        r.status = 'running'
        and (r.leased_until is null or r.leased_until <= now())
        and r.attempt_count < r.max_attempts
      )
    )
  order by
    case when r.status = 'running' then 0 else 1 end,
    r.created_at asc
  limit 1
  for update skip locked;

  if v_run_id is null then
    return;
  end if;

  return query
  update public.workflow_runs
  set
    status = 'running',
    attempt_count = attempt_count + 1,
    lease_owner = p_worker_id,
    leased_until = now() + make_interval(secs => v_lease),
    heartbeat_at = now(),
    started_at = coalesce(started_at, now()),
    updated_at = now()
  where id = v_run_id
  returning *;
end;
$$;

revoke all on function public.claim_next_workflow_run(text, int) from public, anon, authenticated;
grant execute on function public.claim_next_workflow_run(text, int) to service_role;

-- 12. Schema migration tracking and composite query indexes (v9)
create table if not exists public.schema_migrations (
  version text primary key,
  filename text not null,
  checksum text not null default '',
  applied_at timestamptz not null default now()
);

alter table public.schema_migrations enable row level security;
revoke all on public.schema_migrations from public, anon, authenticated;
grant all on public.schema_migrations to service_role;

create index if not exists job_matches_user_status_created_idx
  on public.job_matches (user_id, status, created_at desc);

create index if not exists job_matches_user_ats_created_idx
  on public.job_matches (user_id, source_ats, created_at desc);

create index if not exists job_matches_user_score_created_idx
  on public.job_matches (user_id, match_score desc, created_at desc);

create index if not exists app_answers_user_job_idx
  on public.application_answers (user_id, job_match_id, updated_at desc);

create index if not exists chat_messages_user_job_created_idx
  on public.chat_messages (user_id, job_match_id, created_at asc);

create index if not exists digest_logs_user_sent_idx
  on public.digest_logs (user_id, sent_at desc);

create index if not exists resumes_user_job_created_idx
  on public.resumes (user_id, job_match_id, created_at desc);

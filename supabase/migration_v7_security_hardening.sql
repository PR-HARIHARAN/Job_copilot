-- Migration v7: Checkpoint 1 Security Hardening (P0)
-- 1. Encrypt GitHub tokens in user_api_keys (github_token_enc) and drop plaintext user_profiles.github_token
--    PREREQUISITE: Run `cd backend && uv run python scripts/migrate_github_tokens.py` first if users have legacy plaintext tokens.
-- 2. Restrict browser (anon/authenticated) access to encrypted *_enc columns on public.user_api_keys.
-- 3. Add single-use server-side GitHub OAuth state table (public.github_oauth_states).
-- 4. Add trigger enforcing job_match_id ownership on child tables (defense in depth alongside RLS).

-- 1. Encrypted GitHub token column in user_api_keys
alter table public.user_api_keys
  add column if not exists github_token_enc text not null default '';

-- 2. Restrict browser-role access to secret *_enc columns on user_api_keys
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

-- 3. Single-use GitHub OAuth state storage (service_role only)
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

-- 4. Cross-tenant foreign-key ownership check for child tables referencing job_matches(id)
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

do $$
begin
  if to_regclass('public.copilot_proposals') is not null then
    drop trigger if exists trg_copilot_proposals_owner on public.copilot_proposals;
    create trigger trg_copilot_proposals_owner
      before insert or update on public.copilot_proposals
      for each row execute function public.enforce_job_match_owner();
  end if;

  if to_regclass('public.copilot_messages') is not null then
    drop trigger if exists trg_copilot_messages_owner on public.copilot_messages;
    create trigger trg_copilot_messages_owner
      before insert or update on public.copilot_messages
      for each row execute function public.enforce_job_match_owner();
  end if;

  if to_regclass('public.copilot_conversations') is not null then
    drop trigger if exists trg_copilot_conversations_owner on public.copilot_conversations;
    create trigger trg_copilot_conversations_owner
      before insert or update on public.copilot_conversations
      for each row execute function public.enforce_job_match_owner();
  end if;
end $$;

-- 5. Remove legacy plaintext GitHub OAuth token column from user_profiles
alter table public.user_profiles
  drop column if exists github_token;

-- Rollback instructions (run manually only if reverting v7):
-- alter table public.user_profiles add column if not exists github_token text not null default '';
-- drop trigger if exists trg_copilot_conversations_owner on public.copilot_conversations;
-- drop trigger if exists trg_copilot_messages_owner on public.copilot_messages;
-- drop trigger if exists trg_copilot_proposals_owner on public.copilot_proposals;
-- drop trigger if exists trg_resumes_owner on public.resumes;
-- drop trigger if exists trg_chat_messages_owner on public.chat_messages;
-- drop trigger if exists trg_application_answers_owner on public.application_answers;
-- drop function if exists public.enforce_job_match_owner();
-- drop table if exists public.github_oauth_states;
-- drop view if exists public.user_api_key_metadata;
-- grant select, insert, update on public.user_api_keys to authenticated;
-- alter table public.user_api_keys drop column if exists github_token_enc;

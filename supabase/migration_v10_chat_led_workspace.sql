-- Migration v10: Chat-led workspace (masterplan.md)
-- Adds default workspace conversation, typed turn cards, Picks explainability,
-- resume change-set review metadata, application packets, application events,
-- and structured search_preferences.

-- 1. Default workspace conversation & typed message cards
alter table public.copilot_conversations
  add column if not exists is_default boolean not null default false;

create unique index if not exists copilot_conversations_user_default_idx
  on public.copilot_conversations (user_id)
  where is_default = true;

alter table public.copilot_messages
  add column if not exists turn_id uuid;
alter table public.copilot_messages
  add column if not exists message_type text not null default 'text';
alter table public.copilot_messages
  add column if not exists artifact_refs jsonb not null default '[]'::jsonb;
alter table public.copilot_messages
  add column if not exists sequence bigint not null default 0;

create index if not exists copilot_messages_turn_seq_idx
  on public.copilot_messages (conversation_id, sequence asc, created_at asc);

-- 2. Job match explainability & expanded tracker stages
alter table public.job_matches
  add column if not exists why_match text not null default '';
alter table public.job_matches
  add column if not exists dealbreaker_reasons text[] not null default '{}';
alter table public.job_matches
  add column if not exists compensation_confidence text not null default 'unknown';
alter table public.job_matches
  add column if not exists discovered_at timestamptz not null default now();

alter table public.job_matches drop constraint if exists job_matches_status_check;
alter table public.job_matches
  add constraint job_matches_status_check
  check (status in ('new', 'saved', 'ready_to_apply', 'applied', 'shortlisted', 'interview', 'offer', 'closed', 'rejected'));

alter table public.job_matches drop constraint if exists job_matches_comp_conf_check;
alter table public.job_matches
  add constraint job_matches_comp_conf_check
  check (compensation_confidence in ('verified', 'estimated', 'unknown'));

-- 3. Resume provenance, change-set, and review status
alter table public.resumes
  add column if not exists source_resume_id uuid references public.resumes(id) on delete set null;
alter table public.resumes
  add column if not exists review_status text not null default 'approved';
alter table public.resumes
  add column if not exists change_set jsonb not null default '[]'::jsonb;
alter table public.resumes
  add column if not exists approved_at timestamptz;

alter table public.resumes drop constraint if exists resumes_review_status_check;
alter table public.resumes
  add constraint resumes_review_status_check
  check (review_status in ('draft', 'needs_review', 'approved', 'rejected'));

-- 4. Structured search preferences (dealbreakers, work type, joining time, exclusions)
alter table public.user_profiles
  add column if not exists search_preferences jsonb not null default '{}'::jsonb;

-- 5. Application packets (reviewable, hash-locked submission materials)
create table if not exists public.application_packets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  job_match_id uuid not null references public.job_matches(id) on delete cascade,
  resume_id uuid references public.resumes(id) on delete set null,
  answers_snapshot jsonb not null default '[]'::jsonb,
  destination_url text not null default '',
  packet_hash text not null,
  status text not null default 'draft' check (
    status in ('draft', 'ready', 'submitted', 'needs_follow_up', 'not_submitted')
  ),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists application_packets_user_job_idx
  on public.application_packets (user_id, job_match_id, updated_at desc);

alter table public.application_packets enable row level security;
drop policy if exists "Users can view own application packets" on public.application_packets;
create policy "Users can view own application packets"
  on public.application_packets for select using (auth.uid() = user_id);
revoke insert, update, delete on public.application_packets from public, anon, authenticated;
grant all on public.application_packets to service_role;

drop trigger if exists trg_application_packets_owner on public.application_packets;
create trigger trg_application_packets_owner
  before insert or update on public.application_packets
  for each row execute function public.enforce_job_match_owner();

-- 6. Application outcome & stage provenance log
create table if not exists public.application_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  job_match_id uuid not null references public.job_matches(id) on delete cascade,
  packet_id uuid references public.application_packets(id) on delete set null,
  status text not null,
  actor text not null default 'user' check (actor in ('user', 'agent', 'provider')),
  source text not null default 'manual_attestation',
  receipt_url text not null default '',
  note text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists application_events_user_job_idx
  on public.application_events (user_id, job_match_id, created_at desc);

alter table public.application_events enable row level security;
drop policy if exists "Users can view own application events" on public.application_events;
create policy "Users can view own application events"
  on public.application_events for select using (auth.uid() = user_id);
revoke insert, update, delete on public.application_events from public, anon, authenticated;
grant all on public.application_events to service_role;

drop trigger if exists trg_application_events_owner on public.application_events;
create trigger trg_application_events_owner
  before insert or update on public.application_events
  for each row execute function public.enforce_job_match_owner();

-- 7. Update resolve_copilot_proposal to accept expanded tracker statuses
create or replace function public.resolve_copilot_proposal(
  proposal_id uuid, owner_id uuid, approve boolean
) returns jsonb language plpgsql security definer
set search_path = public as $$
declare
  proposal public.copilot_proposals%rowtype;
  saved jsonb;
begin
  select * into proposal from public.copilot_proposals
  where id = proposal_id and user_id = owner_id for update;
  if not found then raise exception 'Proposal not found'; end if;
  if proposal.status <> 'pending' then raise exception 'Proposal already resolved'; end if;
  if proposal.expires_at <= now() then raise exception 'Proposal expired'; end if;
  if not exists (select 1 from public.job_matches where id = proposal.job_match_id and user_id = owner_id)
  then raise exception 'Job not found'; end if;

  if approve then
    if proposal.action = 'set_status' then
      if proposal.payload->>'status' not in (
        'new', 'saved', 'ready_to_apply', 'applied', 'shortlisted', 'interview', 'offer', 'closed', 'rejected'
      )
      then raise exception 'Unsupported job status'; end if;
      update public.job_matches set
        status = proposal.payload->>'status',
        applied_at = case when proposal.payload->>'status' = 'applied' then coalesce(applied_at, now()) else applied_at end
      where id = proposal.job_match_id and user_id = owner_id;
      saved := jsonb_build_object('job_match_id', proposal.job_match_id, 'status', proposal.payload->>'status');
    elsif proposal.action = 'save_answer' then
      if length(trim(proposal.payload->>'question')) = 0 or length(trim(proposal.payload->>'answer')) = 0
      then raise exception 'Question and answer required'; end if;
      insert into public.application_answers (job_match_id, user_id, question, draft_answer, final_answer)
      values (proposal.job_match_id, owner_id, left(proposal.payload->>'question', 8000),
              proposal.payload->>'answer', proposal.payload->>'answer')
      returning jsonb_build_object('answer_id', id, 'job_match_id', job_match_id) into saved;
    else
      raise exception 'Unsupported proposal action';
    end if;
  else
    saved := jsonb_build_object('proposal_id', proposal.id, 'status', 'rejected');
  end if;
  update public.copilot_proposals set status = case when approve then 'applied' else 'rejected' end
  where id = proposal.id;
  return saved;
end;
$$;

revoke all on function public.resolve_copilot_proposal(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.resolve_copilot_proposal(uuid, uuid, boolean) to service_role;

insert into public.schema_migrations (version, filename)
values ('0010', 'migration_v10_chat_led_workspace.sql')
on conflict (version) do nothing;

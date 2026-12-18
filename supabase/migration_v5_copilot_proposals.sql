create table if not exists public.copilot_proposals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  job_match_id uuid not null references public.job_matches(id) on delete cascade,
  action text not null check (action in ('set_status', 'save_answer')),
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'applied', 'rejected')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '1 day'
);

create table if not exists public.copilot_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  job_match_id uuid references public.job_matches(id) on delete set null,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  proposal_id uuid references public.copilot_proposals(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists copilot_messages_user_created_idx
  on public.copilot_messages (user_id, created_at desc);

alter table public.copilot_messages enable row level security;

drop policy if exists "Users can read own copilot messages" on public.copilot_messages;
create policy "Users can read own copilot messages"
  on public.copilot_messages for select using (auth.uid() = user_id);

create index if not exists copilot_proposals_user_pending_idx
  on public.copilot_proposals (user_id, status, created_at desc);

alter table public.copilot_proposals enable row level security;

drop policy if exists "Users can read own copilot proposals" on public.copilot_proposals;
create policy "Users can read own copilot proposals"
  on public.copilot_proposals for select
  using (auth.uid() = user_id);

-- Called by the authenticated FastAPI service-role client after validating its JWT.
-- The row lock, target write, and status change are one transaction.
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
      if proposal.payload->>'status' not in ('new','saved','applied','shortlisted','interview','rejected')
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

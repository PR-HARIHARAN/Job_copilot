-- Migration v8: Checkpoint 2 Durable Runs, Worker Leases, Persisted SSE Events, and Idempotent Writes
-- Rollback instructions are included at the bottom of this file.

-- 1. Durable workflow run queue & execution state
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

-- Enforce one active discovery/manual/import/tailor run per deduplication scope per user
create unique index if not exists workflow_runs_active_unique_idx
  on public.workflow_runs (user_id, active_dedup_key)
  where status in ('queued', 'running') and active_dedup_key <> '';

-- Enforce idempotency across retries for non-cancelled triggers (e.g., daily cron per UTC day)
create unique index if not exists workflow_runs_idempotency_idx
  on public.workflow_runs (user_id, workflow_type, idempotency_key)
  where status <> 'cancelled' and idempotency_key <> '';

create index if not exists workflow_runs_claim_idx
  on public.workflow_runs (status, leased_until, created_at asc);

create index if not exists workflow_runs_user_created_idx
  on public.workflow_runs (user_id, created_at desc);

alter table public.workflow_runs enable row level security;

drop policy if exists "Users can view own workflow runs" on public.workflow_runs;
create policy "Users can view own workflow runs"
  on public.workflow_runs for select
  using (auth.uid() = user_id);

revoke insert, update, delete on public.workflow_runs from public, anon, authenticated;
grant all on public.workflow_runs to service_role;

-- 2. Persisted SSE event log with monotonic cursor ID for Last-Event-ID reconnects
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

drop policy if exists "Users can view own workflow run events" on public.workflow_run_events;
create policy "Users can view own workflow run events"
  on public.workflow_run_events for select
  using (auth.uid() = user_id);

revoke insert, update, delete on public.workflow_run_events from public, anon, authenticated;
grant all on public.workflow_run_events to service_role;

-- Append event and bound per-run event retention (default max 200 rows per run)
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

-- Atomic lease claim + stale-run recovery / expiry using FOR UPDATE SKIP LOCKED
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
  -- First, visibly fail any queued/running runs that exhausted retries or exceeded deadline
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

  -- Claim either next queued run OR an interrupted running run with expired lease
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

-- 3. Idempotent external-write tracking columns & unique indexes
alter table public.digest_logs
  add column if not exists run_id uuid references public.workflow_runs(id) on delete set null;
alter table public.digest_logs
  add column if not exists idempotency_key text not null default '';

create unique index if not exists digest_logs_user_idemp_sent_idx
  on public.digest_logs (user_id, idempotency_key)
  where idempotency_key <> '' and email_status like 'sent%';

alter table public.resumes
  add column if not exists run_id uuid references public.workflow_runs(id) on delete set null;

create unique index if not exists resumes_user_run_unique_idx
  on public.resumes (user_id, run_id)
  where run_id is not null;

-- Clean up any historical duplicate application_answers per job before adding uniqueness
delete from public.application_answers a
using public.application_answers b
where a.id::text > b.id::text
  and a.user_id = b.user_id
  and a.job_match_id = b.job_match_id
  and lower(trim(a.question)) = lower(trim(b.question));

create unique index if not exists app_answers_job_question_uidx
  on public.application_answers (user_id, job_match_id, md5(lower(trim(question))));

-- Rollback instructions (run manually only if reverting v8):
-- drop index if exists app_answers_job_question_uidx;
-- drop index if exists resumes_user_run_unique_idx;
-- alter table public.resumes drop column if exists run_id;
-- drop index if exists digest_logs_user_idemp_sent_idx;
-- alter table public.digest_logs drop column if exists idempotency_key;
-- alter table public.digest_logs drop column if exists run_id;
-- drop function if exists public.claim_next_workflow_run(text, int);
-- drop function if exists public.append_workflow_run_event(uuid, uuid, text, jsonb, int);
-- drop table if exists public.workflow_run_events;
-- drop table if exists public.workflow_runs;

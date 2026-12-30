-- A queued row can reserve a future claim time without occupying a worker.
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
      (r.status = 'queued' and (r.leased_until is null or r.leased_until <= now()))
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

insert into public.schema_migrations (version, filename)
values ('0016', 'migration_v16_worker_cooldown.sql') on conflict (version) do nothing;

create index if not exists application_answers_owner_job_cursor
  on public.application_answers(user_id, job_match_id, id);

-- One round trip per page. A bad profile rolls back only its own enqueue.
create or replace function public.enqueue_digest_page(
  p_day date, p_after uuid default null, p_limit int default 100
) returns table(owner_id uuid, run_id uuid, outcome text)
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  day_key text := 'cron:' || to_char(p_day, 'YYYY-MM-DD');
begin
  for owner_id in
    select p.user_id from public.user_profiles p
    where p.onboarding_completed and (p_after is null or p.user_id > p_after)
    order by p.user_id limit greatest(1,least(p_limit,100))
  loop
    run_id := null;
    begin
      insert into public.workflow_runs(user_id,workflow_type,idempotency_key,
                                       active_dedup_key,trigger_source,payload)
      values(owner_id,'daily_pipeline',day_key,'discovery','cron',
             jsonb_build_object('channels',jsonb_build_array('tavily','linkedin','x'),'cron_date',p_day))
      on conflict do nothing returning id into run_id;
      if run_id is not null then
        outcome := 'queued';
      else
        select r.id into run_id from public.workflow_runs r
        where r.user_id=owner_id and r.workflow_type='daily_pipeline'
          and r.idempotency_key=day_key and r.status <> 'cancelled';
        outcome := case when run_id is null then 'busy' else 'reused' end;
      end if;
    exception when others then
      run_id := null;
      outcome := 'failed';
    end;
    return next;
  end loop;
end;
$$;

create or replace function public.workflow_progress(
  p_owner uuid, p_run uuid, p_after bigint, p_limit int
) returns jsonb language sql stable security invoker set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'run',to_jsonb(r) - 'payload',
    'events',coalesce((
      select jsonb_agg(to_jsonb(page) order by page.id)
      from (select e.id,e.run_id,e.event_type,e.payload,e.created_at
            from public.workflow_run_events e
            where e.run_id=r.id and e.user_id=p_owner and e.id>greatest(p_after,0)
            order by e.id limit greatest(1,least(p_limit,200))) page
    ),'[]'::jsonb)
  ) from public.workflow_runs r where r.id=p_run and r.user_id=p_owner;
$$;

revoke all on function public.enqueue_digest_page(date,uuid,int) from public, anon, authenticated;
revoke all on function public.workflow_progress(uuid,uuid,bigint,int) from public, anon, authenticated;
grant execute on function public.enqueue_digest_page(date,uuid,int) to service_role;
grant execute on function public.workflow_progress(uuid,uuid,bigint,int) to service_role;

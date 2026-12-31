-- Use a disposable database with no other profiles. All changes roll back.
begin;
insert into auth.users(id) select ('00000000-0000-0000-0000-00000000000'||n)::uuid
  from generate_series(1,5) n;
insert into user_profiles(user_id,onboarding_completed)
  select id,id <> '00000000-0000-0000-0000-000000000005' from auth.users
  on conflict(user_id) do update set onboarding_completed=excluded.onboarding_completed;
alter table workflow_runs add constraint simulate_bad_profile
  check(user_id <> '00000000-0000-0000-0000-000000000002');
insert into workflow_runs(user_id,workflow_type,active_dedup_key)
  values('00000000-0000-0000-0000-000000000004','daily_pipeline','discovery');
do $$
declare
  owner uuid := '00000000-0000-0000-0000-000000000001';
  other_user uuid := '00000000-0000-0000-0000-000000000003';
  rid uuid;
  first_event bigint;
  page jsonb;
begin
  assert (select array_agg(outcome order by owner_id) from enqueue_digest_page('2026-12-18',null,2))
         = array['queued','failed'];
  assert (select array_agg(outcome order by owner_id) from enqueue_digest_page(
    '2026-12-18','00000000-0000-0000-0000-000000000002',2)) = array['queued','busy'];
  assert (select array_agg(outcome order by owner_id) from enqueue_digest_page('2026-12-18'))
         = array['reused','failed','reused','busy'];
  assert (select count(*) from workflow_runs where trigger_source='cron') = 2;
  select id into strict rid from workflow_runs where user_id=owner;
  insert into workflow_run_events(run_id,user_id,event_type) values(rid,owner,'start') returning id into first_event;
  insert into workflow_run_events(run_id,user_id,event_type) values(rid,owner,'extract'),(rid,owner,'filter');
  assert workflow_progress(other_user,rid,0,100) is null;
  page := workflow_progress(owner,rid,first_event,1);
  assert jsonb_array_length(page->'events') = 1;
  assert page#>>'{events,0,event_type}' = 'extract';
  assert not ((page->'run') ? 'payload');
  update workflow_runs set status='succeeded' where id=rid;
  assert (select outcome from enqueue_digest_page('2026-12-18',null,1)) = 'reused';
  assert (select outcome from enqueue_digest_page('2026-12-19',null,1)) = 'queued';
end;
$$;
rollback;

-- A search plan is a proposal without a job target. The existing owner trigger
-- accepts null job_match_id; only the service role may write proposals.
alter table public.copilot_proposals
  alter column job_match_id drop not null;

alter table public.copilot_proposals
  drop constraint if exists copilot_proposals_action_check;
alter table public.copilot_proposals
  add constraint copilot_proposals_action_check
  check (action in ('set_status', 'save_answer', 'find_jobs'));

insert into public.schema_migrations (version, filename)
values ('0011', 'migration_v11_reviewed_search.sql')
on conflict (version) do nothing;

-- Migration v9: Checkpoint 3 Schema Version Tracking & Composite Query Indexes
-- Rollback instructions are included at the bottom of this file.

-- 1. Ordered schema migration tracking table (service_role only)
create table if not exists public.schema_migrations (
  version text primary key,
  filename text not null,
  checksum text not null default '',
  applied_at timestamptz not null default now()
);

alter table public.schema_migrations enable row level security;
revoke all on public.schema_migrations from public, anon, authenticated;
grant all on public.schema_migrations to service_role;

-- 2. Composite indexes aligned with user_id + filter/sort query patterns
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

-- 3. Record baseline ordered migrations
insert into public.schema_migrations (version, filename)
values
  ('0001', 'schema.sql'),
  ('0002', 'migration_v2_resumes_locations.sql'),
  ('0003', 'migration_v3_job_resumes.sql'),
  ('0004', 'migration_v4_user_api_keys.sql'),
  ('0005', 'migration_v5_copilot_proposals.sql'),
  ('0006', 'migration_v6_copilot_conversations.sql'),
  ('0007', 'migration_v7_security_hardening.sql'),
  ('0008', 'migration_v8_durable_runs.sql'),
  ('0009', 'migration_v9_indexes_schema_versions.sql')
on conflict (version) do nothing;

-- Representative EXPLAIN (ANALYZE, BUFFERS) verification queries for staging:
-- explain (analyze, buffers)
--   select id, company, title, status, match_score, created_at
--   from public.job_matches
--   where user_id = '00000000-0000-0000-0000-000000000001' and status = 'new'
--   order by created_at desc limit 50 offset 0;
-- explain (analyze, buffers)
--   select id, role, content, created_at
--   from public.chat_messages
--   where user_id = '00000000-0000-0000-0000-000000000001' and job_match_id = '00000000-0000-0000-0000-000000000002'
--   order by created_at asc limit 100 offset 0;

-- Rollback instructions (run manually only if reverting v9):
-- drop index if exists resumes_user_job_created_idx;
-- drop index if exists digest_logs_user_sent_idx;
-- drop index if exists chat_messages_user_job_created_idx;
-- drop index if exists app_answers_user_job_idx;
-- drop index if exists job_matches_user_score_created_idx;
-- drop index if exists job_matches_user_ats_created_idx;
-- drop index if exists job_matches_user_status_created_idx;
-- drop table if exists public.schema_migrations;

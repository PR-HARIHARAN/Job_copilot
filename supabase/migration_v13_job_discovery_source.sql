alter table public.job_matches
    add column if not exists discovery_source_url text;

insert into public.schema_migrations (version, filename)
values ('0013', 'migration_v13_job_discovery_source.sql')
on conflict (version) do nothing;

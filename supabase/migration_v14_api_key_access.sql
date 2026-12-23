-- Key writes and deletions go through the authenticated backend.
revoke all privileges on table public.user_api_keys from public, anon;
revoke insert, update, delete, truncate, references, trigger
    on table public.user_api_keys from authenticated;
grant select, insert, update, delete on table public.user_api_keys to service_role;
drop policy if exists "Users can insert own API keys" on public.user_api_keys;
drop policy if exists "Users can update own API keys" on public.user_api_keys;
drop policy if exists "Users can delete own API keys" on public.user_api_keys;

insert into public.schema_migrations (version, filename)
values ('0014', 'migration_v14_api_key_access.sql')
on conflict (version) do nothing;

-- Run this in Supabase SQL Editor to add encrypted per-user BYOK API keys & email settings

create table if not exists public.user_api_keys (
  user_id uuid primary key references auth.users(id) on delete cascade,
  groq_api_key_enc text not null default '',
  groq_model text not null default 'openai/gpt-oss-120b',
  tavily_api_key_enc text not null default '',
  voyage_api_key_enc text not null default '',
  apify_api_token_enc text not null default '',
  upstash_vector_rest_url text not null default '',
  upstash_vector_rest_token_enc text not null default '',
  email_provider text not null default 'smtp' check (email_provider in ('smtp', 'resend')),
  smtp_email text not null default '',
  smtp_app_password_enc text not null default '',
  resend_api_key_enc text not null default '',
  from_email text not null default '',
  s3_endpoint_url text not null default '',
  s3_bucket text not null default '',
  s3_region text not null default 'auto',
  s3_access_key_id_enc text not null default '',
  s3_secret_access_key_enc text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.user_api_keys
  add column if not exists upstash_vector_rest_url text not null default '';
alter table public.user_api_keys
  add column if not exists upstash_vector_rest_token_enc text not null default '';
alter table public.user_api_keys
  add column if not exists groq_model text not null default 'openai/gpt-oss-120b';
alter table public.user_api_keys
  add column if not exists s3_endpoint_url text not null default '';
alter table public.user_api_keys
  add column if not exists s3_bucket text not null default '';
alter table public.user_api_keys
  add column if not exists s3_region text not null default 'auto';
alter table public.user_api_keys
  add column if not exists s3_access_key_id_enc text not null default '';
alter table public.user_api_keys
  add column if not exists s3_secret_access_key_enc text not null default '';

alter table public.user_api_keys enable row level security;

drop policy if exists "Users can view own API key metadata" on public.user_api_keys;
create policy "Users can view own API key metadata"
  on public.user_api_keys for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own API keys" on public.user_api_keys;
create policy "Users can insert own API keys"
  on public.user_api_keys for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own API keys" on public.user_api_keys;
create policy "Users can update own API keys"
  on public.user_api_keys for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own API keys" on public.user_api_keys;
create policy "Users can delete own API keys"
  on public.user_api_keys for delete
  using (auth.uid() = user_id);

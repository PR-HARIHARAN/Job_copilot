-- Run this in Supabase SQL Editor to add Preferred Locations & Multi-Resume Storage support

alter table public.user_profiles
  add column if not exists preferred_locations text[] not null default '{}';

create table if not exists public.resumes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null default 'Untitled Resume',
  pdf_storage_path text,
  tex_storage_path text,
  latex_content text not null default '',
  extracted_text text not null default '',
  is_active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.resumes enable row level security;

drop policy if exists "Users can manage own resumes" on public.resumes;
create policy "Users can manage own resumes"
  on public.resumes for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create index if not exists resumes_user_active_idx
  on public.resumes (user_id, is_active desc, created_at desc);

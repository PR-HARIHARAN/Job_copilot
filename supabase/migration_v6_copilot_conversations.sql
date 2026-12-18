create table if not exists public.copilot_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'New chat',
  job_match_id uuid references public.job_matches(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists copilot_conversations_recent_idx
  on public.copilot_conversations (user_id, updated_at desc);

alter table public.copilot_conversations enable row level security;
drop policy if exists "Users can read own copilot conversations" on public.copilot_conversations;
create policy "Users can read own copilot conversations"
  on public.copilot_conversations for select using (auth.uid() = user_id);

alter table public.copilot_messages
  add column if not exists conversation_id uuid references public.copilot_conversations(id) on delete cascade;
alter table public.copilot_messages
  add column if not exists activity jsonb not null default '[]'::jsonb;
alter table public.copilot_proposals
  add column if not exists conversation_id uuid references public.copilot_conversations(id) on delete cascade;

-- Preserve messages created before conversations were introduced.
with legacy as (
  insert into public.copilot_conversations (user_id, title)
  select distinct user_id, 'Earlier conversation' from public.copilot_messages
  where conversation_id is null
  returning id, user_id
)
update public.copilot_messages m set conversation_id = legacy.id
from legacy where m.user_id = legacy.user_id and m.conversation_id is null;

update public.copilot_proposals p set conversation_id = m.conversation_id
from public.copilot_messages m
where m.proposal_id = p.id and m.user_id = p.user_id
  and p.conversation_id is null and m.conversation_id is not null;

create index if not exists copilot_messages_conversation_idx
  on public.copilot_messages (conversation_id, created_at asc);

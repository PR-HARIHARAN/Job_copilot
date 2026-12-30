-- Old packets have no recorded version. Require a fresh review before approval.
alter table public.application_packets
  add column if not exists resume_updated_at timestamptz,
  add column if not exists resume_name text,
  add column if not exists posting_url text;

create or replace function public.review_application_packet(
  p_user_id uuid, p_packet_id uuid, p_action text,
  p_receipt_url text default '', p_note text default ''
) returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  packet public.application_packets%rowtype;
  job public.job_matches%rowtype;
  cv public.resumes%rowtype;
  answers jsonb;
  outcome_event public.application_events%rowtype;
begin
  select * into packet from public.application_packets
    where user_id = p_user_id and id = p_packet_id for update;
  if not found then return jsonb_build_object('error', 'Application packet not found.'); end if;
  select * into job from public.job_matches
    where id = packet.job_match_id and user_id = p_user_id for update;
  if not found or packet.posting_url is null or packet.posting_url is distinct from job.url
     or exists (select 1 from public.application_packets newer
                where newer.user_id = p_user_id and newer.job_match_id = job.id
                  and (newer.created_at, newer.id) > (packet.created_at, packet.id)) then
    return jsonb_build_object('error', 'Application changed. Prepare a fresh packet.');
  end if;

  if p_action = 'ready' then
    if packet.status <> 'draft' or packet.approved_at is not null then
      return jsonb_build_object('error', 'This packet has already been reviewed.');
    end if;
    select * into cv from public.resumes
      where id = packet.resume_id and user_id = p_user_id for update;
    if not found or cv.review_status is distinct from 'approved'
       or cv.updated_at is distinct from packet.resume_updated_at
       or (cv.job_match_id is not null and cv.job_match_id <> job.id)
       or (cv.job_match_id is null and not cv.is_active)
       or exists (select 1 from public.resumes newer
                  where newer.user_id = p_user_id and newer.job_match_id = job.id
                    and newer.created_at > cv.created_at) then
      return jsonb_build_object('error', 'Resume changed. Review it and prepare again.');
    end if;
    -- The parent lock serializes new FK references. Lock edits to existing answers too.
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id, 'question', a.question,
      'answer', coalesce(nullif(a.final_answer, ''), a.draft_answer, '')
    ) order by a.id), '[]'::jsonb) into answers
    from (select * from public.application_answers where user_id = p_user_id
          and job_match_id = job.id order by id for update) a;
    if answers is distinct from packet.answers_snapshot then
      return jsonb_build_object('error', 'Answers changed. Prepare and review the new answers.');
    end if;
    if job.status in ('new','saved') then job.status := 'ready_to_apply'; end if;
  elsif p_action in ('not_submitted','submitted','needs_follow_up') then
    if packet.approved_at is null or packet.status = 'submitted'
       or (p_action = 'submitted' and (job.applied_at is not null or job.status = 'applied')) then
      return jsonb_build_object('error', 'Approve a current packet first. Duplicate submissions are blocked.');
    end if;
    if p_action = 'submitted' then
      if job.status in ('new','saved','ready_to_apply') then job.status := 'applied'; end if;
      job.applied_at := now();
    end if;
    insert into public.application_events(user_id,job_match_id,packet_id,status,actor,source,receipt_url,note)
      values (p_user_id,job.id,packet.id,p_action,'user','manual_attestation',p_receipt_url,p_note)
      returning * into outcome_event;
  else
    return jsonb_build_object('error', 'Invalid application action.');
  end if;

  update public.application_packets set status = p_action,
    approved_at = coalesce(approved_at, now()), updated_at = now()
    where id = packet.id and user_id = p_user_id returning * into packet;
  update public.job_matches set status = job.status, applied_at = job.applied_at
    where id = job.id and user_id = p_user_id and
      (status is distinct from job.status or applied_at is distinct from job.applied_at);
  return jsonb_build_object('packet', to_jsonb(packet), 'job_status', job.status,
                            'outcome', p_action, 'event', to_jsonb(outcome_event));
end;
$$;

revoke all on function public.review_application_packet(uuid,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.review_application_packet(uuid,uuid,text,text,text) to service_role;

insert into public.schema_migrations (version, filename)
values ('0015', 'migration_v15_packet_review.sql') on conflict (version) do nothing;

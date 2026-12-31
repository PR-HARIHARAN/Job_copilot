-- Serialize changes per profile. The service supplies the authenticated owner.
create or replace function public.change_resume_version(
  p_user_id uuid, p_id uuid, p_action text, p_data jsonb default '{}'
) returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  target public.resumes%rowtype;
  removed public.resumes%rowtype;
begin
  perform 1 from public.user_profiles where user_id = p_user_id for update;
  if not found then raise exception 'Profile required'; end if;

  if p_action = 'create' then
    insert into public.resumes(id,user_id,name,pdf_storage_path,tex_storage_path,
                               latex_content,extracted_text,is_active)
    values (p_id,p_user_id,p_data->>'name',p_data->>'pdf_storage_path',p_data->>'tex_storage_path',
            coalesce(p_data->>'latex_content',''),coalesce(p_data->>'extracted_text',''),false)
    returning * into target;
    if not coalesce((p_data->>'is_active')::boolean,false) then return to_jsonb(target); end if;
  elsif p_action = 'activate' then
    select * into target from public.resumes
    where id = p_id and user_id = p_user_id and job_match_id is null for update;
    if not found then return null; end if;
  elsif p_action = 'delete' then
    delete from public.resumes where id = p_id and user_id = p_user_id returning * into removed;
    if not found then return null; end if;
    if not removed.is_active then return to_jsonb(removed); end if;
    select * into target from public.resumes where user_id = p_user_id
      and job_match_id is null and btrim(extracted_text) <> ''
      order by created_at desc, id desc limit 1 for update;
  else
    raise exception 'Invalid resume operation';
  end if;

  update public.resumes set is_active = false
    where user_id = p_user_id and is_active and id is distinct from target.id;
  if target.id is not null then
    if btrim(target.extracted_text) = '' then
      target.extracted_text := coalesce(p_data->>'extracted_text','');
    end if;
    if btrim(target.extracted_text) = '' then raise exception 'Resume text required'; end if;
    update public.resumes set is_active = true, extracted_text = target.extracted_text, updated_at = now()
      where id = target.id and user_id = p_user_id returning * into target;
  end if;
  update public.user_profiles set resume_text = coalesce(target.extracted_text,''), updated_at = now()
    where user_id = p_user_id;
  if p_action = 'delete' then return to_jsonb(removed); end if;
  return to_jsonb(target);
end;
$$;

revoke all on function public.change_resume_version(uuid,uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.change_resume_version(uuid,uuid,text,jsonb) to service_role;

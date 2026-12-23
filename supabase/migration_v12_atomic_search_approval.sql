-- Resolve a search proposal and enqueue its run in one database transaction.
create or replace function public.resolve_search_proposal(
    p_proposal_id uuid,
    p_user_id uuid,
    p_approve boolean
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
    plan public.copilot_proposals%rowtype;
    filters jsonb;
    run_key text := 'search-plan:' || p_proposal_id::text;
    queued_id uuid;
    resolution text;
begin
    select * into plan
    from public.copilot_proposals
    where id = p_proposal_id and user_id = p_user_id and action = 'find_jobs'
    for update;

    if not found or plan.status <> 'pending' or plan.expires_at <= clock_timestamp() then
        raise exception 'Search plan expired or already resolved.';
    end if;

    filters := coalesce(plan.payload, '{}'::jsonb);
    resolution := case when p_approve then 'applied' else 'rejected' end;
    if p_approve then
        insert into public.workflow_runs (user_id, workflow_type, idempotency_key, payload)
        values (p_user_id, 'daily_pipeline', run_key, jsonb_build_object(
            'channels', jsonb_build_array('tavily', 'linkedin', 'x'),
            'profile_override', filters,
            'send_digest', false
        ))
        on conflict (user_id, workflow_type, idempotency_key)
            where status <> 'cancelled' and idempotency_key <> ''
        do update set idempotency_key = excluded.idempotency_key
        returning id into queued_id;
        filters := filters || jsonb_build_object('run_id', queued_id);
    end if;

    update public.copilot_proposals
    set status = resolution, payload = filters
    where id = plan.id;
    return jsonb_build_object('status', resolution, 'run_id', queued_id);
end;
$$;

revoke execute on function public.resolve_search_proposal(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.resolve_search_proposal(uuid, uuid, boolean) to service_role;

insert into public.schema_migrations (version, filename)
values ('0012', 'migration_v12_atomic_search_approval.sql')
on conflict (version) do nothing;

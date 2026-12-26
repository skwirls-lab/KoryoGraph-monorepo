-- Work claimed by exactly one run: overlapping crons can't send, transcribe or deliver the same item twice,
-- and items abandoned by a killed function are picked up again (or marked, when repeating would be unsafe).

alter table public.communications drop constraint communications_status_check;
alter table public.communications add constraint communications_status_check
  check (status in ('queued', 'sending', 'deferred', 'sent', 'delivered', 'failed', 'unsent_no_provider', 'bounced', 'opted_out', 'no_address'));
alter table public.communications add column claimed_at timestamptz;
create index communications_sending on public.communications (claimed_at) where status = 'sending';

create or replace function public.claim_outbox(p_now timestamptz, p_tenant_id uuid default null, p_limit int default 200)
returns setof public.communications language plpgsql security definer set search_path = ''
as $$
begin
  -- A send that was cut off may or may not have gone out. Texting a family twice is worse than telling staff.
  update public.communications set status = 'failed', error = 'Sending was interrupted. Check with the family before sending again.'
   where status = 'sending' and claimed_at < now() - interval '10 minutes';
  return query
    update public.communications c set status = 'sending', claimed_at = now()
     where c.id in (select x.id from public.communications x
                     where (x.status = 'queued' or (x.status = 'deferred' and x.scheduled_for <= p_now)) and (p_tenant_id is null or x.tenant_id = p_tenant_id)
                     order by x.created_at limit p_limit for update skip locked)
    returning c.*;
end;
$$;
revoke execute on function public.claim_outbox(timestamptz, uuid, int) from public, anon, authenticated;
grant execute on function public.claim_outbox(timestamptz, uuid, int) to service_role;

alter table public.class_recordings add column claimed_at timestamptz, add column attempts int not null default 0;
alter table public.technique_submissions add column claimed_at timestamptz, add column attempts int not null default 0;

create or replace function public.claim_recordings(p_tenant_id uuid default null, p_limit int default 2)
returns table (id uuid, tenant_id uuid, session_id uuid, storage_path text, created_by uuid, source text) language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  update public.class_recordings r set status = case when r.attempts >= 3 then 'failed' else 'uploaded' end, claimed_at = null,
         error = case when r.attempts >= 3 then 'Transcription kept stopping early. Type or dictate the class notes instead.' end
   where r.status in ('transcribing', 'analyzing') and r.source <> 'notes' and r.claimed_at < now() - interval '15 minutes';
  return query
    update public.class_recordings r set status = 'transcribing', error = null, claimed_at = now(), attempts = r.attempts + 1
     where r.id in (select x.id from public.class_recordings x where x.status = 'uploaded' and x.source <> 'notes' and x.storage_path is not null and (p_tenant_id is null or x.tenant_id = p_tenant_id)
                     order by x.created_at limit p_limit for update skip locked)
    returning r.id, r.tenant_id, r.session_id, r.storage_path, r.created_by, r.source;
end;
$$;
create or replace function public.claim_technique(p_tenant_id uuid default null, p_limit int default 3)
returns setof uuid language plpgsql security definer set search_path = ''
as $$
begin
  update public.technique_submissions r set status = case when r.attempts >= 3 then 'failed' else 'uploaded' end, claimed_at = null,
         error = case when r.attempts >= 3 then 'This clip couldn''t be processed. Try a shorter one.' end
   where r.status = 'processing' and r.claimed_at < now() - interval '15 minutes';
  return query
    update public.technique_submissions r set status = 'processing', error = null, claimed_at = now(), attempts = r.attempts + 1
     where r.id in (select x.id from public.technique_submissions x where x.status = 'uploaded' and (p_tenant_id is null or x.tenant_id = p_tenant_id)
                     order by x.created_at limit p_limit for update skip locked)
    returning r.id;
end;
$$;
revoke execute on function public.claim_recordings(uuid, int), public.claim_technique(uuid, int) from public, anon, authenticated;
grant execute on function public.claim_recordings(uuid, int), public.claim_technique(uuid, int) to service_role;

-- One run of a job at a time (per school when scoped). A run that vanished stops counting after 15 minutes.
create or replace function public.start_job_run(p_name text, p_tenant_id uuid)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  rid uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('job:' || p_name, 0));
  update public.job_runs set status = 'error', finished_at = now(), error = 'The run stopped without finishing (time limit or restart).'
   where job_name = p_name and status = 'running' and started_at < now() - interval '15 minutes';
  if exists (select 1 from public.job_runs where job_name = p_name and status = 'running'
              and (for_tenant_id is null or p_tenant_id is null or for_tenant_id = p_tenant_id)) then
    return null;
  end if;
  insert into public.job_runs (job_name, for_tenant_id, status) values (p_name, p_tenant_id, 'running') returning id into rid;
  return rid;
end;
$$;
revoke execute on function public.start_job_run(text, uuid) from public, anon, authenticated;
grant execute on function public.start_job_run(text, uuid) to service_role;

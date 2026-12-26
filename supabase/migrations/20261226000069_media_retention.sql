-- Children's recordings, clips and transcripts are kept only as long as the school's schedule says
-- (tenants.settings.privacy; defaults 7 / 90 / 60 days), and go at once when AI consent is withdrawn.

alter table public.class_recordings drop constraint class_recordings_check;
alter table public.class_recordings drop constraint class_recordings_source_check;
alter table public.class_recordings
  add column media_deleted_at timestamptz,
  add column transcript_deleted_at timestamptz,
  add constraint class_recordings_source_check check (source in ('audio', 'voice', 'notes')),
  add constraint class_recordings_media check (source = 'notes' or storage_path is not null or media_deleted_at is not null);
comment on column public.class_recordings.source is 'audio = the whole class (needs every minor''s consent) · voice = the instructor''s own debrief after class · notes = typed';
alter table public.technique_submissions alter column video_path drop not null, add column media_deleted_at timestamptz;

create or replace function public.media_due_for_deletion(p_now timestamptz, p_tenant_id uuid default null)
returns table (kind text, id uuid, tenant_id uuid, paths text[], reason text)
language sql stable security definer set search_path = ''
as $$
  with t as (select id as tid, coalesce((settings #>> '{privacy,audio_days}')::int, 7) as audio_days, coalesce((settings #>> '{privacy,video_days}')::int, 90) as video_days
               from public.tenants where p_tenant_id is null or id = p_tenant_id)
  select 'recording', r.id, r.tenant_id, array[r.storage_path], 'schedule'
    from public.class_recordings r join t on t.tid = r.tenant_id
   where r.storage_path is not null and r.status not in ('transcribing', 'analyzing') and r.created_at < p_now - make_interval(days => t.audio_days)
  union all
  select 'technique', s.id, s.tenant_id, array_remove(s.keyframe_paths || s.video_path, null),
         case when app.needs_ai_consent(s.person_id) then 'consent withdrawn' else 'schedule' end
    from public.technique_submissions s join t on t.tid = s.tenant_id
   where s.media_deleted_at is null and s.status <> 'processing'
     and (s.created_at < p_now - make_interval(days => t.video_days) or app.needs_ai_consent(s.person_id))
  limit 500;
$$;
create or replace function public.media_deleted(p_kind text, p_ids uuid[])
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if p_kind = 'recording' then
    update public.class_recordings set media_deleted_at = now(), storage_path = null where id = any (p_ids);
  elsif p_kind = 'technique' then
    update public.technique_submissions set media_deleted_at = now(), video_path = null, keyframe_paths = '{}' where id = any (p_ids);
  end if;
end;
$$;
create or replace function public.purge_transcripts(p_now timestamptz, p_tenant_id uuid default null)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  a int;
  b int;
begin
  update public.class_recordings r set transcript = null, transcript_deleted_at = now()
    from public.tenants t where t.id = r.tenant_id and (p_tenant_id is null or t.id = p_tenant_id) and r.transcript is not null
     and r.created_at < p_now - make_interval(days => coalesce((t.settings #>> '{privacy,transcript_days}')::int, 60));
  get diagnostics a = row_count;
  -- The AI log keeps its costs and outcome; the words themselves go.
  update public.ai_runs r set input = null, output = null
    from public.tenants t where t.id = r.tenant_id and (p_tenant_id is null or t.id = p_tenant_id) and (r.input is not null or r.output is not null)
     and r.created_at < p_now - make_interval(days => coalesce((t.settings #>> '{privacy,transcript_days}')::int, 60));
  get diagnostics b = row_count;
  return jsonb_build_object('transcripts', a, 'ai_logs', b);
end;
$$;
revoke execute on function public.media_due_for_deletion(timestamptz, uuid), public.media_deleted(text, uuid[]), public.purge_transcripts(timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.media_due_for_deletion(timestamptz, uuid), public.media_deleted(text, uuid[]), public.purge_transcripts(timestamptz, uuid) to service_role;

-- Earlier versions logged whole recordings and video frames as AI input. Remove them.
update public.ai_runs set input = jsonb_build_object('note', 'media removed') where task_id in ('transcribe', 'technique_feedback', 'packing_slip');

insert into public.jobs (name, schedule, description) values ('media_retention', '45 3 * * *', 'Delete class audio, practice videos and transcripts on each school''s schedule') on conflict (name) do nothing;
select app.index_foreign_keys();

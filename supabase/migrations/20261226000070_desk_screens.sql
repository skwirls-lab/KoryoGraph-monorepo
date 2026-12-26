-- What the Desk shows first: a student at a glance, one search box, and today's to-do list. All security invoker,
-- so each person sees only what their role allows.

create or replace view public.v_student_summary with (security_invoker = true) as
  select p.tenant_id, p.id as person_id, p.photo_path, p.status,
         e.program_id, pr.name as program_name, r.name as rank_name, r.belt_color, e.stripes, r.stripes_max,
         (select count(*)::int from public.enrollments e2 where e2.person_id = p.id and e2.status = 'active') as programs,
         a.last_attended_at, a.classes_30d,
         m.plan_name, m.membership_status, m.class_pack_remaining
    from public.people p
    left join lateral (select e1.* from public.enrollments e1 join public.programs p1 on p1.id = e1.program_id
                        where e1.person_id = p.id and e1.status = 'active' order by p1.invite_only, p1.sort, e1.started_at limit 1) e on true
    left join public.programs pr on pr.id = e.program_id
    left join public.ranks r on r.id = e.current_rank_id
    left join lateral (select max(checked_in_at) as last_attended_at, count(*) filter (where checked_in_at > now() - interval '30 days')::int as classes_30d
                         from public.attendance where person_id = p.id) a on true
    left join lateral (select pl.name as plan_name, m1.status as membership_status, m1.class_pack_remaining from public.memberships m1 join public.membership_plans pl on pl.id = m1.plan_id
                        where m1.person_id = p.id and m1.status not in ('cancelled', 'expired', 'pending')
                          and not exists (select 1 from public.afterschool_programs ap where ap.plan_id = pl.id)
                        order by array_position(array['suspended', 'past_due', 'on_hold', 'active', 'trial'], m1.status), m1.starts_at desc limit 1) m on true
   where p.archived_at is null;
grant select on public.v_student_summary to authenticated;

create index if not exists people_search_trgm on public.people using gin ((lower(first_name || ' ' || last_name || ' ' || coalesce(preferred_name, ''))) extensions.gin_trgm_ops);

/* One search box: students (with belt), parents, families, leads and invoices. Words in any order. */
create or replace function public.search_desk(p_q text, p_limit int default 8)
returns table (kind text, id uuid, title text, subtitle text, belt_color text, rank int)
language sql stable security invoker set search_path = ''
as $$
  with w as (select array(select '%' || replace(replace(x, '\', '\\'), '%', '\%') || '%' from unnest(string_to_array(lower(trim(p_q)), ' ')) x where x <> '') as pats,
                    regexp_replace(p_q, '[^0-9]', '', 'g') as digits, lower(trim(p_q)) as q)
  select * from (
    select 'person'::text, p.id, trim(coalesce(p.preferred_name, p.first_name) || ' ' || p.last_name),
           concat_ws(' · ', case when 'student' = any (p.type_flags) then initcap(replace(p.status, '_', ' ')) || ' student' when 'guardian' = any (p.type_flags) then 'Parent' when 'lead' = any (p.type_flags) then 'Lead' when 'staff' = any (p.type_flags) then 'Staff' end,
             (select r.name from public.enrollments e join public.ranks r on r.id = e.current_rank_id where e.person_id = p.id and e.status = 'active' limit 1),
             (select h.name from public.household_members hm join public.households h on h.id = hm.household_id where hm.person_id = p.id limit 1)),
           (select r.belt_color from public.enrollments e join public.ranks r on r.id = e.current_rank_id where e.person_id = p.id and e.status = 'active' limit 1),
           (case when lower(p.first_name) like w.q || '%' or lower(p.last_name) like w.q || '%' then 0 else 2 end) + (case when p.status in ('active', 'trial') then 0 else 1 end)
      from public.people p, w
     where p.archived_at is null and length(w.q) >= 2
       and (lower(p.first_name || ' ' || p.last_name || ' ' || coalesce(p.preferred_name, '')) like all (w.pats)
            or lower(p.email::text) like w.q || '%'
            or (length(w.digits) >= 4 and regexp_replace(coalesce(p.phone, ''), '[^0-9]', '', 'g') like '%' || w.digits || '%'))
    union all
    select 'household', h.id, h.name, 'Family', null, 1 from public.households h, w where length(w.q) >= 2 and lower(h.name) like all (w.pats)
    union all
    select 'invoice', i.id, 'Invoice #' || i.number, (select h.name from public.households h where h.id = i.household_id) || ' · ' || replace(i.status, '_', ' '), null, 0
      from public.invoices i, w where w.q ~ '^#?[0-9]{1,9}$' and i.number = nullif(w.digits, '')::bigint
  ) r(kind, id, title, subtitle, belt_color, rank)
  order by r.rank, r.title limit least(p_limit, 20);
$$;
revoke execute on function public.search_desk(text, int) from public, anon;
grant execute on function public.search_desk(text, int) to authenticated;

/* Everything on the owner's list this morning, counted in the database (no row caps). */
create or replace function public.desk_today()
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$
declare
  tid uuid := app.tenant_id();
  billing boolean := app.has_permission('billing.read') and app.has_module('billing');
  r jsonb := '{}'::jsonb;
begin
  if app.has_permission('crm.manage') and app.has_module('grow') then
    r := r || jsonb_build_object('new_leads', (select jsonb_build_object('n', count(*), 'oldest', min(l.created_at), 'names', (array_agg(trim(p.first_name || ' ' || p.last_name) order by l.created_at))[1:3], 'first', (array_agg(l.id order by l.created_at))[1])
      from public.leads l join public.pipeline_stages s on s.id = l.stage_id join public.people p on p.id = l.person_id
      where l.tenant_id = tid and l.lost_reason is null and l.converted_household_id is null and s.key in ('new', 'trial_scheduled')
        and not exists (select 1 from public.lead_activities a where a.lead_id = l.id and a.kind in ('call', 'sms', 'email', 'note') and a.by_user_id is not null)));
  end if;
  if billing then
    r := r || jsonb_build_object(
      'past_due', (select jsonb_build_object('cents', coalesce(sum(balance_cents), 0), 'n', count(*), 'families', count(distinct household_id)) from public.v_ar_aging where tenant_id = tid and days_overdue > 0),
      'failed_payments', (select jsonb_build_object('n', count(*), 'cents', coalesce(sum(balance_cents), 0)) from public.v_dunning where tenant_id = tid),
      'last_run_errors', (select errors from public.billing_runs where tenant_id = tid order by created_at desc limit 1));
  end if;
  if app.has_permission('people.read') then
    r := r || jsonb_build_object(
      'access_flags', (select jsonb_build_object('n', count(distinct person_id), 'names', (array_agg(distinct person_name))[1:3]) from public.v_access_flags where tenant_id = tid and checked_in_at > now() - interval '7 days'),
      'unsigned', (select count(distinct person_id) from public.v_required_documents where tenant_id = tid and signature_id is null));
  end if;
  if app.has_permission('comms.send') then
    r := r || jsonb_build_object('unread', (select count(*) from public.message_threads where tenant_id = tid and status = 'open' and unread_staff > 0));
  end if;
  if app.has_permission('ai.approve') and app.has_module('intelligence') then
    r := r || jsonb_build_object('approvals', (select coalesce(jsonb_object_agg(kind, n), '{}') from (select kind, count(*) n from public.approval_items where tenant_id = tid and status = 'pending' group by kind) k),
      'at_risk', (select count(*) from public.v_risk_latest where tenant_id = tid and level = 'high'));
  end if;
  if app.has_permission('inventory.manage') and app.has_module('retail') then
    r := r || jsonb_build_object('low_stock', (select count(*) from public.inventory_levels where tenant_id = tid and reorder_point is not null and on_hand <= reorder_point));
  end if;
  if app.has_permission('testing.manage') then
    r := r || jsonb_build_object('next_test', (select jsonb_build_object('id', t.id, 'name', t.name, 'starts_at', t.starts_at,
        'registered', (select count(*) from public.testing_registrations g where g.testing_event_id = t.id and g.status not in ('invited', 'withdrawn')),
        'invited', (select count(*) from public.testing_registrations g where g.testing_event_id = t.id and g.status = 'invited'))
      from public.testing_events t where t.tenant_id = tid and t.starts_at > now() and t.status <> 'cancelled' order by t.starts_at limit 1));
  end if;
  return r;
end;
$$;
revoke execute on function public.desk_today() from public, anon;
grant execute on function public.desk_today() to authenticated;

create or replace function public.tenant_tags()
returns setof text language sql stable security invoker set search_path = ''
as $$ select distinct t from public.people p, unnest(p.tags) t where p.tenant_id = app.tenant_id() order by 1 $$;
revoke execute on function public.tenant_tags() from public, anon;
grant execute on function public.tenant_tags() to authenticated;

-- Profile photos: <tenant>/photos/<person>/… Staff who take attendance can add one; families see their own.
create policy tenant_media_photos_read on storage.objects for select to authenticated
  using (bucket_id = 'tenant-media' and (storage.foldername(name))[1] = (select app.tenant_id())::text and (storage.foldername(name))[2] = 'photos'
         and ((select app.has_permission('people.read')) or (select app.has_permission('attendance.write')) or (storage.foldername(name))[3] = any ((select app.household_person_ids())::text[])));
create policy tenant_media_photos_write on storage.objects for insert to authenticated
  with check (bucket_id = 'tenant-media' and (storage.foldername(name))[1] = (select app.tenant_id())::text and (storage.foldername(name))[2] = 'photos'
              and ((select app.has_permission('people.write')) or (select app.has_permission('attendance.write'))));
create policy tenant_media_photos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'tenant-media' and (storage.foldername(name))[1] = (select app.tenant_id())::text and (storage.foldername(name))[2] = 'photos'
         and ((select app.has_permission('people.write')) or (select app.has_permission('attendance.write'))));

create or replace function public.set_person_photo(p_person_id uuid, p_path text)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  p public.people;
begin
  select * into p from public.people where id = p_person_id and tenant_id = app.tenant_id();
  if p.id is null or not (app.has_permission('people.write') or app.has_permission('attendance.write')) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_path is not null then
    if p_path not like p.tenant_id || '/photos/' || p.id || '/%' then
      raise exception 'invalid photo' using errcode = '22023';
    end if;
    if p.dob is not null and p.dob > current_date - interval '18 years'
       and not coalesce((select granted from public.consents where person_id = p.id and kind = 'photo' order by granted_at desc limit 1), false) then
      raise exception 'a parent needs to allow profile photos first' using errcode = 'P0001';
    end if;
  end if;
  update public.people set photo_path = p_path where id = p.id;
  return p.photo_path; -- the old file, for the caller to delete
end;
$$;
revoke execute on function public.set_person_photo(uuid, text) from public, anon;
grant execute on function public.set_person_photo(uuid, text) to authenticated;

-- Belt forecast inputs, rosters that start with who's expected, and a win-back loop that learns what worked.

/* Recent pace and the next belt test per active enrollment, for people the caller may see. */
create or replace function public.progress_pace(p_person_ids uuid[])
returns table (enrollment_id uuid, recent_classes int, observed_days int, test_id uuid, test_name text, test_on date)
language sql stable security definer set search_path = ''
as $$
  with me as (select app.tenant_id() as tid, app.has_permission('people.read') or app.has_permission('attendance.write') as staff, app.household_person_ids() as mine, app.tenant_today(app.tenant_id()) as today)
  select e.id,
         (select count(*)::int from public.attendance a join public.class_sessions s on s.id = a.session_id
           where a.person_id = e.person_id and e.program_id = any (s.program_ids) and s.starts_at > now() - interval '56 days'),
         greatest(1, least(56, (select today from me) - e.started_at))::int,
         t.id, t.name, (t.starts_at at time zone (select timezone from public.tenants where id = e.tenant_id))::date
    from public.enrollments e cross join me
    left join lateral (select x.id, x.name, x.starts_at from public.testing_events x
                        where x.tenant_id = e.tenant_id and x.status in ('open', 'closed') and x.starts_at > now() and x.starts_at < now() + interval '120 days'
                          and (cardinality(x.program_ids) = 0 or e.program_id = any (x.program_ids)) order by x.starts_at limit 1) t on true
   where e.tenant_id = me.tid and e.status = 'active' and e.person_id = any (p_person_ids) and (me.staff or e.person_id = any (me.mine));
$$;
revoke execute on function public.progress_pace(uuid[]) from public, anon;
grant execute on function public.progress_pace(uuid[]) to authenticated;

/* Who usually comes to this class (same weekly class, last five weeks), so the roster can start with them. */
create or replace function public.session_regulars(p_session_id uuid)
returns table (person_id uuid, times int)
language sql stable security invoker set search_path = ''
as $$
  select a.person_id, count(*)::int
    from public.class_sessions s
    join public.class_sessions prev on prev.template_id = s.template_id and prev.starts_at < s.starts_at and prev.starts_at > s.starts_at - interval '36 days'
    join public.attendance a on a.session_id = prev.id
   where s.id = p_session_id and s.template_id is not null group by 1;
$$;
revoke execute on function public.session_regulars(uuid) from public, anon;
grant execute on function public.session_regulars(uuid) to authenticated;

/*
 * What happened after a win-back message went out: did they train again within 21 days? The clock starts when the
 * message is approved; a visit on the way out the door the same day doesn't count.
 */
create or replace view public.v_outreach_outcomes with (security_invoker = true) as
  select i.tenant_id, i.id as approval_id, i.person_id, i.decided_at as reached_at,
         (select min(a.checked_in_at) from public.attendance a where a.person_id = i.person_id and a.checked_in_at > i.decided_at + interval '4 hours') as returned_at,
         case when exists (select 1 from public.attendance a where a.person_id = i.person_id and a.checked_in_at > i.decided_at + interval '4 hours' and a.checked_in_at <= i.decided_at + interval '21 days') then 'returned'
              when i.decided_at > now() - interval '21 days' then 'waiting' else 'not_returned' end as outcome,
         trim(coalesce(p.preferred_name, p.first_name) || ' ' || p.last_name) as person_name
    from public.approval_items i join public.people p on p.id = i.person_id
   where i.kind = 'drift_outreach' and i.status = 'approved';
grant select on public.v_outreach_outcomes to authenticated;

/* Everything a thoughtful staff member would know before writing: usual class, belt, last note, siblings, how the last message went. */
create or replace function public.drift_context(p_tenant uuid, p_person_ids uuid[])
returns table (person_id uuid, usual_class text, rank_name text, next_rank text, classes_to_next int, last_note text, last_praise text, siblings_active int, last_outreach text)
language sql stable security definer set search_path = ''
as $$
  select p.id,
         (select s.name || ' on ' || trim(to_char(max(s.starts_at) at time zone t.timezone, 'Day')) || 's' from public.attendance a join public.class_sessions s on s.id = a.session_id
           where a.person_id = p.id and s.starts_at > now() - interval '120 days' group by s.name, extract(dow from s.starts_at at time zone t.timezone) order by count(*) desc limit 1),
         pr.current_rank_name, pr.next_rank_name, greatest(coalesce(pr.min_classes, 0) - pr.classes_since_promotion, 0),
         (select left(n.body, 240) from public.notes n where n.person_id = p.id and n.kind in ('injury', 'behavior', 'general') and n.created_at > now() - interval '90 days' order by n.created_at desc limit 1),
         (select left(n.body, 240) from public.notes n where n.person_id = p.id and n.kind = 'progress' and n.created_at > now() - interval '180 days' order by n.created_at desc limit 1),
         (select count(distinct sib.id)::int from public.household_members m1 join public.household_members m2 on m2.household_id = m1.household_id and m2.person_id <> p.id and m2.relationship = 'student'
            join public.people sib on sib.id = m2.person_id and sib.status = 'active' where m1.person_id = p.id),
         (select case when exists (select 1 from public.attendance a where a.person_id = p.id and a.checked_in_at > i.decided_at and a.checked_in_at < i.decided_at + interval '21 days') then 'came back after our last message' else 'didn''t come back after our last message' end
            from public.approval_items i where i.person_id = p.id and i.kind = 'drift_outreach' and i.status = 'approved' order by i.decided_at desc limit 1)
    from public.people p join public.tenants t on t.id = p.tenant_id
    left join lateral (select * from public.v_enrollment_progress x where x.person_id = p.id and x.status = 'active' order by x.started_at limit 1) pr on true
   where p.tenant_id = p_tenant and p.id = any (p_person_ids);
$$;
revoke execute on function public.drift_context(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.drift_context(uuid, uuid[]) to service_role;

/* Closed days don't count against anyone: a holiday week isn't a warning sign. */
drop function public.drift_features(uuid, date);
create function public.drift_features(p_tenant uuid, p_today date)
returns table (person_id uuid, first_name text, household_id uuid, minor boolean, recent4w int, prior8w int, days_since_last int, past_due_cents int, tenure_days int, concern_notes_30d int, closed_recent int, closed_prior int)
language sql stable security definer set search_path = ''
as $$
  with tz as (select timezone from public.tenants where id = p_tenant),
  closed as (select distinct date as d from public.holidays where tenant_id = p_tenant and date <= p_today and date > p_today - 84),
  students as (
    select p.id, coalesce(p.preferred_name, p.first_name) as first_name, p.dob,
           (select hm.household_id from public.household_members hm where hm.person_id = p.id order by hm.relationship = 'student' desc limit 1) as household_id,
           (select min(e.started_at) from public.enrollments e where e.person_id = p.id) as since
      from public.people p
     where p.tenant_id = p_tenant and p.status = 'active' and p.archived_at is null and 'student' = any (p.type_flags)
       and exists (select 1 from public.enrollments e where e.person_id = p.id and e.status = 'active')
       -- Someone on an agreed hold isn't drifting.
       and not exists (select 1 from public.memberships m where m.person_id = p.id and m.status = 'on_hold')
  ),
  att as (
    select a.person_id, (s.starts_at at time zone (select timezone from tz))::date as d
      from public.attendance a join public.class_sessions s on s.id = a.session_id
     where a.tenant_id = p_tenant and s.starts_at <= now() and (s.starts_at at time zone (select timezone from tz))::date > p_today - 84
  ),
  last_seen as (
    select a.person_id, max((s.starts_at at time zone (select timezone from tz))::date) as d
      from public.attendance a join public.class_sessions s on s.id = a.session_id where a.tenant_id = p_tenant and s.starts_at <= now() group by 1
  )
  select st.id, st.first_name, st.household_id, coalesce(st.dob > p_today - interval '18 years', false),
         (select count(*) from att where att.person_id = st.id and att.d > p_today - 28)::int,
         (select count(*) from att where att.person_id = st.id and att.d <= p_today - 28)::int,
         (select p_today - l.d - (select count(*) from closed c where c.d > l.d) from last_seen l where l.person_id = st.id)::int,
         coalesce((select b.past_due_cents from public.v_household_balance b where b.household_id = st.household_id), 0)::int,
         greatest(p_today - coalesce(st.since::date, p_today), 0)::int,
         (select count(*) from public.notes n where n.person_id = st.id and n.kind in ('injury', 'behavior', 'billing') and n.created_at > now() - interval '30 days')::int,
         (select count(*) from closed where d > p_today - 28)::int, (select count(*) from closed where d <= p_today - 28)::int
    from students st;
$$;
revoke execute on function public.drift_features(uuid, date) from public, anon, authenticated;
grant execute on function public.drift_features(uuid, date) to service_role;

-- The front desk agent talks to people who haven't joined. A family with a child already training may text about anything
-- (a hold, a cancellation), even if a sibling is a lead: those messages are for staff.
create or replace function public.leads_awaiting_reply(p_tenant uuid)
returns table (thread_id uuid, message_id uuid, message_at timestamptz, lead_id uuid, contact_id uuid, contact_name text, student_name text, student_age int, interested_in text, first_message text, trial_booked text, attended_trial boolean, conversation jsonb, agent_replies_24h int)
language sql stable security definer set search_path = '' as $$
  select th.id, m.id, m.created_at, l.id, m.sender_person_id, c.first_name, case when sp.id <> c.id then sp.first_name end, coalesce(l.prospect_age, extract(year from age(sp.dob)))::int,
         (select string_agg(pr.name, ', ') from public.programs pr where pr.id = any (l.program_interest)), left(l.message, 500),
         (select s.name || ' on ' || to_char(s.starts_at at time zone t.timezone, 'FMDay FMMonth FMDD at FMHH12:MI AM') from public.bookings b join public.class_sessions s on s.id = b.session_id
           where b.id = l.trial_booking_id and b.status = 'booked' and s.starts_at > now()),
         exists (select 1 from public.attendance a where a.person_id = l.person_id),
         (select jsonb_agg(jsonb_build_object('from', case when x.from_staff then 'school' else 'them' end, 'text', left(x.body, 800)) order by x.created_at) from (select * from public.thread_messages y where y.thread_id = th.id order by y.created_at desc limit 12) x),
         (select count(*)::int from public.approval_items i where i.kind = 'lead_reply' and i.entity_id = th.id and i.status = 'approved' and i.decided_by is null and i.created_at > now() - interval '24 hours')
    from public.message_threads th join public.tenants t on t.id = th.tenant_id
    join lateral (select * from public.thread_messages y where y.thread_id = th.id order by y.created_at desc limit 1) m on not m.from_staff and m.created_at > now() - interval '24 hours'
    join public.people c on c.id = m.sender_person_id
    join lateral (select ld.* from public.leads ld join public.pipeline_stages st on st.id = ld.stage_id and st.kind = 'open' join public.household_members hm on hm.person_id = ld.person_id
                   where hm.household_id = th.household_id and ld.converted_household_id is null and ld.lost_reason is null order by ld.created_at desc limit 1) l on true
    join public.people sp on sp.id = l.person_id
   where th.tenant_id = p_tenant and th.status = 'open' and th.assigned_user_id is null
     and not exists (select 1 from public.household_members hm join public.people pp on pp.id = hm.person_id where hm.household_id = th.household_id and 'student' = any (pp.type_flags) and pp.status in ('active', 'on_hold'))
     and not exists (select 1 from public.approval_items i where i.kind = 'lead_reply' and i.payload ->> 'message_id' = m.id::text)
   order by m.created_at limit 50;
$$;

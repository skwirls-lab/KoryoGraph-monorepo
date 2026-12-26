-- The copilot (and plain-English reports) can now ask about every part of the school, through the same locked door
-- as before: read-only views in schema `nl`, run as nl_reader, each limited to the caller's school and permissions.

create or replace function app.nl_people()
returns table (person_id uuid, household_id uuid, name text, household_name text, status text, roles text[], age int, birthday_month int, program text, rank text, stripes int, plan text, membership_status text, classes_left_in_pack int, last_class_on date, classes_30d int, joined_on date, tags text[])
language sql stable security definer set search_path = '' as $$
  select p.id, h.id, trim(coalesce(p.preferred_name, p.first_name) || ' ' || p.last_name), h.name, p.status, p.type_flags, extract(year from age(p.dob))::int, extract(month from p.dob)::int,
         s.program_name, s.rank_name, s.stripes, case when app.has_permission('billing.read') then s.plan_name end, case when app.has_permission('billing.read') then s.membership_status end, s.class_pack_remaining,
         (s.last_attended_at at time zone t.timezone)::date, coalesce(s.classes_30d, 0)::int, (select min(e.started_at)::date from public.enrollments e where e.person_id = p.id), r.tags
    from public.people p join public.tenants t on t.id = p.tenant_id
    left join lateral (select hh.id, hh.name from public.household_members m join public.households hh on hh.id = m.household_id where m.person_id = p.id order by m.relationship = 'student' desc limit 1) h on true
    left join public.v_student_summary s on s.person_id = p.id
    left join public.v_member_roster r on r.person_id = p.id
   where p.tenant_id = app.tenant_id() and p.archived_at is null and app.has_permission('people.read') $$;

create or replace function app.nl_belt_progress()
returns table (person_id uuid, name text, program text, rank text, next_rank text, classes_have int, classes_need int, days_have int, days_need int, skills_signed int, skills_required int, needs_instructor_ok boolean, instructor_ok boolean, ready_to_test boolean, classes_last_8_weeks int)
language sql stable security definer set search_path = '' as $$
  select v.person_id, trim(coalesce(p.preferred_name, p.first_name) || ' ' || p.last_name), pr.name, v.current_rank_name, v.next_rank_name, v.classes_since_promotion, coalesce(v.min_classes, 0), v.days_since_promotion::int, coalesce(v.min_days, 0),
         v.signed_required_skills, v.required_skills, v.requires_instructor_approval, v.instructor_approved,
         -- A rank nobody has set requirements for isn't something to be "ready" for.
         v.next_rank_id is not null and (coalesce(v.min_classes, 0) > 0 or coalesce(v.min_days, 0) > 0 or v.required_skills > 0 or v.requires_instructor_approval) and v.classes_since_promotion >= coalesce(v.min_classes, 0) and v.days_since_promotion >= coalesce(v.min_days, 0) and v.signed_required_skills >= v.required_skills and (not v.requires_instructor_approval or v.instructor_approved),
         (select count(*)::int from public.attendance a join public.class_sessions s on s.id = a.session_id where a.person_id = v.person_id and v.program_id = any (s.program_ids) and s.starts_at > now() - interval '56 days')
    from public.v_enrollment_progress v join public.people p on p.id = v.person_id and p.status in ('active', 'trial') and p.archived_at is null join public.programs pr on pr.id = v.program_id
   where v.tenant_id = app.tenant_id() and v.status = 'active' and app.has_permission('people.read') $$;

create or replace function app.nl_classes()
returns table (class_name text, on_date date, weekday text, start_time text, programs text, instructors text, status text, capacity int, booked int, checked_in int)
language sql stable security definer set search_path = '' as $$
  select s.name, (s.starts_at at time zone t.timezone)::date, trim(to_char(s.starts_at at time zone t.timezone, 'Day')), to_char(s.starts_at at time zone t.timezone, 'HH24:MI'),
         (select string_agg(p.name, ', ' order by p.name) from public.programs p where p.id = any (s.program_ids)),
         (select string_agg(trim(coalesce(ip.preferred_name, ip.first_name) || ' ' || ip.last_name), ', ') from public.staff_profiles sp join public.people ip on ip.id = sp.person_id
           where sp.tenant_id = s.tenant_id and sp.user_id = any (case when cardinality(s.substitute_ids) > 0 then s.substitute_ids else s.instructor_ids end)),
         s.status, s.capacity, (select count(*)::int from public.bookings b where b.session_id = s.id and b.status = 'booked'), (select count(*)::int from public.attendance a where a.session_id = s.id)
    from public.class_sessions s join public.tenants t on t.id = s.tenant_id
   where s.tenant_id = app.tenant_id() and s.starts_at > now() - interval '400 days' and s.starts_at < now() + interval '60 days' and app.has_permission('people.read') $$;

create or replace function app.nl_belt_tests()
returns table (test_name text, on_date date, test_status text, person_id uuid, name text, testing_for text, registration text, fee_cents int)
language sql stable security definer set search_path = '' as $$
  select e.name, (e.starts_at at time zone t.timezone)::date, e.status, p.id, trim(coalesce(p.preferred_name, p.first_name) || ' ' || p.last_name), r.name, g.status, e.fee_cents
    from public.testing_events e join public.tenants t on t.id = e.tenant_id left join public.testing_registrations g on g.testing_event_id = e.id left join public.people p on p.id = g.person_id left join public.ranks r on r.id = g.to_rank_id
   where e.tenant_id = app.tenant_id() and app.has_permission('people.read') $$;

create or replace function app.nl_events()
returns table (event_name text, kind text, on_date date, status text, capacity int, registered int)
language sql stable security definer set search_path = '' as $$
  select e.name, e.kind, (e.starts_at at time zone t.timezone)::date, e.status, e.capacity, (select count(*)::int from public.event_registrations g where g.event_id = e.id and g.status <> 'cancelled')
    from public.events e join public.tenants t on t.id = e.tenant_id where e.tenant_id = app.tenant_id() and app.has_permission('people.read') and app.has_module('programs_plus') $$;

create or replace function app.nl_memberships()
returns table (person_id uuid, household_id uuid, name text, plan text, status text, monthly_cents int, started_on date, ends_on date, hold_until date, cancel_on date, next_bill_on date, autopay boolean, has_card boolean)
language sql stable security definer set search_path = '' as $$
  select m.person_id, m.household_id, trim(coalesce(p.preferred_name, p.first_name) || ' ' || p.last_name), pl.name, m.status, r.mrr_cents::int, m.starts_at::date, m.ends_at::date, m.hold_until::date, m.cancel_at::date, m.next_bill_at::date, m.autopay, m.payment_method_id is not null
    from public.memberships m join public.membership_plans pl on pl.id = m.plan_id left join public.people p on p.id = m.person_id left join public.v_membership_mrr r on r.membership_id = m.id
   where m.tenant_id = app.tenant_id() and app.has_permission('billing.read') $$;

create or replace function app.nl_balances()
returns table (household_id uuid, household_name text, open_cents int, past_due_cents int, credit_cents int, student_ids uuid[], last_class_on date)
language sql stable security definer set search_path = '' as $$
  select b.household_id, b.name, b.open_cents::int, b.past_due_cents::int, b.credit_cents::int,
         (select array_agg(m.person_id) from public.household_members m where m.household_id = b.household_id and m.relationship = 'student'),
         (select max((a.checked_in_at at time zone t.timezone)::date) from public.household_members m join public.attendance a on a.person_id = m.person_id where m.household_id = b.household_id and m.relationship = 'student')
    from public.v_household_balance b join public.tenants t on t.id = b.tenant_id
   where b.tenant_id = app.tenant_id() and (b.open_cents <> 0 or b.credit_cents <> 0) and app.has_permission('billing.read') $$;

create or replace function app.nl_leads()
returns table (person_id uuid, name text, prospect_age int, stage text, stage_kind text, source text, interested_in text, created_on date, days_in_stage int, next_action text, next_action_on date, score int, lost_reason text)
language sql stable security definer set search_path = '' as $$
  select l.person_id, trim(p.first_name || ' ' || p.last_name), l.prospect_age::int, st.name, st.kind, l.source, l.program_interest::text, (l.created_at at time zone t.timezone)::date, extract(day from now() - l.stage_changed_at)::int,
         l.next_action, l.next_action_at::date, l.score::int, l.lost_reason
    from public.leads l join public.tenants t on t.id = l.tenant_id join public.people p on p.id = l.person_id join public.pipeline_stages st on st.id = l.stage_id
   where l.tenant_id = app.tenant_id() and app.has_permission('crm.manage') and app.has_module('grow') $$;

create or replace function app.nl_stock()
returns table (product text, category text, size text, sku text, location text, on_hand int, reorder_at int, running_low boolean, price_cents int)
language sql stable security definer set search_path = '' as $$
  select product_name, category, options ->> 'size', sku, location_name, on_hand::int, reorder_point::int, low, price_cents from public.v_inventory where tenant_id = app.tenant_id() and app.has_permission('reports.read') and app.has_module('retail') $$;

create or replace function app.nl_retail_sales()
returns table (on_date date, product text, size text, qty int, total_cents int, is_return boolean)
language sql stable security definer set search_path = '' as $$
  select (s.created_at at time zone t.timezone)::date, pr.name, v.options ->> 'size', l.qty, l.total_cents, s.kind = 'return'
    from public.pos_sale_lines l join public.pos_sales s on s.id = l.sale_id and s.status in ('completed', 'refunded') join public.tenants t on t.id = s.tenant_id join public.product_variants v on v.id = l.variant_id join public.products pr on pr.id = v.product_id
   where s.tenant_id = app.tenant_id() and app.has_permission('billing.read') and app.has_module('retail') $$;

create or replace function app.nl_tasks()
returns table (title text, about text, due_on date, done_on date, overdue boolean)
language sql stable security definer set search_path = '' as $$
  select k.title, trim(p.first_name || ' ' || p.last_name), (k.due_at at time zone t.timezone)::date, (k.done_at at time zone t.timezone)::date, k.done_at is null and k.due_at < now()
    from public.tasks k join public.tenants t on t.id = k.tenant_id left join public.people p on p.id = k.person_id where k.tenant_id = app.tenant_id() and app.has_permission('people.read') $$;

create or replace function app.nl_winback()
returns table (person_id uuid, name text, reached_on date, returned_on date, outcome text)
language sql stable security definer set search_path = '' as $$
  select o.person_id, o.person_name, (o.reached_at at time zone t.timezone)::date, (o.returned_at at time zone t.timezone)::date, o.outcome
    from public.v_outreach_outcomes o join public.tenants t on t.id = o.tenant_id where o.tenant_id = app.tenant_id() and app.has_permission('people.read') and app.has_module('intelligence') $$;

create view nl.v_people as select * from app.nl_people();
create view nl.v_belt_progress as select * from app.nl_belt_progress();
create view nl.v_classes as select * from app.nl_classes();
create view nl.v_belt_tests as select * from app.nl_belt_tests();
create view nl.v_events as select * from app.nl_events();
create view nl.v_memberships as select * from app.nl_memberships();
create view nl.v_balances as select * from app.nl_balances();
create view nl.v_leads as select * from app.nl_leads();
create view nl.v_stock as select * from app.nl_stock();
create view nl.v_retail_sales as select * from app.nl_retail_sales();
create view nl.v_tasks as select * from app.nl_tasks();
create view nl.v_winback as select * from app.nl_winback();

do $$ declare f text; begin
  for f in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.proname like 'nl\_%' loop
    execute format('revoke execute on function %s from public', f);
    execute format('grant execute on function %s to nl_reader', f);
  end loop;
end $$;
grant select on all tables in schema nl to nl_reader;
revoke all on all tables in schema nl from anon, authenticated;

-- A to-do the copilot suggests: becomes a task when someone approves it.
alter table public.approval_items drop constraint approval_items_kind_check;
alter table public.approval_items add constraint approval_items_kind_check check (kind in ('drift_outreach', 'action_board', 'doc_intake', 'billing_recovery', 'parent_narrative', 'vision_feedback', 'copilot_write', 'copilot_task', 'other'));

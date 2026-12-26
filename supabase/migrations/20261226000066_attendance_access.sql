-- One rule for "may this person attend this class?" (F5.5), used by the kiosk, Mat, Desk, booking and Home.
-- Staff are never blocked: they see the reason and decide. Families are stopped online for clear plan limits,
-- and at the kiosk when the school turns blocking on (tenants.settings.attendance.enforce = 'block').

alter table public.attendance
  add column access_code text,
  add column pack_membership_id uuid,
  add foreign key (tenant_id, pack_membership_id) references public.memberships (tenant_id, id) on delete set null (pack_membership_id);
comment on column public.attendance.access_code is 'Why this check-in needed attention (app.attendance_access); null = covered.';
create index attendance_pack_membership on public.attendance (pack_membership_id) where pack_membership_id is not null;
create index attendance_flagged on public.attendance (tenant_id, checked_in_at desc) where access_code is not null;

/*
 * Codes, best membership first:
 *   ok · trial · past_due (covered, payment owed) — attend normally
 *   no_membership · expired · suspended · on_hold · program_not_included · weekly_limit · pack_empty — needs a decision
 */
create or replace function app.attendance_access(p_person_id uuid, p_session_id uuid, p_mode text default 'checkin')
returns table (code text, allowed boolean, membership_id uuid, detail jsonb)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  s public.class_sessions;
  p public.people;
  tz text;
  day date;
  wk date;
  m record;
  used int;
  lim int;
  worst text;
  worst_rank int := 0;
  worst_detail jsonb := '{}'::jsonb;
  this_code text;
  this_rank int;
  this_detail jsonb;
begin
  select * into s from public.class_sessions where id = p_session_id;
  select * into p from public.people where id = p_person_id and tenant_id = s.tenant_id;
  if s.id is null or p.id is null then
    return;
  end if;
  -- Schools without Billing (or without any plans yet) don't manage memberships here.
  if not exists (select 1 from public.tenant_entitlements e where e.tenant_id = s.tenant_id and e.module_key = 'billing'
                   and e.starts_at <= now() and (e.ends_at is null or e.ends_at > now()))
     or not exists (select 1 from public.membership_plans mp where mp.tenant_id = s.tenant_id) then
    return query select 'ok'::text, true, null::uuid, '{}'::jsonb;
    return;
  end if;
  select coalesce(l.timezone, t.timezone) into tz from public.locations l join public.tenants t on t.id = l.tenant_id where l.id = s.location_id;
  day := (s.starts_at at time zone tz)::date;
  wk := date_trunc('week', day)::date;

  -- A makeup credit attached to the booking pays for this class.
  if exists (select 1 from public.bookings b where b.session_id = s.id and b.person_id = p.id and b.credit_id is not null and b.status in ('booked', 'attended')) then
    return query select 'ok'::text, true, null::uuid, jsonb_build_object('makeup', true);
    return;
  end if;

  for m in
    select mm.id, mm.status, mm.hold_from, mm.hold_until, mm.class_pack_remaining, mm.starts_at, mm.ends_at,
           pl.kind, pl.name, pl.program_ids, pl.attendance_rule
      from public.memberships mm join public.membership_plans pl on pl.id = mm.plan_id
     where mm.person_id = p.id and mm.tenant_id = s.tenant_id and mm.status <> 'cancelled' and mm.status <> 'pending'
       and mm.starts_at <= day
       and not exists (select 1 from public.afterschool_programs ap where ap.plan_id = pl.id)
     order by (pl.kind = 'class_pack'), mm.starts_at desc
  loop
    this_code := null;
    this_detail := jsonb_build_object('plan', m.name);
    if m.status = 'expired' or (m.ends_at is not null and m.ends_at < day) then
      this_code := 'expired'; this_rank := 1;
    elsif cardinality(m.program_ids) > 0 and cardinality(s.program_ids) > 0 and not (m.program_ids && s.program_ids) then
      this_code := 'program_not_included'; this_rank := 2;
    elsif m.status = 'on_hold' or (m.hold_from is not null and day >= m.hold_from and (m.hold_until is null or day < m.hold_until)) then
      this_code := 'on_hold'; this_rank := 3;
    elsif m.status = 'suspended' then
      this_code := 'suspended'; this_rank := 6;
    elsif m.kind = 'class_pack' and coalesce(m.class_pack_remaining, 0) <= 0 then
      this_code := 'pack_empty'; this_rank := 4;
    else
      lim := case when coalesce((m.attendance_rule ->> 'unlimited')::boolean, true) then null else (m.attendance_rule ->> 'classes_per_week')::int end;
      if lim is not null then
        select count(distinct x.sid) into used from (
          select a.session_id as sid from public.attendance a join public.class_sessions c on c.id = a.session_id
           where a.person_id = p.id and a.session_id <> s.id and (c.starts_at at time zone tz)::date >= wk and (c.starts_at at time zone tz)::date < wk + 7
          union
          select b.session_id from public.bookings b join public.class_sessions c on c.id = b.session_id
           where p_mode = 'book' and b.person_id = p.id and b.session_id <> s.id and b.status = 'booked' and b.credit_id is null and c.starts_at > now()
             and (c.starts_at at time zone tz)::date >= wk and (c.starts_at at time zone tz)::date < wk + 7
        ) x;
        if used >= lim then
          this_code := 'weekly_limit'; this_rank := 5;
          this_detail := this_detail || jsonb_build_object('limit', lim, 'used', used);
        end if;
      end if;
    end if;
    if this_code is null then
      return query select case when m.status = 'past_due' then 'past_due' when m.status = 'trial' or m.kind = 'trial' then 'trial' else 'ok' end, true,
        case when m.kind = 'class_pack' then m.id end,
        this_detail || case when m.kind = 'class_pack' then jsonb_build_object('remaining', m.class_pack_remaining) else '{}'::jsonb end;
      return;
    end if;
    if this_rank > worst_rank then
      worst := this_code; worst_rank := this_rank; worst_detail := this_detail;
    end if;
  end loop;

  -- A booked trial class (from the trial form or the pipeline) needs no membership.
  if worst is null and (p.status = 'trial' or exists (select 1 from public.leads l where l.person_id = p.id and l.converted_household_id is null and l.lost_reason is null)) then
    return query select 'trial'::text, true, null::uuid, '{}'::jsonb;
    return;
  end if;
  return query select coalesce(worst, 'no_membership'), false, null::uuid, worst_detail;
end;
$$;
revoke execute on function app.attendance_access(uuid, uuid, text) from public, anon, authenticated;

create or replace function app.attendance_blocks(p_tenant_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$ select coalesce(settings #>> '{attendance,enforce}', 'warn') = 'block' from public.tenants where id = p_tenant_id $$;
revoke execute on function app.attendance_blocks(uuid) from public, anon, authenticated;

-- Every check-in, from any screen, is stamped with its access code; class packs count down (and back on undo).
create or replace function app.attendance_apply_access()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  a record;
  left_over int;
  who text;
begin
  if tg_op = 'DELETE' then
    if old.pack_membership_id is not null then
      update public.memberships set class_pack_remaining = class_pack_remaining + 1 where id = old.pack_membership_id;
    end if;
    return old;
  end if;
  if new.source = 'import' then
    return new;
  end if;
  select * into a from app.attendance_access(new.person_id, new.session_id);
  new.access_code := case when a.code in ('ok', 'trial') then null else a.code end;
  if a.membership_id is not null then
    -- Lock the pack so two check-ins can't spend the same last class.
    update public.memberships set class_pack_remaining = class_pack_remaining - 1
     where id = a.membership_id and class_pack_remaining > 0
    returning class_pack_remaining into left_over;
    if left_over is null then
      new.access_code := 'pack_empty';
    else
      new.pack_membership_id := a.membership_id;
      if left_over = 2 then
        select coalesce(preferred_name, first_name) || ' ' || last_name into who from public.people where id = new.person_id;
        insert into public.tasks (tenant_id, person_id, title, body, due_at, source, related_type, related_id)
        values (new.tenant_id, new.person_id, 'Offer ' || who || ' a new class pack', '2 classes left on their pack.', now() + interval '2 days', 'automation', 'membership', a.membership_id);
      end if;
    end if;
  end if;
  return new;
end;
$$;
-- "on conflict do nothing" still fires BEFORE INSERT triggers, which would spend a class on a repeat tap: skip duplicates first.
create or replace function app.attendance_skip_duplicate()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.session_id::text || new.person_id::text, 0));
  if exists (select 1 from public.attendance where session_id = new.session_id and person_id = new.person_id) then
    return null;
  end if;
  return new;
end;
$$;
create trigger attendance_10_skip_duplicate before insert on public.attendance for each row execute function app.attendance_skip_duplicate();
create trigger attendance_20_access before insert on public.attendance for each row execute function app.attendance_apply_access();
create trigger attendance_20_access_undo after delete on public.attendance for each row execute function app.attendance_apply_access();

-- What staff see next to each name. Billing reasons are generalised for staff without billing.read.
create or replace function public.roster_access(p_session_id uuid)
returns table (person_id uuid, code text, allowed boolean, detail jsonb)
language sql stable security definer set search_path = ''
as $$
  select r.person_id,
         case when x.code in ('suspended', 'past_due') and not app.has_permission('billing.read') then case when x.allowed then 'ok' else 'see_desk' end else x.code end,
         x.allowed, case when app.has_permission('billing.read') then x.detail else x.detail - 'plan' end
    from public.v_class_roster r
    cross join lateral app.attendance_access(r.person_id, r.session_id) x
   where r.session_id = p_session_id and r.tenant_id = app.tenant_id()
     and (app.has_permission('attendance.write') or app.has_permission('people.read'));
$$;
revoke execute on function public.roster_access(uuid) from public, anon;
grant execute on function public.roster_access(uuid) to authenticated;

-- ---------------------------------------------------------------- Kiosk
drop function public.kiosk_sessions(text, uuid[]);
create function public.kiosk_sessions(p_token text, p_person_ids uuid[])
returns table (person_id uuid, session_id uuid, name text, starts_at timestamptz, ends_at timestamptz, suggested boolean, already_in boolean, access_code text, blocked boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  d public.kiosk_devices := app.kiosk_device(p_token);
  tz text;
  day_start timestamptz;
  blocks boolean := app.attendance_blocks(d.tenant_id);
begin
  select coalesce(l.timezone, t.timezone) into tz from public.locations l join public.tenants t on t.id = l.tenant_id where l.id = d.location_id;
  day_start := (date_trunc('day', now() at time zone tz)) at time zone tz;
  return query
    with candidates as (
      select pid as person_id, s.id as session_id, s.name, s.starts_at, s.ends_at
      from unnest(p_person_ids) as pid
      join public.people p on p.id = pid and p.tenant_id = d.tenant_id
      join public.class_sessions s on s.tenant_id = d.tenant_id and s.location_id = d.location_id and s.status = 'scheduled'
        and s.starts_at >= day_start and s.starts_at < day_start + interval '1 day'
      where exists (select 1 from public.enrollments e where e.person_id = pid and e.status = 'active' and e.program_id = any (s.program_ids))
         or exists (select 1 from public.bookings b where b.person_id = pid and b.session_id = s.id and b.status in ('booked', 'attended'))
    ),
    ranked as (
      select c.*, row_number() over (partition by c.person_id order by abs(extract(epoch from (c.starts_at - now())))) as rn
      from candidates c
    )
    select r.person_id, r.session_id, r.name, r.starts_at, r.ends_at,
           (r.rn = 1 and abs(extract(epoch from (r.starts_at - now()))) <= 1800),
           exists (select 1 from public.attendance a where a.session_id = r.session_id and a.person_id = r.person_id),
           -- The tablet is in a public lobby: never say why, only that the desk can help.
           case when x.allowed then null else 'see_desk' end, (blocks and not x.allowed)
    from ranked r
    cross join lateral app.attendance_access(r.person_id, r.session_id) x
    order by r.starts_at, r.person_id;
end;
$$;

create or replace function app.kiosk_record(d public.kiosk_devices, p_household_id uuid, p_items jsonb)
returns integer language plpgsql security definer set search_path = ''
as $$
declare
  item jsonb;
  n int := 0;
  pid uuid;
  sid uuid;
  a record;
begin
  for item in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    pid := (item ->> 'person_id')::uuid;
    sid := (item ->> 'session_id')::uuid;
    if not exists (select 1 from public.household_members hm join public.households h on h.id = hm.household_id join public.people p on p.id = hm.person_id
                   where hm.household_id = p_household_id and hm.person_id = pid and h.tenant_id = d.tenant_id and p.archived_at is null and p.status in ('active', 'trial')) then
      raise exception 'person not in this family' using errcode = '42501';
    end if;
    if not exists (select 1 from public.class_sessions s where s.id = sid and s.tenant_id = d.tenant_id and s.location_id = d.location_id and s.status = 'scheduled') then
      raise exception 'session not available at this kiosk' using errcode = '42501';
    end if;
    if app.attendance_blocks(d.tenant_id) then
      select * into a from app.attendance_access(pid, sid);
      if not a.allowed then
        raise exception 'see the front desk' using errcode = 'P0001';
      end if;
    end if;
    insert into public.attendance (tenant_id, session_id, person_id, source) values (d.tenant_id, sid, pid, 'kiosk')
    on conflict (session_id, person_id) do nothing;
    if found then n := n + 1; end if;
    update public.bookings set status = 'attended' where session_id = sid and person_id = pid and status = 'booked';
  end loop;
  return n;
end;
$$;

create or replace function public.kiosk_check_in(p_token text, p_household_id uuid, p_pin text, p_items jsonb)
returns integer language plpgsql security definer set search_path = ''
as $$
declare
  d public.kiosk_devices := app.kiosk_device(p_token);
  v record;
begin
  select * into v from app.kiosk_check_pin(d.tenant_id, p_household_id, p_pin);
  if not v.ok then
    raise exception 'PIN not accepted' using errcode = '42501';
  end if;
  return app.kiosk_record(d, p_household_id, p_items);
end;
$$;

create or replace function public.kiosk_check_in_confirmed(p_token text, p_household_id uuid, p_items jsonb)
returns integer language plpgsql security definer set search_path = ''
as $$
declare
  d public.kiosk_devices := app.kiosk_device(p_token);
begin
  if coalesce(d.settings ->> 'confirm', 'pin') <> 'photo' then
    raise exception 'this kiosk requires a PIN' using errcode = '42501';
  end if;
  return app.kiosk_record(d, p_household_id, p_items);
end;
$$;
revoke execute on function app.kiosk_record(public.kiosk_devices, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.kiosk_sessions(text, uuid[]) from public;
grant execute on function public.kiosk_sessions(text, uuid[]) to anon, authenticated;

-- ---------------------------------------------------------------- Online booking
create or replace function public.book_session(p_session_id uuid, p_person_id uuid, p_use_credit boolean default false, p_source text default null)
returns table (booking_id uuid, status text, waitlist_position integer)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  tid uuid := app.tenant_id();
  staff boolean := app.has_permission('attendance.write');
  s public.class_sessions;
  b public.bookings;
  a record;
  taken int;
  pos int;
  credit uuid;
  src text := coalesce(p_source, case when app.has_permission('attendance.write') then 'desk' else 'home' end);
begin
  if tid is null or not app.can_book_for(p_person_id) then
    raise exception 'not allowed to book for this person' using errcode = '42501';
  end if;
  select * into s from public.class_sessions where id = p_session_id and tenant_id = tid for update;
  if not found then
    raise exception 'class not found' using errcode = '22023';
  end if;
  if s.status <> 'scheduled' or s.starts_at <= now() then
    raise exception 'this class can no longer be booked' using errcode = '22023';
  end if;
  if not s.bookable and not staff then
    raise exception 'this class is not open for booking' using errcode = '22023';
  end if;
  if not exists (select 1 from public.people where id = p_person_id and tenant_id = tid) then
    raise exception 'person not found' using errcode = '22023';
  end if;

  select * into b from public.bookings where session_id = s.id and person_id = p_person_id;
  if found and b.status in ('booked', 'waitlisted', 'attended') then
    return query select b.id, b.status, b.waitlist_position;
    return;
  end if;

  -- Families book within their plan; staff can always make an exception.
  if not staff then
    select * into a from app.attendance_access(p_person_id, s.id, 'book');
    if not a.allowed and not (p_use_credit and a.code in ('weekly_limit', 'pack_empty'))
       and (a.code <> 'no_membership' or app.attendance_blocks(tid)) then
      raise exception 'access:%', a.code using errcode = 'P0001', detail = a.detail::text;
    end if;
  end if;

  select count(*) into taken from public.bookings where session_id = s.id and status in ('booked', 'attended');
  if s.capacity is null or taken < s.capacity then
    if p_use_credit then
      select id into credit from public.makeup_credits
      where person_id = p_person_id and tenant_id = tid and used_booking_id is null and expires_at > now()
      order by expires_at limit 1 for update;
      if credit is null then
        raise exception 'no makeup credit available' using errcode = '22023';
      end if;
    end if;
    insert into public.bookings (tenant_id, session_id, person_id, status, booked_by_user_id, source, credit_id)
    values (tid, s.id, p_person_id, 'booked', auth.uid(), src, credit)
    on conflict (session_id, person_id) do update set status = 'booked', waitlist_position = null, cancelled_at = null,
      booked_by_user_id = excluded.booked_by_user_id, source = excluded.source, credit_id = excluded.credit_id
    returning * into b;
    if credit is not null then
      update public.makeup_credits set used_booking_id = b.id where id = credit;
    end if;
  else
    select coalesce(max(waitlist_position), 0) + 1 into pos from public.bookings where session_id = s.id and status = 'waitlisted';
    insert into public.bookings (tenant_id, session_id, person_id, status, waitlist_position, booked_by_user_id, source)
    values (tid, s.id, p_person_id, 'waitlisted', pos, auth.uid(), src)
    on conflict (session_id, person_id) do update set status = 'waitlisted', waitlist_position = excluded.waitlist_position, cancelled_at = null
    returning * into b;
  end if;
  return query select b.id, b.status, b.waitlist_position;
end;
$$;

-- Recent check-ins that need a decision (Desk dashboard and Attendance settings).
create or replace view public.v_access_flags with (security_invoker = true) as
  select a.tenant_id, a.id as attendance_id, a.person_id, trim(coalesce(p.preferred_name, p.first_name) || ' ' || p.last_name) as person_name,
         a.access_code, a.checked_in_at, a.source, s.id as session_id, s.name as session_name
    from public.attendance a
    join public.people p on p.id = a.person_id
    join public.class_sessions s on s.id = a.session_id
   where a.access_code is not null and a.checked_in_at > now() - interval '14 days';
grant select on public.v_access_flags to authenticated;

select app.index_foreign_keys();

-- Lead capture that fits families (parent + children), an answer within a minute, and texting per school:
-- each school's own number, STOP/START honoured in the database, consent recorded with its source.

alter table public.people
  add column sms_consent_at timestamptz,
  add column sms_consent_source text;
alter table public.leads add column prospect_age int check (prospect_age between 1 and 110);

-- Consent keeps its own paper trail, whichever screen changes it.
create or replace function app.stamp_sms_consent()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.phone_sms_consent and new.sms_consent_at is null then new.sms_consent_at := now(); new.sms_consent_source := coalesce(new.sms_consent_source, 'staff'); end if;
  elsif new.phone_sms_consent is distinct from old.phone_sms_consent then
    new.sms_consent_at := now();
    if new.sms_consent_source is not distinct from old.sms_consent_source then new.sms_consent_source := 'staff'; end if;
  end if;
  return new;
end;
$$;
create trigger people_sms_consent before insert or update of phone_sms_consent on public.people for each row execute function app.stamp_sms_consent();

create index people_phone_digits on public.people (tenant_id, (right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 10))) where phone is not null;
create index communications_sms_to on public.communications ((right(regexp_replace(coalesce(to_address, ''), '[^0-9]', '', 'g'), 10)), created_at desc) where channel = 'sms' and direction = 'out';
create unique index tenants_sms_number_unique on public.tenants ((settings ->> 'sms_number')) where settings ->> 'sms_number' is not null;

/*
 * Inbound text (service role, from the verified webhook). Finds the school by the number texted, or — on a
 * shared number — by who last texted this phone. STOP/START words change consent for every record with that
 * phone at the school; anything else lands in the family's conversation, or on the lead. Idempotent per message.
 */
create or replace function public.inbound_sms(p_to text, p_from text, p_body text, p_sid text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  frm text := right(regexp_replace(coalesce(p_from, ''), '[^0-9]', '', 'g'), 10);
  body text := trim(coalesce(p_body, ''));
  word text := upper(regexp_replace(trim(coalesce(p_body, '')), '[^A-Za-z ]', '', 'g'));
  tid uuid;
  pid uuid;
  hid uuid;
  comm uuid;
  th uuid;
  lid uuid;
  opt text;
begin
  if p_sid is not null and exists (select 1 from public.communications where provider_message_id = p_sid and direction = 'in') then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;
  select id into tid from public.tenants where settings ->> 'sms_number' = p_to;
  if tid is null and length(frm) = 10 then
    select tenant_id into tid from public.communications
     where channel = 'sms' and direction = 'out' and right(regexp_replace(coalesce(to_address, ''), '[^0-9]', '', 'g'), 10) = frm
     order by created_at desc limit 1;
  end if;
  if tid is null or length(frm) <> 10 then
    return jsonb_build_object('ok', false, 'reason', 'unmapped');
  end if;

  select p.id into pid from public.people p
   where p.tenant_id = tid and p.phone is not null and right(regexp_replace(p.phone, '[^0-9]', '', 'g'), 10) = frm and p.archived_at is null
   order by ('guardian' = any (p.type_flags)) desc, p.created_at limit 1;
  select household_id into hid from public.household_members where person_id = pid order by created_at limit 1;

  opt := case when word in ('STOP', 'STOPALL', 'STOP ALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT', 'OPT OUT') then 'out'
              when word in ('START', 'UNSTOP') then 'in' end;
  insert into public.communications (tenant_id, channel, direction, person_id, household_id, to_address, body_text, status, provider, provider_message_id)
  values (tid, 'sms', 'in', pid, hid, p_to, body, 'delivered', 'twilio', p_sid) returning id into comm;

  if opt is not null then
    update public.people set phone_sms_consent = (opt = 'in'), sms_consent_source = 'text: ' || word
     where tenant_id = tid and phone is not null and right(regexp_replace(phone, '[^0-9]', '', 'g'), 10) = frm;
    -- Anything already waiting to go out to this phone must not.
    if opt = 'out' then
      update public.communications set status = 'opted_out' where tenant_id = tid and channel = 'sms' and direction = 'out' and status in ('queued', 'deferred')
        and right(regexp_replace(coalesce(to_address, ''), '[^0-9]', '', 'g'), 10) = frm;
    end if;
    return jsonb_build_object('ok', true, 'tenant_id', tid, 'opt', opt);
  end if;

  select l.id into lid from public.leads l
   where l.tenant_id = tid and l.converted_household_id is null and l.lost_reason is null
     and (l.person_id = pid or l.person_id in (select person_id from public.household_members where household_id = hid))
   order by l.created_at desc limit 1;
  if lid is not null and body <> '' then
    insert into public.lead_activities (tenant_id, lead_id, kind, body) values (tid, lid, 'sms', 'Texted: ' || left(body, 1000));
  end if;
  if hid is not null and body <> '' then
    select id into th from public.message_threads where household_id = hid and status = 'open' order by last_message_at desc nulls last limit 1;
    if th is null then
      insert into public.message_threads (tenant_id, household_id, subject) values (tid, hid, 'Text message') returning id into th;
    end if;
    insert into public.thread_messages (tenant_id, thread_id, sender_person_id, from_staff, body, communication_id) values (tid, th, pid, false, body, comm);
  end if;
  return jsonb_build_object('ok', true, 'tenant_id', tid, 'person_id', pid, 'thread_id', th, 'lead_id', lid);
end;
$$;
revoke execute on function public.inbound_sms(text, text, text, text) from public, anon, authenticated;
grant execute on function public.inbound_sms(text, text, text, text) to service_role;

-- ---------------------------------------------------------------- Public trial form
create or replace function public.public_trial_info(p_slug text)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  tid uuid := app.tenant_for_public(p_slug);
begin
  if tid is null then
    return null;
  end if;
  return jsonb_build_object(
    'school', (select jsonb_build_object('name', t.name, 'timezone', t.timezone, 'phone', (select phone from public.locations where tenant_id = tid and archived_at is null order by is_default desc limit 1)) from public.tenants t where t.id = tid),
    'programs', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'age_min', age_min, 'age_max', age_max) order by sort, name) from public.programs where tenant_id = tid and active and not invite_only), '[]'::jsonb),
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'starts_at', s.starts_at, 'program_ids', s.program_ids, 'age_min', t.age_min, 'age_max', t.age_max,
               'spots_left', case when s.capacity is null then null else greatest(s.capacity - (select count(*) from public.bookings b where b.session_id = s.id and b.status in ('booked', 'attended')), 0) end)
             order by s.starts_at)
      from public.class_sessions s left join public.class_templates t on t.id = s.template_id
      where s.tenant_id = tid and s.bookable and s.status = 'scheduled' and s.starts_at > now() + interval '2 hours' and s.starts_at < now() + interval '14 days'
        and coalesce(t.rank_min_position, 0) <= 1), '[]'::jsonb));
end;
$$;

-- One prospect → one open lead (new or refreshed). Returns the lead and whether it already existed.
create or replace function app.upsert_trial_lead(p_tenant uuid, p_person uuid, p jsonb, p_age int, out lead_id uuid, out merged boolean, out throttled boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  prog uuid := nullif(p ->> 'program_id', '')::uuid;
  msg text := nullif(trim(p ->> 'message'), '');
begin
  merged := false; throttled := false;
  if prog is not null and not exists (select 1 from public.programs where id = prog and tenant_id = p_tenant) then prog := null; end if;
  select id into lead_id from public.leads where person_id = p_person and converted_household_id is null and lost_reason is null;
  if lead_id is null then
    insert into public.leads (tenant_id, person_id, stage_id, program_interest, source, utm, message, prospect_age)
    values (p_tenant, p_person, app.stage_id(p_tenant, 'new'), case when prog is null then '{}' else array[prog] end,
            coalesce(nullif(p ->> 'source', ''), 'website'), coalesce(p -> 'utm', '{}'::jsonb), msg, p_age)
    returning id into lead_id;
    insert into public.lead_activities (tenant_id, lead_id, kind, body) values (p_tenant, lead_id, 'form', coalesce(msg, 'Trial request from the website'));
  else
    merged := true;
    if (select count(*) from public.lead_activities a where a.lead_id = upsert_trial_lead.lead_id and a.kind = 'form' and a.at > now() - interval '1 hour') >= 5 then
      throttled := true;
      return;
    end if;
    update public.leads set program_interest = case when prog is null or prog = any (program_interest) then program_interest else program_interest || prog end,
           message = coalesce(msg, message), prospect_age = coalesce(p_age, prospect_age)
     where id = lead_id;
    insert into public.lead_activities (tenant_id, lead_id, kind, body) values (p_tenant, lead_id, 'form', 'Submitted the trial form again' || coalesce(': ' || msg, ''));
  end if;
end;
$$;
revoke execute on function app.upsert_trial_lead(uuid, uuid, jsonb, int) from public, anon, authenticated;

/*
 * p = { first_name, last_name, email, phone, sms_consent, program_id, session_id, message, utm, source, website (honeypot),
 *       children?: [{ first_name, age }] }  — with children, the sender is the parent and each child is a lead.
 */
create or replace function public.submit_trial_request(p_slug text, p jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  tid uuid := app.tenant_for_public(p_slug);
  em text := lower(nullif(trim(p ->> 'email'), ''));
  ph text := nullif(regexp_replace(coalesce(p ->> 'phone', ''), '[^0-9]', '', 'g'), '');
  kids jsonb := coalesce(p -> 'children', '[]'::jsonb);
  sms_ok boolean := coalesce((p ->> 'sms_consent')::boolean, false);
  contact uuid;
  is_new boolean := false;
  hid uuid;
  kid jsonb;
  kid_id uuid;
  who text[] := '{}';
  prospects uuid[] := '{}';
  ages int[] := '{}';
  r record;
  any_merged boolean := false;
  quiet boolean := false;
  s public.class_sessions;
  bid uuid;
  booked int := 0;
  tz text;
  alert text;
  i int;
begin
  if tid is null then
    raise exception 'unknown school' using errcode = 'P0002';
  end if;
  if coalesce(p ->> 'website', '') <> '' then
    return jsonb_build_object('ok', true); -- honeypot: bots get a quiet success
  end if;
  if length(trim(coalesce(p ->> 'first_name', ''))) < 1 or (em is null and ph is null) then
    raise exception 'give a name and an email or phone number' using errcode = '22023';
  end if;
  if em is not null and em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'that email address doesn''t look right' using errcode = '22023';
  end if;
  if jsonb_typeof(kids) <> 'array' or jsonb_array_length(kids) > 5 then
    raise exception 'add up to five children' using errcode = '22023';
  end if;
  select timezone into tz from public.tenants where id = tid;

  -- Duplicate detection: same email or phone (digits) → the same person.
  select id into contact from public.people
   where tenant_id = tid and archived_at is null
     and ((em is not null and lower(email::text) = em) or (ph is not null and regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g') = ph))
   order by created_at limit 1;
  if contact is null then
    is_new := true;
    insert into public.people (tenant_id, first_name, last_name, email, phone, type_flags, status, source, utm, email_consent, phone_sms_consent, sms_consent_source)
    values (tid, left(trim(p ->> 'first_name'), 80), left(coalesce(trim(p ->> 'last_name'), ''), 80), em, nullif(trim(p ->> 'phone'), ''),
            case when jsonb_array_length(kids) > 0 then '{guardian}'::text[] else '{lead}'::text[] end,
            case when jsonb_array_length(kids) > 0 then 'guardian_only' else 'lead' end,
            coalesce(nullif(p ->> 'source', ''), 'website'), coalesce(p -> 'utm', '{}'::jsonb), em is not null, sms_ok and ph is not null, case when sms_ok and ph is not null then 'trial form' end)
    returning id into contact;
  end if;
  -- Existing people keep their consent as it is: an anonymous form must not opt someone else's phone back in.

  if jsonb_array_length(kids) > 0 then
    select household_id into hid from public.household_members where person_id = contact and relationship = 'guardian' order by created_at limit 1;
    if hid is null then
      insert into public.households (tenant_id, name, primary_payer_person_id, billing_email)
      select tid, coalesce(nullif(last_name, ''), first_name) || ' family', id, email from public.people where id = contact returning id into hid;
      insert into public.household_members (tenant_id, household_id, person_id, relationship, is_primary_guardian) values (tid, hid, contact, 'guardian', true);
      update public.people set type_flags = array(select distinct unnest(type_flags || '{guardian}'::text[])) where id = contact;
    end if;
    for kid in select * from jsonb_array_elements(kids) loop
      if length(trim(coalesce(kid ->> 'first_name', ''))) < 1 then
        raise exception 'give each child''s first name' using errcode = '22023';
      end if;
      select pp.id into kid_id from public.household_members hm join public.people pp on pp.id = hm.person_id
       where hm.household_id = hid and hm.relationship = 'student' and lower(pp.first_name) = lower(trim(kid ->> 'first_name')) and pp.archived_at is null limit 1;
      if kid_id is null then
        insert into public.people (tenant_id, first_name, last_name, type_flags, status, source, utm)
        select tid, left(trim(kid ->> 'first_name'), 80), last_name, '{lead}', 'lead', coalesce(nullif(p ->> 'source', ''), 'website'), coalesce(p -> 'utm', '{}'::jsonb) from public.people where id = contact
        returning id into kid_id;
        insert into public.household_members (tenant_id, household_id, person_id, relationship) values (tid, hid, kid_id, 'student');
      end if;
      prospects := prospects || kid_id;
      ages := ages || nullif(kid ->> 'age', '')::int;
      who := who || trim(kid ->> 'first_name');
    end loop;
  else
    prospects := array[contact];
    ages := array[null::int];
    who := array[trim(p ->> 'first_name')];
  end if;

  if nullif(p ->> 'session_id', '') is not null then
    select * into s from public.class_sessions where id = (p ->> 'session_id')::uuid and tenant_id = tid and bookable and status = 'scheduled' and starts_at > now() for update;
  end if;
  for i in 1 .. cardinality(prospects) loop
    select * into r from app.upsert_trial_lead(tid, prospects[i], p, ages[i]);
    any_merged := any_merged or r.merged;
    quiet := quiet or r.throttled;
    if r.throttled then continue; end if;
    if s.id is not null and (s.capacity is null or (select count(*) from public.bookings b where b.session_id = s.id and b.status in ('booked', 'attended')) < s.capacity) then
      insert into public.bookings (tenant_id, session_id, person_id, status, source)
      values (tid, s.id, prospects[i], 'booked', 'widget')
      on conflict (session_id, person_id) do update set status = 'booked', cancelled_at = null
      returning id into bid;
      booked := booked + 1;
      update public.leads set trial_booking_id = bid where id = r.lead_id;
      insert into public.lead_activities (tenant_id, lead_id, kind, body) values (tid, r.lead_id, 'trial_booked', 'Booked ' || s.name || ' on ' || to_char(s.starts_at at time zone tz, 'Dy Mon DD HH12:MI AM'));
      perform app.move_lead(r.lead_id, 'trial_scheduled', 'Trial booked from the website');
    end if;
  end loop;

  -- Answer the family and alert the school straight away (sent by outbox_dispatch, every minute).
  if not quiet then
    perform app.enqueue_system_message(tid, case when booked > 0 then 'trial_booked' else 'trial_request_received' end, array[contact],
      jsonb_strip_nulls(jsonb_build_object('student_name', array_to_string(who, ' and '), 'class_name', s.name, 'class_starts_at', case when booked > 0 then s.starts_at end)), 'lead', r.lead_id);
    insert into public.tasks (tenant_id, person_id, lead_id, title, body, due_at, source, related_type, related_id)
    values (tid, prospects[1], r.lead_id, case when booked > 0 then 'New trial booked: ' else 'New trial request: ' end || array_to_string(who, ' and '),
            nullif(trim(p ->> 'message'), ''), now(), 'automation', 'lead', r.lead_id);
    select nullif(trim(settings #>> '{leads,alert_email}'), '') into alert from public.tenants where id = tid;
    if alert is not null then
      insert into public.communications (tenant_id, channel, to_address, template_key, status, data, related_type, related_id)
      values (tid, 'email', alert, 'staff_new_lead', 'queued', jsonb_strip_nulls(jsonb_build_object('student_name', array_to_string(who, ' and '), 'contact_name', trim((p ->> 'first_name') || ' ' || coalesce(p ->> 'last_name', '')),
        'contact', concat_ws(' · ', nullif(trim(p ->> 'phone'), ''), em), 'message', coalesce(nullif(trim(p ->> 'message'), ''), '(no message)'), 'lead_id', r.lead_id::text)), 'lead', r.lead_id);
    end if;
  end if;
  return jsonb_build_object('ok', true, 'booked', booked > 0, 'merged', any_merged);
end;
$$;

-- New leads can start automations too, wherever they come from.
create or replace function app.emit_lead_created() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform app.automation_emit(new.tenant_id, 'lead.created', new.person_id, jsonb_build_object('lead_id', new.id, 'source', new.source), 'lead_created:' || new.id);
  return null;
end; $$;
create trigger emit_lead_created after insert on public.leads for each row execute function app.emit_lead_created();

update public.jobs set schedule = '* * * * *' where name = 'outbox_dispatch';

-- ---------------------------------------------------------------- School settings (one safe way to change them)
create or replace function public.set_school_settings(p_group text, p_patch jsonb)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  tid uuid := app.tenant_id();
begin
  if tid is null or not app.has_permission('settings.manage') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_group not in ('attendance', 'leads', 'privacy', 'ai', 'texting') or jsonb_typeof(p_patch) <> 'object' then
    raise exception 'unknown setting' using errcode = '22023';
  end if;
  if p_group = 'texting' then
    -- The number is a top-level key (indexed, unique across schools).
    if p_patch ? 'sms_number' and nullif(p_patch ->> 'sms_number', '') is not null and (p_patch ->> 'sms_number') !~ '^\+[1-9][0-9]{7,14}$' then
      raise exception 'use the full number, like +15550103300' using errcode = '22023';
    end if;
    update public.tenants set settings = case when nullif(p_patch ->> 'sms_number', '') is null then coalesce(settings, '{}') - 'sms_number' else jsonb_set(coalesce(settings, '{}'), '{sms_number}', p_patch -> 'sms_number') end where id = tid;
    return;
  end if;
  update public.tenants set settings = jsonb_set(coalesce(settings, '{}'), array[p_group], coalesce(settings -> p_group, '{}'::jsonb) || p_patch) where id = tid;
end;
$$;
revoke execute on function public.set_school_settings(text, jsonb) from public, anon;
grant execute on function public.set_school_settings(text, jsonb) to authenticated;

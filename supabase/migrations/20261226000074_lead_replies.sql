-- Texts get answered as texts, and a front desk agent can answer new leads: it replies from the school's own
-- documents, offers real classes, books the one they pick, and hands anything delicate to a person.

alter table public.approval_items drop constraint approval_items_kind_check;
alter table public.approval_items add constraint approval_items_kind_check check (kind in ('drift_outreach', 'action_board', 'doc_intake', 'billing_recovery', 'parent_narrative', 'vision_feedback', 'copilot_write', 'copilot_task', 'lead_reply', 'other'));
-- One draft per message, however often the job runs.
create unique index approval_items_lead_reply_message on public.approval_items ((payload ->> 'message_id')) where kind = 'lead_reply';

/* The phone a conversation is happening on: the sender of its latest inbound text, if that's how they last wrote. */
create or replace function app.thread_text_recipient(p_thread uuid)
returns table (person_id uuid, phone text) language sql stable security definer set search_path = '' as $$
  select c.person_id, p.phone
    from (select m.communication_id from public.thread_messages m where m.thread_id = p_thread and not m.from_staff order by m.created_at desc limit 1) last
    join public.communications c on c.id = last.communication_id and c.channel = 'sms' and c.direction = 'in'
    join public.people p on p.id = c.person_id and p.phone is not null;
$$;
revoke execute on function app.thread_text_recipient(uuid) from public, anon, authenticated;

/* Post a reply in a conversation; if they wrote by text, it also goes back as a text. */
create or replace function app.post_thread_reply(p_thread uuid, p_body text, p_user uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  th public.message_threads;
  r record;
  comm uuid;
begin
  select * into th from public.message_threads where id = p_thread;
  select * into r from app.thread_text_recipient(p_thread);
  if r.person_id is not null then
    insert into public.communications (tenant_id, channel, direction, person_id, household_id, to_address, body_text, status, thread_id, related_type, related_id, created_by, data)
    values (th.tenant_id, 'sms', 'out', r.person_id, th.household_id, r.phone, p_body, 'queued', th.id, 'message_thread', th.id, p_user, '{"reply": true}') returning id into comm;
  end if;
  insert into public.thread_messages (tenant_id, thread_id, sender_user_id, from_staff, body, communication_id) values (th.tenant_id, th.id, p_user, true, p_body, comm);
  update public.message_threads set unread_staff = 0 where id = th.id;
  return case when comm is null then 'app' else 'sms' end;
end;
$$;
revoke execute on function app.post_thread_reply(uuid, text, uuid) from public, anon, authenticated;

create or replace function public.reply_in_thread(p_thread_id uuid, p_body text)
returns text language plpgsql security definer set search_path = '' as $$
begin
  if app.tenant_id() is null or not app.has_permission('comms.send') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if not exists (select 1 from public.message_threads where id = p_thread_id and tenant_id = app.tenant_id()) then
    raise exception 'conversation not found' using errcode = 'P0002';
  end if;
  if length(trim(coalesce(p_body, ''))) not between 1 and 5000 then
    raise exception 'write a message' using errcode = '22023';
  end if;
  -- A person answered, so a waiting suggestion is moot.
  update public.approval_items set status = 'expired' where tenant_id = app.tenant_id() and kind = 'lead_reply' and status = 'pending' and entity_id = p_thread_id;
  return app.post_thread_reply(p_thread_id, trim(p_body), auth.uid());
end;
$$;
revoke execute on function public.reply_in_thread(uuid, text) from public, anon;
grant execute on function public.reply_in_thread(uuid, text) to authenticated;

/* A lead added by hand has no family yet; a text from them needs somewhere to land. */
create or replace function app.household_for_lead(p_lead uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare hid uuid;
begin
  select m.household_id into hid from public.leads l join public.household_members m on m.person_id = l.person_id where l.id = p_lead order by m.created_at limit 1;
  if hid is null then
    insert into public.households (tenant_id, name, primary_payer_person_id, billing_email)
    select p.tenant_id, coalesce(nullif(p.last_name, ''), p.first_name) || ' household', p.id, p.email from public.leads l join public.people p on p.id = l.person_id where l.id = p_lead returning id into hid;
    insert into public.household_members (tenant_id, household_id, person_id, relationship, is_primary_guardian)
    select l.tenant_id, hid, l.person_id, 'student', true from public.leads l where l.id = p_lead;
  end if;
  return hid;
end;
$$;
revoke execute on function app.household_for_lead(uuid) from public, anon, authenticated;

create or replace function public.inbound_sms(p_to text, p_from text, p_body text, p_sid text)
returns jsonb language plpgsql security definer set search_path = '' as $$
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
  select l.id into lid from public.leads l join public.pipeline_stages st on st.id = l.stage_id and st.kind = 'open'
   where l.tenant_id = tid and l.converted_household_id is null and l.lost_reason is null
     and (l.person_id = pid or l.person_id in (select person_id from public.household_members where household_id = hid))
   order by l.created_at desc limit 1;
  if hid is null and lid is not null and opt is null then
    hid := app.household_for_lead(lid);
  end if;
  insert into public.communications (tenant_id, channel, direction, person_id, household_id, to_address, body_text, status, provider, provider_message_id)
  values (tid, 'sms', 'in', pid, hid, p_to, body, 'delivered', 'twilio', p_sid) returning id into comm;

  if opt is not null then
    update public.people set phone_sms_consent = (opt = 'in'), sms_consent_source = 'text: ' || word
     where tenant_id = tid and phone is not null and right(regexp_replace(phone, '[^0-9]', '', 'g'), 10) = frm;
    -- Anything already waiting to go out to this phone must not.
    if opt = 'out' then
      update public.communications set status = 'opted_out' where tenant_id = tid and channel = 'sms' and direction = 'out' and status in ('queued', 'deferred')
        and right(regexp_replace(coalesce(to_address, ''), '[^0-9]', '', 'g'), 10) = frm;
      update public.approval_items i set status = 'expired' from public.message_threads t where i.kind = 'lead_reply' and i.status = 'pending' and i.entity_id = t.id and t.household_id = hid;
    end if;
    return jsonb_build_object('ok', true, 'tenant_id', tid, 'opt', opt);
  end if;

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

/* Open leads whose last message is theirs, from the last day, with nothing drafted for it yet. */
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
     and not exists (select 1 from public.approval_items i where i.kind = 'lead_reply' and i.payload ->> 'message_id' = m.id::text)
   order by m.created_at limit 50;
$$;
revoke execute on function public.leads_awaiting_reply(uuid) from public, anon, authenticated;
grant execute on function public.leads_awaiting_reply(uuid) to service_role;

/*
 * Carry out one approved lead reply: book the class (if one was picked and still has room), then send the text. All or
 * nothing, once. The approver needs messaging and lead permissions; the service role sends what a school set to automatic.
 */
create or replace function public.send_lead_reply(p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  it public.approval_items;
  l public.leads;
  s public.class_sessions;
  via text;
  bid uuid;
  sess uuid;
  service boolean := coalesce(auth.role(), '') = 'service_role';
begin
  select * into it from public.approval_items where id = p_id and kind = 'lead_reply' and status = 'approved' and executed_at is null for update;
  if it.id is null or (not service and (it.tenant_id is distinct from app.tenant_id() or not app.has_permission('ai.approve') or not app.has_permission('comms.send') or not app.has_permission('crm.manage'))) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select * into l from public.leads where id = (it.payload ->> 'lead_id')::uuid and tenant_id = it.tenant_id;
  if l.id is null or not exists (select 1 from public.message_threads where id = it.entity_id and tenant_id = it.tenant_id) then
    raise exception 'that conversation has moved on' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.thread_messages m where m.thread_id = it.entity_id and m.created_at > (select x.created_at from public.thread_messages x where x.id = (it.payload ->> 'message_id')::uuid)) then
    raise exception 'there are newer messages in this conversation; read them first' using errcode = '22023';
  end if;
  sess := nullif(it.payload ->> 'session_id', '')::uuid;
  if sess is not null then
    select * into s from public.class_sessions where id = sess and tenant_id = it.tenant_id for update;
    if s.id is null or s.status <> 'scheduled' or s.starts_at <= now() or (s.capacity is not null and (select count(*) from public.bookings b where b.session_id = s.id and b.person_id <> l.person_id and b.status in ('booked', 'attended')) >= s.capacity) then
      raise exception 'that class is no longer open' using errcode = '22023';
    end if;
    insert into public.bookings (tenant_id, session_id, person_id, status, booked_by_user_id, source) values (it.tenant_id, s.id, l.person_id, 'booked', auth.uid(), 'trial')
    on conflict (session_id, person_id) do update set status = 'booked', cancelled_at = null returning id into bid;
    -- Picking a new time moves the trial; it doesn't add a second one.
    update public.bookings set status = 'cancelled', cancelled_at = now() where id = l.trial_booking_id and id <> bid and status = 'booked';
    update public.leads set trial_booking_id = bid where id = l.id;
    insert into public.lead_activities (tenant_id, lead_id, kind, body, by_user_id) values (it.tenant_id, l.id, 'trial_booked', 'Booked ' || s.name || ' on ' || to_char(s.starts_at at time zone (select timezone from public.tenants where id = it.tenant_id), 'Dy Mon DD HH12:MI AM') || ' by text', auth.uid());
    perform app.move_lead(l.id, 'trial_scheduled', 'Trial booked by text');
  end if;
  via := app.post_thread_reply(it.entity_id, it.payload ->> 'body', auth.uid());
  update public.approval_items set executed_at = now(), execution_result = jsonb_build_object('ok', true, 'summary', case when bid is null then 'Reply sent' else 'Trial booked and reply sent' end, 'detail', jsonb_build_object('via', via, 'booking_id', bid)) where id = it.id;
  return jsonb_build_object('summary', case when bid is null then 'Reply sent' else 'Trial booked and reply sent' end, 'via', via, 'booking_id', bid);
end;
$$;
revoke execute on function public.send_lead_reply(uuid) from public, anon;
grant execute on function public.send_lead_reply(uuid) to authenticated, service_role;

insert into public.jobs (name, schedule, description) values ('lead_replies', '* * * * *', 'Draft (or send, if the school allows it) replies to texts from new leads') on conflict (name) do nothing;

/* Knowledge-base search for a job acting for one school: only that school's documents, and only what families may read.
   Any word may match (people text in sentences); ranking puts the best first. */
create or replace function public.kb_search_public(p_tenant uuid, p_query text, p_embedding extensions.vector default null, p_model text default null, p_k int default 4)
returns table (document_id uuid, title text, content text) language sql stable security definer set search_path = '' as $$
  with c as (select k.* from public.kb_chunks k join public.kb_documents d on d.id = k.document_id and d.audience = 'everyone' where k.tenant_id = p_tenant),
  q as (select nullif(replace(plainto_tsquery('english', coalesce(p_query, ''))::text, '&', '|'), '')::tsquery as tq),
  v as (select c.id, row_number() over (order by c.embedding operator(extensions.<=>) p_embedding) as r from c
         where p_embedding is not null and c.embedding is not null and c.embedding_model = p_model and extensions.vector_dims(c.embedding) = extensions.vector_dims(p_embedding) order by 2 limit 30),
  t as (select c.id, row_number() over (order by ts_rank_cd(c.tsv, q.tq) desc) as r from c, q where c.tsv @@ q.tq order by 2 limit 30)
  select c.document_id, d.title, c.content from (select coalesce(v.id, t.id) as id, coalesce(1.0 / (60 + v.r), 0) + coalesce(1.0 / (60 + t.r), 0) as score from v full join t on t.id = v.id) f
    join c on c.id = f.id join public.kb_documents d on d.id = c.document_id order by f.score desc limit greatest(1, least(p_k, 10));
$$;
revoke execute on function public.kb_search_public(uuid, text, extensions.vector, text, int) from public, anon, authenticated;
grant execute on function public.kb_search_public(uuid, text, extensions.vector, text, int) to service_role;

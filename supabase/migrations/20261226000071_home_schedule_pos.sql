-- Families see the classes their child can actually join (rank and age, as on the instructor's roster), plus
-- anything already booked. The register opens with what this school really sells.

create or replace view public.v_upcoming_for_person with (security_invoker = true) as
  select p.id as person_id, s.id as session_id, s.tenant_id, s.name, s.starts_at, s.ends_at, s.status, s.capacity, s.bookable,
         s.cancellation_window_min, s.location_id, b.id as booking_id, b.status as booking_status, b.waitlist_position, public.session_taken(s.id) as taken
    from public.people p
    join public.class_sessions s on s.tenant_id = p.tenant_id and s.starts_at > now() and s.starts_at < now() + interval '21 days'
    left join public.class_templates t on t.id = s.template_id
    left join public.bookings b on b.session_id = s.id and b.person_id = p.id and b.status <> 'cancelled'
   where b.id is not null
      or exists (select 1 from public.enrollments e left join public.ranks r on r.id = e.current_rank_id
                  where e.person_id = p.id and e.status = 'active' and e.program_id = any (s.program_ids)
                    and (t.rank_min_position is null or coalesce(r.position, 1) >= t.rank_min_position)
                    and (t.rank_max_position is null or coalesce(r.position, 1) <= t.rank_max_position)
                    and (t.age_min is null or p.dob is null or extract(year from age(s.starts_at::date, p.dob)) >= t.age_min)
                    and (t.age_max is null or p.dob is null or extract(year from age(s.starts_at::date, p.dob)) <= t.age_max));

create or replace function public.pos_quick_items(p_location_id uuid, p_limit int default 18)
returns table (product_id uuid, product_name text, image_path text, sold int, variants jsonb)
language sql stable security invoker set search_path = ''
as $$
  select v.product_id, min(v.product_name), min(p.images[1]),
         coalesce((select sum(l.qty)::int from public.pos_sale_lines l join public.pos_sales s on s.id = l.sale_id join public.product_variants pv on pv.id = l.variant_id
                    where pv.product_id = v.product_id and s.status = 'completed' and s.created_at > now() - interval '180 days'), 0) as sold,
         jsonb_agg(jsonb_build_object('variantId', v.variant_id, 'size', v.options ->> 'size', 'sku', v.sku, 'barcode', v.barcode, 'priceCents', v.price_cents, 'onHand', v.on_hand) order by v.sku)
    from public.v_inventory v join public.products p on p.id = v.product_id
   where v.location_id = p_location_id and p.active
   group by v.product_id order by 4 desc, 2 limit least(p_limit, 48);
$$;
revoke execute on function public.pos_quick_items(uuid, int) from public, anon;
grant execute on function public.pos_quick_items(uuid, int) to authenticated;

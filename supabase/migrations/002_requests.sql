-- Запросы на закуп: цех просит ткань, фурнитуру и прочее со своего телефона.
--
-- Цех входит по логину и к таблицам напрямую не допущен: у него нет ни одного
-- права в grants, а свои договоры и заявки он получает через функции ниже.
-- Название цеха берётся из профиля, а не из запроса, — выдать себя за другой
-- цех нельзя.

alter table public.profiles add column workshop text;

alter table public.grants drop constraint grants_section_check;
alter table public.grants add constraint grants_section_check
  check (section in ('orders', 'shipments', 'documents', 'models', 'supplies', 'requests'));

create table public.requests (
  id uuid primary key default gen_random_uuid(),
  workshop text not null,
  kind text not null check (kind in ('fabric', 'supply', 'other')),
  order_id text not null default '',
  name text not null,
  size text not null default '',
  color text not null default '',
  qty numeric not null check (qty > 0 and qty < 1000000),
  unit text not null,
  need_by date,
  note text not null default '',
  photo text not null default '',
  status text not null default 'new'
    check (status in ('new', 'question', 'accepted', 'bought', 'given', 'declined', 'cancelled')),
  answer text not null default '',
  taken_by text not null default '',
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid
);
create index requests_shop on public.requests (workshop, created_at desc);

-- Накладная на купленное: поставщик и цена. Отдельно, потому что это деньги.
create table public.request_bills (
  request_id uuid primary key references public.requests (id) on delete cascade,
  supplier text not null default '',
  qty numeric,
  unit text not null default '',
  price numeric,
  photo text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.requests enable row level security;
alter table public.request_bills enable row level security;
revoke all on public.requests, public.request_bills from anon, authenticated;
grant select on public.requests, public.request_bills to authenticated;

create policy "запросы видит тот, кому открыт раздел" on public.requests for select to authenticated
  using (private.can(array['requests'], 'view'));
create policy "накладные — раздел и деньги" on public.request_bills for select to authenticated
  using (private.can(array['requests'], 'view') and (select private.has_money()));

-- ── раздел «Запросы» видит договоры, модели и фурнитуру, без денег ──────
create or replace function private.allowed(kind text, part text, need text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare s text[];
begin
  if private.is_admin() then return true; end if;
  if part = 'money' and not private.has_money() then return false; end if;
  if need = 'view' then
    s := case
      when kind in ('meta', 'workshop') and part = 'main' then array['orders', 'shipments', 'documents', 'models', 'supplies', 'requests']
      when kind = 'order' and part = 'main' then array['orders', 'shipments', 'documents', 'models', 'supplies', 'requests']
      when kind = 'order' and part = 'money' then array['orders', 'shipments', 'models']
      when kind = 'order' and part = 'docs' then array['orders', 'documents']
      when kind = 'order' and part = 'driver' then array['orders', 'shipments']
      when kind in ('shipment', 'carriage') then array['shipments']
      when kind = 'model' and part = 'main' then array['orders', 'models', 'supplies', 'requests']
      when kind = 'model' then array['models']
      when kind = 'supplier' then array['models', 'supplies']
      when kind = 'supply' and part = 'main' then array['supplies', 'requests']
      when kind in ('supply') or (kind = 'workshop' and part = 'contacts') then array['supplies']
      else array[]::text[] end;
  else
    s := case
      when kind = 'order' and part = 'docs' then array['orders', 'documents']
      when kind in ('order', 'meta') or (kind = 'workshop' and part = 'main') then array['orders']
      when kind in ('shipment', 'carriage') then array['shipments']
      when kind = 'model' then array['models']
      when kind = 'supplier' then array['models', 'supplies']
      when kind = 'supply' or (kind = 'workshop' and part = 'contacts') then array['supplies']
      else array[]::text[] end;
  end if;
  return private.can(s, need);
end $$;

-- ── сторона цеха ────────────────────────────────────────────────────────
create function private.my_workshop() returns text
language sql stable security definer set search_path = '' as $$
  select p.workshop from public.profiles p
  where p.user_id = (select auth.uid()) and p.active and p.workshop is not null
$$;

-- Договоры цеха, которые ещё шьются: без цен, документов и чужих цехов.
create function private.shop_orders(shop text) returns setof public.records
language sql stable security definer set search_path = '' as $$
  select r.* from public.records r
  where r.kind = 'order' and r.part = 'main' and r.doc -> 'workshops' ? shop
    and coalesce(r.doc -> 'shipment' ->> 'date', '') = '' and coalesce(r.doc ->> 'status', '') = ''
$$;

create function public.my_workshop() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare shop text := private.my_workshop();
begin
  if shop is null then return null; end if;
  return jsonb_build_object('workshop', shop, 'orders', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id, 'contract_no', coalesce(r.doc ->> 'contract_no', ''), 'item', coalesce(r.doc ->> 'item', ''),
      'photo', coalesce(r.doc ->> 'photo', ''), 'ordered_qty', r.doc -> 'ordered_qty',
      'material', coalesce(nullif(r.doc ->> 'material', ''), m.doc -> 'fabric' ->> 'name', ''),
      'rate', m.doc -> 'rate', 'accessories', coalesce((
        select jsonb_agg(jsonb_build_object('name', a ->> 'name', 'size', a ->> 'size', 'per_item', a -> 'per_item', 'unit', a ->> 'unit'))
        from jsonb_array_elements(case when jsonb_typeof(m.doc -> 'accessories') = 'array' then m.doc -> 'accessories' else '[]'::jsonb end) a), '[]'::jsonb),
      'colors', coalesce((
        select jsonb_agg(jsonb_build_object('name', c ->> 'name', 'qty', c -> 'qty'))
        from jsonb_array_elements(case when jsonb_typeof(r.doc -> 'colors') = 'array' then r.doc -> 'colors' else '[]'::jsonb end) c), '[]'::jsonb)
      ) order by r.doc ->> 'order_date' desc)
    from private.shop_orders(shop) r
    left join public.records m on m.kind = 'model' and m.part = 'main' and m.id = r.doc ->> 'model'), '[]'::jsonb));
end $$;

-- Путь принятой фурнитуры виден по самой позиции в разделе «Фурнитура».
create function public.my_requests() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x.j order by x.created_at desc), '[]'::jsonb) from (
    select q.created_at, jsonb_build_object('id', q.id, 'kind', q.kind, 'order_id', q.order_id, 'name', q.name, 'size', q.size,
      'color', q.color, 'qty', q.qty, 'unit', q.unit, 'need_by', q.need_by, 'note', q.note, 'photo', q.photo,
      'answer', q.answer, 'created_at', q.created_at, 'version', q.version, 'status',
      case when q.kind = 'supply' and q.status = 'accepted' and s.doc ->> 'status' in ('bought', 'given')
        then s.doc ->> 'status' else q.status end) j
    from public.requests q
    left join public.records s on s.kind = 'supply' and s.part = 'main' and s.id = q.id::text
    where q.workshop = private.my_workshop()
    order by q.created_at desc limit 200) x
$$;

-- Отправить новую или исправить свою, пока её не приняли.
create function public.send_request(req jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare shop text := private.my_workshop(); old public.requests; new_row public.requests; ord text := coalesce(req ->> 'order_id', '');
  f text; n numeric;
begin
  if shop is null then raise exception 'нет доступа' using errcode = '42501'; end if;
  if coalesce(req ->> 'kind', '') not in ('fabric', 'supply', 'other') then raise exception 'неизвестный вид заявки'; end if;
  if length(btrim(coalesce(req ->> 'name', ''))) = 0 or length(btrim(coalesce(req ->> 'unit', ''))) = 0 then
    raise exception 'не заполнено название или единица'; end if;
  foreach f in array array['name', 'size', 'color', 'unit', 'note'] loop
    if length(coalesce(req ->> f, '')) > (case when f = 'note' then 500 else 120 end) then raise exception 'слишком длинное поле'; end if;
  end loop;
  begin n := (req ->> 'qty')::numeric; exception when others then raise exception 'количество должно быть числом'; end;
  if n is null or n = 'NaN'::numeric or n <= 0 or n >= 1000000 then raise exception 'количество должно быть больше нуля'; end if;
  if ord <> '' and not exists (select 1 from private.shop_orders(shop) r where r.id = ord) then
    raise exception 'это не ваш договор' using errcode = '42501'; end if;
  -- Картинка — только из нашего хранилища: её потом показывает панель.
  if coalesce(req ->> 'photo', '') !~ '^(https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/photos/request-[A-Za-z0-9._-]+)?$' then
    raise exception 'фото не из хранилища'; end if;

  if req ->> 'id' is not null then
    select * into old from public.requests q where q.id = (req ->> 'id')::uuid and q.workshop = shop for update;
    if not found or old.status not in ('new', 'question') then
      raise exception 'заявку уже приняли или закрыли' using errcode = 'P0409'; end if;
    update public.requests q set kind = req ->> 'kind', order_id = ord, name = btrim(req ->> 'name'), size = btrim(coalesce(req ->> 'size', '')),
      color = btrim(coalesce(req ->> 'color', '')), qty = n, unit = btrim(req ->> 'unit'), need_by = nullif(req ->> 'need_by', '')::date,
      note = btrim(coalesce(req ->> 'note', '')), photo = coalesce(req ->> 'photo', ''), status = 'new', version = q.version + 1, updated_at = now()
    where q.id = old.id returning * into new_row;
  else
    if (select count(*) from public.requests q where q.workshop = shop and q.created_at > now() - interval '1 day') >= 200 then
      raise exception 'слишком много заявок за день'; end if;
    insert into public.requests (workshop, kind, order_id, name, size, color, qty, unit, need_by, note, photo, created_by)
    values (shop, req ->> 'kind', ord, btrim(req ->> 'name'), btrim(coalesce(req ->> 'size', '')), btrim(coalesce(req ->> 'color', '')),
      n, btrim(req ->> 'unit'), nullif(req ->> 'need_by', '')::date, btrim(coalesce(req ->> 'note', '')), coalesce(req ->> 'photo', ''), auth.uid())
    returning * into new_row;
  end if;
  perform private.request_log(old, new_row, 'Заявка цеха ' || shop);
  return new_row.id;
end $$;

create function public.cancel_request(request uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare old public.requests; new_row public.requests;
begin
  select * into old from public.requests q where q.id = request and q.workshop = private.my_workshop() for update;
  if not found or old.status not in ('new', 'question') then
    raise exception 'заявку уже приняли или закрыли' using errcode = 'P0409'; end if;
  update public.requests q set status = 'cancelled', version = q.version + 1, updated_at = now() where q.id = request returning * into new_row;
  perform private.request_log(old, new_row, 'Цех отменил заявку');
end $$;

create function private.request_log(old public.requests, new_row public.requests, message text) returns void
language sql security definer set search_path = '' as $$
  insert into public.audit (who, email, message, action, kind, id, part, before, after)
  values (auth.uid(), coalesce(auth.jwt() ->> 'email', ''), message, case when old.id is null then 'insert' else 'update' end,
    'request', new_row.id::text, 'main', case when old.id is null then null else to_jsonb(old) end, to_jsonb(new_row))
$$;

-- ── сторона закупа ──────────────────────────────────────────────────────
-- Принять, уточнить, отклонить, отметить покупку. ver — версия, которую видели
-- на экране: разошлась — значит заявку уже взял кто-то другой.
create function public.answer_request(request uuid, to_status text, ver integer, answer text default '', ord text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare q public.requests; after_row public.requests; place integer; who text;
begin
  if not private.can(array['requests'], 'edit') then raise exception 'нет прав' using errcode = '42501'; end if;
  select * into q from public.requests r where r.id = request for update;
  if not found or q.version <> ver then raise exception 'заявку уже изменили' using errcode = 'P0409'; end if;
  if not (case q.status
      when 'new' then to_status in ('accepted', 'question', 'declined')
      when 'question' then to_status in ('accepted', 'question', 'declined')
      when 'accepted' then to_status = 'new' or (to_status = 'bought' and q.kind <> 'supply')
      when 'bought' then to_status in ('given', 'accepted')
      when 'given' then to_status = 'bought'
      when 'declined' then to_status = 'new'
      else false end) then
    raise exception 'так изменить заявку нельзя'; end if;
  if to_status in ('question', 'declined') and length(btrim(answer)) = 0 then raise exception 'напишите цеху причину'; end if;
  if ord is not null and ord <> '' and not exists (select 1 from public.records r where r.kind = 'order' and r.part = 'main' and r.id = ord) then
    raise exception 'такого договора нет'; end if;
  select coalesce(nullif(p.name, ''), p.email) into who from public.profiles p where p.user_id = auth.uid();
  perform set_config('app.message', 'Запрос на закуп', true);

  if q.kind = 'supply' and to_status = 'accepted' then
    if coalesce(nullif(ord, ''), q.order_id) = '' then raise exception 'укажите договор'; end if;
    select coalesce(max(r.pos), -1) + 1 into place from public.records r where r.kind = 'supply';
    insert into public.records (kind, id, part, doc, pos) values
      ('supply', q.id::text, 'main', jsonb_build_object('id', q.id, 'order', coalesce(nullif(ord, ''), q.order_id), 'workshop', q.workshop,
        'name', q.name, 'size', q.size, 'color', q.color, 'qty', q.qty, 'unit', q.unit, 'source', 'request', 'accessory', '',
        'today', false, 'due', coalesce(q.need_by::text, ''), 'status', 'need', 'buyer', '', 'bought_at', '', 'given_at', '',
        'photo', q.photo, 'note', q.note), place),
      ('supply', q.id::text, 'money', '{"price": null}'::jsonb, place);
  elsif q.kind = 'supply' and q.status = 'accepted' and to_status = 'new' then
    if exists (select 1 from public.records r where r.kind = 'supply' and r.part = 'main' and r.id = q.id::text
        and r.doc ->> 'status' <> 'need') then
      raise exception 'фурнитура по этой заявке уже куплена'; end if;
    delete from public.records r where r.kind = 'supply' and r.id = q.id::text;
  end if;

  update public.requests r set status = to_status, order_id = coalesce(nullif(ord, ''), r.order_id), version = r.version + 1, updated_at = now(),
    answer = case when to_status in ('question', 'declined') then left(btrim(answer_request.answer), 500) else '' end,
    taken_by = case when to_status = 'new' then '' when to_status = 'accepted' and q.status in ('new', 'question') then coalesce(who, '') else r.taken_by end
  where r.id = request returning * into after_row;
  perform private.request_log(q, after_row, 'Запрос на закуп: ' || to_status);
end $$;

create function public.save_bill(request uuid, bill jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare ph text := coalesce(bill ->> 'photo', '');
begin
  if not (private.can(array['requests'], 'edit') and private.has_money()) then raise exception 'нет прав' using errcode = '42501'; end if;
  if ph !~ '^(https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/photos/request-[A-Za-z0-9._-]+)?$' then raise exception 'фото не из хранилища'; end if;
  insert into public.request_bills as b (request_id, supplier, qty, unit, price, photo)
  values (request, left(coalesce(bill ->> 'supplier', ''), 120), (bill ->> 'qty')::numeric, left(coalesce(bill ->> 'unit', ''), 20), (bill ->> 'price')::numeric, ph)
  on conflict (request_id) do update set supplier = excluded.supplier, qty = excluded.qty, unit = excluded.unit,
    price = excluded.price, photo = excluded.photo, updated_at = now();
end $$;

-- Сменить цех у логина или отключить его. Прав по разделам у логина цеха нет.
create function public.set_workshop(person uuid, shop text, is_active boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'нет прав' using errcode = '42501'; end if;
  if not exists (select 1 from public.records r where r.kind = 'workshop' and r.part = 'main' and r.id = shop) then
    raise exception 'такого цеха нет'; end if;
  update public.profiles p set workshop = shop, active = is_active where p.user_id = person and p.workshop is not null and not p.is_admin;
  if not found then raise exception 'такого логина нет'; end if;
end $$;

-- Логин цеха не превратить в сотрудника галочкой: права и цех несовместимы.
create or replace function public.set_access(person uuid, sections jsonb, money boolean, is_active boolean, admin boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'нет прав' using errcode = '42501'; end if;
  if person = auth.uid() and not (admin and is_active) then
    raise exception 'нельзя снять права администратора с самого себя';
  end if;
  update public.profiles set can_money = money, active = is_active, is_admin = admin where user_id = person and workshop is null;
  if not found then raise exception 'такого человека нет'; end if;
  delete from public.grants where user_id = person;
  insert into public.grants (user_id, section, level)
  select person, key, value from jsonb_each_text(sections) where value in ('view', 'edit');
end $$;

revoke all on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated;
-- Эти двое отдают данные без проверки и нужны только функциям выше.
revoke all on function private.shop_orders(text), private.request_log(public.requests, public.requests, text), private.stamp() from authenticated;

revoke all on function public.my_workshop(), public.my_requests(), public.send_request(jsonb), public.cancel_request(uuid),
  public.answer_request(uuid, text, integer, text, text), public.save_bill(uuid, jsonb), public.set_workshop(uuid, text, boolean) from public, anon;
grant execute on function public.my_workshop(), public.my_requests(), public.send_request(jsonb), public.cancel_request(uuid),
  public.answer_request(uuid, text, integer, text, text), public.save_bill(uuid, jsonb), public.set_workshop(uuid, text, boolean) to authenticated;

-- Фото: цех кладёт только свои, с именем request-…
create policy "фото к заявке" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and name like 'request-%'
    and (private.my_workshop() is not null or private.can(array['requests'], 'edit')));

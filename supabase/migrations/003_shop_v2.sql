-- Заявка из нескольких позиций, «Честный знак» и список отправки.

alter table public.requests drop constraint requests_kind_check;
alter table public.requests add constraint requests_kind_check check (kind in ('fabric', 'supply', 'other', 'chz'));
alter table public.requests add column batch uuid;
-- ЧЗ: 'base' — коды на договор, 'extra' — дополнительные, по цветам и размерам.
alter table public.requests add column chz text not null default '' check (chz in ('', 'base', 'extra'));
alter table public.requests add column details jsonb not null default '[]'::jsonb;
-- Дополнительные коды по договору запрашивают один раз, и коды на договор — тоже.
create unique index requests_chz_once on public.requests (workshop, order_id, chz)
  where kind = 'chz' and status not in ('cancelled', 'declined');

create table public.packing (
  id uuid primary key default gen_random_uuid(),
  workshop text not null,
  order_id text not null,
  items jsonb not null,          -- [{"color": "...", "size": "38", "qty": 24}]
  bags jsonb not null,           -- [41.15, 34.75] — вес каждого мешка, кг
  qty integer not null,
  weight numeric not null,
  declared numeric,              -- общий вес по бумажке цеха
  note text not null default '',
  status text not null default 'sent' check (status in ('sent', 'returned', 'accepted')),
  answer text not null default '',
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid
);
create index packing_shop on public.packing (workshop, created_at desc);
alter table public.packing enable row level security;
revoke all on public.packing from anon, authenticated;
grant select on public.packing to authenticated;
create policy "списки отправки видит тот, кому открыт раздел" on public.packing for select to authenticated
  using (private.can(array['requests', 'shipments'], 'view'));

-- Договоры цеха. Заказ делят между цехами по цветам: у цвета стоит цех. Если
-- цвета ещё не разделены, цех видит все — с пометкой undivided.
create or replace function public.my_workshop() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare shop text := private.my_workshop();
begin
  if shop is null then return null; end if;
  return jsonb_build_object('workshop', shop, 'orders', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id, 'contract_no', coalesce(r.doc ->> 'contract_no', ''), 'item', coalesce(r.doc ->> 'item', ''),
      'photo', coalesce(r.doc ->> 'photo', ''), 'ordered_qty', r.doc -> 'ordered_qty',
      'undivided', not d.divided and jsonb_array_length(r.doc -> 'workshops') > 1,
      'divided', d.divided,
      'accessories', coalesce((
        select jsonb_agg(jsonb_build_object('name', a ->> 'name', 'size', a ->> 'size', 'per_item', a -> 'per_item', 'unit', a ->> 'unit', 'photo', a ->> 'photo'))
        from jsonb_array_elements(case when jsonb_typeof(m.doc -> 'accessories') = 'array' then m.doc -> 'accessories' else '[]'::jsonb end) a), '[]'::jsonb),
      'colors', coalesce((
        select jsonb_agg(jsonb_build_object('name', c ->> 'name', 'hex', c ->> 'hex', 'qty', c -> 'qty', 'sizes', coalesce(c ->> 'sizes', '')) order by n)
        from jsonb_array_elements(d.colors) with ordinality x(c, n)
        where not d.divided or coalesce(c -> 'shops', '[]'::jsonb) ? shop), '[]'::jsonb)
      ) order by r.doc ->> 'order_date' desc)
    from private.shop_orders(shop) r
    cross join lateral (
      select z.colors, exists (select 1 from jsonb_array_elements(z.colors) e where jsonb_array_length(coalesce(e -> 'shops', '[]'::jsonb)) > 0) as divided
      from (select case when jsonb_typeof(r.doc -> 'colors') = 'array' then r.doc -> 'colors' else '[]'::jsonb end as colors) z) d
    left join public.records m on m.kind = 'model' and m.part = 'main' and m.id = r.doc ->> 'model'), '[]'::jsonb));
end $$;

create or replace function public.my_requests() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x.j order by x.created_at desc), '[]'::jsonb) from (
    select q.created_at, jsonb_build_object('id', q.id, 'kind', q.kind, 'order_id', q.order_id, 'name', q.name, 'size', q.size,
      'color', q.color, 'qty', q.qty, 'unit', q.unit, 'need_by', q.need_by, 'note', q.note, 'photo', q.photo, 'batch', q.batch,
      'chz', q.chz, 'details', q.details, 'answer', q.answer, 'created_at', q.created_at, 'version', q.version, 'status',
      case when q.kind = 'supply' and q.status = 'accepted' and s.doc ->> 'status' in ('bought', 'given')
        then s.doc ->> 'status' else q.status end) j
    from public.requests q
    left join public.records s on s.kind = 'supply' and s.part = 'main' and s.id = q.id::text
    where q.workshop = private.my_workshop()
    order by q.created_at desc limit 300) x
$$;

-- Сетка «цвет × размер»: только целые штуки больше нуля, без повторов.
create function private.grid(raw jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare x jsonb; out jsonb := '[]'::jsonb; n numeric; seen text[] := '{}'; k text;
begin
  if jsonb_typeof(raw) is distinct from 'array' or jsonb_array_length(raw) = 0 or jsonb_array_length(raw) > 1000 then raise exception 'список пустой'; end if;
  for x in select value from jsonb_array_elements(raw) loop
    if jsonb_typeof(x -> 'qty') is distinct from 'number' then raise exception 'количество должно быть числом'; end if;
    n := (x ->> 'qty')::numeric;
    if n <> trunc(n) or n <= 0 or n >= 100000 then raise exception 'количество — целое и больше нуля'; end if;
    if length(btrim(coalesce(x ->> 'color', ''))) = 0 or length(x ->> 'color') > 120 or length(btrim(coalesce(x ->> 'size', ''))) = 0 or length(x ->> 'size') > 20 then
      raise exception 'нет цвета или размера'; end if;
    k := (x ->> 'color') || chr(1) || (x ->> 'size');
    if k = any (seen) then raise exception 'цвет и размер повторяются'; end if;
    seen := seen || k;
    out := out || jsonb_build_object('color', x ->> 'color', 'size', x ->> 'size', 'qty', n::integer);
  end loop;
  return out;
end $$;

create function private.grid_sum(g jsonb) returns integer
language sql immutable set search_path = '' as $$ select coalesce(sum((x ->> 'qty')::integer), 0)::integer from jsonb_array_elements(g) x $$;

-- Одна заявка из нескольких позиций: либо записались все, либо ни одной.
create function public.send_batch(ord text, items jsonb, need text default '', note text default '', photo text default '') returns uuid
language plpgsql security definer set search_path = '' as $$
declare shop text := private.my_workshop(); x jsonb; b uuid := gen_random_uuid(); n numeric; blank public.requests; new_row public.requests;
begin
  if shop is null then raise exception 'нет доступа' using errcode = '42501'; end if;
  if not exists (select 1 from private.shop_orders(shop) r where r.id = ord) then raise exception 'это не ваш договор' using errcode = '42501'; end if;
  if jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) = 0 or jsonb_array_length(items) > 100 then raise exception 'заявка пустая'; end if;
  if length(note) > 500 then raise exception 'слишком длинное примечание'; end if;
  if coalesce(photo, '') !~ '^(https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/photos/request-[A-Za-z0-9._-]+)?$' then raise exception 'фото не из хранилища'; end if;
  if (select count(*) from public.requests q where q.workshop = shop and q.created_at > now() - interval '1 day') + jsonb_array_length(items) > 400 then
    raise exception 'слишком много заявок за день'; end if;
  for x in select value from jsonb_array_elements(items) loop
    if length(btrim(coalesce(x ->> 'name', ''))) = 0 or length(btrim(coalesce(x ->> 'unit', ''))) = 0
      or greatest(length(x ->> 'name'), length(coalesce(x ->> 'size', '')), length(coalesce(x ->> 'color', '')), length(x ->> 'unit')) > 120 then
      raise exception 'не заполнена позиция'; end if;
    begin n := (x ->> 'qty')::numeric; exception when others then raise exception 'количество должно быть числом'; end;
    if n is null or n = 'NaN'::numeric or n <= 0 or n >= 1000000 then raise exception 'количество должно быть больше нуля'; end if;
    insert into public.requests (workshop, kind, order_id, name, size, color, qty, unit, need_by, note, photo, batch, created_by)
    values (shop, 'supply', ord, btrim(x ->> 'name'), btrim(coalesce(x ->> 'size', '')), btrim(coalesce(x ->> 'color', '')), n, btrim(x ->> 'unit'),
      nullif(need, '')::date, btrim(note), coalesce(photo, ''), b, auth.uid()) returning * into new_row;
    perform private.request_log(blank, new_row, 'Заявка цеха ' || shop);
  end loop;
  return b;
end $$;

create function public.send_chz(ord text, what text, details jsonb default '[]', note text default '') returns uuid
language plpgsql security definer set search_path = '' as $$
declare shop text := private.my_workshop(); g jsonb := '[]'::jsonb; total integer := 0; blank public.requests; new_row public.requests;
begin
  if shop is null then raise exception 'нет доступа' using errcode = '42501'; end if;
  if not exists (select 1 from private.shop_orders(shop) r where r.id = ord) then raise exception 'это не ваш договор' using errcode = '42501'; end if;
  if what not in ('base', 'extra') then raise exception 'неизвестный запрос'; end if;
  if length(note) > 500 then raise exception 'слишком длинное примечание'; end if;
  if what = 'extra' then g := private.grid(details); total := private.grid_sum(g); end if;
  begin
    insert into public.requests (workshop, kind, order_id, name, qty, unit, note, chz, details, batch, created_by)
    values (shop, 'chz', ord, case what when 'base' then 'Честный знак' else 'Честный знак, дополнительно' end, greatest(total, 1),
      case what when 'base' then 'договор' else 'шт' end, btrim(note), what, g, gen_random_uuid(), auth.uid()) returning * into new_row;
  exception when unique_violation then
    raise exception 'по этому договору уже запрашивали' using errcode = 'P0409';
  end;
  perform private.request_log(blank, new_row, 'Заявка цеха ' || shop);
  return new_row.id;
end $$;

create function public.my_packing() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'order_id', p.order_id, 'items', p.items, 'bags', p.bags, 'qty', p.qty, 'weight', p.weight,
    'declared', p.declared, 'note', p.note, 'status', p.status, 'answer', p.answer, 'created_at', p.created_at) order by p.created_at desc), '[]'::jsonb)
  from (select * from public.packing where workshop = private.my_workshop() order by created_at desc limit 100) p
$$;

-- Новый список или правка своего, пока его не приняли. Итоги считает сервер.
create function public.send_packing(ord text, items jsonb, bags jsonb, declared numeric default null, note text default '', list uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare shop text := private.my_workshop(); g jsonb; b jsonb; w numeric := 0; n numeric; old public.packing; row_ public.packing;
begin
  if shop is null then raise exception 'нет доступа' using errcode = '42501'; end if;
  if not exists (select 1 from private.shop_orders(shop) r where r.id = ord) then raise exception 'это не ваш договор' using errcode = '42501'; end if;
  g := private.grid(items);
  if jsonb_typeof(bags) is distinct from 'array' or jsonb_array_length(bags) = 0 or jsonb_array_length(bags) > 500 then raise exception 'не указаны мешки'; end if;
  for b in select value from jsonb_array_elements(bags) loop
    if jsonb_typeof(b) is distinct from 'number' then raise exception 'вес мешка — число'; end if;
    n := (b #>> '{}')::numeric;
    if n <= 0 or n >= 1000 then raise exception 'вес мешка — больше нуля и меньше тонны'; end if;
    w := w + n;
  end loop;
  if declared is not null and not (declared > 0 and declared < 1000000) then raise exception 'неверный общий вес'; end if;
  if length(note) > 500 then raise exception 'слишком длинное примечание'; end if;
  if list is not null then
    select * into old from public.packing p where p.id = list and p.workshop = shop and p.order_id = ord for update;
    if not found or old.status = 'accepted' then raise exception 'список уже приняли' using errcode = 'P0409'; end if;
    update public.packing p set items = g, bags = send_packing.bags, qty = private.grid_sum(g), weight = w, declared = send_packing.declared,
      note = btrim(send_packing.note), status = 'sent', answer = '', version = p.version + 1, updated_at = now() where p.id = list returning * into row_;
  else
    if (select count(*) from public.packing p where p.workshop = shop and p.created_at > now() - interval '1 day') >= 100 then
      raise exception 'слишком много списков за день'; end if;
    insert into public.packing (workshop, order_id, items, bags, qty, weight, declared, note, created_by)
    values (shop, ord, g, send_packing.bags, private.grid_sum(g), w, send_packing.declared, btrim(send_packing.note), auth.uid()) returning * into row_;
  end if;
  insert into public.audit (who, email, message, action, kind, id, part, before, after)
  values (auth.uid(), coalesce(auth.jwt() ->> 'email', ''), 'Список отправки, цех ' || shop, case when old.id is null then 'insert' else 'update' end,
    'packing', row_.id::text, 'main', case when old.id is null then null else to_jsonb(old) end, to_jsonb(row_));
  return row_.id;
end $$;

create function public.answer_packing(list uuid, to_status text, ver integer, answer text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare old public.packing; row_ public.packing;
begin
  if not private.can(array['requests'], 'edit') then raise exception 'нет прав' using errcode = '42501'; end if;
  select * into old from public.packing p where p.id = list for update;
  if not found or old.version <> ver then raise exception 'список уже изменили' using errcode = 'P0409'; end if;
  if to_status not in ('sent', 'returned', 'accepted') then raise exception 'так изменить список нельзя'; end if;
  if to_status = 'returned' and length(btrim(answer)) = 0 then raise exception 'напишите цеху, что исправить'; end if;
  update public.packing p set status = to_status, answer = case when to_status = 'returned' then left(btrim(answer_packing.answer), 500) else '' end,
    version = p.version + 1, updated_at = now() where p.id = list returning * into row_;
  insert into public.audit (who, email, message, action, kind, id, part, before, after)
  values (auth.uid(), coalesce(auth.jwt() ->> 'email', ''), 'Список отправки: ' || to_status, 'update', 'packing', row_.id::text, 'main', to_jsonb(old), to_jsonb(row_));
end $$;

-- Прежняя отправка по одной позиции больше не нужна: ткань цех не заказывает.
drop function public.send_request(jsonb);

-- ЧЗ не покупают: принято → готово (given). Остальной путь прежний.
create or replace function public.answer_request(request uuid, to_status text, ver integer, answer text default '', ord text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare q public.requests; after_row public.requests; place integer; who text;
begin
  if not private.can(array['requests'], 'edit') then raise exception 'нет прав' using errcode = '42501'; end if;
  select * into q from public.requests r where r.id = request for update;
  if not found or q.version <> ver then raise exception 'заявку уже изменили' using errcode = 'P0409'; end if;
  if not (case q.status
      when 'new' then to_status in ('accepted', 'question', 'declined')
      when 'question' then to_status in ('accepted', 'question', 'declined')
      when 'accepted' then to_status = 'new' or (to_status = 'bought' and q.kind not in ('supply', 'chz')) or (to_status = 'given' and q.kind = 'chz')
      when 'bought' then to_status in ('given', 'accepted')
      when 'given' then to_status = case when q.kind = 'chz' then 'accepted' else 'bought' end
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
exception when unique_violation then
  raise exception 'по этому договору уже есть другой такой запрос' using errcode = 'P0409';
end $$;

revoke all on function private.grid(jsonb), private.grid_sum(jsonb) from public, anon, authenticated;
revoke all on function public.send_batch(text, jsonb, text, text, text), public.send_chz(text, text, jsonb, text), public.my_packing(),
  public.send_packing(text, jsonb, jsonb, numeric, text, uuid), public.answer_packing(uuid, text, integer, text) from public, anon;
grant execute on function public.send_batch(text, jsonb, text, text, text), public.send_chz(text, text, jsonb, text), public.my_packing(),
  public.send_packing(text, jsonb, jsonb, numeric, text, uuid), public.answer_packing(uuid, text, integer, text) to authenticated;

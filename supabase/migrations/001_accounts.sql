-- Данные сайта, вход и доступы.
--
-- Всё хранится записями (kind, id, part): у заказа отдельно лежат основные
-- поля, деньги, документы и водитель. Сервер отдаёт часть только тому, кому
-- она разрешена, — спрятать поле на странице было бы не защитой.

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

-- ── люди и права ────────────────────────────────────────────────────────
create table public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text not null default '',
  name text not null default '',
  is_admin boolean not null default false,
  active boolean not null default true,
  can_money boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.grants (
  user_id uuid not null references public.profiles (user_id) on delete cascade,
  section text not null check (section in ('orders', 'shipments', 'documents', 'models', 'supplies')),
  level text not null check (level in ('view', 'edit')),
  primary key (user_id, section)
);

-- Токен приглашения не хранится, только его отпечаток.
create table public.invites (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  note text not null default '',
  make_admin boolean not null default false,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  revoked_at timestamptz,
  used_at timestamptz,
  used_by uuid references auth.users (id) on delete set null
);

-- ── данные ──────────────────────────────────────────────────────────────
create table public.records (
  kind text not null check (kind in ('meta', 'workshop', 'order', 'shipment', 'carriage', 'model', 'supplier', 'supply')),
  id text not null,
  part text not null check (part in ('main', 'money', 'docs', 'driver', 'contacts')),
  doc jsonb not null default '{}'::jsonb,
  pos integer not null default 0,
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  primary key (kind, id, part)
);

create table public.audit (
  n bigint generated always as identity primary key,
  at timestamptz not null default now(),
  who uuid,
  email text not null default '',
  message text not null default '',
  action text not null,
  kind text not null,
  id text not null,
  part text not null,
  before jsonb,
  after jsonb
);
create index audit_row on public.audit (kind, id, n desc);

-- ── проверка прав ───────────────────────────────────────────────────────
create function private.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p
    where p.user_id = (select auth.uid()) and p.active and p.is_admin)
$$;

create function private.has_money() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p
    where p.user_id = (select auth.uid()) and p.active and (p.is_admin or p.can_money))
$$;

-- Доступ хотя бы к одному из разделов.
create function private.can(sections text[], need text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
    where p.user_id = (select auth.uid()) and p.active
      and (p.is_admin or exists (
        select 1 from public.grants g
        where g.user_id = p.user_id and g.section = any (sections)
          and (g.level = 'edit' or need = 'view'))))
$$;

create function private.allowed(kind text, part text, need text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare s text[];
begin
  if private.is_admin() then return true; end if;
  if part = 'money' and not private.has_money() then return false; end if;
  if need = 'view' then
    s := case
      when kind in ('meta', 'workshop') and part = 'main' then array['orders', 'shipments', 'documents', 'models', 'supplies']
      when kind = 'order' and part = 'main' then array['orders', 'shipments', 'documents', 'models', 'supplies']
      when kind = 'order' and part = 'money' then array['orders', 'shipments', 'models']
      when kind = 'order' and part = 'docs' then array['orders', 'documents']
      when kind = 'order' and part = 'driver' then array['orders', 'shipments']
      when kind in ('shipment', 'carriage') then array['shipments']
      when kind = 'model' and part = 'main' then array['orders', 'models', 'supplies']
      when kind = 'model' then array['models']
      when kind = 'supplier' then array['models', 'supplies']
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

-- Заказ удаляют целиком, вместе с деньгами, поэтому без права на деньги нельзя.
create function private.removable(kind text, part text) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.allowed(kind, part, 'edit')
    and (kind not in ('order', 'shipment', 'model') or private.has_money())
$$;

revoke all on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated;

-- ── журнал и версии ─────────────────────────────────────────────────────
create function private.stamp() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op <> 'DELETE' then
    new.updated_at := now();
    new.updated_by := auth.uid();
    if tg_op = 'UPDATE' then new.version := old.version + 1; else new.version := 1; end if;
  end if;
  insert into public.audit (who, email, message, action, kind, id, part, before, after)
  values (auth.uid(), coalesce(auth.jwt() ->> 'email', ''),
    coalesce(current_setting('app.message', true), ''), lower(tg_op),
    coalesce(new.kind, old.kind), coalesce(new.id, old.id), coalesce(new.part, old.part),
    case when tg_op = 'INSERT' then null else old.doc end,
    case when tg_op = 'DELETE' then null else new.doc end);
  return coalesce(new, old);
end $$;
revoke all on function private.stamp() from public, anon, authenticated;
create trigger records_stamp before insert or update or delete on public.records
  for each row execute function private.stamp();

-- ── что кому видно ──────────────────────────────────────────────────────
alter table public.profiles enable row level security;
alter table public.grants enable row level security;
alter table public.invites enable row level security;
alter table public.records enable row level security;
alter table public.audit enable row level security;

revoke all on public.profiles, public.grants, public.invites, public.records, public.audit from anon, authenticated;
grant select on public.profiles, public.grants, public.invites, public.audit to authenticated;
grant select, insert, update, delete on public.records to authenticated;

create policy "себя и всех для администратора" on public.profiles for select to authenticated
  using (user_id = (select auth.uid()) or (select private.is_admin()));
create policy "свои права и все для администратора" on public.grants for select to authenticated
  using (user_id = (select auth.uid()) or (select private.is_admin()));
create policy "приглашения видит администратор" on public.invites for select to authenticated
  using ((select private.is_admin()));
create policy "журнал видит администратор" on public.audit for select to authenticated
  using ((select private.is_admin()));

create policy "читать разрешённое" on public.records for select to authenticated
  using (private.allowed(kind, part, 'view'));
create policy "добавлять разрешённое" on public.records for insert to authenticated
  with check (private.allowed(kind, part, 'edit'));
create policy "менять разрешённое" on public.records for update to authenticated
  using (private.allowed(kind, part, 'edit')) with check (private.allowed(kind, part, 'edit'));
create policy "удалять разрешённое" on public.records for delete to authenticated
  using (private.removable(kind, part));

-- ── действия ────────────────────────────────────────────────────────────

-- Записать правки одним куском: либо все, либо ни одной. version — та, что
-- страница читала; разошлась — значит запись успели поменять.
create function public.save_changes(changes jsonb, message text default '') returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare c jsonb; got integer; out jsonb := '[]'::jsonb;
begin
  perform set_config('app.message', left(coalesce(message, ''), 300), true);
  for c in select value from jsonb_array_elements(changes) loop
    got := null;
    if c -> 'doc' is null or jsonb_typeof(c -> 'doc') = 'null' then
      delete from public.records r where r.kind = c ->> 'kind' and r.id = c ->> 'id'
        and r.part = c ->> 'part' and r.version = (c ->> 'version')::integer
        returning r.version into got;
    elsif c ->> 'version' is null then
      insert into public.records (kind, id, part, doc, pos)
      values (c ->> 'kind', c ->> 'id', c ->> 'part', c -> 'doc', coalesce((c ->> 'pos')::integer, 0))
      on conflict do nothing returning version into got;
    else
      update public.records r set doc = c -> 'doc', pos = coalesce((c ->> 'pos')::integer, r.pos)
      where r.kind = c ->> 'kind' and r.id = c ->> 'id' and r.part = c ->> 'part'
        and r.version = (c ->> 'version')::integer
      returning r.version into got;
    end if;
    if got is null then
      raise exception 'conflict: % %', c ->> 'kind', c ->> 'id' using errcode = 'P0409';
    end if;
    out := out || jsonb_build_object('kind', c ->> 'kind', 'id', c ->> 'id', 'part', c ->> 'part', 'version', got);
  end loop;
  return out;
end $$;

create function public.create_invite(note text default '') returns text
language plpgsql security definer set search_path = '' as $$
declare token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if not private.is_admin() then raise exception 'нет прав' using errcode = '42501'; end if;
  insert into public.invites (token_hash, note, created_by)
  values (encode(sha256(convert_to(token, 'UTF8')), 'hex'), left(coalesce(note, ''), 100), auth.uid());
  return token;
end $$;

create function public.revoke_invite(invite uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'нет прав' using errcode = '42501'; end if;
  update public.invites set revoked_at = now() where id = invite and used_at is null;
end $$;

-- Вошедший по ссылке получает профиль без единого права: их даёт администратор.
create function public.redeem_invite(token text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare i public.invites; me uuid := auth.uid();
begin
  if me is null then raise exception 'сначала войдите' using errcode = '42501'; end if;
  if exists (select 1 from public.profiles where user_id = me) then return true; end if;
  select * into i from public.invites where token_hash = encode(sha256(convert_to(token, 'UTF8')), 'hex')
    and revoked_at is null and used_at is null and expires_at > now() for update;
  if not found then return false; end if;
  insert into public.profiles (user_id, email, name, is_admin)
  values (me, coalesce(auth.jwt() ->> 'email', ''),
    coalesce(auth.jwt() -> 'user_metadata' ->> 'full_name', ''), i.make_admin);
  update public.invites set used_at = now(), used_by = me where id = i.id;
  return true;
end $$;

-- sections: {"orders": "view", "supplies": "edit"}; нет ключа — нет доступа.
create function public.set_access(person uuid, sections jsonb, money boolean, is_active boolean, admin boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'нет прав' using errcode = '42501'; end if;
  if person = auth.uid() and not (admin and is_active) then
    raise exception 'нельзя снять права администратора с самого себя';
  end if;
  update public.profiles set can_money = money, active = is_active, is_admin = admin where user_id = person;
  if not found then raise exception 'такого человека нет'; end if;
  delete from public.grants where user_id = person;
  insert into public.grants (user_id, section, level)
  select person, key, value from jsonb_each_text(sections) where value in ('view', 'edit');
end $$;

revoke all on function public.save_changes(jsonb, text), public.create_invite(text), public.revoke_invite(uuid),
  public.redeem_invite(text), public.set_access(uuid, jsonb, boolean, boolean, boolean) from public, anon;
grant execute on function public.save_changes(jsonb, text), public.create_invite(text), public.revoke_invite(uuid),
  public.redeem_invite(text), public.set_access(uuid, jsonb, boolean, boolean, boolean) to authenticated;

-- ── фото изделий и фурнитуры ────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', true, 5242880, array['image/jpeg']) on conflict (id) do nothing;

create policy "фото грузит тот, кто правит" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and private.can(array['orders', 'models', 'supplies'], 'edit'));

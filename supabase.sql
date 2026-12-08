-- =====================================================================
-- Vinayak Tiffin Service — Supabase database setup
-- Paste ALL of this into Supabase → SQL Editor → New query → Run.
-- Safe to run again: it keeps existing orders, menu and settings.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------- tables ----------
create table if not exists public.settings (
  key   text primary key,
  value text not null
);

create table if not exists public.menu (
  id          uuid primary key default gen_random_uuid(),
  date        date not null,
  name        text not null,
  description text not null default '',
  price       numeric(10,2) not null check (price >= 0),
  position    int  not null default 0
);
create index if not exists menu_date_idx on public.menu (date);

create table if not exists public.orders (
  id         text primary key,
  date       date not null,
  name       text not null,
  mobile     text not null,
  items      jsonb not null,
  total      numeric(10,2) not null,
  status     text not null default 'placed' check (status in ('placed','modified','cancelled')),
  paid       boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists orders_date_idx   on public.orders (date);
create index if not exists orders_mobile_idx on public.orders (mobile);
create unique index if not exists orders_one_active on public.orders (mobile, date) where status <> 'cancelled';

-- Nobody can read or write the tables directly from the website.
-- Everything goes through the functions below.
alter table public.settings enable row level security;
alter table public.menu     enable row level security;
alter table public.orders   enable row level security;
revoke all on public.settings, public.menu, public.orders from anon, authenticated;

-- default settings (only added the first time)
insert into public.settings (key, value) values
  ('name',     'Vinayak Tiffin Service'),
  ('cutoff',   '21:00'),
  ('pin_hash', extensions.crypt('1234', extensions.gen_salt('bf')))
on conflict (key) do nothing;

-- ---------- helpers (private) ----------
create or replace function public.vt_setting(k text) returns text
language sql stable security definer set search_path = public as $$
  select value from settings where key = k
$$;

create or replace function public.vt_now() returns timestamp
language sql stable as $$ select now() at time zone 'Asia/Kolkata' $$;

create or replace function public.vt_open() returns boolean
language sql stable security definer set search_path = public as $$
  select to_char(vt_now(), 'HH24:MI') < coalesce(vt_setting('cutoff'), '21:00')
$$;

create or replace function public.vt_tomorrow() returns date
language sql stable as $$ select (public.vt_now())::date + 1 $$;

create or replace function public.vt_pub(o public.orders) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'id', o.id, 'date', o.date, 'name', o.name, 'mobile', o.mobile,
    'items', o.items, 'total', o.total, 'status', o.status, 'paid', o.paid,
    'createdAt', to_char(o.created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS'),
    'updatedAt', to_char(o.updated_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS'))
$$;

create or replace function public.vt_menu_for(d date) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'name', name, 'description', description, 'price', price)
         order by position, name), '[]'::jsonb)
  from menu where date = d
$$;

create or replace function public.vt_mobile(m text) returns text
language plpgsql immutable as $$
declare v text := right(regexp_replace(coalesce(m, ''), '\D', '', 'g'), 10);
begin
  if v !~ '^[6-9][0-9]{9}$' then
    raise exception using message = 'Enter a valid 10-digit mobile number.';
  end if;
  return v;
end $$;

-- PIN check with lockout: 10 wrong tries locks admin for 15 minutes.
-- Returns NULL when the PIN is right, otherwise the error to show.
create or replace function public.vt_admin_err(p_pin text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_hash  text := vt_setting('pin_hash');
  v_fails int  := coalesce(nullif(vt_setting('fail_count'), '')::int, 0);
  v_at    timestamptz := nullif(vt_setting('fail_at'), '')::timestamptz;
begin
  if v_at is null or v_at < now() - interval '15 minutes' then v_fails := 0; end if;
  if v_fails >= 10 then
    return 'Too many wrong PINs. Try again in 15 minutes.';
  end if;
  if v_hash is not null and v_hash = crypt(coalesce(p_pin, ''), v_hash) then
    insert into settings values ('fail_count', '0') on conflict (key) do update set value = '0';
    return null;
  end if;
  insert into settings values ('fail_count', (v_fails + 1)::text) on conflict (key) do update set value = excluded.value;
  insert into settings values ('fail_at', now()::text)            on conflict (key) do update set value = excluded.value;
  return 'Wrong PIN';
end $$;

-- ---------- customer functions ----------
create or replace function public.vt_config() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'name',   vt_setting('name'),
    'cutoff', vt_setting('cutoff'),
    'date',   vt_tomorrow(),
    'today',  vt_now()::date,
    'open',   vt_open(),
    'menu',   vt_menu_for(vt_tomorrow()))
$$;

create or replace function public.vt_lookup(p_mobile text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_mobile text := vt_mobile(p_mobile); v_cur jsonb; v_hist jsonb; v_name text;
begin
  select vt_pub(o) into v_cur from orders o
   where o.mobile = v_mobile and o.date = vt_tomorrow() and o.status <> 'cancelled';
  select coalesce(jsonb_agg(vt_pub(o) order by o.date desc, o.created_at desc), '[]'::jsonb) into v_hist
    from (select * from orders where mobile = v_mobile order by date desc, created_at desc limit 30) o;
  select name into v_name from orders where mobile = v_mobile order by date desc, created_at desc limit 1;
  return jsonb_build_object('current', v_cur, 'history', v_hist, 'name', coalesce(v_name, ''));
end $$;

create or replace function public.vt_place(p_mobile text, p_name text, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_mobile text := vt_mobile(p_mobile);
  v_name   text := left(btrim(coalesce(p_name, '')), 60);
  v_date   date := vt_tomorrow();
  v_items  jsonb; v_total numeric; v_row orders;
begin
  if not vt_open() then
    raise exception using message = 'Orders for tomorrow closed at ' || vt_setting('cutoff') || '.';
  end if;
  if v_name = '' then raise exception using message = 'Please enter your name.'; end if;
  if not exists (select 1 from menu where date = v_date) then
    raise exception using message = 'Menu for tomorrow is not available yet.';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'price', m.price, 'qty', q.qty)
                  order by m.position, m.name), '[]'::jsonb),
         coalesce(sum(m.price * q.qty), 0)
    into v_items, v_total
    from jsonb_to_recordset(coalesce(p_items, '[]'::jsonb)) as q(id text, qty int)
    join menu m on m.id::text = q.id and m.date = v_date
   where q.qty between 1 and 20;
  if jsonb_array_length(v_items) = 0 then
    raise exception using message = 'Please choose at least one item.';
  end if;

  update orders set name = v_name, items = v_items, total = v_total, status = 'modified', updated_at = now()
   where mobile = v_mobile and date = v_date and status <> 'cancelled'
   returning * into v_row;
  if not found then
    insert into orders (id, date, name, mobile, items, total)
    values ('VT' || to_char(v_date, 'YYMMDD') || '-' || upper(substr(md5(random()::text), 1, 4)),
            v_date, v_name, v_mobile, v_items, v_total)
    returning * into v_row;
  end if;
  return vt_pub(v_row);
end $$;

create or replace function public.vt_cancel(p_mobile text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_mobile text := vt_mobile(p_mobile); v_row orders;
begin
  if not vt_open() then
    raise exception using message = 'Too late to cancel — cutoff was ' || vt_setting('cutoff') || '.';
  end if;
  update orders set status = 'cancelled', updated_at = now()
   where mobile = v_mobile and date = vt_tomorrow() and status <> 'cancelled'
   returning * into v_row;
  if not found then raise exception using message = 'No order found for tomorrow.'; end if;
  return vt_pub(v_row);
end $$;

-- ---------- admin functions (need the PIN) ----------
create or replace function public.vt_login(p_pin text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_err text := vt_admin_err(p_pin);
begin
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  return jsonb_build_object('name', vt_setting('name'), 'cutoff', vt_setting('cutoff'),
                            'tomorrow', vt_tomorrow(), 'today', vt_now()::date);
end $$;

create or replace function public.vt_get_menu(p_pin text, p_date date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_err text := vt_admin_err(p_pin);
begin
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  return vt_menu_for(p_date);
end $$;

create or replace function public.vt_save_menu(p_pin text, p_date date, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_err text := vt_admin_err(p_pin); x jsonb; i int := 0;
begin
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  -- check every item first, so a mistake never wipes the saved menu
  for x in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    continue when btrim(coalesce(x->>'name', '')) = '';
    if coalesce(x->>'price', '') !~ '^\s*[0-9]+(\.[0-9]+)?\s*$' then
      return jsonb_build_object('error', 'Price missing for ' || (x->>'name'));
    end if;
  end loop;
  delete from menu where date = p_date;
  for x in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    continue when btrim(coalesce(x->>'name', '')) = '';
    i := i + 1;
    insert into menu (id, date, name, description, price, position)
    values (case when coalesce(x->>'id', '') ~ '^[0-9a-f-]{36}$' then (x->>'id')::uuid else gen_random_uuid() end,
            p_date, left(btrim(x->>'name'), 60), left(btrim(coalesce(x->>'description', '')), 140),
            (x->>'price')::numeric, i);
  end loop;
  return vt_menu_for(p_date);
end $$;

create or replace function public.vt_save_settings(p_pin text, p_name text, p_cutoff text, p_new_pin text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare v_err text := vt_admin_err(p_pin);
begin
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  if btrim(coalesce(p_name, '')) = '' then return jsonb_build_object('error', 'Service name cannot be empty.'); end if;
  if coalesce(p_cutoff, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    return jsonb_build_object('error', 'Cutoff must look like 21:00.');
  end if;
  if coalesce(p_new_pin, '') <> '' and p_new_pin !~ '^[0-9]{4,8}$' then
    return jsonb_build_object('error', 'PIN must be 4 to 8 digits.');
  end if;
  update settings set value = left(btrim(p_name), 60) where key = 'name';
  update settings set value = p_cutoff where key = 'cutoff';
  if coalesce(p_new_pin, '') <> '' then
    update settings set value = crypt(p_new_pin, gen_salt('bf')) where key = 'pin_hash';
  end if;
  return jsonb_build_object('name', vt_setting('name'), 'cutoff', vt_setting('cutoff'),
                            'tomorrow', vt_tomorrow(), 'today', vt_now()::date);
end $$;

create or replace function public.vt_orders(p_pin text, p_date date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_err text := vt_admin_err(p_pin);
begin
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  return (select coalesce(jsonb_agg(vt_pub(o) order by o.created_at), '[]'::jsonb) from orders o where o.date = p_date);
end $$;

create or replace function public.vt_set_paid(p_pin text, p_id text, p_paid boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_err text := vt_admin_err(p_pin);
begin
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  update orders set paid = coalesce(p_paid, false), updated_at = now() where id = p_id;
  if not found then return jsonb_build_object('error', 'Order not found.'); end if;
  return jsonb_build_object('id', p_id, 'paid', coalesce(p_paid, false));
end $$;

create or replace function public.vt_summary(p_pin text, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_err text := vt_admin_err(p_pin);
begin
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'date', d, 'orders', n, 'expected', exp, 'received', rec, 'pending', exp - rec) order by d), '[]'::jsonb)
    from (select date d, count(*) n, sum(total) exp, coalesce(sum(total) filter (where paid), 0) rec
            from orders where date between p_from and p_to and status <> 'cancelled'
           group by date) t);
end $$;

-- ---------- who may call what ----------
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function
  public.vt_config(), public.vt_lookup(text), public.vt_place(text, text, jsonb), public.vt_cancel(text),
  public.vt_login(text), public.vt_get_menu(text, date), public.vt_save_menu(text, date, jsonb),
  public.vt_save_settings(text, text, text, text), public.vt_orders(text, date),
  public.vt_set_paid(text, text, boolean), public.vt_summary(text, date, date)
to anon, authenticated;

notify pgrst, 'reload schema';

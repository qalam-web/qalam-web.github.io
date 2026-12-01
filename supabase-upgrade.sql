-- ============================================================
--  ترقية لوحة التحكم — عبدالله خميس
--  شغّل هذا الملف بعد supabase-schema.sql (آمن لإعادة التشغيل)
-- ============================================================

-- ---------- 1) أعمدة جديدة ----------

alter table public.form_settings
  add column if not exists max_capacity      integer check (max_capacity is null or max_capacity > 0),
  add column if not exists open_at           timestamptz,
  add column if not exists close_at          timestamptz,
  add column if not exists block_dup_phone   boolean not null default true,
  add column if not exists block_dup_device  boolean not null default true,
  add column if not exists phone_format      text not null default 'eg11',
  add column if not exists start_button_text text not null default 'ابدأ الآن',
  add column if not exists thanks_message    text not null default 'شكرًا لك، وصلت بياناتك وتم حفظها.',
  add column if not exists footer_text       text not null default '',
  add column if not exists link_text         text not null default '',
  add column if not exists link_url          text not null default '';

alter table public.form_settings drop constraint if exists form_settings_phone_format_check;
alter table public.form_settings
  add constraint form_settings_phone_format_check check (phone_format in ('eg11', 'intl12'));

alter table public.form_questions add column if not exists hint text not null default '';
alter table public.submissions    add column if not exists device_id text;

create index if not exists submissions_device_idx on public.submissions (device_id);

-- ---------- 2) رقم الهاتف والتكرار تُحكم من الإعدادات (لا قيد ثابت) ----------

alter table public.submissions drop constraint if exists submissions_phone_12_digits;
drop index if exists public.submissions_phone_key;

create or replace function public.normalize_phone()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.form_settings;
begin
  new.phone := regexp_replace(coalesce(new.phone, ''), '[[:space:]().-]', '', 'g');
  new.full_name := btrim(regexp_replace(coalesce(new.full_name, ''), '[[:space:]]+', ' ', 'g'));

  select * into s from public.form_settings where id = 1;

  if coalesce(s.phone_format, 'eg11') = 'intl12' then
    if new.phone !~ '^[0-9]{12}$' or new.phone ~ '^01' then
      raise exception 'PHONE_FORMAT' using errcode = '23514';
    end if;
  else
    if new.phone !~ '^01[0-9]{9}$' then
      raise exception 'PHONE_FORMAT' using errcode = '23514';
    end if;
  end if;

  if exists (
    select 1 from public.submissions x where x.full_name = new.full_name and x.id <> new.id
  ) then
    raise exception 'NAME_DUPLICATE' using errcode = '23505';
  end if;

  if coalesce(s.block_dup_phone, true) and exists (
    select 1 from public.submissions x where x.phone = new.phone and x.id <> new.id
  ) then
    raise exception 'PHONE_DUPLICATE' using errcode = '23505';
  end if;

  if coalesce(s.block_dup_device, true)
     and new.device_id is not null and new.device_id <> ''
     and exists (
       select 1 from public.submissions x where x.device_id = new.device_id and x.id <> new.id
     ) then
    raise exception 'DEVICE_DUPLICATE' using errcode = '23505';
  end if;

  return new;
end;
$$;

-- الاسم فريد دائمًا (يُطبَّع المسافات قبل الحفظ). الحذف يحرّر الاسم.
create unique index if not exists submissions_full_name_key on public.submissions (full_name);

-- ---------- 3) متى تقبل الاستمارة بيانات؟ (الحالة + الموعد + السعة) ----------

create or replace function public.form_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  s public.form_settings;
  n integer;
  r text := 'open';
begin
  select * into s from public.form_settings where id = 1;
  select count(*) into n from public.submissions;

  if s.id is null or s.is_open is not true then
    r := 'closed';
  elsif s.open_at is not null and now() < s.open_at then
    r := 'not_yet';
  elsif s.close_at is not null and now() >= s.close_at then
    r := 'ended';
  elsif s.max_capacity is not null and n >= s.max_capacity then
    r := 'full';
  end if;

  return jsonb_build_object(
    'accepting', r = 'open',
    'reason', r,
    'open_at', s.open_at,
    'close_at', s.close_at
  );
end;
$$;

grant execute on function public.form_status() to anon, authenticated;

drop policy if exists submissions_insert_open on public.submissions;
create policy submissions_insert_open
  on public.submissions for insert
  to anon, authenticated
  with check ((public.form_status() ->> 'accepting')::boolean);

-- ---------- 4) إدارة المشرفين من اللوحة ----------

create or replace function public.admin_list_admins()
returns table (email text)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  return query select a.email from public.admins a order by a.created_at;
end;
$$;

create or replace function public.admin_add_admin(p_email text, p_password text default null)
returns text
language plpgsql
security definer
set search_path = public, extensions, auth
as $$
declare
  v_email text := lower(btrim(p_email));
  v_id uuid := gen_random_uuid();
  v_exists boolean;
begin
  if not public.is_admin() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]{2,}$' then
    raise exception 'BAD_EMAIL';
  end if;

  select exists (select 1 from auth.users u where lower(u.email) = v_email) into v_exists;

  if not v_exists then
    if p_password is null or length(p_password) < 8 then
      raise exception 'WEAK_PASSWORD';
    end if;
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change
    ) values (
      '00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email,
      crypt(p_password, gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
      '', '', '', ''
    );
    insert into auth.identities (
      id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at
    ) values (
      gen_random_uuid(), v_id, v_id::text,
      jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true),
      'email', now(), now(), now()
    );
  end if;

  insert into public.admins (email) values (v_email) on conflict (email) do nothing;
  return v_email;
end;
$$;

create or replace function public.admin_remove_admin(p_email text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(btrim(p_email));
begin
  if not public.is_admin() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if v_email = lower(coalesce(auth.jwt() ->> 'email', '')) then
    raise exception 'CANNOT_REMOVE_SELF';
  end if;
  delete from public.admins where lower(email) = v_email;
end;
$$;

revoke all on function public.admin_list_admins() from public;
revoke all on function public.admin_add_admin(text, text) from public;
revoke all on function public.admin_remove_admin(text) from public;
grant execute on function public.admin_list_admins() to authenticated;
grant execute on function public.admin_add_admin(text, text) to authenticated;
grant execute on function public.admin_remove_admin(text) to authenticated;

-- ---------- 5) نصوص افتراضية للإعدادات ----------

update public.form_settings set phone_format = 'eg11' where id = 1 and phone_format is null;

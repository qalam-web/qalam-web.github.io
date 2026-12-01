-- ============================================================
--  schema-current.sql: the full CURRENT live schema of the qalam-web database (Supabase / Postgres).
--  Source: introspected from the live project on 2026-12-01 (read-only queries).
--  Use it to rebuild the project: Supabase -> SQL Editor -> paste the whole file -> Run.
--  Safe to re-run (idempotent: create if not exists / create or replace / drop ... if exists).
--
--  Contains: extensions, tables, constraints, indexes, functions, triggers, RLS, policies, grants.
--  Does NOT contain data and does NOT contain any secret or email address.
--  This file replaces the old single-form files (supabase-schema.sql, supabase-upgrade.sql).
--
--  After running it, create the first (super) admin, see the last section of this file.
-- ============================================================

create extension if not exists "pgcrypto" with schema extensions;

create extension if not exists "uuid-ossp" with schema extensions;

create table if not exists public.admin_permissions (
  email text not null,
  full_name text default ''::text not null,
  is_super boolean default false not null,
  is_active boolean default true not null,
  form_scope text default 'all'::text not null,
  form_ids uuid[] default '{}'::uuid[] not null,
  can_view_data boolean default false not null,
  can_export_excel boolean default false not null,
  can_edit_submissions boolean default false not null,
  can_delete_submissions boolean default false not null,
  can_manage_form boolean default false not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint admin_permissions_pkey PRIMARY KEY (email),
  constraint admin_permissions_form_scope_check CHECK ((form_scope = ANY (ARRAY['all'::text, 'selected'::text])))
);

create table if not exists public.admins (
  email text not null,
  created_at timestamp with time zone default now() not null,
  constraint admins_pkey PRIMARY KEY (email)
);

create table if not exists public.device_allowances (
  form_id uuid not null,
  device_id text not null,
  created_at timestamp with time zone default now() not null,
  constraint device_allowances_pkey PRIMARY KEY (form_id, device_id)
);

create table if not exists public.form_questions (
  id uuid default gen_random_uuid() not null,
  field_key text,
  label text not null,
  field_type text default 'text'::text not null,
  options text[] default '{}'::text[] not null,
  is_required boolean default false not null,
  is_active boolean default true not null,
  "position" integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  hint text default ''::text not null,
  form_id uuid not null,
  show_if jsonb,
  constraint form_questions_pkey PRIMARY KEY (id),
  constraint form_questions_field_type_check CHECK ((field_type = ANY (ARRAY['text'::text, 'textarea'::text, 'number'::text, 'phone'::text, 'email'::text, 'select'::text])))
);

create table if not exists public.forms (
  id uuid default gen_random_uuid() not null,
  slug text not null,
  is_open boolean default true not null,
  form_title text default 'استمارة جديدة'::text not null,
  form_subtitle text default ''::text not null,
  closed_message text default 'نعتذر، استقبال البيانات متوقف مؤقتًا.'::text not null,
  max_capacity integer,
  open_at timestamp with time zone,
  close_at timestamp with time zone,
  block_dup_phone boolean default true not null,
  block_dup_device boolean default true not null,
  phone_format text default 'eg11'::text not null,
  start_button_text text default 'ابدأ الآن'::text not null,
  thanks_message text default 'شكرًا لك، وصلت بياناتك وتم حفظها.'::text not null,
  footer_text text default ''::text not null,
  link_text text default ''::text not null,
  link_url text default ''::text not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  admin_name text default ''::text not null,
  hide_phone boolean default false not null,
  name_placeholder text default ''::text not null,
  phone_placeholder text default ''::text not null,
  wa_template text default ''::text not null,
  constraint forms_pkey PRIMARY KEY (id),
  constraint forms_slug_key UNIQUE (slug),
  constraint forms_max_capacity_check CHECK (((max_capacity IS NULL) OR (max_capacity > 0))),
  constraint forms_phone_format_check CHECK ((phone_format = ANY (ARRAY['eg11'::text, 'intl12'::text]))),
  constraint forms_slug_check CHECK (((slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text) AND (length(slug) <= 60)))
);

create table if not exists public.submissions (
  id uuid default gen_random_uuid() not null,
  full_name text not null,
  phone text not null,
  answers jsonb default '[]'::jsonb not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  device_id text,
  form_id uuid not null,
  constraint submissions_pkey PRIMARY KEY (id),
  constraint submissions_full_name_arabic_quad CHECK ((full_name ~ '^[ء-ي]+([[:space:]]+[ء-ي]+){3}$'::text))
);

alter table public.device_allowances drop constraint if exists device_allowances_form_id_fkey;
alter table public.device_allowances add constraint device_allowances_form_id_fkey FOREIGN KEY (form_id) REFERENCES forms(id) ON DELETE CASCADE;

alter table public.form_questions drop constraint if exists form_questions_form_id_fkey;
alter table public.form_questions add constraint form_questions_form_id_fkey FOREIGN KEY (form_id) REFERENCES forms(id) ON DELETE CASCADE;

alter table public.submissions drop constraint if exists submissions_form_id_fkey;
alter table public.submissions add constraint submissions_form_id_fkey FOREIGN KEY (form_id) REFERENCES forms(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS form_questions_form_idx ON public.form_questions USING btree (form_id, "position");

CREATE INDEX IF NOT EXISTS form_questions_position_idx ON public.form_questions USING btree ("position");

CREATE INDEX IF NOT EXISTS submissions_device_idx ON public.submissions USING btree (device_id);

CREATE INDEX IF NOT EXISTS submissions_form_device_idx ON public.submissions USING btree (form_id, device_id);

CREATE INDEX IF NOT EXISTS submissions_form_phone_idx ON public.submissions USING btree (form_id, phone);

CREATE UNIQUE INDEX IF NOT EXISTS form_questions_form_field_key ON public.form_questions USING btree (form_id, field_key);

CREATE UNIQUE INDEX IF NOT EXISTS submissions_form_name_key ON public.submissions USING btree (form_id, full_name);

CREATE OR REPLACE FUNCTION public.admin_add_admin(p_name text, p_email text, p_password text, p_perms jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'auth'
AS $function$
declare
  v_email text := lower(btrim(p_email));
  v_id uuid := gen_random_uuid();
  v_scope text := coalesce(p_perms ->> 'form_scope', 'all');
begin
  if not public.is_super_admin() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]{2,}$' then raise exception 'BAD_EMAIL'; end if;
  if btrim(coalesce(p_name, '')) = '' then raise exception 'NAME_REQUIRED'; end if;
  if exists (select 1 from public.admin_permissions where lower(email) = v_email) then raise exception 'ADMIN_EXISTS'; end if;
  if v_scope not in ('all','selected') then raise exception 'BAD_SCOPE'; end if;

  if not exists (select 1 from auth.users u where lower(u.email) = v_email) then
    if p_password is null or length(p_password) < 8 then raise exception 'WEAK_PASSWORD'; end if;
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change
    ) values (
      '00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email,
      crypt(p_password, gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', '');
    insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (gen_random_uuid(), v_id, v_id::text,
      jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true), 'email', now(), now(), now());
  end if;

  insert into public.admin_permissions
    (email, full_name, is_super, is_active, form_scope, form_ids,
     can_view_data, can_export_excel, can_edit_submissions, can_delete_submissions, can_manage_form)
  values (v_email, btrim(p_name), false, true, v_scope,
    case when v_scope = 'selected'
      then coalesce(array(select jsonb_array_elements_text(coalesce(p_perms -> 'form_ids', '[]'::jsonb))::uuid), '{}') else '{}' end,
    coalesce((p_perms ->> 'can_view_data')::boolean, false),
    coalesce((p_perms ->> 'can_export_excel')::boolean, false),
    coalesce((p_perms ->> 'can_edit_submissions')::boolean, false),
    coalesce((p_perms ->> 'can_delete_submissions')::boolean, false),
    coalesce((p_perms ->> 'can_manage_form')::boolean, false));
  return v_email;
end $function$
;

CREATE OR REPLACE FUNCTION public.admin_delete_admin(p_email text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
declare v_email text := lower(btrim(p_email));
begin
  if not public.is_super_admin() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if exists (select 1 from public.admin_permissions where lower(email) = v_email and is_super) then raise exception 'SUPER_ADMIN_PROTECTED'; end if;
  delete from public.admin_permissions where lower(email) = v_email and not is_super;
  delete from auth.users where lower(email) = v_email;
end $function$
;

CREATE OR REPLACE FUNCTION public.admin_list_admins()
 RETURNS SETOF admin_permissions
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.is_super_admin() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  return query select * from public.admin_permissions order by is_super desc, created_at;
end $function$
;

CREATE OR REPLACE FUNCTION public.admin_my_access()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select to_jsonb(p) - 'created_at' - 'updated_at' from public.admin_row() p where p.email is not null;
$function$
;

CREATE OR REPLACE FUNCTION public.admin_row()
 RETURNS admin_permissions
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select p.* from public.admin_permissions p
  where lower(p.email) = lower(coalesce(auth.jwt() ->> 'email', '')) and p.is_active
  limit 1;
$function$
;

CREATE OR REPLACE FUNCTION public.admin_update_admin(p_email text, p_name text, p_is_active boolean, p_perms jsonb, p_new_password text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'auth'
AS $function$
declare
  v_email text := lower(btrim(p_email));
  v_scope text := coalesce(p_perms ->> 'form_scope', 'all');
begin
  if not public.is_super_admin() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if exists (select 1 from public.admin_permissions where lower(email) = v_email and is_super) then raise exception 'SUPER_ADMIN_PROTECTED'; end if;
  if not exists (select 1 from public.admin_permissions where lower(email) = v_email) then raise exception 'NOT_FOUND'; end if;
  if v_scope not in ('all','selected') then raise exception 'BAD_SCOPE'; end if;

  update public.admin_permissions set
    full_name = coalesce(nullif(btrim(p_name), ''), full_name),
    is_active = coalesce(p_is_active, is_active),
    form_scope = v_scope,
    form_ids = case when v_scope = 'selected'
      then coalesce(array(select jsonb_array_elements_text(coalesce(p_perms -> 'form_ids', '[]'::jsonb))::uuid), '{}') else '{}' end,
    can_view_data = coalesce((p_perms ->> 'can_view_data')::boolean, false),
    can_export_excel = coalesce((p_perms ->> 'can_export_excel')::boolean, false),
    can_edit_submissions = coalesce((p_perms ->> 'can_edit_submissions')::boolean, false),
    can_delete_submissions = coalesce((p_perms ->> 'can_delete_submissions')::boolean, false),
    can_manage_form = coalesce((p_perms ->> 'can_manage_form')::boolean, false)
  where lower(email) = v_email;

  -- إيقاف الحساب يمنع تسجيل الدخول أيضًا
  update auth.users set banned_until = case when coalesce(p_is_active, true) then null else 'infinity'::timestamptz end
  where lower(email) = v_email;

  if p_new_password is not null and p_new_password <> '' then
    if length(p_new_password) < 8 then raise exception 'WEAK_PASSWORD'; end if;
    update auth.users set encrypted_password = crypt(p_new_password, gen_salt('bf')), updated_at = now()
    where lower(email) = v_email;
  end if;
end $function$
;

CREATE OR REPLACE FUNCTION public.consume_device_allowance(p_form uuid, p_device text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n integer;
begin
if p_device is null or length(p_device) < 8 then return false; end if;
delete from public.device_allowances
where form_id = p_form and device_id = p_device and created_at > now() - interval '30 days';
get diagnostics n = row_count;
return n > 0;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.form_status(p_form uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  s public.forms;
  n integer;
  r text := 'open';
begin
  select * into s from public.forms where id = p_form;
  if s.id is null then
    return jsonb_build_object('accepting', false, 'reason', 'closed');
  end if;
  select count(*) into n from public.submissions where form_id = p_form;

  if s.is_open is not true then r := 'closed';
  elsif s.open_at is not null and now() < s.open_at then r := 'not_yet';
  elsif s.close_at is not null and now() >= s.close_at then r := 'ended';
  elsif s.max_capacity is not null and n >= s.max_capacity then r := 'full';
  end if;

  return jsonb_build_object('accepting', r = 'open', 'reason', r,
                            'open_at', s.open_at, 'close_at', s.close_at);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.has_perm(perm text, fid uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce((
    select p.is_super or (
      (p.form_scope = 'all' or fid = any (p.form_ids)) and
      case perm
        when 'view'   then p.can_view_data
        when 'export' then p.can_export_excel and p.can_view_data
        when 'edit'   then p.can_edit_submissions and p.can_view_data
        when 'delete' then p.can_delete_submissions and p.can_view_data
        when 'manage' then p.can_manage_form
        else false end)
    from public.admin_permissions p
    where lower(p.email) = lower(coalesce(auth.jwt() ->> 'email', '')) and p.is_active
    limit 1), false);
$function$
;

CREATE OR REPLACE FUNCTION public.is_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (select 1 from public.admin_permissions p
    where lower(p.email) = lower(coalesce(auth.jwt() ->> 'email', '')) and p.is_active);
$function$
;

CREATE OR REPLACE FUNCTION public.is_super_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (select 1 from public.admin_permissions p
    where lower(p.email) = lower(coalesce(auth.jwt() ->> 'email', '')) and p.is_active and p.is_super);
$function$
;

CREATE OR REPLACE FUNCTION public.my_receipt(p_form uuid, p_device text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare s public.submissions; n integer;
begin
  if p_device is null or length(p_device) < 8 then return null; end if;
  select * into s from public.submissions where form_id = p_form and device_id = p_device order by created_at desc limit 1;
  if s.id is null then return null; end if;
  select count(*) into n from public.submissions x where x.form_id = p_form and (x.created_at < s.created_at or (x.created_at = s.created_at and x.id <= s.id));
  return jsonb_build_object('serial', n, 'created_at', s.created_at, 'full_name', s.full_name);
end
$function$
;

CREATE OR REPLACE FUNCTION public.normalize_phone()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare s public.forms;
begin
  if tg_op = 'UPDATE' and new.form_id <> old.form_id then raise exception 'FORM_LOCKED'; end if;
  new.phone := regexp_replace(coalesce(new.phone, ''), '[[:space:]().-]', '', 'g');
  new.full_name := btrim(regexp_replace(coalesce(new.full_name, ''), '[[:space:]]+', ' ', 'g'));
  select * into s from public.forms where id = new.form_id;
  if s.id is null then raise exception 'FORM_NOT_FOUND'; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.form_id::text, 0));
  if s.hide_phone then
    new.phone := '';
  elsif s.phone_format = 'intl12' then
    if new.phone !~ '^[0-9]{12}$' or new.phone ~ '^01' then raise exception 'PHONE_FORMAT' using errcode = '23514'; end if;
  else
    if new.phone !~ '^01[0-9]{9}$' then raise exception 'PHONE_FORMAT' using errcode = '23514'; end if;
  end if;
  if exists (select 1 from public.submissions x where x.form_id = new.form_id and x.full_name = new.full_name and x.id <> new.id) then
    raise exception 'NAME_DUPLICATE' using errcode = '23505';
  end if;
  if s.block_dup_phone and not s.hide_phone and exists (select 1 from public.submissions x where x.form_id = new.form_id and x.phone = new.phone and x.id <> new.id) then
    raise exception 'PHONE_DUPLICATE' using errcode = '23505';
  end if;
  if s.block_dup_device and new.device_id is not null and new.device_id <> '' and exists (select 1 from public.submissions x where x.form_id = new.form_id and x.device_id = new.device_id and x.id <> new.id) then
    raise exception 'DEVICE_DUPLICATE' using errcode = '23505';
  end if;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.open_forms()
 RETURNS TABLE(slug text, form_title text, form_subtitle text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select f.slug, f.form_title, f.form_subtitle
  from public.forms f
  where (public.form_status(f.id) ->> 'accepting')::boolean
  order by f.created_at;
$function$
;

CREATE OR REPLACE FUNCTION public.protect_super_admin()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  if tg_op = 'DELETE' then
    if old.is_super then raise exception 'SUPER_ADMIN_PROTECTED'; end if;
    return old;
  end if;
  if old.is_super and (
       new.is_super is distinct from old.is_super or new.is_active is not true
    or new.email is distinct from old.email or new.form_scope <> 'all'
    or not (new.can_view_data and new.can_export_excel and new.can_edit_submissions
            and new.can_delete_submissions and new.can_manage_form)) then
    raise exception 'SUPER_ADMIN_PROTECTED';
  end if;
  new.updated_at := now();
  return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.seed_form_questions()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  insert into public.form_questions (form_id, field_key, label, field_type, is_required, position, options)
  values
    (new.id, 'full_name', 'الاسم الكامل', 'text',  true, 0, '{}'),
    (new.id, 'phone',     'رقم الهاتف',  'phone', true, 1, '{}')
  on conflict do nothing;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.touch_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  new.updated_at := now();
  return new;
end;
$function$
;

drop trigger if exists admin_permissions_protect on public.admin_permissions;
CREATE TRIGGER admin_permissions_protect BEFORE DELETE OR UPDATE ON public.admin_permissions FOR EACH ROW EXECUTE FUNCTION protect_super_admin();

drop trigger if exists forms_seed_questions on public.forms;
CREATE TRIGGER forms_seed_questions AFTER INSERT ON public.forms FOR EACH ROW EXECUTE FUNCTION seed_form_questions();

drop trigger if exists forms_touch on public.forms;
CREATE TRIGGER forms_touch BEFORE UPDATE ON public.forms FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

drop trigger if exists submissions_normalize_phone on public.submissions;
CREATE TRIGGER submissions_normalize_phone BEFORE INSERT OR UPDATE ON public.submissions FOR EACH ROW EXECUTE FUNCTION normalize_phone();

drop trigger if exists submissions_touch on public.submissions;
CREATE TRIGGER submissions_touch BEFORE UPDATE ON public.submissions FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

alter table public.admin_permissions enable row level security;

alter table public.admins enable row level security;

alter table public.device_allowances enable row level security;

alter table public.form_questions enable row level security;

alter table public.forms enable row level security;

alter table public.submissions enable row level security;

drop policy if exists device_allowances_admin on public.device_allowances;
create policy device_allowances_admin on public.device_allowances as PERMISSIVE for ALL to authenticated using (has_perm('edit'::text, form_id)) with check (has_perm('edit'::text, form_id));

drop policy if exists forms_delete_super on public.forms;
create policy forms_delete_super on public.forms as PERMISSIVE for DELETE to authenticated using (is_super_admin());

drop policy if exists forms_insert_super on public.forms;
create policy forms_insert_super on public.forms as PERMISSIVE for INSERT to authenticated with check (is_super_admin());

drop policy if exists forms_read on public.forms;
create policy forms_read on public.forms as PERMISSIVE for SELECT to public using (true);

drop policy if exists forms_update_perm on public.forms;
create policy forms_update_perm on public.forms as PERMISSIVE for UPDATE to authenticated using (has_perm('manage'::text, id)) with check (has_perm('manage'::text, id));

drop policy if exists questions_read on public.form_questions;
create policy questions_read on public.form_questions as PERMISSIVE for SELECT to public using ((is_active OR has_perm('manage'::text, form_id) OR has_perm('view'::text, form_id)));

drop policy if exists questions_write_perm on public.form_questions;
create policy questions_write_perm on public.form_questions as PERMISSIVE for ALL to authenticated using (has_perm('manage'::text, form_id)) with check (has_perm('manage'::text, form_id));

drop policy if exists submissions_delete_admin on public.submissions;
create policy submissions_delete_admin on public.submissions as PERMISSIVE for DELETE to authenticated using (has_perm('delete'::text, form_id));

drop policy if exists submissions_insert_admin on public.submissions;
create policy submissions_insert_admin on public.submissions as PERMISSIVE for INSERT to authenticated with check (has_perm('edit'::text, form_id));

drop policy if exists submissions_insert_open on public.submissions;
create policy submissions_insert_open on public.submissions as PERMISSIVE for INSERT to anon, authenticated with check (((form_status(form_id) ->> 'accepting'::text))::boolean);

drop policy if exists submissions_read_admin on public.submissions;
create policy submissions_read_admin on public.submissions as PERMISSIVE for SELECT to authenticated using (has_perm('view'::text, form_id));

drop policy if exists submissions_update_admin on public.submissions;
create policy submissions_update_admin on public.submissions as PERMISSIVE for UPDATE to authenticated using (has_perm('edit'::text, form_id)) with check (has_perm('edit'::text, form_id));

grant DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.device_allowances to authenticated;

grant DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.form_questions to authenticated;

grant DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.forms to authenticated;

grant DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE on table public.submissions to authenticated;

grant INSERT, REFERENCES, TRIGGER, TRUNCATE on table public.submissions to anon;

grant REFERENCES, SELECT, TRIGGER, TRUNCATE on table public.form_questions to anon;

grant REFERENCES, SELECT, TRIGGER, TRUNCATE on table public.forms to anon;

grant REFERENCES, TRIGGER, TRUNCATE on table public.admin_permissions to service_role;

grant REFERENCES, TRIGGER, TRUNCATE on table public.admins to service_role;

grant REFERENCES, TRIGGER, TRUNCATE on table public.device_allowances to anon;

grant REFERENCES, TRIGGER, TRUNCATE on table public.device_allowances to service_role;

grant REFERENCES, TRIGGER, TRUNCATE on table public.form_questions to service_role;

grant REFERENCES, TRIGGER, TRUNCATE on table public.forms to service_role;

grant REFERENCES, TRIGGER, TRUNCATE on table public.submissions to service_role;

grant execute on function public.admin_add_admin(p_name text, p_email text, p_password text, p_perms jsonb) to authenticated;

grant execute on function public.admin_delete_admin(p_email text) to authenticated;

grant execute on function public.admin_list_admins() to authenticated;

grant execute on function public.admin_my_access() to authenticated;

grant execute on function public.admin_row() to authenticated;

grant execute on function public.admin_update_admin(p_email text, p_name text, p_is_active boolean, p_perms jsonb, p_new_password text) to authenticated;

grant execute on function public.consume_device_allowance(p_form uuid, p_device text) to anon;

grant execute on function public.consume_device_allowance(p_form uuid, p_device text) to authenticated;

grant execute on function public.form_status(p_form uuid) to public;

grant execute on function public.form_status(p_form uuid) to anon;

grant execute on function public.form_status(p_form uuid) to authenticated;

grant execute on function public.has_perm(perm text, fid uuid) to anon;

grant execute on function public.has_perm(perm text, fid uuid) to authenticated;

grant execute on function public.is_admin() to anon;

grant execute on function public.is_admin() to authenticated;

grant execute on function public.is_super_admin() to anon;

grant execute on function public.is_super_admin() to authenticated;

grant execute on function public.my_receipt(p_form uuid, p_device text) to public;

grant execute on function public.my_receipt(p_form uuid, p_device text) to anon;

grant execute on function public.my_receipt(p_form uuid, p_device text) to authenticated;

grant execute on function public.normalize_phone() to public;

grant execute on function public.open_forms() to public;

grant execute on function public.open_forms() to anon;

grant execute on function public.open_forms() to authenticated;

grant execute on function public.protect_super_admin() to public;

grant execute on function public.seed_form_questions() to public;

grant execute on function public.touch_updated_at() to public;

-- ============================================================
--  First super admin (run once, replace the email with your own admin account email)
-- ============================================================
-- 1) Authentication -> Users -> Add user (email + strong password), and disable open sign-ups.
-- 2) Then run (replace the placeholder; do NOT commit a real email to this public repo):
--
--   insert into public.admin_permissions
--     (email, full_name, is_super, is_active, form_scope,
--      can_view_data, can_export_excel, can_edit_submissions, can_delete_submissions, can_manage_form)
--   values ('YOUR_ADMIN_EMAIL', 'Super admin', true, true, 'all', true, true, true, true, true)
--   on conflict (email) do update set is_super = true, is_active = true, form_scope = 'all',
--     can_view_data = true, can_export_excel = true, can_edit_submissions = true,
--     can_delete_submissions = true, can_manage_form = true;
--
-- Other admins are then added from the admin dashboard ("Admins" tab).

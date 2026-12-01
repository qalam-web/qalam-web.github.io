-- ============================================================
--  نظام المشرفين والصلاحيات (RBAC) — عبدالله خميس
--  شغّل الملف كاملًا في Supabase → SQL Editor (آمن لإعادة التشغيل).
--  لا يوجد أي مفتاح سري هنا: إنشاء حسابات المشرفين يتم داخل
--  دوال SECURITY DEFINER تتحقق أن المستدعي هو المدير العام.
-- ============================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------- 1) جدول الصلاحيات ----------
create table if not exists public.admin_permissions (
  email                  text primary key,
  full_name              text not null default '',
  is_super               boolean not null default false,
  is_active              boolean not null default true,
  form_scope             text not null default 'all' check (form_scope in ('all','selected')),
  form_ids               uuid[] not null default '{}',
  can_view_data          boolean not null default false,
  can_export_excel       boolean not null default false,
  can_edit_submissions   boolean not null default false,
  can_delete_submissions boolean not null default false,
  can_manage_form        boolean not null default false,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

alter table public.admin_permissions enable row level security;
revoke all on public.admin_permissions from anon, authenticated;

-- المدير العام: لا يوجد بريد شخصي في هذا الملف (المستودع عام).
-- بعد تشغيل الملف أنشئ حساب المدير من Authentication -> Users ثم نفّذ مرة واحدة،
-- مع استبدال YOUR_ADMIN_EMAIL ببريدك (لا تحفظ بريدًا حقيقيًا في المستودع):
--
--   insert into public.admin_permissions
--     (email, full_name, is_super, is_active, form_scope,
--      can_view_data, can_export_excel, can_edit_submissions, can_delete_submissions, can_manage_form)
--   values ('YOUR_ADMIN_EMAIL', 'المدير العام', true, true, 'all', true, true, true, true, true)
--   on conflict (email) do update set is_super = true, is_active = true;
--
-- ملاحظة: المخطط الحالي الكامل في schema-current.sql، وهذا الملف يبقى للرجوع فقط.

insert into public.admin_permissions
  (email, is_super, form_scope, can_view_data, can_export_excel, can_edit_submissions, can_delete_submissions, can_manage_form)
select lower(a.email), false, 'all', true, true, true, true, true
from public.admins a
on conflict (email) do nothing;

-- حماية المدير العام: لا حذف ولا تغيير للصلاحيات من أي مكان
create or replace function public.protect_super_admin()
returns trigger language plpgsql as $$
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
end $$;

drop trigger if exists admin_permissions_protect on public.admin_permissions;
create trigger admin_permissions_protect
  before update or delete on public.admin_permissions
  for each row execute function public.protect_super_admin();

-- ---------- 2) دوال فحص الصلاحيات ----------
create or replace function public.admin_row()
returns public.admin_permissions
language sql stable security definer set search_path = public as $$
  select p.* from public.admin_permissions p
  where lower(p.email) = lower(coalesce(auth.jwt() ->> 'email', '')) and p.is_active
  limit 1;
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admin_permissions p
    where lower(p.email) = lower(coalesce(auth.jwt() ->> 'email', '')) and p.is_active);
$$;

create or replace function public.is_super_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admin_permissions p
    where lower(p.email) = lower(coalesce(auth.jwt() ->> 'email', '')) and p.is_active and p.is_super);
$$;

-- perm: view | export | edit | delete | manage ؛ fid: الفورم المعني
create or replace function public.has_perm(perm text, fid uuid)
returns boolean language sql stable security definer set search_path = public as $$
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
$$;

revoke all on function public.admin_row(), public.is_admin(), public.is_super_admin(), public.has_perm(text, uuid) from public;
grant execute on function public.is_admin(), public.is_super_admin(), public.has_perm(text, uuid) to anon, authenticated;
grant execute on function public.admin_row() to authenticated;

-- ---------- 3) سياسات RLS (قاعدة البيانات ترفض أي تجاوز) ----------
-- الفورمات
drop policy if exists forms_write_admin on public.forms;
drop policy if exists forms_insert_super on public.forms;
drop policy if exists forms_delete_super on public.forms;
drop policy if exists forms_update_perm on public.forms;
create policy forms_insert_super on public.forms for insert to authenticated with check (public.is_super_admin());
create policy forms_delete_super on public.forms for delete to authenticated using (public.is_super_admin());
create policy forms_update_perm  on public.forms for update to authenticated
  using (public.has_perm('manage', id)) with check (public.has_perm('manage', id));

-- الأسئلة
drop policy if exists questions_read on public.form_questions;
drop policy if exists questions_write_admin on public.form_questions;
drop policy if exists questions_write_perm on public.form_questions;
create policy questions_read on public.form_questions for select
  using (is_active or public.has_perm('manage', form_id) or public.has_perm('view', form_id));
create policy questions_write_perm on public.form_questions for all to authenticated
  using (public.has_perm('manage', form_id)) with check (public.has_perm('manage', form_id));

-- المسجلون
drop policy if exists submissions_read_admin on public.submissions;
drop policy if exists submissions_insert_admin on public.submissions;
drop policy if exists submissions_update_admin on public.submissions;
drop policy if exists submissions_delete_admin on public.submissions;
create policy submissions_read_admin   on public.submissions for select to authenticated using (public.has_perm('view', form_id));
create policy submissions_insert_admin on public.submissions for insert to authenticated with check (public.has_perm('edit', form_id));
create policy submissions_update_admin on public.submissions for update to authenticated
  using (public.has_perm('edit', form_id)) with check (public.has_perm('edit', form_id));
create policy submissions_delete_admin on public.submissions for delete to authenticated using (public.has_perm('delete', form_id));

-- ---------- 4) إدارة المشرفين (للمدير العام فقط) ----------
drop function if exists public.admin_list_admins();
drop function if exists public.admin_add_admin(text, text);
drop function if exists public.admin_remove_admin(text);

create or replace function public.admin_my_access()
returns jsonb language sql stable security definer set search_path = public as $$
  select to_jsonb(p) - 'created_at' - 'updated_at' from public.admin_row() p where p.email is not null;
$$;
revoke all on function public.admin_my_access() from public;
grant execute on function public.admin_my_access() to authenticated;

create or replace function public.admin_list_admins()
returns setof public.admin_permissions
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_super_admin() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  return query select * from public.admin_permissions order by is_super desc, created_at;
end $$;

create or replace function public.admin_add_admin(p_name text, p_email text, p_password text, p_perms jsonb)
returns text
language plpgsql security definer set search_path = public, extensions, auth as $$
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
end $$;

create or replace function public.admin_update_admin(p_email text, p_name text, p_is_active boolean, p_perms jsonb, p_new_password text default null)
returns void
language plpgsql security definer set search_path = public, extensions, auth as $$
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
end $$;

create or replace function public.admin_delete_admin(p_email text)
returns void
language plpgsql security definer set search_path = public, auth as $$
declare v_email text := lower(btrim(p_email));
begin
  if not public.is_super_admin() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if exists (select 1 from public.admin_permissions where lower(email) = v_email and is_super) then raise exception 'SUPER_ADMIN_PROTECTED'; end if;
  delete from public.admin_permissions where lower(email) = v_email and not is_super;
  delete from auth.users where lower(email) = v_email;
end $$;

revoke all on function public.admin_list_admins() from public;
revoke all on function public.admin_add_admin(text, text, text, jsonb) from public;
revoke all on function public.admin_update_admin(text, text, boolean, jsonb, text) from public;
revoke all on function public.admin_delete_admin(text) from public;
grant execute on function public.admin_list_admins() to authenticated;
grant execute on function public.admin_add_admin(text, text, text, jsonb) to authenticated;
grant execute on function public.admin_update_admin(text, text, boolean, jsonb, text) to authenticated;
grant execute on function public.admin_delete_admin(text) to authenticated;

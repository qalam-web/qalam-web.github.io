-- ============================================================
--  عبدالله خميس — منصة جمع البيانات
--  مخطط قاعدة البيانات لمشروع Supabase مستقل تمامًا
--  ------------------------------------------------------------
--  طريقة التنفيذ:
--  1) أنشئ مشروعًا جديدًا على supabase.com (مشروع خاص بهذا التطبيق وحده).
--  2) افتح SQL Editor والصق هذا الملف كاملًا ثم اضغط Run.
--  3) أنشئ مستخدم المشرف من Authentication ← Users ← Add user،
--     ثم أضف بريده في جدول admins (السطر في نهاية الملف).
--  ============================================================

create extension if not exists pgcrypto;


-- ============================================================
--  1) إعدادات الاستمارة (صف واحد فقط، id = 1)
-- ============================================================

create table if not exists public.form_settings (
  id            integer primary key default 1 check (id = 1),
  is_open       boolean not null default true,
  form_title    text not null default 'استمارة التسجيل',
  form_subtitle text not null default '',
  closed_message text not null default 'نعتذر، استقبال البيانات متوقف مؤقتًا.',
  updated_at    timestamptz not null default now()
);


-- ============================================================
--  2) أسئلة الاستمارة (ديناميكية بالكامل)
-- ============================================================

create table if not exists public.form_questions (
  id          uuid primary key default gen_random_uuid(),
  field_key   text unique,                -- 'full_name' و 'phone' للأسئلة الأساسية فقط
  label       text not null,
  field_type  text not null default 'text'
              check (field_type in ('text', 'textarea', 'number', 'phone', 'email', 'select')),
  options     text[] not null default '{}',
  is_required boolean not null default false,
  is_active   boolean not null default true,
  position    integer not null default 0,
  created_at  timestamptz not null default now()
);

create index if not exists form_questions_position_idx
  on public.form_questions (position);


-- ============================================================
--  3) استجابات الزوار
-- ============================================================

create table if not exists public.submissions (
  id         uuid primary key default gen_random_uuid(),
  full_name  text not null,
  phone      text not null,
  answers    jsonb not null default '[]'::jsonb,   -- [{ "id", "label", "value" }]
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- الاسم: حروف عربية فقط وأربعة أجزاء (رباعي)
  constraint submissions_full_name_arabic_quad
    check (full_name ~ '^[ء-ي]+([[:space:]]+[ء-ي]+){3}$'),
  -- الهاتف: أرقام إنجليزية فقط و١٢ رقمًا بالضبط
  constraint submissions_phone_12_digits
    check (phone ~ '^[0-9]{12}$' and phone !~ '^01')
);

-- الطبقة الأولى لمنع التكرار: قيد فريد على رقم الهاتف
create unique index if not exists submissions_phone_key
  on public.submissions (phone);


-- ============================================================
--  4) جدول المشرفين (من يُسمح له بالدخول إلى لوحة التحكم)
-- ============================================================

create table if not exists public.admins (
  email      text primary key,
  created_at timestamptz not null default now()
);


-- ============================================================
--  5) تطبيع رقم الهاتف قبل الحفظ (أرقام عربية ← إنجليزية، وحذف الرموز)
-- ============================================================

create or replace function public.normalize_phone()
returns trigger
language plpgsql
as $$
begin
  -- إزالة المسافات والرموز فقط: الأرقام العربية مرفوضة بقيد الجدول
  new.phone := regexp_replace(
    coalesce(new.phone, ''),
    '[[:space:]().-]',
    '',
    'g'
  );
  new.full_name := btrim(regexp_replace(coalesce(new.full_name, ''), '[[:space:]]+', ' ', 'g'));
  return new;
end;
$$;

drop trigger if exists submissions_normalize_phone on public.submissions;
create trigger submissions_normalize_phone
  before insert or update on public.submissions
  for each row execute function public.normalize_phone();


-- تحديث حقل updated_at تلقائيًا
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists form_settings_touch on public.form_settings;
create trigger form_settings_touch
  before update on public.form_settings
  for each row execute function public.touch_updated_at();

drop trigger if exists submissions_touch on public.submissions;
create trigger submissions_touch
  before update on public.submissions
  for each row execute function public.touch_updated_at();


-- ============================================================
--  6) دالة التحقق من صلاحية المشرف
--     تقارن بريد المستخدم المسجّل بجدول admins
-- ============================================================

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.admins a
    where lower(a.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated;


-- ============================================================
--  7) سياسات الحماية — Row Level Security
-- ============================================================

alter table public.form_settings   enable row level security;
alter table public.form_questions  enable row level security;
alter table public.submissions     enable row level security;
alter table public.admins          enable row level security;

-- ---------- إعدادات الاستمارة ----------

drop policy if exists settings_read_all on public.form_settings;
create policy settings_read_all
  on public.form_settings for select
  using (true);

drop policy if exists settings_write_admin on public.form_settings;
create policy settings_write_admin
  on public.form_settings for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists settings_insert_admin on public.form_settings;
create policy settings_insert_admin
  on public.form_settings for insert
  to authenticated
  with check (public.is_admin());

-- ---------- الأسئلة ----------

-- الزائر يقرأ الأسئلة الظاهرة فقط، والمشرف يقرأ الكل
drop policy if exists questions_read on public.form_questions;
create policy questions_read
  on public.form_questions for select
  using (is_active or public.is_admin());

drop policy if exists questions_write_admin on public.form_questions;
create policy questions_write_admin
  on public.form_questions for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- ---------- الاستجابات ----------

-- الزائر يضيف ردًّا واحدًا فقط، وفقط عندما تكون الاستمارة مفتوحة
drop policy if exists submissions_insert_open on public.submissions;
create policy submissions_insert_open
  on public.submissions for insert
  to anon, authenticated
  with check (
    exists (
      select 1 from public.form_settings s
      where s.id = 1 and s.is_open = true
    )
  );

-- المشرف يستطيع الإضافة حتى لو كانت الاستمارة مغلقة
drop policy if exists submissions_insert_admin on public.submissions;
create policy submissions_insert_admin
  on public.submissions for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists submissions_read_admin on public.submissions;
create policy submissions_read_admin
  on public.submissions for select
  to authenticated
  using (public.is_admin());

drop policy if exists submissions_update_admin on public.submissions;
create policy submissions_update_admin
  on public.submissions for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists submissions_delete_admin on public.submissions;
create policy submissions_delete_admin
  on public.submissions for delete
  to authenticated
  using (public.is_admin());

-- ---------- المشرفون ----------
-- لا توجد أي سياسة على جدول admins، لذا لا يمكن قراءته أو تعديله
-- من المتصفح إطلاقًا. تُدار قائمته من SQL Editor أو من لوحة Supabase فقط.


-- ============================================================
--  8) الصلاحيات
-- ============================================================

grant usage on schema public to anon, authenticated;

grant select on public.form_settings  to anon, authenticated;
grant select on public.form_questions to anon, authenticated;
grant insert on public.submissions    to anon, authenticated;

grant select, insert, update, delete
  on public.form_settings, public.form_questions, public.submissions
  to authenticated;

revoke all on public.admins from anon, authenticated;


-- ============================================================
--  9) البيانات الابتدائية
-- ============================================================

insert into public.form_settings (id, is_open, form_title, form_subtitle, closed_message)
values (
  1,
  true,
  'استمارة التسجيل',
  'سؤال واحد في كل خطوة، أقل من دقيقة. املأ بياناتك بدقة وسنتواصل معك.',
  'نعتذر، استقبال البيانات متوقف مؤقتًا. يمكنك المحاولة لاحقًا.'
)
on conflict (id) do nothing;

insert into public.form_questions (field_key, label, field_type, is_required, position, options)
values
  ('full_name', 'الاسم الكامل', 'text',  true, 0, '{}'),
  ('phone',     'رقم الهاتف',  'phone', true, 1, '{}')
on conflict (field_key) do nothing;


-- ============================================================
--  10) الخطوة الأخيرة — إضافة بريد المشرف
--  ------------------------------------------------------------
--  أنشئ المستخدم أولًا من: Authentication ← Users ← Add user
--  (وأوقف التسجيل الذاتي من: Authentication ← Sign In / Providers)
--  ثم نفّذ السطر التالي ببريد المشرف الحقيقي:
--
--  insert into public.admins (email) values ('admin@example.com')
--  on conflict (email) do nothing;
-- ============================================================


-- ============================================================
--  تحقّق سريع بعد التنفيذ
-- ============================================================

-- select * from public.form_settings;
-- select position, label, field_type, is_required from public.form_questions order by position;
-- select count(*) from public.submissions;
-- select * from public.admins;

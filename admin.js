/* ============================================================
   لوحة التحكم — عبدالله خميس · منصة جمع البيانات
   تعمل مع Supabase Auth + RLS، ولها وضع معاينة (?demo=1)
   ============================================================ */

(() => {
  'use strict';

  const CFG = window.APP_CONFIG || {};
  const params = new URLSearchParams(location.search);
  const FORCE_DEMO = params.get('demo') === '1';
  const CONFIGURED = Boolean(
    CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY &&
    !/YOUR|EXAMPLE|XXXX/i.test(String(CFG.SUPABASE_URL) + String(CFG.SUPABASE_ANON_KEY))
  );
  const DEMO = FORCE_DEMO;

  const AR = '٠١٢٣٤٥٦٧٨٩';
  const toAr = (v) => String(v == null ? '' : v).replace(/[0-9]/g, (d) => AR[Number(d)]);
  const el = (id) => document.getElementById(id) || (console.warn("Missing element #" + id), document.createElement("div"));

  const TYPE_LABELS = {
    text: 'نص قصير',
    textarea: 'نص طويل',
    phone: 'رقم هاتف',
    number: 'رقم',
    email: 'بريد إلكتروني',
    select: 'قائمة اختيارات',
    file: 'ملف (يُرفع إلى Google Drive)'
  };

  if (window.QT) Object.assign(TYPE_LABELS, QT.LABELS);

  /** سؤال «ملف»: يُحفظ كنص مع علامة __file__ في الخيارات */
  const FILE_OPT_RE = /^__file__(?::(\d{1,3}))?(?::([a-z,]*))?$/;
  const FILE_TYPE_LABELS = { img: 'صور', pdf: 'PDF', doc: 'مستندات Word', xls: 'جداول Excel', ppt: 'عروض PowerPoint' };
  const DEFAULT_FILE_TYPES = ['img', 'pdf', 'doc'];
  const HARD_MAX_FILE_MB = 70;
  function isFileQ(q) {
    return Boolean(q && Array.isArray(q.options) && q.options.length && FILE_OPT_RE.test(String(q.options[0])));
  }
  function fileCfg(q) {
    const m = String(((q && q.options) || [])[0] || '').match(FILE_OPT_RE);
    const n = m && m[1] ? Number(m[1]) : 15;
    const list = m && m[2] ? m[2].split(',').filter((k) => FILE_TYPE_LABELS[k]) : [];
    return { maxMB: Math.min(HARD_MAX_FILE_MB, Math.max(1, n || 15)), types: list.length ? list : DEFAULT_FILE_TYPES.slice() };
  }

  function qType(q) { return window.QT ? QT.kind(q) : (isFileQ(q) ? 'file' : (q.field_type || 'text')); }

  /** معلومات الملف المرفوع في إجابة: { id, url, name, type } أو null */
  function fileInfo(submission, questionId) {
    const a = (submission.answers || []).find((x) => x.id === questionId);
    if (!a) return null;
    if (a.file && a.file.id) return DRIVE_ID_RE.test(String(a.file.id)) ? a.file : null;
    const m = String(a.value || '').match(/drive\.google\.com\/file\/d\/([\w-]+)/);
    return m ? { id: m[1], url: a.value, name: '', type: '' } : null;
  }
  /** رابط ملف Drive يُبنى من المعرّف فقط (لا نستخدم fi.url أبدًا لأنه نص قادم من الزائر) */
  const DRIVE_ID_RE = /^[A-Za-z0-9_-]{6,120}$/;
  function fileUrl(fi) {
    const id = String((fi && fi.id) || '');
    return DRIVE_ID_RE.test(id) ? 'https://drive.google.com/file/d/' + encodeURIComponent(id) + '/view' : '#';
  }

  const SYSTEM_KEYS = ['full_name', 'phone'];

  const state = {
    settings: {},
    questions: [],
    submissions: [],
    tab: 'responses',
    search: '',
    selected: new Set(),
    admins: [],
    access: null,
    forms: [],
    formId: null
  };

  const FORM_KEY = 'ak_admin_current_form';
  const curForm = () => state.forms.find((f) => f.id === state.formId) || null;
  const formLink = (f) => new URL('./?f=' + encodeURIComponent((f || curForm() || {}).slug || ''), location.href).href;
  const formName = (f) => { f = f || {}; return String(f.admin_name || '').trim() || f.form_title || f.slug || 'فورم'; };
  const noPhone = () => !!(state.settings && state.settings.hide_phone);
  function waDigits(phone) {
    const p = String(phone || '').replace(/\D/g, '');
    if (!p) return '';
    return /^01\d{9}$/.test(p) ? '20' + p.slice(1) : p;
  }
  function waLink(sub) {
    const d = waDigits(sub && sub.phone);
    if (!d) return '';
    const s = state.settings || {};
    const tpl = String(s.wa_template || '').trim() || 'السلام عليكم {name}';
    const name = String((sub && sub.full_name) || '');
    const text = tpl.replace(/\{name\}/g, name).replace(/\{first_name\}/g, name.split(/\s+/)[0] || '').replace(/\{form\}/g, s.form_title || '');
    return 'https://wa.me/' + d + '?text=' + encodeURIComponent(text);
  }
  const safeFileName = (t) => String(t || 'فورم').trim().replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, '_').slice(0, 60) || 'فورم';

  /* ------------------------------------------------------------
     عميل Supabase
     ------------------------------------------------------------ */

  let sb = null;

  function client() {
    if (!sb) sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
    return sb;
  }

  function must(res) {
    if (res && res.error) throw res.error;
    return res ? res.data : null;
  }

  /* ------------------------------------------------------------
     طبقة البيانات — Supabase
     ------------------------------------------------------------ */

  const liveDb = {
    async listForms() {
      return must(await client().from('forms').select('*').order('created_at', { ascending: true })) || [];
    },
    async createForm(row) {
      return must(await client().from('forms').insert(row).select().single());
    },
    async deleteForm(id) {
      must(await client().from('forms').delete().eq('id', id));
    },
    async slugTaken(slug, id) {
      const r = must(await client().from('forms').select('id').eq('slug', slug).neq('id', id).limit(1));
      return !!(r && r.length);
    },
    async getSettings() {
      return must(await client().from('forms').select('*').eq('id', state.formId).maybeSingle()) || {};
    },
    async saveSettings(patch) {
      const done = must(await client().from('forms').update(Object.assign({ updated_at: new Date().toISOString() }, patch)).eq('id', state.formId).select('id'));
      if (!done || !done.length) throw new Error('ليست لديك صلاحية تعديل هذا الفورم.');
    },
    async listQuestions() {
      return must(await client().from('form_questions').select('*').eq('form_id', state.formId).order('position', { ascending: true })) || [];
    },
    async insertQuestion(row) {
      return must(await client().from('form_questions').insert(Object.assign({}, row, { form_id: state.formId })).select().single());
    },
    async updateQuestion(id, patch) {
      const done = must(await client().from('form_questions').update(patch).eq('id', id).select('id'));
      if (!done || !done.length) throw new Error('ليست لديك صلاحية تعديل الأسئلة.');
    },
    async deleteQuestion(id) {
      must(await client().from('form_questions').delete().eq('id', id));
    },
    async updatePositions(pairs) {
      await Promise.all(pairs.map(([id, position]) =>
        client().from('form_questions').update({ position }).eq('id', id).then((r) => must(r))
      ));
    },
    async listSubmissions() {
      return must(await client().from('submissions').select('*').eq('form_id', state.formId).order('created_at', { ascending: false })) || [];
    },
    async updateSubmission(id, patch) {
      const done = must(await client().from('submissions').update(Object.assign({ updated_at: new Date().toISOString() }, patch)).eq('id', id).select('id'));
      if (!done || !done.length) throw new Error('ليست لديك صلاحية تعديل بيانات المسجلين.');
    },
    async deleteSubmission(id) {
      must(await client().from('submissions').delete().eq('id', id));
    },
    async isAdmin() {
      const res = await client().rpc('is_admin');
      if (res.error) throw res.error;
      return res.data === true;
    },
    async insertSubmission(row) {
      must(await client().from('submissions').insert(Object.assign({}, row, { form_id: state.formId })));
    },
    async deleteMany(ids) {
      must(await client().from('submissions').delete().in('id', ids));
    },
    async resetAll() {
      must(await client().from('submissions').delete().eq('form_id', state.formId));
    },
    async clearDevice(id) {
      const row = must(await client().from('submissions').select('form_id, device_id').eq('id', id).maybeSingle());
      if (row && row.device_id) {
        // سماح من الخادم: يتحقق منه الزائر عند فتح الصفحة فيمسح علامة المنع من جهازه
        must(await client().from('device_allowances').upsert(
          { form_id: row.form_id, device_id: row.device_id, created_at: new Date().toISOString() },
          { onConflict: 'form_id,device_id' }
        ));
      }
      must(await client().from('submissions').update({ device_id: null }).eq('id', id));
    },
    async changePassword(pw) {
      const res = await client().auth.updateUser({ password: pw });
      if (res.error) throw res.error;
    },
    async myAccess() {
      const res = await client().rpc('admin_my_access');
      if (res.error) throw res.error;
      return res.data || null;
    },
    async listAdmins() {
      return must(await client().rpc('admin_list_admins')) || [];
    },
    async addAdmin(name, email, password, perms) {
      must(await client().rpc('admin_add_admin', { p_name: name, p_email: email, p_password: password, p_perms: perms }));
    },
    async updateAdmin(email, name, active, perms, newPassword) {
      must(await client().rpc('admin_update_admin', { p_email: email, p_name: name, p_is_active: active, p_perms: perms, p_new_password: newPassword || null }));
    },
    async deleteAdmin(email) {
      must(await client().rpc('admin_delete_admin', { p_email: email }));
    }
  };

  /* ------------------------------------------------------------
     طبقة البيانات — وضع المعاينة
     ------------------------------------------------------------ */

  const DEMO_SETTINGS = {
    is_open: true,
    form_title: 'استمارة التسجيل',
    form_subtitle: 'سؤال واحد في كل خطوة، أقل من دقيقة. املأ بياناتك بدقة وسنتواصل معك.',
    closed_message: 'نعتذر، استقبال البيانات متوقف مؤقتًا. يمكنك المحاولة لاحقًا.'
  };

  const DEMO_QUESTIONS = [
    { id: 'q-name', field_key: 'full_name', label: 'الاسم الكامل', field_type: 'text', is_required: true, position: 0, options: [] },
    { id: 'q-phone', field_key: 'phone', label: 'رقم الهاتف', field_type: 'phone', is_required: true, position: 1, options: [] },
    { id: 'q-year', field_key: null, label: 'الفرقة الدراسية', field_type: 'select', is_required: true, position: 2, options: ['الفرقة الأولى', 'الفرقة الثانية', 'الفرقة الثالثة', 'الفرقة الرابعة'] },
    { id: 'q-dept', field_key: null, label: 'التخصص أو القسم', field_type: 'text', is_required: false, position: 3, options: [] },
    { id: 'q-teams', field_key: null, label: 'هل لديك حساب على Teams؟', field_type: 'select', is_required: false, position: 4, options: ['نعم', 'لا'] },
    { id: 'q-notes', field_key: null, label: 'ملاحظات إضافية', field_type: 'textarea', is_required: false, position: 5, options: [] },
    { id: 'q-file', field_key: null, label: 'صورة أو ملف يخصك', field_type: 'text', is_required: false, position: 6, options: ['__file__'] }
  ];

  const daysAgo = (n) => {
    const d = new Date();
    d.setDate(d.getDate() - n);
    d.setHours(9 + (n % 7), 12 + (n % 40), 0, 0);
    return d.toISOString();
  };

  const demoStore = {
    settings: Object.assign({}, DEMO_SETTINGS),
    questions: DEMO_QUESTIONS.map((q) => Object.assign({}, q)),
    submissions: [
      { id: 's-1', full_name: 'مريم أحمد السيد', phone: '01012345678', created_at: daysAgo(0), answers: [
        { id: 'q-year', label: 'الفرقة الدراسية', value: 'الفرقة الثانية' },
        { id: 'q-dept', label: 'التخصص أو القسم', value: 'قسم اللغة العربية' },
        { id: 'q-teams', label: 'هل لديك حساب على Teams؟', value: 'نعم' },
        { id: 'q-notes', label: 'ملاحظات إضافية', value: 'أفضل التواصل مساءً' },
        { id: 'q-file', label: 'صورة أو ملف يخصك', value: 'https://drive.google.com/file/d/DEMO_FILE_ID/view', file: { id: 'DEMO_FILE_ID', url: 'https://drive.google.com/file/d/DEMO_FILE_ID/view', name: 'شهادة.pdf', type: 'application/pdf' } }
      ] },
      { id: 's-2', full_name: 'يوسف عبد الرحمن', phone: '01198765432', created_at: daysAgo(0), answers: [
        { id: 'q-year', label: 'الفرقة الدراسية', value: 'الفرقة الثالثة' },
        { id: 'q-dept', label: 'التخصص أو القسم', value: 'قسم اللغة العربية' },
        { id: 'q-teams', label: 'هل لديك حساب على Teams؟', value: 'نعم' }
      ] },
      { id: 's-3', full_name: 'سلمى مصطفى', phone: '01234567890', created_at: daysAgo(1), answers: [
        { id: 'q-year', label: 'الفرقة الدراسية', value: 'الفرقة الأولى' },
        { id: 'q-dept', label: 'التخصص أو القسم', value: 'الدراسات الإسلامية' },
        { id: 'q-notes', label: 'ملاحظات إضافية', value: 'محتاجة رابط المحاضرات' }
      ] },
      { id: 's-4', full_name: 'عمر خالد', phone: '01555667788', created_at: daysAgo(3), answers: [
        { id: 'q-year', label: 'الفرقة الدراسية', value: 'الفرقة الرابعة' },
        { id: 'q-teams', label: 'هل لديك حساب على Teams؟', value: 'لا' }
      ] },
      { id: 's-5', full_name: 'نور الهدى سامي', phone: '01099887766', created_at: daysAgo(5), answers: [
        { id: 'q-year', label: 'الفرقة الدراسية', value: 'الفرقة الثانية' },
        { id: 'q-dept', label: 'التخصص أو القسم', value: 'قسم اللغة العربية' }
      ] },
      { id: 's-6', full_name: 'أحمد جمال', phone: '01277665544', created_at: daysAgo(9), answers: [
        { id: 'q-year', label: 'الفرقة الدراسية', value: 'الفرقة الثالثة' }
      ] }
    ]
  };

  const demoDb = {
    async listForms() { return [Object.assign({ id: 'demo', slug: 'demo' }, demoStore.settings)]; },
    async slugTaken() { return false; },
    async createForm() { throw new Error('وضع المعاينة'); },
    async deleteForm() { throw new Error('وضع المعاينة'); },
    async getSettings() { return Object.assign({ id: 'demo', slug: 'demo' }, demoStore.settings); },
    async saveSettings(patch) { Object.assign(demoStore.settings, patch); },
    async listQuestions() { return demoStore.questions.map((q) => Object.assign({}, q)); },
    async insertQuestion(row) {
      const q = Object.assign({ id: 'q-' + Math.random().toString(36).slice(2, 8) }, row);
      demoStore.questions.push(q);
      return q;
    },
    async updateQuestion(id, patch) {
      const q = demoStore.questions.find((x) => x.id === id);
      if (q) Object.assign(q, patch);
    },
    async deleteQuestion(id) {
      demoStore.questions = demoStore.questions.filter((q) => q.id !== id);
    },
    async updatePositions(pairs) {
      pairs.forEach(([id, position]) => {
        const q = demoStore.questions.find((x) => x.id === id);
        if (q) q.position = position;
      });
    },
    async listSubmissions() {
      return demoStore.submissions
        .slice()
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
        .map((s) => Object.assign({}, s, { answers: (s.answers || []).map((a) => Object.assign({}, a)) }));
    },
    async updateSubmission(id, patch) {
      const s = demoStore.submissions.find((x) => x.id === id);
      if (s) Object.assign(s, patch);
    },
    async deleteSubmission(id) {
      demoStore.submissions = demoStore.submissions.filter((s) => s.id !== id);
    },
    async isAdmin() { return true; },
    async insertSubmission(row) {
      demoStore.submissions.push(Object.assign({ id: 's-' + Math.random().toString(36).slice(2, 8), created_at: new Date().toISOString() }, row));
    },
    async deleteMany(ids) { demoStore.submissions = demoStore.submissions.filter((x) => ids.indexOf(x.id) === -1); },
    async resetAll() { demoStore.submissions = []; },
    async clearDevice(id) { const x = demoStore.submissions.find((r) => r.id === id); if (x) x.device_id = null; },
    async changePassword() {},
    async myAccess() { return { email: 'demo@example.com', full_name: 'معاينة', is_super: true, is_active: true, form_scope: 'all', form_ids: [], can_view_data: true, can_export_excel: true, can_edit_submissions: true, can_delete_submissions: true, can_manage_form: true }; },
    async listAdmins() { return []; },
    async addAdmin() { throw new Error('وضع المعاينة'); },
    async updateAdmin() { throw new Error('وضع المعاينة'); },
    async deleteAdmin() { throw new Error('وضع المعاينة'); }
  };

  const db = DEMO ? demoDb : liveDb;

  /* ------------------------------------------------------------
     أدوات الواجهة
     ------------------------------------------------------------ */

  const VIEWS = ['viewLogin', 'viewSetup', 'viewApp'];

  function showView(id) {
    VIEWS.forEach((v) => el(v).classList.toggle('hidden', v !== id));
  }

  let toastTimer = null;

  function toast(message, isError) {
    const box = el('toast');
    box.textContent = message;
    box.classList.toggle('is-error', Boolean(isError));
    box.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => box.classList.remove('is-visible'), 4200);
  }

  function fmtDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function systemQuestion(key) {
    return state.questions.find((q) => q.field_key === key);
  }

  function answerValue(submission, questionId) {
    const found = (submission.answers || []).find((a) => a.id === questionId);
    return found ? String(found.value == null ? '' : found.value) : '';
  }

  /** نص الإجابة منسّقًا حسب نوع السؤال (Excel والطباعة): نجوم، مقياس، اختيارات متعددة */
  function answerText(submission, questionId) {
    const q = state.questions.find((x) => x.id === questionId);
    const v = answerValue(submission, questionId);
    return window.QT && q ? QT.plain(q, v) : v;
  }

  /** عنصر منسّق للجدول والمعاينة، أو null لعرض النص العادي */
  function answerNode(submission, questionId) {
    const q = state.questions.find((x) => x.id === questionId);
    return window.QT && q ? QT.node(q, answerValue(submission, questionId)) : null;
  }

  /* ------------------------------------------------------------
     الأعمدة الديناميكية
     ------------------------------------------------------------ */

  function dynamicColumns() {
    const cols = [];
    const seen = new Set();

    state.questions
      .filter((q) => SYSTEM_KEYS.indexOf(q.field_key) === -1)
      .forEach((q) => {
        cols.push({ id: q.id, label: q.label || 'سؤال' });
        seen.add(q.id);
      });

    state.submissions.forEach((s) => {
      (s.answers || []).forEach((a) => {
        if (!seen.has(a.id)) {
          seen.add(a.id);
          cols.push({ id: a.id, label: (a.label || 'سؤال محذوف') + ' (محذوف)' });
        }
      });
    });

    return cols;
  }

  /* ------------------------------------------------------------
     الإحصاءات
     ------------------------------------------------------------ */

  function renderStats() {
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

    let today = 0;
    let last = 0;

    state.submissions.forEach((s) => {
      const t = new Date(s.created_at).getTime();
      if (!Number.isNaN(t)) {
        if (t >= startToday) today += 1;
        if (t > last) last = t;
      }
    });

    const total = state.submissions.length;
    const max = Number((state.settings || {}).max_capacity) || 0;

    el('statTotal').textContent = toAr(total);
    el('statToday').textContent = toAr(today);
    el('statLast').textContent = last ? fmtDate(new Date(last).toISOString()) : '—';
    el('navCount').textContent = toAr(total);

    const card = el('capCard');
    if (max > 0) {
      const remain = Math.max(0, max - total);
      const pct = Math.min(100, Math.round((total / max) * 100));
      el('statRemain').textContent = toAr(remain);
      el('statRemainLabel').textContent = 'المقاعد المتبقية من ' + toAr(max);
      el('capText').textContent = toAr(total) + ' من ' + toAr(max) + ' — ' + toAr(pct) + '٪';
      el('capFill').style.width = pct + '%';
      card.classList.toggle('is-full', total >= max);
    } else {
      el('statRemain').textContent = '∞';
      el('statRemainLabel').textContent = 'المقاعد المتبقية (بدون حد)';
      el('capText').textContent = 'بدون حد أقصى — ' + toAr(total) + ' مسجّل';
      el('capFill').style.width = '0%';
      card.classList.remove('is-full');
    }
  }

  /* ------------------------------------------------------------
     جدول الاستجابات
     ------------------------------------------------------------ */

  function filteredRows() {
    const q = state.search.trim().toLowerCase();
    if (!q) return state.submissions;

    return state.submissions.filter((s) => {
      const haystack = [s.full_name, s.phone, ...(s.answers || []).map((a) => a.value)]
        .join(' ')
        .toLowerCase();
      return haystack.indexOf(q) !== -1;
    });
  }

  function renderTable() {
    const wrap = el('tableWrap');
    wrap.innerHTML = '';

    const rows = filteredRows();

    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M5 4.5h14v15H5z" stroke-linejoin="round"/><path d="M8.5 9h7M8.5 12.5h7M8.5 16h4" stroke-linecap="round"/></svg>';
      const t = document.createElement('div');
      t.className = 'empty-title';
      t.textContent = state.search ? 'لا توجد نتائج مطابقة' : 'لا توجد استجابات بعد';
      const s = document.createElement('div');
      s.className = 'empty-sub';
      s.textContent = state.search ? 'جرّب كلمة بحث أخرى.' : 'شارك رابط الاستمارة، وستظهر البيانات هنا فور وصولها.';
      empty.appendChild(t);
      empty.appendChild(s);
      wrap.appendChild(empty);
      return;
    }

    const cols = dynamicColumns();

    const table = document.createElement('table');
    table.className = 'data-table';

    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    const thCheck = document.createElement('th');
    thCheck.className = 'cell-check';
    const allBox = document.createElement('input');
    allBox.type = 'checkbox';
    allBox.title = 'تحديد الكل';
    allBox.checked = rows.length > 0 && rows.every((r) => state.selected.has(r.id));
    allBox.addEventListener('change', () => {
      rows.forEach((r) => { if (allBox.checked) state.selected.add(r.id); else state.selected.delete(r.id); });
      renderTable();
      updateBulk();
    });
    thCheck.appendChild(allBox);
    headRow.appendChild(thCheck);

    ['#', 'التاريخ', 'الاسم الكامل'].concat(noPhone() ? [] : ['رقم الهاتف']).concat(cols.map((c) => c.label)).concat(['إجراءات'])
      .forEach((label) => {
        const th = document.createElement('th');
        th.textContent = label;
        headRow.appendChild(th);
      });
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');

    rows.forEach((s, index) => {
      const tr = document.createElement('tr');

      const tdCheck = document.createElement('td');
      tdCheck.className = 'cell-check';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = state.selected.has(s.id);
      box.addEventListener('change', () => {
        if (box.checked) state.selected.add(s.id); else state.selected.delete(s.id);
        updateBulk();
      });
      tdCheck.appendChild(box);
      tr.appendChild(tdCheck);

      const idx = document.createElement('td');
      idx.className = 'cell-index';
      idx.textContent = toAr(rows.length - index);
      tr.appendChild(idx);

      const date = document.createElement('td');
      date.className = 'cell-date';
      date.textContent = fmtDate(s.created_at);
      tr.appendChild(date);

      const name = document.createElement('td');
      name.className = 'cell-name cell-clip';
      name.textContent = s.full_name || '—';
      if (can('view')) {
        name.classList.add('is-link');
        name.title = 'معاينة التسجيل';
        name.addEventListener('click', () => openPreview(s.id));
      }
      tr.appendChild(name);

      const phone = document.createElement('td');
      phone.className = 'cell-phone';
      phone.textContent = s.phone || '—';
      if (!noPhone()) tr.appendChild(phone);

      cols.forEach((c) => {
        const td = document.createElement('td');
        td.className = 'cell-clip';
        const value = answerValue(s, c.id);
        const fi = fileInfo(s, c.id);
        if (fi) {
          td.classList.remove('cell-clip');
          const a = document.createElement('a');
          a.className = 'file-btn';
          a.href = fileUrl(fi);
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.textContent = 'عرض الملف';
          td.appendChild(a);
        } else if (value) {
          const rich = answerNode(s, c.id);
          if (rich) td.appendChild(rich); else td.textContent = answerText(s, c.id);
        }
        else { td.textContent = '—'; td.classList.add('cell-empty'); }
        tr.appendChild(td);
      });

      const actions = document.createElement('td');
      const abox = document.createElement('div');
      abox.className = 'row-actions';

      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'icon-btn';
      edit.title = 'تعديل';
      edit.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 20h4l10-10-4-4L4 16v4z" stroke-linejoin="round"/><path d="M13.5 6.5l4 4" stroke-linecap="round"/></svg>';
      edit.addEventListener('click', () => openEditSubmission(s));

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'icon-btn is-danger';
      del.title = 'حذف';
      del.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 7h14M9.5 7V5.5h5V7M7 7l.8 12h8.4L17 7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      del.addEventListener('click', () => confirmDeleteSubmission(s));

      if (can('view')) {
        const eye = document.createElement('button');
        eye.type = 'button';
        eye.className = 'icon-btn';
        eye.title = 'معاينة';
        eye.setAttribute('aria-label', 'معاينة التسجيل');
        eye.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" stroke-linejoin="round"/><circle cx="12" cy="12" r="2.8"/></svg>';
        eye.addEventListener('click', () => openPreview(s.id));
        abox.appendChild(eye);
      }
      abox.appendChild(edit);
      const wl = waLink(s);
      if (wl) {
        const wa = document.createElement('a');
        wa.className = 'icon-btn';
        wa.href = wl;
        wa.target = '_blank';
        wa.rel = 'noopener noreferrer';
        wa.title = 'مراسلة عبر واتساب';
        wa.setAttribute('aria-label', 'مراسلة عبر واتساب');
        wa.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 20l1.2-4.1A8 8 0 118 18.8L4 20z" stroke-linejoin="round"/><path d="M9.2 9.2c.3 1.6 1.6 3.2 3.4 3.9l1.1-1 1.6.8c-.2.9-1 1.4-1.9 1.3-2.7-.4-5-2.7-5.4-5.4-.1-.9.4-1.7 1.3-1.9l.8 1.6-.9 1z" fill="currentColor" stroke="none"/></svg>';
        abox.appendChild(wa);
      }
      if (s.device_id) {
        const dev = document.createElement('button');
        dev.type = 'button';
        dev.className = 'icon-btn';
        dev.title = 'السماح لهذا الجهاز بالتسجيل مرة أخرى';
        dev.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="7" y="3.5" width="10" height="17" rx="2.4"/><path d="M10.5 17.5h3" stroke-linecap="round"/></svg>';
        dev.addEventListener('click', () => confirmClearDevice(s));
        abox.appendChild(dev);
      }
      abox.appendChild(del);
      actions.appendChild(abox);
      tr.appendChild(actions);

      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    wrap.appendChild(table);
  }

  /* ------------------------------------------------------------
     قائمة الأسئلة
     ------------------------------------------------------------ */

  function renderQuestions() {
    const list = el('questionList');
    list.innerHTML = '';

    if (!state.questions.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML = '<div class="empty-title">لا توجد أسئلة</div><div class="empty-sub">أضف أول سؤال ليبدأ الزوار بالتسجيل.</div>';
      list.appendChild(empty);
      return;
    }

    state.questions.forEach((q, index) => {
      const item = document.createElement('div');
      item.className = 'q-item' + (q.is_active === false ? ' is-hidden-q' : '');

      const order = document.createElement('div');
      order.className = 'q-order';

      const up = document.createElement('button');
      up.type = 'button';
      up.className = 'q-move';
      up.title = 'تحريك لأعلى';
      up.disabled = index === 0;
      up.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M6 15l6-6 6 6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      up.addEventListener('click', () => moveQuestion(index, -1));

      const down = document.createElement('button');
      down.type = 'button';
      down.className = 'q-move';
      down.title = 'تحريك لأسفل';
      down.disabled = index === state.questions.length - 1;
      down.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M6 9l6 6 6-6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      down.addEventListener('click', () => moveQuestion(index, 1));

      order.appendChild(up);
      order.appendChild(down);

      const body = document.createElement('div');
      body.className = 'q-body';

      const label = document.createElement('div');
      label.className = 'q-label';
      label.textContent = q.label || 'سؤال';
      body.appendChild(label);

      const meta = document.createElement('div');
      meta.className = 'q-meta';

      const isSystem = SYSTEM_KEYS.indexOf(q.field_key) !== -1;

      const chipType = document.createElement('span');
      chipType.className = 'chip';
      chipType.textContent = TYPE_LABELS[qType(q)] || q.field_type || 'نص';
      meta.appendChild(chipType);

      if (isSystem) {
        const chipSys = document.createElement('span');
        chipSys.className = 'chip chip--gold';
        chipSys.textContent = 'سؤال أساسي';
        meta.appendChild(chipSys);
      }

      const chipReq = document.createElement('span');
      chipReq.className = 'chip ' + (q.is_required ? 'chip--ok' : 'chip--muted');
      chipReq.textContent = q.is_required ? 'إلزامي' : 'اختياري';
      meta.appendChild(chipReq);

      if (q.field_key === 'phone' && noPhone()) {
        const chipNoPhone = document.createElement('span');
        chipNoPhone.className = 'chip chip--danger';
        chipNoPhone.textContent = 'مخفي: الفورم بدون هاتف';
        meta.appendChild(chipNoPhone);
        item.classList.add('is-hidden-q');
      }
      if (q.show_if && q.show_if.q) {
        const chipCond = document.createElement('span');
        chipCond.className = 'chip chip--muted';
        chipCond.textContent = 'ظهور مشروط';
        meta.appendChild(chipCond);
      }

      if (window.QT && QT.hasOptions(qType(q)) && QT.options(q).length) {
        const chipOpts = document.createElement('span');
        chipOpts.className = 'chip chip--muted';
        chipOpts.textContent = toAr(QT.options(q).length) + ' خيارات';
        meta.appendChild(chipOpts);
      }

      if (q.is_active === false) {
        const chipHidden = document.createElement('span');
        chipHidden.className = 'chip chip--danger';
        chipHidden.textContent = 'مخفي عن الزوار';
        meta.appendChild(chipHidden);
      }

      body.appendChild(meta);

      if (q.hint) {
        const hintLine = document.createElement('div');
        hintLine.className = 'q-hint';
        hintLine.textContent = 'تلميح: ' + q.hint;
        body.appendChild(hintLine);
      }

      const actions = document.createElement('div');
      actions.className = 'q-actions';

      if (!isSystem) {
        const eye = document.createElement('button');
        eye.type = 'button';
        eye.className = 'icon-btn';
        const hiddenNow = q.is_active === false;
        eye.title = hiddenNow ? 'إظهار السؤال للزوار' : 'إخفاء السؤال مؤقتًا';
        eye.innerHTML = hiddenNow
          ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" stroke-linejoin="round"/><circle cx="12" cy="12" r="2.8"/></svg>'
          : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 4l16 16M9.9 5.8A9 9 0 0112 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 01-3.2 3.9M6.1 7.7C3.7 9.5 2.5 12 2.5 12s3.5 6.5 9.5 6.5c1.4 0 2.7-.3 3.8-.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        eye.addEventListener('click', async () => {
          try {
            await db.updateQuestion(q.id, { is_active: hiddenNow });
            await loadAll();
            toast(hiddenNow ? 'السؤال ظاهر للزوار الآن.' : 'تم إخفاء السؤال مؤقتًا.');
          } catch (error) {
            toast('تعذّر التعديل.', true);
          }
        });
        actions.appendChild(eye);
      }

      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'icon-btn';
      edit.title = 'تعديل السؤال';
      edit.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 20h4l10-10-4-4L4 16v4z" stroke-linejoin="round"/><path d="M13.5 6.5l4 4" stroke-linecap="round"/></svg>';
      edit.addEventListener('click', () => openQuestionModal(q));

      actions.appendChild(edit);

      if (!isSystem) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'icon-btn is-danger';
        del.title = 'حذف السؤال';
        del.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 7h14M9.5 7V5.5h5V7M7 7l.8 12h8.4L17 7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        del.addEventListener('click', () => confirmDeleteQuestion(q));
        actions.appendChild(del);
      }

      item.appendChild(order);
      item.appendChild(body);
      item.appendChild(actions);
      attachDrag(item, index);
      list.appendChild(item);
    });
  }

  /* ------------------------------------------------------------
     الإعدادات
     ------------------------------------------------------------ */

  function toLocalInput(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function fromLocalInput(value) {
    if (!value) return null;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  function renderSettings() {
    const s = state.settings || {};

    el('toggleOpen').checked = s.is_open !== false;
    el('openStateHint').textContent = s.is_open !== false
      ? 'مفتوحة — يستقبل الزوار البيانات الآن.'
      : 'مغلقة — تظهر للزوار رسالة الإغلاق أدناه.';
    el('toggleOpenText').textContent = s.is_open !== false ? 'مفتوحة' : 'مغلقة';

    el('setTitle').value = s.form_title || '';
    el('setSubtitle').value = s.form_subtitle || '';
    el('setClosed').value = s.closed_message || '';
    el('setStartBtn').value = s.start_button_text || '';
    el('setThanks').value = s.thanks_message || '';
    el('setFooter').value = s.footer_text || '';
    el('setLinkText').value = s.link_text || '';
    el('setLinkUrl').value = s.link_url || '';
    el('capMax').value = s.max_capacity || '';
    el('openAt').value = toLocalInput(s.open_at);
    el('closeAt').value = toLocalInput(s.close_at);
    el('togDupPhone').checked = s.block_dup_phone !== false;
    el('togDupDevice').checked = s.block_dup_device !== false;
    el('phoneFormat').value = s.phone_format === 'intl12' ? 'intl12' : 'eg11';
    const nq = systemQuestion('full_name');
    const pq = systemQuestion('phone');
    el('setNameLabel').value = (nq && nq.label) || '';
    el('setPhoneLabel').value = (pq && pq.label) || '';

    el('shareLink').textContent = formLink();
    el('setAdminName').value = s.admin_name || '';
    el('setSlug').value = s.slug || '';
    el('togHidePhone').checked = Boolean(s.hide_phone);
    el('setNamePh').value = s.name_placeholder || '';
    el('setPhonePh').value = s.phone_placeholder || '';
    el('setWaTpl').value = s.wa_template || '';
    setSlugStatus('', '');
    renderQr();
    setDirty(false);
    renderFormBar();
  }

  /* ---- الرابط المختصر ورمز QR وزر الحفظ الثابت ---- */

  let slugTimer = null;
  let slugSeq = 0;

  function slugValid(v) { return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(v) && v.length <= 60; }

  function setSlugStatus(kind, msg) {
    const n = el('slugStatus');
    n.textContent = msg;
    n.className = 'slug-status' + (kind ? ' is-' + kind : '');
  }

  async function checkSlug() {
    const v = el('setSlug').value.trim().toLowerCase();
    const cur = (curForm() || {}).slug;
    if (!v) { setSlugStatus('bad', 'الرابط المختصر مطلوب.'); return false; }
    if (!slugValid(v)) { setSlugStatus('bad', 'حروف إنجليزية صغيرة وأرقام وشرطات فقط، بدون مسافات (حتى ٦٠ حرفًا).'); return false; }
    if (v === cur) { setSlugStatus('ok', 'هذا هو الرابط الحالي.'); return true; }
    const seq = ++slugSeq;
    setSlugStatus('wait', 'جارٍ التحقق…');
    try {
      const taken = await db.slugTaken(v, state.formId);
      if (seq !== slugSeq) return null;
      if (taken) { setSlugStatus('bad', 'هذا الرابط مستخدم لفورم آخر.'); return false; }
      setSlugStatus('ok', 'الرابط متاح.');
      return true;
    } catch (_) {
      if (seq === slugSeq) setSlugStatus('bad', 'تعذّر التحقق الآن، حاول مرة أخرى.');
      return false;
    }
  }

  function setDirty(v) {
    el('saveBar').classList.toggle('is-dirty', v);
    el('saveState').textContent = v ? 'لديك تعديلات غير محفوظة' : 'كل التغييرات محفوظة';
  }

  function qrMatrix(text) {
    if (!window.qrcode) return null;
    const qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    return qr;
  }

  function renderQr() {
    const box = el('qrBox');
    box.textContent = '';
    const qr = qrMatrix(formLink());
    if (!qr) { box.textContent = 'تعذّر تحميل مكتبة QR'; return; }
    const n = qr.getModuleCount();
    const m = 2;
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += 'M' + (c + m) + ' ' + (r + m) + 'h1v1h-1z';
    const size = n + m * 2;
    box.innerHTML = '<svg viewBox="0 0 ' + size + ' ' + size + '" shape-rendering="crispEdges" role="img"><rect width="' + size + '" height="' + size + '" fill="#fff"/><path d="' + d + '" fill="#18181B"/></svg>';
  }

  function downloadQr() {
    const qr = qrMatrix(formLink());
    if (!qr) { toast('تعذّر تحميل مكتبة QR.', true); return; }
    const n = qr.getModuleCount();
    const m = 3;
    const cell = Math.max(6, Math.floor(1000 / (n + m * 2)));
    const size = (n + m * 2) * cell;
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#18181B';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) ctx.fillRect((c + m) * cell, (r + m) * cell, cell, cell);
    cv.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'qr-' + ((curForm() || {}).slug || 'form') + '.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }, 'image/png');
  }

  function renderAll() {
    renderStats();
    renderCharts();
    renderTable();
    renderQuestions();
    renderSettings();
    updateBulk();
  }

  function updateBulk() {
    const valid = new Set(state.submissions.map((x) => x.id));
    state.selected.forEach((id) => { if (!valid.has(id)) state.selected.delete(id); });
    const n = state.selected.size;
    el('btnBulkDelete').classList.toggle('hidden', n === 0);
    el('bulkCount').textContent = toAr(n);
  }

  async function loadForms() {
    state.forms = ((await db.listForms()) || []).filter(formAllowed);
    let saved = null;
    try { saved = localStorage.getItem(FORM_KEY); } catch (_) { /* ignore */ }
    if (!state.forms.some((f) => f.id === state.formId)) {
      state.formId = (state.forms.find((f) => f.id === saved) || state.forms[0] || {}).id || null;
    }
  }

  async function loadAll() {
    try {
      await loadForms();
      if (!state.formId) {
        renderFormBar();
        toast('لا توجد فورمات. أنشئ فورمًا جديدًا.', true);
        return;
      }
      const results = await Promise.all([db.getSettings(), db.listQuestions(), db.listSubmissions()]);
      state.settings = results[0] || {};
      state.questions = (results[1] || []).slice().sort((a, b) => (a.position || 0) - (b.position || 0));
      state.submissions = results[2] || [];
      renderAll();
      applyAccess();
    } catch (error) {
      console.error(error);
      toast('تعذّر تحميل البيانات: ' + (error.message || 'خطأ غير معروف'), true);
    }
  }

  /* ------------------------------------------------------------
     شريط الفورمات: اختيار، إنشاء، نسخ الرابط، حذف
     ------------------------------------------------------------ */

  async function copyText(text, okMsg) {
    try {
      await navigator.clipboard.writeText(text);
      toast(okMsg);
    } catch (_) {
      toast('انسخ الرابط يدويًا: ' + text, true);
    }
  }

  function renderFormBar() {
    const host = el('formChips');
    host.textContent = '';
    state.forms.forEach((f) => {
      const chip = document.createElement('div');
      chip.className = 'form-chip' + (f.id === state.formId ? ' is-active' : '');
      const main = document.createElement('button');
      main.type = 'button';
      main.className = 'chip-main';
      main.textContent = formName(f);
      main.addEventListener('click', () => selectForm(f.id));
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'chip-copy';
      copy.textContent = 'نسخ رابط الفورم';
      copy.title = formLink(f);
      copy.addEventListener('click', () => copyText(formLink(f), 'تم نسخ رابط الفورم.'));
      chip.appendChild(main);
      chip.appendChild(copy);
      host.appendChild(chip);
    });
    const f = curForm();
    const viewLink = el('btnViewForm');
    if (viewLink && f) viewLink.href = formLink(f);
  }

  async function selectForm(id) {
    if (id === state.formId) return;
    state.formId = id;
    try { localStorage.setItem(FORM_KEY, id); } catch (_) { /* ignore */ }
    state.selected.clear();
    state.search = '';
    el('searchInput').value = '';
    await loadAll();
  }

  function slugFromTitle(title) {
    const latin = String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    return latin || ('form-' + Math.random().toString(36).slice(2, 6));
  }

  /* ------------------------------------------------------------
     نسخة احتياطية كاملة (JSON) — للمدير العام
     ------------------------------------------------------------ */

  function downloadBlob(text, filename, type) {
    const blob = new Blob([text], { type: type || 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function fetchAllRows(table, orderCol) {
    const cl = client();
    const out = [];
    for (let from = 0; ; from += 1000) {
      const res = await cl.from(table).select('*').order(orderCol, { ascending: true }).order('id', { ascending: true }).range(from, from + 999);
      const rows = must(res) || [];
      out.push(...rows);
      if (rows.length < 1000) break;
    }
    return out;
  }

  async function runBackup() {
    if (!isSuper()) return;
    const btn = el('btnBackup');
    const status = el('backupStatus');
    btn.disabled = true;
    status.textContent = 'جارٍ تجهيز النسخة…';
    try {
      const cl = client();
      const forms = await fetchAllRows('forms', 'created_at');
      const questions = await fetchAllRows('form_questions', 'created_at');
      const submissions = await fetchAllRows('submissions', 'created_at');
      let allowances = [];
      try { allowances = await fetchAllRows('device_allowances', 'created_at'); } catch (_) { allowances = []; }
      const countRes = await cl.from('submissions').select('id', { count: 'exact', head: true });
      if (countRes.error) throw countRes.error;
      if (countRes.count != null && countRes.count !== submissions.length) {
        throw new Error('عدد السجلات لا يطابق (' + submissions.length + ' من ' + countRes.count + '). أعد المحاولة.');
      }
      const data = {
        app: 'qalam-forms',
        backup_version: 1,
        exported_at: new Date().toISOString(),
        exported_by: (state.access && state.access.email) || (el('userEmail') && el('userEmail').textContent) || '',
        counts: { forms: forms.length, questions: questions.length, submissions: submissions.length, device_allowances: allowances.length },
        forms: forms.map((f) => Object.assign({}, f, {
          questions: questions.filter((q) => q.form_id === f.id).sort((a, b) => (a.position || 0) - (b.position || 0)),
          submissions: submissions.filter((s) => s.form_id === f.id)
        })),
        device_allowances: allowances
      };
      const d = new Date();
      const p2 = (n) => String(n).padStart(2, '0');
      const name = 'backup_' + d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + '_' + p2(d.getHours()) + p2(d.getMinutes()) + '.json';
      downloadBlob(JSON.stringify(data, null, 2), name);
      status.textContent = 'تم التنزيل: ' + name + ' — ' + toAr(forms.length) + ' فورم، ' + toAr(questions.length) + ' سؤال، ' + toAr(submissions.length) + ' مسجّل.';
      toast('تم تنزيل النسخة الاحتياطية.');
      window.__lastBackup = { name, counts: data.counts };
    } catch (error) {
      console.error(error);
      status.textContent = 'تعذّر إنشاء النسخة.';
      toast('تعذّر إنشاء النسخة: ' + ((error && error.message) || 'خطأ'), true);
    } finally {
      btn.disabled = false;
    }
  }

  /* ------------------------------------------------------------
     نسخ فورم (الأسئلة والإعدادات والترتيب، بدون مسجلين)
     ------------------------------------------------------------ */

  function openDuplicateModal() {
    const f = curForm();
    if (!f) return;
    const body = document.createElement('div');
    body.style.display = 'flex'; body.style.flexDirection = 'column'; body.style.gap = '14px';
    const nameInput = makeInput('input', 'form-input', 'text');
    nameInput.value = '(نسخة من) ' + formName(f);
    const slugInput = makeInput('input', 'form-input', 'text');
    slugInput.dir = 'ltr';
    const base = (f.slug + '-copy').slice(0, 56);
    slugInput.value = base;
    const hint = document.createElement('p');
    hint.className = 'set-hint';
    hint.textContent = 'تُنسخ الأسئلة والإعدادات والترتيب فقط، بدون أي مسجّلين. تُنشأ النسخة «مغلقة» حتى تفتحها بنفسك من الإعدادات.';
    body.appendChild(makeField('اسم النسخة', nameInput));
    body.appendChild(makeField('الرابط المختصر الجديد (Slug)', slugInput));
    body.appendChild(hint);
    (async () => {
      let s = base; let i = 2;
      try { while (await db.slugTaken(s, f.id)) { s = base.slice(0, 54) + '-' + i; i += 1; if (i > 50) break; } } catch (_) { /* ignore */ }
      slugInput.value = s;
    })();
    openModal({
      title: 'نسخ الفورم',
      sub: 'ينشئ فورمًا جديدًا بنفس الأسئلة والإعدادات.',
      body,
      buttons: [
        { label: 'إلغاء', className: 'btn--ghost', onClick: closeModal },
        {
          label: 'إنشاء النسخة',
          className: 'btn--primary',
          onClick: async (btn) => {
            const title = nameInput.value.trim();
            const slug = slugInput.value.trim().toLowerCase();
            if (!title) { toast('اكتب اسم النسخة.', true); return; }
            if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 60) { toast('الرابط المختصر: حروف إنجليزية صغيرة وأرقام وشرطات فقط.', true); return; }
            btn.disabled = true;
            await duplicateForm(title, slug, btn);
          }
        }
      ]
    });
  }

  async function duplicateForm(title, slug, btn) {
    const src = state.settings || {};
    const srcQs = state.questions.slice().sort((a, b) => (a.position || 0) - (b.position || 0));
    let newRow = null;
    try {
      const row = {};
      Object.keys(src).forEach((k) => { if (['id', 'created_at', 'updated_at', 'slug'].indexOf(k) === -1) row[k] = src[k]; });
      row.slug = slug;
      row.admin_name = title;
      row.form_title = '(نسخة من) ' + (src.form_title || formName(curForm()));
      row.is_open = false;
      newRow = await db.createForm(row);
      const cl = client();
      must(await cl.from('form_questions').delete().eq('form_id', newRow.id));
      const idMap = new Map();
      srcQs.forEach((q) => idMap.set(q.id, (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : null));
      const rows = srcQs.map((q, i) => {
        const r = {};
        Object.keys(q).forEach((k) => { if (['id', 'created_at', 'form_id'].indexOf(k) === -1) r[k] = q[k]; });
        if (idMap.get(q.id)) r.id = idMap.get(q.id);
        r.form_id = newRow.id;
        r.position = i + 1;
        if (q.show_if && q.show_if.q && idMap.get(q.show_if.q)) r.show_if = Object.assign({}, q.show_if, { q: idMap.get(q.show_if.q) });
        else if (q.show_if && q.show_if.q) r.show_if = null;
        return r;
      });
      if (rows.length) must(await cl.from('form_questions').insert(rows));
      closeModal();
      state.formId = newRow.id;
      try { localStorage.setItem(FORM_KEY, newRow.id); } catch (_) { /* ignore */ }
      await loadAll();
      switchTab('settings');
      toast('تم نسخ الفورم (' + toAr(rows.length) + ' سؤال). النسخة مغلقة حتى تفتحها.');
    } catch (error) {
      console.error(error);
      if (newRow && newRow.id) { try { await db.deleteForm(newRow.id); } catch (_) { /* ignore */ } }
      const m = String((error && error.message) || '');
      toast(/duplicate|23505|forms_slug_key/i.test(m + (error && error.code)) ? 'هذا الرابط المختصر مستخدم لفورم آخر.' : 'تعذّر النسخ: ' + m, true);
      if (btn) btn.disabled = false;
    }
  }

  /* ------------------------------------------------------------
     الإحصائيات: رسوم تفاعلية لأسئلة الاختيار والتقييم والمقياس
     ------------------------------------------------------------ */

  const CHART_KINDS = ['radio', 'select', 'checkbox', 'rating', 'scale'];
  const CH_COLORS = ['#065F46', '#D4AF37', '#0B7A5B', '#B8891A', '#3F8F76', '#8A6D14', '#6BB8A0', '#A9843A', '#2F5D50', '#E3C766', '#1D8A6A', '#7A5C10'];
  const toLatinDigits = (v) => String(v == null ? '' : v).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d));
  const pct1 = (n, t) => (t ? Math.round((n / t) * 1000) / 10 : 0);

  function chartData(q) {
    const k = QT.kind(q);
    const numeric = k === 'rating' || k === 'scale';
    const labels = numeric ? Array.from({ length: k === 'rating' ? 5 : 10 }, (_, i) => String(i + 1)) : QT.options(q).slice();
    const counts = new Map(labels.map((l) => [l, 0]));
    let respondents = 0; let sum = 0; let nums = 0;
    state.submissions.forEach((s) => {
      const a = (Array.isArray(s.answers) ? s.answers : []).find((x) => x && x.id === q.id);
      if (!a || String(a.value == null ? '' : a.value).trim() === '') return;
      respondents += 1;
      const vals = k === 'checkbox' ? QT.splitMulti(a.value) : [String(a.value).trim()];
      vals.forEach((raw) => {
        let key = raw;
        if (numeric) { const n = parseInt(toLatinDigits(raw), 10); if (!n) return; key = String(n); sum += n; nums += 1; }
        counts.set(key, (counts.get(key) || 0) + 1);
      });
    });
    const rows = Array.from(counts.entries()).map(([label, count]) => ({ label, count }));
    return { kind: k, numeric, rows, respondents, avg: nums ? sum / nums : 0, picks: rows.reduce((t, r) => t + r.count, 0) };
  }

  function chartCard(q) {
    const d = chartData(q);
    const card = document.createElement('div');
    card.className = 'chart-card';
    const head = document.createElement('div');
    head.className = 'chart-head';
    const h = document.createElement('h4');
    h.textContent = q.label || 'سؤال';
    const meta = document.createElement('span');
    meta.className = 'chart-meta';
    meta.textContent = toAr(d.respondents) + ' إجابة' + (d.numeric && d.respondents ? ' · المتوسط ' + toAr((Math.round(d.avg * 10) / 10).toString().replace('.', '٫')) : '') + (d.kind === 'checkbox' ? ' · اختيارات متعددة' : '');
    const toggle = document.createElement('div');
    toggle.className = 'chart-toggle';
    const bBar = document.createElement('button'); bBar.type = 'button'; bBar.textContent = 'أعمدة'; bBar.className = 'is-on';
    const bDon = document.createElement('button'); bDon.type = 'button'; bDon.textContent = 'دائري';
    toggle.appendChild(bBar); toggle.appendChild(bDon);
    const hl = document.createElement('div'); hl.className = 'chart-title-wrap';
    hl.appendChild(h); hl.appendChild(meta);
    head.appendChild(hl); head.appendChild(toggle);
    card.appendChild(head);

    const total = d.picks;
    const body = document.createElement('div');
    body.className = 'chart-body';
    card.appendChild(body);
    const tip = document.createElement('div'); tip.className = 'chart-tip'; card.appendChild(tip);

    const rowsEl = [];
    function setHover(i) {
      rowsEl.forEach((r, j) => r.classList.toggle('is-hover', i === j));
      body.querySelectorAll('[data-seg]').forEach((s) => s.classList.toggle('is-hover', Number(s.dataset.seg) === i));
      const c = body.querySelector('.donut-center');
      if (i == null || i < 0) { tip.textContent = ''; if (c) c.innerHTML = ''; if (c) { c.appendChild(document.createTextNode(toAr(total))); } return; }
      const r = d.rows[i];
      tip.textContent = r.label + ': ' + toAr(r.count) + ' (' + toAr(String(pct1(r.count, total)).replace('.', '٫')) + '٪)';
      if (c) c.textContent = toAr(String(pct1(r.count, total)).replace('.', '٫')) + '٪';
    }

    function drawList(withBars) {
      const list = document.createElement('div'); list.className = 'chart-rows';
      rowsEl.length = 0;
      d.rows.forEach((r, i) => {
        const p = pct1(r.count, total);
        const row = document.createElement('div'); row.className = 'chart-row'; row.dataset.row = String(i);
        const lab = document.createElement('div'); lab.className = 'chart-label';
        const dot = document.createElement('i'); dot.style.background = CH_COLORS[i % CH_COLORS.length];
        const tx = document.createElement('span'); tx.textContent = d.numeric ? (d.kind === 'rating' ? r.label + ' ★' : r.label) : r.label;
        lab.appendChild(dot); lab.appendChild(tx);
        const val = document.createElement('div'); val.className = 'chart-val'; val.textContent = toAr(r.count) + ' · ' + toAr(String(p).replace('.', '٫')) + '٪';
        row.appendChild(lab);
        if (withBars) {
          const track = document.createElement('div'); track.className = 'chart-track';
          const fill = document.createElement('div'); fill.className = 'chart-fill'; fill.style.width = Math.max(p, r.count ? 2 : 0) + '%'; fill.style.background = CH_COLORS[i % CH_COLORS.length];
          track.appendChild(fill); row.appendChild(track);
        }
        row.appendChild(val);
        row.addEventListener('mouseenter', () => setHover(i));
        row.addEventListener('mouseleave', () => setHover(-1));
        row.addEventListener('click', () => setHover(i));
        rowsEl.push(row); list.appendChild(row);
      });
      return list;
    }

    function drawDonut() {
      const wrap = document.createElement('div'); wrap.className = 'donut-wrap';
      const NS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 120 120'); svg.setAttribute('class', 'donut');
      const R = 46; const C = 2 * Math.PI * R;
      const bg = document.createElementNS(NS, 'circle'); bg.setAttribute('cx', 60); bg.setAttribute('cy', 60); bg.setAttribute('r', R); bg.setAttribute('fill', 'none'); bg.setAttribute('stroke', 'rgba(24,24,27,.07)'); bg.setAttribute('stroke-width', 18);
      svg.appendChild(bg);
      let off = 0;
      d.rows.forEach((r, i) => {
        if (!r.count || !total) return;
        const len = (r.count / total) * C;
        const c = document.createElementNS(NS, 'circle');
        c.setAttribute('cx', 60); c.setAttribute('cy', 60); c.setAttribute('r', R); c.setAttribute('fill', 'none');
        c.setAttribute('stroke', CH_COLORS[i % CH_COLORS.length]); c.setAttribute('stroke-width', 18);
        c.setAttribute('stroke-dasharray', len + ' ' + (C - len)); c.setAttribute('stroke-dashoffset', String(-off));
        c.setAttribute('transform', 'rotate(-90 60 60)'); c.setAttribute('data-seg', String(i)); c.setAttribute('class', 'donut-seg');
        c.addEventListener('mouseenter', () => setHover(i)); c.addEventListener('mouseleave', () => setHover(-1)); c.addEventListener('click', () => setHover(i));
        svg.appendChild(c); off += len;
      });
      const center = document.createElement('div'); center.className = 'donut-center'; center.textContent = toAr(total);
      const box = document.createElement('div'); box.className = 'donut-box'; box.appendChild(svg); box.appendChild(center);
      wrap.appendChild(box); wrap.appendChild(drawList(false));
      return wrap;
    }

    function render(mode) {
      body.textContent = '';
      bBar.classList.toggle('is-on', mode === 'bar'); bDon.classList.toggle('is-on', mode === 'donut');
      if (!total) { const e = document.createElement('p'); e.className = 'set-hint'; e.textContent = 'لا توجد إجابات على هذا السؤال بعد.'; body.appendChild(e); return; }
      body.appendChild(mode === 'bar' ? drawList(true) : drawDonut());
      tip.textContent = '';
    }
    bBar.addEventListener('click', () => render('bar'));
    bDon.addEventListener('click', () => render('donut'));
    render('bar');
    return card;
  }

  function renderCharts() {
    const host = el('chartsHost');
    if (!host) return;
    host.textContent = '';
    const qs = state.questions.filter((q) => q.is_active !== false && CHART_KINDS.indexOf(QT.kind(q)) !== -1);
    const sum = el('chartsSummary');
    if (sum) sum.textContent = toAr(state.submissions.length) + ' مسجّل · ' + toAr(qs.length) + ' سؤال قابل للرسم';
    if (!qs.length) {
      const p = document.createElement('p'); p.className = 'set-hint'; p.style.padding = '8px';
      p.textContent = 'لا توجد أسئلة اختيار أو تقييم أو مقياس في هذا الفورم لعرض إحصائياتها.';
      host.appendChild(p); return;
    }
    qs.forEach((q) => host.appendChild(chartCard(q)));
  }

  function openNewFormModal() {
    const body = document.createElement('div');
    body.style.display = 'flex';
    body.style.flexDirection = 'column';
    body.style.gap = '14px';

    const nameInput = makeInput('input', 'form-input', 'text');
    nameInput.placeholder = 'مثال: تسجيل محاضرات الفصل الثاني';
    const descInput = makeInput('textarea', 'form-input');
    descInput.rows = 2;
    descInput.placeholder = 'وصف قصير يظهر للزائر (اختياري)';
    const slugInput = makeInput('input', 'form-input', 'text');
    slugInput.dir = 'ltr';
    slugInput.placeholder = 'form-slug';
    let slugTouched = false;
    slugInput.addEventListener('input', () => { slugTouched = true; });
    nameInput.addEventListener('input', () => {
      if (!slugTouched) slugInput.value = slugFromTitle(nameInput.value);
    });
    const hint = document.createElement('p');
    hint.className = 'set-hint';
    hint.textContent = 'الرابط المختصر: حروف إنجليزية صغيرة وأرقام وشرطات فقط. سيكون الرابط: ' + new URL('./?f=', location.href).href + '…';

    body.appendChild(makeField('اسم الفورم', nameInput));
    body.appendChild(makeField('وصف الفورم', descInput));
    body.appendChild(makeField('الرابط المختصر (Slug)', slugInput));
    body.appendChild(hint);

    openModal({
      title: 'إنشاء فورم جديد',
      sub: 'يبدأ بسؤالين أساسيين (الاسم والهاتف) وتضيف عليهما ما تشاء.',
      body,
      buttons: [
        { label: 'إلغاء', className: 'btn--ghost', onClick: closeModal },
        {
          label: 'إنشاء الفورم',
          className: 'btn--primary',
          onClick: async (btn) => {
            const title = nameInput.value.trim();
            const slug = (slugInput.value.trim() || slugFromTitle(title)).toLowerCase();
            if (!title) { toast('اكتب اسم الفورم.', true); return; }
            if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 60) {
              toast('الرابط المختصر: حروف إنجليزية صغيرة وأرقام وشرطات فقط.', true);
              return;
            }
            btn.disabled = true;
            try {
              const row = await db.createForm({ slug, form_title: title, form_subtitle: descInput.value.trim() });
              closeModal();
              state.formId = row.id;
              try { localStorage.setItem(FORM_KEY, row.id); } catch (_) { /* ignore */ }
              await loadAll();
              switchTab('settings');
              toast('تم إنشاء الفورم. رابطه: ' + formLink(row));
            } catch (error) {
              const m = String((error && error.message) || '');
              toast(/duplicate|23505|forms_slug_key/i.test(m + (error && error.code)) ? 'هذا الرابط المختصر مستخدم لفورم آخر.' : 'تعذّر الإنشاء: ' + m, true);
              btn.disabled = false;
            }
          }
        }
      ]
    });
  }

  function confirmDeleteForm() {
    const f = curForm();
    if (!f) return;
    if (state.forms.length <= 1) {
      toast('لا يمكن حذف الفورم الوحيد. أنشئ فورمًا آخر أولًا.', true);
      return;
    }
    const body = document.createElement('div');
    body.style.display = 'flex';
    body.style.flexDirection = 'column';
    body.style.gap = '12px';
    const p = document.createElement('p');
    p.className = 'card-text';
    p.style.marginTop = '0';
    p.textContent = 'سيُحذف الفورم «' + formName(f) + '» نهائيًا مع أسئلته وكل مسجليه (' + toAr(state.submissions.length) + ' سجلًا) ولا يمكن التراجع. صدّر نسخة Excel أولًا إن احتجت. للتأكيد اكتب كلمة: حذف';
    body.appendChild(p);
    const input = makeInput('input', 'form-input', 'text');
    input.placeholder = 'حذف';
    body.appendChild(input);
    openModal({
      title: 'حذف الفورم؟',
      body,
      buttons: [
        { label: 'إلغاء', className: 'btn--ghost', onClick: closeModal },
        {
          label: 'حذف الفورم',
          className: 'btn--danger',
          onClick: async (btn) => {
            if (input.value.trim() !== 'حذف') { toast('اكتب كلمة «حذف» للتأكيد.', true); return; }
            btn.disabled = true;
            try {
              await db.deleteForm(f.id);
              state.formId = null;
              closeModal();
              await loadAll();
              toast('تم حذف الفورم.');
            } catch (error) {
              toast('تعذّر الحذف: ' + ((error && error.message) || ''), true);
              btn.disabled = false;
            }
          }
        }
      ]
    });
  }

  /* ------------------------------------------------------------
     المودال العام
     ------------------------------------------------------------ */

  function closeModal() {
    el('modalHost').innerHTML = '';
  }

  function openModal(opts) {
    closeModal();

    const wrap = document.createElement('div');
    wrap.className = 'modal';

    const card = document.createElement('div');
    card.className = 'modal-card';

    const head = document.createElement('div');
    head.className = 'modal-head';

    const titles = document.createElement('div');
    const h = document.createElement('h3');
    h.className = 'modal-title';
    h.textContent = opts.title;
    titles.appendChild(h);

    if (opts.sub) {
      const p = document.createElement('p');
      p.className = 'modal-sub';
      p.textContent = opts.sub;
      titles.appendChild(p);
    }

    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'close-x';
    x.setAttribute('aria-label', 'إغلاق');
    x.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18" stroke-linecap="round"/></svg>';
    x.addEventListener('click', closeModal);

    head.appendChild(titles);
    head.appendChild(x);

    const body = document.createElement('div');
    body.className = 'modal-body';
    if (opts.body) body.appendChild(opts.body);

    const foot = document.createElement('div');
    foot.className = 'modal-foot';

    (opts.buttons || []).forEach((b) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn ' + (b.className || 'btn--ghost');
      btn.textContent = b.label;
      btn.addEventListener('click', () => b.onClick(btn));
      foot.appendChild(btn);
    });

    card.appendChild(head);
    card.appendChild(body);
    card.appendChild(foot);
    wrap.appendChild(card);
    wrap.addEventListener('click', (e) => { if (e.target === wrap) closeModal(); });
    el('modalHost').appendChild(wrap);

    const first = body.querySelector('input:not([disabled]), select:not([disabled]), textarea');
    if (first) setTimeout(() => first.focus({ preventScroll: true }), 70);
  }

  function makeField(labelText, inputEl) {
    const wrap = document.createElement('div');
    wrap.className = 'form-field';
    const label = document.createElement('label');
    label.className = 'form-label';
    label.textContent = labelText;
    wrap.appendChild(label);
    wrap.appendChild(inputEl);
    return wrap;
  }

  function makeInput(tag, className, type) {
    const input = document.createElement(tag);
    input.className = className || 'form-input';
    if (type) input.type = type;
    return input;
  }

  /* ------------------------------------------------------------
     معاينة تسجيل واحد
     ------------------------------------------------------------ */

  function previewItems(sub) {
    const items = [];
    const seen = new Set();
    state.questions
      .filter((q) => SYSTEM_KEYS.indexOf(q.field_key) === -1)
      .forEach((q) => { seen.add(q.id); items.push({ id: q.id, label: q.label || 'سؤال' }); });
    (sub.answers || []).forEach((a) => {
      if (!seen.has(a.id)) { seen.add(a.id); items.push({ id: a.id, label: (a.label || 'سؤال محذوف') + ' (محذوف)' }); }
    });
    return items;
  }

  function driveThumb(id) { return 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(id) + '&sz=w1000'; }
  function driveView(id) { return 'https://drive.google.com/file/d/' + encodeURIComponent(id) + '/preview'; }
  function driveDownload(id) { return 'https://drive.google.com/uc?export=download&id=' + encodeURIComponent(id); }

  function pBtn(label, cls, onClick, href) {
    const b = document.createElement(href ? 'a' : 'button');
    if (href) { b.href = href; b.target = '_blank'; b.rel = 'noopener noreferrer'; } else { b.type = 'button'; }
    b.className = 'btn btn--sm ' + cls;
    b.textContent = label;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  function privateFallback(fi, text) {
    const d = document.createElement('div');
    d.className = 'pv-fallback';
    const t = document.createElement('div');
    t.textContent = text;
    d.appendChild(t);
    d.appendChild(pBtn('فتح في Drive (يتطلب تسجيل الدخول)', 'btn--outline', null, fileUrl(fi)));
    return d;
  }

  function buildAttachment(fi) {
    const box = document.createElement('div');
    box.className = 'pv-file';
    const isImg = /^image\//i.test(fi.type || '');
    const bar = document.createElement('div');
    bar.className = 'pv-file-bar';
    const nm = document.createElement('span');
    nm.className = 'pv-file-name';
    nm.textContent = fi.name || 'مرفق';
    bar.appendChild(nm);
    const tools = document.createElement('div');
    tools.className = 'pv-file-tools';
    tools.appendChild(pBtn('فتح في تبويب جديد', 'btn--outline', null, fileUrl(fi)));
    tools.appendChild(pBtn('تحميل', 'btn--outline', null, driveDownload(fi.id)));
    bar.appendChild(tools);
    box.appendChild(bar);

    if (isImg) {
      const img = document.createElement('img');
      img.className = 'pv-img';
      img.alt = fi.name || 'صورة مرفقة';
      img.loading = 'lazy';
      img.src = driveThumb(fi.id);
      img.addEventListener('click', () => img.classList.toggle('is-zoom'));
      img.addEventListener('error', () => {
        img.replaceWith(privateFallback(fi, 'الملف خاص في Google Drive، لذلك لا تظهر معاينته هنا إلا عند تسجيل الدخول بحساب المالك.'));
      });
      const hint = document.createElement('div');
      hint.className = 'pv-zoom-hint';
      hint.textContent = 'اضغط على الصورة للتكبير';
      box.appendChild(img);
      box.appendChild(hint);
    } else {
      const fr = document.createElement('iframe');
      fr.className = 'pv-frame';
      fr.src = driveView(fi.id);
      fr.loading = 'lazy';
      fr.setAttribute('allow', 'autoplay');
      fr.title = fi.name || 'معاينة الملف';
      box.appendChild(fr);
      box.appendChild(privateFallback(fi, 'إن لم تظهر المعاينة فالملف خاص في Google Drive ولا يُعرض إلا عند تسجيل الدخول بحساب المالك.'));
    }
    return box;
  }

  function printSubmission(sub) {
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const rows = previewItems(sub).map((it) => {
      const v = answerValue(sub, it.id);
      if (!v) return '';
      const fi = fileInfo(sub, it.id);
      const val = fi
        ? ((/^image\//i.test(fi.type || '') ? '<img src="' + esc(driveThumb(fi.id)) + '" alt="" />' : '') + '<a href="' + esc(fileUrl(fi)) + '">' + esc(fi.name || 'ملف') + '</a>')
        : esc(answerText(sub, it.id));
      return '<div class="row"><div class="q">' + esc(it.label) + '</div><div class="a">' + val + '</div></div>';
    }).join('');
    const w = window.open('', '_blank');
    if (!w) { toast('اسمح بالنوافذ المنبثقة ثم أعد المحاولة.', true); return; }
    const f = curForm() || {};
    w.document.write('<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>' + esc(sub.full_name) + '</title><style>' +
      'body{font-family:"IBM Plex Sans Arabic",Tahoma,sans-serif;color:#18181B;margin:28px;background:#fff}' +
      'h1{font-size:24px;margin:0 0 4px;color:#065F46}.meta{color:#71717A;font-size:13px;margin-bottom:18px;border-bottom:2px solid #D4AF37;padding-bottom:12px}' +
      '.row{padding:10px 0;border-bottom:1px solid #eee;break-inside:avoid}.q{font-size:12px;color:#71717A;margin-bottom:3px}.a{font-size:15px;white-space:pre-wrap}' +
      'img{display:block;max-width:100%;max-height:340px;margin:6px 0;border-radius:8px}a{color:#065F46}</style></head><body>' +
      '<h1>' + esc(sub.full_name) + '</h1><div class="meta">' + esc(f.form_title || '') + (noPhone() ? '' : ' · ' + esc(sub.phone)) + ' · ' + esc(fmtDate(sub.created_at)) + '</div>' + rows +
      '</body></html>');
    w.document.close();
    setTimeout(() => { try { w.focus(); w.print(); } catch (_) { /* ignore */ } }, 700);
  }

  function openPreview(subId) {
    if (!can('view')) return;
    const list = filteredRows();
    let idx = list.findIndex((r) => r.id === subId);
    if (idx < 0) return;

    closeModal();
    const wrap = document.createElement('div');
    wrap.className = 'modal pv-modal';
    const card = document.createElement('div');
    card.className = 'modal-card pv-card';
    wrap.appendChild(card);
    wrap.addEventListener('click', (e) => { if (e.target === wrap) closeModal(); });
    el('modalHost').appendChild(wrap);

    function render() {
      const sub = list[idx];
      card.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'pv-head';
      const who = document.createElement('div');
      const h = document.createElement('h3');
      h.className = 'modal-title';
      h.textContent = sub.full_name || '—';
      who.appendChild(h);
      const meta = document.createElement('div');
      meta.className = 'pv-meta';
      const ph = document.createElement('button');
      ph.type = 'button';
      ph.className = 'pv-phone';
      ph.title = 'نسخ الرقم';
      ph.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6A1.5 1.5 0 0014 4.5H6A1.5 1.5 0 004.5 6v8A1.5 1.5 0 006 15.5h2.5" stroke-linecap="round"/></svg>';
      const phTxt = document.createElement('span');
      phTxt.dir = 'ltr';
      phTxt.textContent = sub.phone || '—';
      ph.appendChild(phTxt);
      ph.addEventListener('click', () => copyText(sub.phone || '', 'تم نسخ رقم الهاتف.'));
      const dt = document.createElement('span');
      dt.className = 'pv-date';
      dt.textContent = fmtDate(sub.created_at);
      if (!noPhone()) meta.appendChild(ph);
      const pvWa = waLink(sub);
      if (pvWa) {
        const waA = document.createElement('a');
        waA.className = 'pv-phone';
        waA.href = pvWa;
        waA.target = '_blank';
        waA.rel = 'noopener noreferrer';
        waA.textContent = 'مراسلة واتساب';
        meta.appendChild(waA);
      }
      meta.appendChild(dt);
      who.appendChild(meta);
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'close-x';
      x.setAttribute('aria-label', 'إغلاق');
      x.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18" stroke-linecap="round"/></svg>';
      x.addEventListener('click', closeModal);
      head.appendChild(who);
      head.appendChild(x);
      card.appendChild(head);

      const body = document.createElement('div');
      body.className = 'pv-body';
      const grid = document.createElement('div');
      grid.className = 'pv-grid';
      const atts = [];
      previewItems(sub).forEach((it) => {
        const v = answerValue(sub, it.id);
        const fi = fileInfo(sub, it.id);
        const cell = document.createElement('div');
        cell.className = 'pv-item' + (fi ? ' is-wide' : '');
        const q = document.createElement('div');
        q.className = 'pv-q';
        q.textContent = it.label;
        const a = document.createElement('div');
        a.className = 'pv-a';
        if (fi) { a.appendChild(buildAttachment(fi)); }
        else if (v) { const rich = answerNode(sub, it.id); if (rich) a.appendChild(rich); else a.textContent = answerText(sub, it.id); }
        else { a.textContent = '—'; a.classList.add('cell-empty'); }
        cell.appendChild(q);
        cell.appendChild(a);
        grid.appendChild(cell);
      });
      if (!grid.children.length) {
        const none = document.createElement('div');
        none.className = 'set-hint';
        none.textContent = 'لا توجد أسئلة إضافية لهذا التسجيل.';
        grid.appendChild(none);
      }
      body.appendChild(grid);
      card.appendChild(body);

      const foot = document.createElement('div');
      foot.className = 'pv-foot';
      const prev = pBtn('السابق', 'btn--ghost', () => { idx -= 1; render(); });
      const next = pBtn('التالي', 'btn--ghost', () => { idx += 1; render(); });
      prev.disabled = idx <= 0;
      next.disabled = idx >= list.length - 1;
      const pos = document.createElement('span');
      pos.className = 'pv-pos';
      pos.textContent = toAr(idx + 1) + ' / ' + toAr(list.length);
      const pr = pBtn('طباعة / حفظ PDF', 'btn--primary', () => printSubmission(sub));
      foot.appendChild(prev);
      foot.appendChild(pos);
      foot.appendChild(next);
      const sp = document.createElement('span');
      sp.className = 'pv-spacer';
      foot.appendChild(sp);
      foot.appendChild(pr);
      card.appendChild(foot);
      body.scrollTop = 0;
    }

    render();
  }

  document.addEventListener('keydown', (e) => {
    const m = document.querySelector('#modalHost .pv-modal');
    if (!m) return;
    if (e.key === 'Escape') { closeModal(); return; }
    if (e.target && /^(INPUT|TEXTAREA|SELECT|IFRAME)$/.test(e.target.tagName)) return;
    const btns = m.querySelectorAll('.pv-foot .btn');
    if (e.key === 'ArrowRight' && btns[0] && !btns[0].disabled) btns[0].click();
    if (e.key === 'ArrowLeft' && btns[1] && !btns[1].disabled) btns[1].click();
  });

  /* ------------------------------------------------------------
     إضافة وتعديل الأسئلة
     ------------------------------------------------------------ */

  function openQuestionModal(question) {
    const isNew = !question;
    const q = question || { label: '', field_type: 'text', is_required: false, options: [] };
    const isSystem = !isNew && SYSTEM_KEYS.indexOf(q.field_key) !== -1;

    const body = document.createElement('div');
    body.style.display = 'flex';
    body.style.flexDirection = 'column';
    body.style.gap = '14px';

    const labelInput = makeInput('input', 'form-input', 'text');
    labelInput.value = q.label || '';
    labelInput.placeholder = 'مثال: الفرقة الدراسية';
    body.appendChild(makeField('نص السؤال', labelInput));

    const hintInput = makeInput('input', 'form-input', 'text');
    hintInput.value = q.hint || '';
    hintInput.placeholder = 'تلميح صغير يظهر تحت السؤال (اختياري)';
    body.appendChild(makeField('نص التلميح', hintInput));

    const typeSelect = makeInput('select', 'form-input');
    const TYPE_ORDER = ['text', 'textarea', 'number', 'email', 'phone', 'radio', 'select', 'checkbox', 'rating', 'scale', 'date', 'time', 'url', 'file'];
    const curKind = qType(q);
    if (TYPE_ORDER.indexOf(curKind) === -1) TYPE_ORDER.push(curKind);
    TYPE_ORDER.forEach((key) => {
      if (isSystem && key !== curKind) return;
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = TYPE_LABELS[key] || key;
      typeSelect.appendChild(opt);
    });
    typeSelect.value = curKind;
    if (isSystem) typeSelect.disabled = true;
    body.appendChild(makeField(isSystem ? 'نوع الحقل (ثابت للأسئلة الأساسية)' : 'نوع الحقل', typeSelect));

    /* محرر الخيارات: بطاقات صغيرة أو لصق عدة خيارات دفعة واحدة */
    const optState = window.QT ? QT.options(q).slice() : (q.options || []).slice();
    if (!optState.length) optState.push('', '');
    const optionsWrap = document.createElement('div');
    optionsWrap.className = 'qt-opts';
    const optList = document.createElement('div');
    optList.className = 'qt-opt-list';
    const bulkArea = makeInput('textarea', 'form-input qt-bulk');
    bulkArea.placeholder = 'الصق الخيارات هنا، خيار في كل سطر';
    bulkArea.classList.add('hidden');
    const GOVS = ['القاهرة', 'الجيزة', 'الإسكندرية', 'القليوبية', 'الشرقية', 'الدقهلية', 'الغربية', 'المنوفية', 'البحيرة', 'كفر الشيخ', 'دمياط', 'بورسعيد', 'الإسماعيلية', 'السويس', 'شمال سيناء', 'جنوب سيناء', 'الفيوم', 'بني سويف', 'المنيا', 'أسيوط', 'سوهاج', 'قنا', 'الأقصر', 'أسوان', 'البحر الأحمر', 'الوادي الجديد', 'مطروح'];
    const GRADES = ['الفرقة الأولى', 'الفرقة الثانية', 'الفرقة الثالثة', 'الفرقة الرابعة'];

    function renderOpts() {
      optList.innerHTML = '';
      optState.forEach((text, i) => {
        const row = document.createElement('div');
        row.className = 'qt-opt';
        const n = document.createElement('span');
        n.className = 'qt-opt-n';
        n.textContent = toAr(i + 1);
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.value = text;
        inp.placeholder = 'نص الخيار';
        inp.addEventListener('input', () => { optState[i] = inp.value; refreshPreview(); });
        inp.addEventListener('paste', (e) => {
          const t = (e.clipboardData || window.clipboardData).getData('text') || '';
          if (t.indexOf('\n') === -1) return;
          e.preventDefault();
          const parts = t.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
          optState.splice(i, 1, ...parts);
          renderOpts();
          refreshPreview();
        });
        inp.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          optState.splice(i + 1, 0, '');
          renderOpts();
          const nxt = optList.querySelectorAll('input')[i + 1];
          if (nxt) nxt.focus();
        });
        const del = document.createElement('button');
        del.type = 'button';
        del.title = 'حذف الخيار';
        del.setAttribute('aria-label', 'حذف الخيار');
        del.textContent = '×';
        del.addEventListener('click', () => {
          optState.splice(i, 1);
          if (!optState.length) optState.push('');
          renderOpts();
          refreshPreview();
        });
        row.appendChild(n);
        row.appendChild(inp);
        row.appendChild(del);
        optList.appendChild(row);
      });
    }
    function mini(label, fn) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', fn);
      return b;
    }
    const optTools = document.createElement('div');
    optTools.className = 'qt-opt-tools';
    optTools.appendChild(mini('+ إضافة خيار', () => {
      optState.push('');
      renderOpts();
      const all = optList.querySelectorAll('input');
      if (all.length) all[all.length - 1].focus();
    }));
    optTools.appendChild(mini('لصق عدة خيارات', () => {
      const showing = !bulkArea.classList.contains('hidden');
      if (showing) {
        const lines = bulkArea.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        if (lines.length) {
          const base = optState.filter((s) => s.trim());
          optState.length = 0;
          base.concat(lines).forEach((s) => optState.push(s));
        }
        bulkArea.value = '';
        bulkArea.classList.add('hidden');
        renderOpts();
        refreshPreview();
      } else {
        bulkArea.classList.remove('hidden');
        bulkArea.focus();
      }
    }));
    optTools.appendChild(mini('المحافظات المصرية', () => { optState.length = 0; GOVS.forEach((s) => optState.push(s)); renderOpts(); refreshPreview(); }));
    optTools.appendChild(mini('الفرق الدراسية', () => { optState.length = 0; GRADES.forEach((s) => optState.push(s)); renderOpts(); refreshPreview(); }));
    const optHint = document.createElement('div');
    optHint.className = 'set-hint';
    optHint.textContent = 'اضغط Enter لإضافة خيار جديد. «لصق عدة خيارات» يضيف كل سطر كخيار مستقل (اضغطه مرة ثانية للتطبيق).';
    optionsWrap.appendChild(optList);
    optionsWrap.appendChild(bulkArea);
    optionsWrap.appendChild(optTools);
    optionsWrap.appendChild(optHint);
    const optionsField = makeField('الخيارات', optionsWrap);
    body.appendChild(optionsField);
    renderOpts();

    /* إعدادات النص الطويل: عدّاد الأحرف */
    const counterWrap = document.createElement('div');
    counterWrap.style.display = 'flex';
    counterWrap.style.flexDirection = 'column';
    counterWrap.style.gap = '10px';
    const counterLab = document.createElement('label');
    counterLab.style.display = 'inline-flex';
    counterLab.style.alignItems = 'center';
    counterLab.style.gap = '8px';
    counterLab.style.minHeight = '40px';
    const counterCb = document.createElement('input');
    counterCb.type = 'checkbox';
    const curMax = window.QT ? QT.maxLen(q) : 0;
    counterCb.checked = curMax > 0;
    const counterTxt = document.createElement('span');
    counterTxt.textContent = 'إظهار عدّاد الأحرف مع حدّ أقصى';
    counterLab.appendChild(counterCb);
    counterLab.appendChild(counterTxt);
    const maxInput = makeInput('input', 'form-input', 'number');
    maxInput.min = '20';
    maxInput.max = '5000';
    maxInput.step = '10';
    maxInput.inputMode = 'numeric';
    maxInput.value = String(curMax || 500);
    const maxField = makeField('الحد الأقصى لعدد الأحرف (٢٠ إلى ٥٠٠٠)', maxInput);
    counterWrap.appendChild(counterLab);
    counterWrap.appendChild(maxField);
    body.appendChild(counterWrap);

    const fileWrap = document.createElement('div');
    fileWrap.className = 'file-settings';
    fileWrap.style.display = 'flex';
    fileWrap.style.flexDirection = 'column';
    fileWrap.style.gap = '14px';
    const fcfg = fileCfg(q);
    const sizeInput = makeInput('input', 'form-input', 'number');
    sizeInput.min = '1';
    sizeInput.max = '70';
    sizeInput.step = '1';
    sizeInput.inputMode = 'numeric';
    sizeInput.value = String(fcfg.maxMB);
    fileWrap.appendChild(makeField('الحد الأقصى لحجم الملف (ميجابايت، من ١ إلى ٧٠)', sizeInput));
    const typesBox = document.createElement('div');
    typesBox.style.display = 'flex';
    typesBox.style.flexWrap = 'wrap';
    typesBox.style.gap = '8px 16px';
    const typeChecks = {};
    Object.keys(FILE_TYPE_LABELS).forEach((k) => {
      const lab = document.createElement('label');
      lab.style.display = 'inline-flex';
      lab.style.alignItems = 'center';
      lab.style.gap = '6px';
      lab.style.minHeight = '40px';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = fcfg.types.indexOf(k) !== -1;
      typeChecks[k] = cb;
      const sp = document.createElement('span');
      sp.textContent = FILE_TYPE_LABELS[k];
      lab.appendChild(cb);
      lab.appendChild(sp);
      typesBox.appendChild(lab);
    });
    fileWrap.appendChild(makeField('أنواع الملفات المسموحة', typesBox));
    body.appendChild(fileWrap);

    function cleanOpts(k) {
      const seen = new Set();
      const out = [];
      optState.forEach((raw) => {
        let t = String(raw || '').replace(/\s+/g, ' ').trim();
        if (k === 'checkbox') t = t.replace(/\s*[,،]\s*/g, ' ').trim();
        if (t && !seen.has(t)) { seen.add(t); out.push(t); }
      });
      return out;
    }
    function counterMax() {
      const n = Math.floor(Number(maxInput.value));
      return counterCb.checked && n >= 20 && n <= 5000 ? n : 0;
    }

    const toggleOptions = () => {
      const k = typeSelect.value;
      optionsField.classList.toggle('hidden', !(window.QT && QT.hasOptions(k)));
      fileWrap.classList.toggle('hidden', k !== 'file');
      counterWrap.classList.toggle('hidden', k !== 'textarea');
      maxField.classList.toggle('hidden', !counterCb.checked);
    };

    const reqRow = document.createElement('div');
    reqRow.className = 'set-row';

    const reqLeft = document.createElement('div');
    const reqLabel = document.createElement('div');
    reqLabel.className = 'set-label';
    reqLabel.textContent = 'إلزامي';
    const reqHint = document.createElement('div');
    reqHint.className = 'set-hint';
    reqHint.textContent = isSystem ? 'الأسئلة الأساسية إلزامية دائمًا.' : 'لا يمكن للزائر تخطي هذا السؤال.';
    reqLeft.appendChild(reqLabel);
    reqLeft.appendChild(reqHint);

    const reqSwitch = document.createElement('label');
    reqSwitch.className = 'switch';
    const reqInput = document.createElement('input');
    reqInput.type = 'checkbox';
    reqInput.checked = isSystem ? true : Boolean(q.is_required);
    if (isSystem) reqInput.disabled = true;
    const reqTrack = document.createElement('span');
    reqTrack.className = 'switch-track';
    reqSwitch.appendChild(reqInput);
    reqSwitch.appendChild(reqTrack);

    reqRow.appendChild(reqLeft);
    reqRow.appendChild(reqSwitch);
    body.appendChild(reqRow);

    /* شرط الظهور (اختياري): يظهر السؤال فقط إذا طابقت إجابة سؤال سابق شرطًا */
    let showIfGet = () => null;
    if (!isSystem) {
      const myIdx = isNew ? state.questions.length : state.questions.findIndex((x) => x.id === q.id);
      const earlier = state.questions.slice(0, Math.max(0, myIdx))
        .filter((x) => SYSTEM_KEYS.indexOf(x.field_key) === -1 && qType(x) !== 'file');
      const curCond = q.show_if && q.show_if.q && earlier.some((x) => x.id === q.show_if.q) ? q.show_if : null;

      const condBox = document.createElement('div');
      condBox.className = 'cond-box';
      const condRow = document.createElement('label');
      condRow.className = 'cond-toggle';
      const condCb = document.createElement('input');
      condCb.type = 'checkbox';
      condCb.checked = Boolean(curCond);
      condCb.disabled = !earlier.length;
      if (!earlier.length) condRow.classList.add('is-disabled');
      const condTxt = document.createElement('span');
      condTxt.textContent = 'إظهار هذا السؤال بشرط (اختياري)';
      condRow.appendChild(condCb);
      condRow.appendChild(condTxt);
      condBox.appendChild(condRow);

      const condHint = document.createElement('div');
      condHint.className = 'set-hint';
      condHint.textContent = earlier.length
        ? 'مثال: يظهر سؤال «ما اسم الشركة؟» فقط إذا كانت إجابة «هل تعمل؟» تساوي «نعم». الشرط يعتمد على الأسئلة التي قبل هذا السؤال في الترتيب.'
        : 'الشرط يحتاج سؤالًا آخر قبل هذا السؤال في الترتيب (الاسم ورقم الهاتف لا يصلحان للشرط). أضف سؤالًا قبله، ثم ارجع لهذا السؤال لتفعيل الشرط.';
      condBox.appendChild(condHint);

      const condFields = document.createElement('div');
      condFields.className = 'cond-fields';
      const srcSel = makeInput('select', 'form-input');
      earlier.forEach((x) => {
        const o = document.createElement('option');
        o.value = x.id;
        o.textContent = x.label || 'سؤال';
        srcSel.appendChild(o);
      });
      if (curCond) srcSel.value = curCond.q;
      const opSel = makeInput('select', 'form-input');
      [['eq', 'تساوي'], ['neq', 'لا تساوي'], ['filled', 'تمت الإجابة عنه']].forEach((p) => {
        const o = document.createElement('option');
        o.value = p[0];
        o.textContent = p[1];
        opSel.appendChild(o);
      });
      if (curCond) opSel.value = curCond.op || 'eq';
      const valHost = document.createElement('div');
      let valCtl = null;
      const buildVal = () => {
        const src = earlier.find((x) => x.id === srcSel.value);
        const opts = src && window.QT && QT.hasOptions(qType(src)) ? QT.options(src) : [];
        const prev = valCtl ? valCtl.value : (curCond && curCond.v != null ? String(curCond.v) : '');
        valHost.innerHTML = '';
        if (opts.length) {
          valCtl = makeInput('select', 'form-input');
          opts.forEach((t) => {
            const o = document.createElement('option');
            o.value = t;
            o.textContent = t;
            valCtl.appendChild(o);
          });
          if (prev && opts.indexOf(prev) !== -1) valCtl.value = prev;
        } else {
          valCtl = makeInput('input', 'form-input', 'text');
          valCtl.placeholder = 'القيمة المطلوبة';
          valCtl.value = prev;
        }
        valHost.appendChild(valCtl);
      };
      buildVal();
      const syncCond = () => {
        condFields.classList.toggle('hidden', !condCb.checked);
        valHost.classList.toggle('hidden', opSel.value === 'filled');
      };
      srcSel.addEventListener('change', () => { valCtl = null; buildVal(); });
      opSel.addEventListener('change', syncCond);
      condCb.addEventListener('change', syncCond);
      condFields.appendChild(makeField('السؤال السابق', srcSel));
      condFields.appendChild(makeField('الشرط', opSel));
      condFields.appendChild(valHost);
      condBox.appendChild(condFields);
      syncCond();
      body.appendChild(condBox);

      showIfGet = () => {
        if (!condCb.checked || !srcSel.value) return null;
        const op = opSel.value;
        const v = op === 'filled' ? '' : String(valCtl.value || '').trim();
        if (op !== 'filled' && !v) return false;
        return { q: srcSel.value, op, v };
      };
    }

    /* معاينة حية للسؤال أثناء التعديل */
    const prevBox = document.createElement('div');
    prevBox.className = 'qt-preview-box';
    const prevTag = document.createElement('div');
    prevTag.className = 'qt-preview-tag';
    prevTag.textContent = 'معاينة حية (هكذا يراه الزائر)';
    const prevHost = document.createElement('div');
    prevBox.appendChild(prevTag);
    prevBox.appendChild(prevHost);
    body.appendChild(prevBox);

    function refreshPreview() {
      if (!window.QT) return;
      const k = typeSelect.value;
      const enc = k === 'file' ? QT.encode('file', {}) : QT.encode(k, { options: cleanOpts(k), maxLen: counterMax() });
      const spec = Object.assign({ id: 'qt-pv' }, enc);
      prevHost.innerHTML = '';
      const ql = document.createElement('div');
      ql.className = 'qt-preview-q';
      ql.appendChild(document.createTextNode(labelInput.value.trim() || 'نص السؤال يظهر هنا'));
      const st = document.createElement('span');
      st.className = reqInput.checked ? 'req' : 'opt';
      st.textContent = reqInput.checked ? ' *' : '';
      ql.appendChild(st);
      prevHost.appendChild(ql);
      if (hintInput.value.trim()) {
        const h = document.createElement('p');
        h.className = 'qt-preview-h';
        h.textContent = hintInput.value.trim();
        prevHost.appendChild(h);
      } else {
        ql.style.marginBottom = '8px';
      }
      let ctl;
      if (k === 'file') {
        ctl = document.createElement('div');
        ctl.className = 'dropzone';
        ctl.style.pointerEvents = 'none';
        const t = document.createElement('div');
        t.className = 'dropzone-title';
        t.textContent = 'اسحب الملف وأفلته هنا، أو اضغط للاختيار';
        const sb = document.createElement('div');
        sb.className = 'dropzone-sub';
        const types = Object.keys(typeChecks).filter((kk) => typeChecks[kk].checked).map((kk) => FILE_TYPE_LABELS[kk]);
        sb.textContent = (types.join('، ') || '—') + ' · الحد الأقصى ' + toAr(Math.floor(Number(sizeInput.value)) || 0) + ' ميجابايت';
        ctl.appendChild(t);
        ctl.appendChild(sb);
      } else if (k === 'phone') {
        ctl = document.createElement('input');
        ctl.className = 'field-input is-ltr';
        ctl.placeholder = '01XXXXXXXXX';
      } else {
        ctl = QT.buildControl(spec, {});
      }
      const wrapField = document.createElement('div');
      wrapField.className = 'field';
      wrapField.appendChild(ctl);
      prevHost.appendChild(wrapField);
    }
    [labelInput, hintInput, maxInput, sizeInput].forEach((x) => x.addEventListener('input', refreshPreview));
    [typeSelect, reqInput, counterCb].forEach((x) => x.addEventListener('change', () => { toggleOptions(); refreshPreview(); }));
    Object.keys(typeChecks).forEach((kk) => typeChecks[kk].addEventListener('change', refreshPreview));
    toggleOptions();
    refreshPreview();

    openModal({
      title: isNew ? 'سؤال جديد' : 'تعديل السؤال',
      sub: isSystem
        ? 'يمكنك تعديل نص السؤال وترتيبه، أما نوعه وإلزامه فثابتان.'
        : 'التعديلات تظهر للزوار فورًا دون تعديل الكود.',
      body,
      buttons: [
        { label: 'إلغاء', className: 'btn--ghost', onClick: closeModal },
        {
          label: isNew ? 'إضافة السؤال' : 'حفظ التعديل',
          className: 'btn--primary',
          onClick: async (btn) => {
            const label = labelInput.value.trim();
            if (!label) {
              toast('اكتب نص السؤال أولًا.', true);
              labelInput.focus();
              return;
            }

            const showIfVal = showIfGet();
            if (showIfVal === false) {
              toast('اكتب القيمة المطلوبة في شرط الظهور.', true);
              return;
            }
            const type = isSystem ? qType(q) : typeSelect.value;
            let fileOpt = '__file__';
            if (type === 'file') {
              const mb = Math.floor(Number(sizeInput.value));
              if (!(mb >= 1 && mb <= 70)) {
                toast('حجم الملف يجب أن يكون بين ١ و٧٠ ميجابايت.', true);
                sizeInput.focus();
                return;
              }
              const picked = Object.keys(typeChecks).filter((k) => typeChecks[k].checked);
              if (!picked.length) {
                toast('اختر نوعًا واحدًا على الأقل من الملفات المسموحة.', true);
                return;
              }
              fileOpt = '__file__:' + mb + ':' + picked.join(',');
            }
            if (type === 'textarea' && counterCb.checked && !counterMax()) {
              toast('الحد الأقصى للأحرف يجب أن يكون بين ٢٠ و٥٠٠٠.', true);
              maxInput.focus();
              return;
            }
            const optList2 = cleanOpts(type);
            if (QT.hasOptions(type) && !optList2.length) {
              toast('أضف خيارًا واحدًا على الأقل.', true);
              return;
            }
            const enc = isSystem
              ? { field_type: q.field_type, options: q.options || [] }
              : QT.encode(type, { options: optList2, maxLen: counterMax(), fileOpt });
            const options = enc.options;

            btn.disabled = true;
            const dbType = enc.field_type;

            try {
              if (isNew) {
                const maxPos = state.questions.reduce((m, item) => Math.max(m, item.position || 0), -1);
                await db.insertQuestion({
                  label,
                  field_type: dbType,
                  options,
                  is_required: reqInput.checked,
                  hint: hintInput.value.trim(),
                  position: maxPos + 1,
                  is_active: true,
                  field_key: null,
                  show_if: showIfVal
                });
              } else {
                await db.updateQuestion(q.id, Object.assign({ label, field_type: dbType, options, is_required: reqInput.checked, hint: hintInput.value.trim() }, isSystem ? {} : { show_if: showIfVal }));
              }

              closeModal();
              await loadAll();
              toast(isNew ? 'تمت إضافة السؤال.' : 'تم حفظ التعديل.');
            } catch (error) {
              console.error(error);
              toast('تعذّر الحفظ: ' + (error.message || ''), true);
              btn.disabled = false;
            }
          }
        }
      ]
    });
  }

  let dragFrom = null;
  function attachDrag(item, index) {
    if (!window.matchMedia || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    item.draggable = true;
    item.addEventListener('dragstart', (e) => {
      dragFrom = index;
      item.classList.add('is-dragging');
      try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(index)); } catch (_) { /* ignore */ }
    });
    item.addEventListener('dragend', () => {
      dragFrom = null;
      item.classList.remove('is-dragging');
      document.querySelectorAll('.q-item.is-drop').forEach((x) => x.classList.remove('is-drop'));
    });
    item.addEventListener('dragover', (e) => {
      if (dragFrom === null) return;
      e.preventDefault();
      item.classList.add('is-drop');
    });
    item.addEventListener('dragleave', () => item.classList.remove('is-drop'));
    item.addEventListener('drop', (e) => {
      e.preventDefault();
      item.classList.remove('is-drop');
      const from = dragFrom;
      dragFrom = null;
      if (from === null || from === index) return;
      moveQuestionTo(from, index);
    });
  }

  async function moveQuestionTo(from, to) {
    const arr = state.questions.slice();
    const moved = arr.splice(from, 1)[0];
    arr.splice(to, 0, moved);
    state.questions = arr;
    renderQuestions();
    try {
      await db.updatePositions(arr.map((item, i) => [item.id, i]));
      await loadAll();
      toast('تم تغيير الترتيب.');
    } catch (error) {
      toast('تعذّر تغيير الترتيب.', true);
    }
  }

  async function moveQuestion(index, direction) {
    const target = index + direction;
    if (target < 0 || target >= state.questions.length) return;

    const arr = state.questions.slice();
    const tmp = arr[index];
    arr[index] = arr[target];
    arr[target] = tmp;
    state.questions = arr;
    renderQuestions();

    try {
      await db.updatePositions(arr.map((item, i) => [item.id, i]));
      await loadAll();
    } catch (error) {
      toast('تعذّر تغيير الترتيب.', true);
    }
  }

  function confirmDeleteQuestion(q) {
    const body = document.createElement('div');
    const p = document.createElement('p');
    p.className = 'card-text';
    p.style.marginTop = '0';
    p.textContent = 'سيُحذف السؤال «' + (q.label || '') + '» من الاستمارة. الإجابات المسجّلة سابقًا تبقى محفوظة في سجلات المسجلين وتظهر في ملف Excel.';
    body.appendChild(p);

    openModal({
      title: 'حذف السؤال؟',
      body,
      buttons: [
        { label: 'إلغاء', className: 'btn--ghost', onClick: closeModal },
        {
          label: 'حذف',
          className: 'btn--danger',
          onClick: async (btn) => {
            btn.disabled = true;
            try {
              await db.deleteQuestion(q.id);
              closeModal();
              await loadAll();
              toast('تم حذف السؤال.');
            } catch (error) {
              toast('تعذّر الحذف.', true);
              btn.disabled = false;
            }
          }
        }
      ]
    });
  }

  /* ------------------------------------------------------------
     تعديل وحذف الاستجابات
     ------------------------------------------------------------ */

  function submissionError(error) {
    const m = String((error && error.message) || '');
    if (/NAME_DUPLICATE|submissions_full_name_key/.test(m)) return 'هذا الاسم مسجّل لسجل آخر بالفعل.';
    if (/PHONE_DUPLICATE/.test(m) || (error && error.code === '23505' && !/DEVICE/.test(m))) return 'هذا الرقم مسجّل لسجل آخر بالفعل.';
    if (/DEVICE_DUPLICATE/.test(m)) return 'هذا الجهاز مسجّل بالفعل.';
    if (/PHONE_FORMAT/.test(m)) {
      return (state.settings && state.settings.phone_format === 'intl12')
        ? 'رقم الهاتف لازم يكون ١٢ رقمًا إنجليزيًا ولا يبدأ بـ 01.'
        : 'رقم الهاتف لازم يكون ١١ رقمًا إنجليزيًا ويبدأ بـ 01.';
    }
    if (/submissions_full_name_arabic_quad/.test(m)) return 'الاسم لازم يكون عربيًا ورباعيًا.';
    return 'تعذّر الحفظ: ' + m;
  }

  function openEditSubmission(submission) {
    const isNew = !submission;
    submission = submission || { answers: [] };
    const body = document.createElement('div');
    body.style.display = 'flex';
    body.style.flexDirection = 'column';
    body.style.gap = '13px';

    const nameQ = systemQuestion('full_name');
    const phoneQ = systemQuestion('phone');

    const nameInput = makeInput('input', 'form-input', 'text');
    nameInput.value = submission.full_name || '';
    body.appendChild(makeField((nameQ && nameQ.label) || 'الاسم الكامل', nameInput));

    const phoneInput = makeInput('input', 'form-input', 'tel');
    phoneInput.dir = 'ltr';
    phoneInput.value = submission.phone || '';
    if (!noPhone()) body.appendChild(makeField((phoneQ && phoneQ.label) || 'رقم الهاتف', phoneInput));

    const cols = dynamicColumns();
    const inputs = [];

    cols.forEach((col) => {
      const q = state.questions.find((x) => x.id === col.id);
      const value = answerValue(submission, col.id);
      let input;

      const qk = q ? qType(q) : 'text';
      const qopts = q && window.QT ? QT.options(q) : ((q && q.options) || []);
      if (qk === 'textarea') {
        input = makeInput('textarea', 'form-input');
      } else if ((qk === 'select' || qk === 'radio') && qopts.length) {
        input = makeInput('select', 'form-input');
        const blank = document.createElement('option');
        blank.value = '';
        blank.textContent = '— بدون إجابة —';
        input.appendChild(blank);
        qopts.forEach((option) => {
          const op = document.createElement('option');
          op.value = option;
          op.textContent = option;
          input.appendChild(op);
        });
        if (value && qopts.indexOf(value) === -1) {
          const op = document.createElement('option');
          op.value = value;
          op.textContent = value;
          input.appendChild(op);
        }
      } else if (qk === 'rating' || qk === 'scale') {
        input = makeInput('select', 'form-input');
        const blank = document.createElement('option');
        blank.value = '';
        blank.textContent = '— بدون إجابة —';
        input.appendChild(blank);
        const top = qk === 'rating' ? 5 : 10;
        for (let n = 1; n <= top; n++) {
          const op = document.createElement('option');
          op.value = String(n);
          op.textContent = toAr(n) + ' من ' + toAr(top);
          input.appendChild(op);
        }
      } else if (qk === 'date' || qk === 'time') {
        input = makeInput('input', 'form-input', qk);
        input.dir = 'ltr';
      } else {
        input = makeInput('input', 'form-input', 'text');
        if (qk === 'checkbox') input.placeholder = 'افصل بين الاختيارات بفاصلة وفراغ: خيار 1, خيار 2';
        if (qk === 'url') { input.dir = 'ltr'; input.placeholder = 'https://example.com'; }
      }

      input.value = value;
      inputs.push({ id: col.id, label: col.label, input });
      body.appendChild(makeField(col.label, input));
    });

    openModal({
      title: isNew ? 'إضافة مسجّل يدويًا' : 'تعديل السجل',
      sub: isNew ? 'تُطبَّق نفس قواعد الاسم والهاتف ومنع التكرار.' : 'التعديل يُحفظ مباشرة في قاعدة البيانات.',
      body,
      buttons: [
        { label: 'إلغاء', className: 'btn--ghost', onClick: closeModal },
        {
          label: isNew ? 'إضافة' : 'حفظ التعديل',
          className: 'btn--primary',
          onClick: async (btn) => {
            const phone = String(phoneInput.value || '').replace(/[\s\u00A0\u200e\u200f\-().]/g, '').trim();
            if (!phone && !noPhone()) {
              toast('رقم الهاتف مطلوب.', true);
              phoneInput.focus();
              return;
            }

            const answers = (submission.answers || []).map((a) => Object.assign({}, a));

            inputs.forEach((item) => {
              const value = String(item.input.value || '').trim();
              const idx = answers.findIndex((a) => a.id === item.id);
              if (idx === -1) {
                if (value) answers.push({ id: item.id, label: item.label, value });
              } else if (value) {
                const keep = answers[idx] && answers[idx].file && answers[idx].value === value ? { file: answers[idx].file } : {};
                answers[idx] = Object.assign({ id: item.id, label: item.label, value }, keep);
              } else {
                answers.splice(idx, 1);
              }
            });

            btn.disabled = true;

            try {
              if (isNew) {
                await db.insertSubmission({ full_name: nameInput.value.trim(), phone, answers });
              } else {
                await db.updateSubmission(submission.id, {
                  full_name: nameInput.value.trim(),
                  phone,
                  answers
                });
              }
              closeModal();
              await loadAll();
              toast(isNew ? 'تمت إضافة المسجّل.' : 'تم حفظ التعديل.');
            } catch (error) {
              console.error(error);
              toast(submissionError(error), true);
              btn.disabled = false;
            }
          }
        }
      ]
    });
  }

  function confirmDeleteSubmission(submission) {
    const body = document.createElement('div');
    const p = document.createElement('p');
    p.className = 'card-text';
    p.style.marginTop = '0';
    p.textContent = 'سيُحذف سجل «' + (submission.full_name || 'بدون اسم') + '» ورقمه ' + (submission.phone || '') + ' نهائيًا. بعد الحذف يمكن لهذا الرقم التسجيل مرة أخرى.';
    body.appendChild(p);

    openModal({
      title: 'حذف السجل؟',
      body,
      buttons: [
        { label: 'إلغاء', className: 'btn--ghost', onClick: closeModal },
        {
          label: 'حذف نهائي',
          className: 'btn--danger',
          onClick: async (btn) => {
            btn.disabled = true;
            try {
              await db.deleteSubmission(submission.id);
              closeModal();
              await loadAll();
              toast('تم حذف السجل.');
            } catch (error) {
              toast('تعذّر الحذف.', true);
              btn.disabled = false;
            }
          }
        }
      ]
    });
  }

  function confirmClearDevice(submission) {
    const body = document.createElement('div');
    const p = document.createElement('p');
    p.className = 'card-text';
    p.style.marginTop = '0';
    p.textContent = 'سيُفكّ ارتباط جهاز «' + (submission.full_name || '') + '» بسجله، فيمكن لهذا الجهاز التسجيل مرة أخرى (يُرفع المنع من جهازه عند فتحه الصفحة التالية). السجل نفسه يبقى كما هو.';
    body.appendChild(p);
    openModal({
      title: 'السماح للجهاز بالتسجيل مجددًا؟',
      body,
      buttons: [
        { label: 'إلغاء', className: 'btn--ghost', onClick: closeModal },
        {
          label: 'سماح',
          className: 'btn--primary',
          onClick: async (btn) => {
            btn.disabled = true;
            try {
              await db.clearDevice(submission.id);
              closeModal();
              await loadAll();
              toast('تم السماح للجهاز بالتسجيل مرة أخرى.');
            } catch (error) {
              toast('تعذّر التنفيذ.', true);
              btn.disabled = false;
            }
          }
        }
      ]
    });
  }

  function confirmBulkDelete() {
    const ids = Array.from(state.selected);
    if (!ids.length) return;
    const body = document.createElement('div');
    const p = document.createElement('p');
    p.className = 'card-text';
    p.style.marginTop = '0';
    p.textContent = 'سيُحذف ' + toAr(ids.length) + ' سجلًا نهائيًا، ويمكن لأصحابها التسجيل مرة أخرى.';
    body.appendChild(p);
    openModal({
      title: 'حذف السجلات المحددة؟',
      body,
      buttons: [
        { label: 'إلغاء', className: 'btn--ghost', onClick: closeModal },
        {
          label: 'حذف نهائي',
          className: 'btn--danger',
          onClick: async (btn) => {
            btn.disabled = true;
            try {
              await db.deleteMany(ids);
              state.selected.clear();
              closeModal();
              await loadAll();
              toast('تم حذف السجلات المحددة.');
            } catch (error) {
              toast('تعذّر الحذف.', true);
              btn.disabled = false;
            }
          }
        }
      ]
    });
  }

  function confirmReset() {
    const body = document.createElement('div');
    body.style.display = 'flex';
    body.style.flexDirection = 'column';
    body.style.gap = '12px';
    const p = document.createElement('p');
    p.className = 'card-text';
    p.style.marginTop = '0';
    p.textContent = 'سيُحذف كل ما في جدول الاستجابات (' + toAr(state.submissions.length) + ' سجلًا) نهائيًا ولا يمكن التراجع. صدّر نسخة Excel أولًا إن احتجت. للتأكيد اكتب كلمة: تصفير';
    body.appendChild(p);
    const input = makeInput('input', 'form-input', 'text');
    input.placeholder = 'تصفير';
    body.appendChild(input);
    openModal({
      title: 'تصفير جدول الاستجابات؟',
      body,
      buttons: [
        { label: 'إلغاء', className: 'btn--ghost', onClick: closeModal },
        {
          label: 'تصفير الجدول',
          className: 'btn--danger',
          onClick: async (btn) => {
            if (input.value.trim() !== 'تصفير') {
              toast('اكتب كلمة «تصفير» للتأكيد.', true);
              return;
            }
            btn.disabled = true;
            try {
              await db.resetAll();
              state.selected.clear();
              closeModal();
              await loadAll();
              toast('تم تصفير الجدول.');
            } catch (error) {
              toast('تعذّر التصفير.', true);
              btn.disabled = false;
            }
          }
        }
      ]
    });
  }

  /* ------------------------------------------------------------
     تصدير Excel
     ------------------------------------------------------------ */

  function xlsxName() {
    const f = curForm() || {};
    return 'بيانات_' + safeFileName(formName(f)) + '_عبدالله_خميس.xlsx';
  }

  function exportExcel() {
    if (!can('export')) { toast('ليست لديك صلاحية تصدير البيانات.', true); return; }
    if (!filteredRows().length) {
      toast(state.submissions.length ? 'لا توجد نتائج مطابقة للبحث لتصديرها.' : 'لا توجد بيانات لتصديرها بعد.', true);
      return;
    }
    const cols = [
      { key: '__date', label: 'تاريخ ووقت التسجيل' },
      { key: '__name', label: 'الاسم الكامل' },
      { key: '__phone', label: 'رقم الهاتف' }
    ].concat(dynamicColumns().map((c) => ({ key: c.id, label: c.label }))).filter((c) => !(noPhone() && c.key === '__phone'));

    const body = document.createElement('div');
    const list = document.createElement('div');
    list.className = 'pick-list';
    const boxes = [];
    cols.forEach((c) => {
      const row = document.createElement('label');
      row.className = 'pick-item';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = true;
      row.appendChild(cb);
      row.appendChild(document.createTextNode(c.label));
      list.appendChild(row);
      boxes.push({ col: c, cb });
    });
    body.appendChild(list);

    openModal({
      title: 'اختر أعمدة ملف Excel',
      sub: 'الملف: ' + xlsxName() + (state.search.trim() ? ' — سيتم تصدير النتائج المفلترة فقط (' + toAr(filteredRows().length) + ')' : ''),
      body,
      buttons: [
        { label: 'إلغاء', className: 'btn--ghost', onClick: closeModal },
        {
          label: 'تصدير',
          className: 'btn--primary',
          onClick: () => {
            const chosen = boxes.filter((b) => b.cb.checked).map((b) => b.col);
            if (!chosen.length) {
              toast('اختر عمودًا واحدًا على الأقل.', true);
              return;
            }
            closeModal();
            doExport(chosen);
          }
        }
      ]
    });
  }

  function doExport(chosen) {
    if (!window.XLSX) {
      toast('تعذّر تحميل مكتبة Excel. تحقّق من الاتصال بالإنترنت.', true);
      return;
    }

    const header = chosen.map((c) => c.label);
    const cellOf = (s, c) => {
      if (c.key === '__date') return fmtDate(s.created_at);
      if (c.key === '__name') return s.full_name || '';
      if (c.key === '__phone') return s.phone || '';
      return answerText(s, c.key);
    };
    const rows = filteredRows().map((s) => chosen.map((c) => cellOf(s, c)));
    const phoneCol = chosen.findIndex((c) => c.key === '__phone');

    const ws = XLSX.utils.aoa_to_sheet([header].concat(rows));

    // عمود الهاتف كنص للحفاظ على الصفر البادئ
    for (let r = 1; phoneCol >= 0 && r <= rows.length; r++) {
      const addr = XLSX.utils.encode_cell({ c: phoneCol, r });
      const value = rows[r - 1][phoneCol];
      if (!value) continue;
      const cell = ws[addr];
      if (cell) {
        cell.t = 's';
        cell.v = String(value);
      } else {
        ws[addr] = { t: 's', v: String(value) };
      }
    }

    ws['!cols'] = header.map((title, i) => {
      let width = String(title).length;
      rows.forEach((row) => {
        width = Math.max(width, String(row[i] == null ? '' : row[i]).length);
      });
      return { wch: Math.min(46, Math.max(12, width + 4)) };
    });

    try {
      ws['!autofilter'] = {
        ref: XLSX.utils.encode_range({ s: { c: 0, r: 0 }, e: { c: header.length - 1, r: Math.max(rows.length, 1) } })
      };
    } catch (_) { /* غير مدعوم في بعض الإصدارات */ }

    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(wb, ws, 'البيانات');
    XLSX.writeFile(wb, xlsxName());

    toast('تم تصدير ' + toAr(rows.length) + ' سجلًا إلى ملف Excel.');
  }

  /* ------------------------------------------------------------
     التبويبات
     ------------------------------------------------------------ */

  const TAB_META = {
    responses: { title: 'الاستجابات', sub: 'كل من أرسل بياناته عبر الاستمارة' },
    stats: { title: 'الإحصائيات', sub: 'رسوم تفاعلية لأسئلة الاختيار والتقييم والمقياس' },
    questions: { title: 'الأسئلة', sub: 'أضف وعدّل ورتّب أسئلة الاستمارة' },
    settings: { title: 'الإعدادات', sub: 'السعة والجدولة ومنع التكرار ونصوص الموقع' },
    security: { title: 'الأمان وكلمة المرور', sub: 'تغيير كلمة مرور حسابك' },
    admins: { title: 'المشرفون والصلاحيات', sub: 'إضافة المشرفين وتحديد ما يستطيع كل واحد فعله' }
  };

  function tabAllowed(tab) {
    if (tab === 'responses' || tab === 'stats') return can('view');
    if (tab === 'questions' || tab === 'settings') return can('manage');
    if (tab === 'admins') return isSuper();
    return true;
  }

  function switchTab(tab) {
    if (!tabAllowed(tab)) tab = ['responses', 'stats', 'questions', 'settings', 'security'].find(tabAllowed) || 'security';
    state.tab = tab;

    ['responses', 'stats', 'questions', 'settings', 'security', 'admins'].forEach((name) => {
      const panel = el('tab' + name.charAt(0).toUpperCase() + name.slice(1));
      if (panel) panel.classList.toggle('hidden', name !== tab);
    });

    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.tab === tab);
    });

    el('tabTitle').textContent = TAB_META[tab].title;
    el('tabSub').textContent = TAB_META[tab].sub;
    el('btnExport').classList.toggle('hidden', tab !== 'responses' || !can('export'));
    if (tab === 'admins') loadAdmins();
    if (tab === 'stats') renderCharts();
  }

  /* ------------------------------------------------------------
     الصلاحيات (RBAC): الواجهة + قاعدة البيانات
     ------------------------------------------------------------ */

  const PERM_FIELDS = [
    { key: 'can_view_data', perm: 'view', label: 'عرض بيانات المسجلين', hint: 'الجدول والإحصائيات فقط' },
    { key: 'can_export_excel', perm: 'export', label: 'سحب وتصدير Excel', hint: 'بدونه يختفي زر التصدير' },
    { key: 'can_edit_submissions', perm: 'edit', label: 'تعديل بيانات المسجلين', hint: 'إضافة مسجل يدويًا أو تعديله' },
    { key: 'can_delete_submissions', perm: 'delete', label: 'حذف المسجلين', hint: 'حذف سجل أو تصفير الجدول' },
    { key: 'can_manage_form', perm: 'manage', label: 'إدارة إعدادات الفورم والأسئلة', hint: 'فتح وإغلاق الفورم وتعديل الأسئلة والنصوص' }
  ];

  function isSuper() { return !!(state.access && state.access.is_super); }

  function can(perm) {
    const a = state.access;
    if (!a) return false;
    if (a.is_super) return true;
    if (perm === 'view') return !!a.can_view_data;
    if (perm === 'export') return !!(a.can_export_excel && a.can_view_data);
    if (perm === 'edit') return !!(a.can_edit_submissions && a.can_view_data);
    if (perm === 'delete') return !!(a.can_delete_submissions && a.can_view_data);
    if (perm === 'manage') return !!a.can_manage_form;
    return false;
  }

  function formAllowed(f) {
    const a = state.access;
    if (!a) return false;
    if (a.is_super || a.form_scope !== 'selected') return true;
    return (a.form_ids || []).indexOf(f.id) !== -1;
  }

  function applyAccess() {
    const cls = document.body.classList;
    cls.toggle('no-view', !can('view'));
    cls.toggle('no-export', !can('export'));
    cls.toggle('no-edit', !can('edit'));
    cls.toggle('no-delete', !can('delete'));
    cls.toggle('no-manage', !can('manage'));
    cls.toggle('not-super', !isSuper());
    const a = state.access || {};
    const badge = el('roleBadge');
    if (badge) {
      badge.textContent = '';
      const t = document.createElement('b');
      t.textContent = a.is_super ? 'المدير العام' : 'مشرف';
      badge.appendChild(t);
      if (!a.is_super) {
        const list = PERM_FIELDS.filter((p) => can(p.perm)).map((p) => p.label);
        const s = document.createElement('span');
        s.textContent = (list.length ? list.join(' · ') : 'بدون صلاحيات') + (a.form_scope === 'selected' ? ' · فورمات محددة' : ' · كل الفورمات');
        badge.appendChild(s);
      } else {
        const s = document.createElement('span');
        s.textContent = 'كل الصلاحيات';
        badge.appendChild(s);
      }
    }
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.classList.toggle('hidden', !tabAllowed(btn.dataset.tab));
    });
    el('btnExport').classList.toggle('hidden', state.tab !== 'responses' || !can('export'));
  }

  function permSummary(a) {
    if (a.is_super) return 'كل الصلاحيات';
    const list = PERM_FIELDS.filter((p) => a[p.key]).map((p) => p.label);
    return list.length ? list.join(' · ') : 'بدون صلاحيات';
  }

  async function loadAdmins() {
    const box = el('adminList');
    if (!isSuper()) { box.textContent = ''; return; }
    try {
      state.admins = (await db.listAdmins()) || [];
    } catch (error) {
      box.textContent = 'تعذّر تحميل المشرفين.';
      return;
    }
    box.innerHTML = '';
    state.admins.forEach((a) => {
      const row = document.createElement('div');
      row.className = 'adm-card' + (a.is_active ? '' : ' is-off');

      const info = document.createElement('div');
      info.className = 'adm-info';
      const top = document.createElement('div');
      top.className = 'adm-top';
      const name = document.createElement('b');
      name.textContent = a.full_name || a.email;
      top.appendChild(name);
      const chip = document.createElement('span');
      chip.className = 'chip ' + (a.is_super ? 'chip--gold' : '');
      chip.textContent = a.is_super ? 'المدير العام' : (a.is_active ? 'نشط' : 'موقوف');
      top.appendChild(chip);
      const mail = document.createElement('div');
      mail.className = 'adm-mail';
      mail.textContent = a.email;
      const perms = document.createElement('div');
      perms.className = 'adm-perms';
      perms.textContent = permSummary(a) + (a.is_super ? '' : (a.form_scope === 'selected' ? ' — فورمات محددة (' + toAr((a.form_ids || []).length) + ')' : ' — كل الفورمات'));
      info.appendChild(top);
      info.appendChild(mail);
      info.appendChild(perms);
      row.appendChild(info);

      if (!a.is_super) {
        const acts = document.createElement('div');
        acts.className = 'adm-actions';
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.className = 'btn btn--outline btn--sm';
        edit.textContent = 'تعديل الصلاحيات';
        edit.addEventListener('click', () => openAdminModal(a));
        const tog = document.createElement('button');
        tog.type = 'button';
        tog.className = 'btn btn--ghost btn--sm';
        tog.textContent = a.is_active ? 'إيقاف' : 'تفعيل';
        tog.addEventListener('click', async () => {
          try {
            await db.updateAdmin(a.email, a.full_name, !a.is_active, adminPerms(a), null);
            toast(a.is_active ? 'تم إيقاف الحساب.' : 'تم تفعيل الحساب.');
            loadAdmins();
          } catch (error) { toast('تعذّر التنفيذ: ' + adminErr(error), true); }
        });
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'btn btn--danger btn--sm';
        del.textContent = 'حذف';
        del.addEventListener('click', () => confirmDeleteAdmin(a));
        acts.appendChild(edit);
        acts.appendChild(tog);
        acts.appendChild(del);
        row.appendChild(acts);
      }
      box.appendChild(row);
    });
  }

  function adminPerms(a) {
    const p = { form_scope: a.form_scope || 'all', form_ids: a.form_ids || [] };
    PERM_FIELDS.forEach((f) => { p[f.key] = !!a[f.key]; });
    return p;
  }

  function adminErr(error) {
    const m = String((error && error.message) || '');
    if (/WEAK_PASSWORD/.test(m)) return 'كلمة المرور ٨ أحرف على الأقل.';
    if (/BAD_EMAIL/.test(m)) return 'صيغة البريد غير صحيحة.';
    if (/ADMIN_EXISTS/.test(m)) return 'هذا البريد مضاف كمشرف بالفعل.';
    if (/NAME_REQUIRED/.test(m)) return 'اكتب اسم المشرف.';
    if (/SUPER_ADMIN_PROTECTED/.test(m)) return 'المدير العام محمي ولا يمكن تعديله أو حذفه.';
    if (/FORBIDDEN/.test(m)) return 'لا تملك صلاحية تنفيذ هذا الإجراء.';
    return m || 'خطأ غير معروف';
  }

  function confirmDeleteAdmin(a) {
    const body = document.createElement('p');
    body.className = 'card-text';
    body.textContent = 'سيُحذف حساب المشرف «' + (a.full_name || a.email) + '» نهائيًا ولن يستطيع الدخول. لا يتأثر أي من المسجلين.';
    openModal({
      title: 'حذف مشرف',
      body,
      buttons: [
        { label: 'إلغاء', className: 'btn--ghost', onClick: closeModal },
        {
          label: 'حذف المشرف', className: 'btn--danger',
          onClick: async (btn) => {
            btn.disabled = true;
            try { await db.deleteAdmin(a.email); closeModal(); toast('تم حذف المشرف.'); loadAdmins(); }
            catch (error) { btn.disabled = false; toast('تعذّر الحذف: ' + adminErr(error), true); }
          }
        }
      ]
    });
  }

  function openAdminModal(existing) {
    const isNew = !existing;
    const a = existing || { full_name: '', email: '', is_active: true, form_scope: 'all', form_ids: [], can_view_data: true };

    const body = document.createElement('div');
    body.style.display = 'flex';
    body.style.flexDirection = 'column';
    body.style.gap = '14px';

    const nameInput = makeInput('input', 'form-input', 'text');
    nameInput.value = a.full_name || '';
    nameInput.placeholder = 'اسم المشرف';
    const emailInput = makeInput('input', 'form-input', 'email');
    emailInput.dir = 'ltr';
    emailInput.value = a.email || '';
    emailInput.placeholder = 'name@example.com';
    emailInput.autocomplete = 'off';
    if (!isNew) emailInput.disabled = true;
    const pwInput = makeInput('input', 'form-input', 'password');
    pwInput.dir = 'ltr';
    pwInput.autocomplete = 'new-password';
    pwInput.placeholder = isNew ? '٨ أحرف على الأقل' : 'اتركها فارغة لعدم التغيير';

    body.appendChild(makeField('الاسم', nameInput));
    body.appendChild(makeField('البريد الإلكتروني', emailInput));
    body.appendChild(makeField(isNew ? 'كلمة المرور' : 'كلمة مرور جديدة (اختياري)', pwInput));

    // نطاق الفورمات
    const scopeBox = document.createElement('div');
    scopeBox.className = 'perm-box';
    const scopeTitle = document.createElement('div');
    scopeTitle.className = 'perm-title';
    scopeTitle.textContent = 'نطاق الفورمات المسموحة';
    scopeBox.appendChild(scopeTitle);

    const mkRadio = (value, text) => {
      const l = document.createElement('label');
      l.className = 'perm-row';
      const r = document.createElement('input');
      r.type = 'radio'; r.name = 'admScope'; r.value = value;
      r.checked = a.form_scope === value;
      l.appendChild(r);
      const s = document.createElement('span');
      s.textContent = text;
      l.appendChild(s);
      scopeBox.appendChild(l);
      return r;
    };
    const rAll = mkRadio('all', 'جميع الفورمات');
    const rSel = mkRadio('selected', 'فورمات معينة فقط');
    const formList = document.createElement('div');
    formList.className = 'perm-forms';
    const formChecks = [];
    state.forms.forEach((f) => {
      const l = document.createElement('label');
      l.className = 'perm-row';
      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.value = f.id;
      cb.checked = (a.form_ids || []).indexOf(f.id) !== -1;
      formChecks.push(cb);
      l.appendChild(cb);
      const s = document.createElement('span');
      s.textContent = formName(f);
      l.appendChild(s);
      formList.appendChild(l);
    });
    scopeBox.appendChild(formList);
    const syncScope = () => formList.classList.toggle('hidden', !rSel.checked);
    rAll.addEventListener('change', syncScope);
    rSel.addEventListener('change', syncScope);
    syncScope();
    body.appendChild(scopeBox);

    // مصفوفة الصلاحيات
    const permBox = document.createElement('div');
    permBox.className = 'perm-box';
    const permTitle = document.createElement('div');
    permTitle.className = 'perm-title';
    permTitle.textContent = 'الصلاحيات';
    permBox.appendChild(permTitle);
    const permChecks = {};
    PERM_FIELDS.forEach((f) => {
      const l = document.createElement('label');
      l.className = 'perm-row';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!a[f.key];
      permChecks[f.key] = cb;
      l.appendChild(cb);
      const s = document.createElement('span');
      const b = document.createElement('b');
      b.textContent = f.label;
      s.appendChild(b);
      const hint = document.createElement('small');
      hint.textContent = f.hint;
      s.appendChild(hint);
      l.appendChild(s);
      permBox.appendChild(l);
    });
    const note = document.createElement('p');
    note.className = 'set-hint';
    note.textContent = 'التعديل والحذف والتصدير تحتاج «عرض البيانات» لتعمل. إنشاء فورم جديد أو حذف فورم متاح للمدير العام فقط.';
    permBox.appendChild(note);
    body.appendChild(permBox);

    openModal({
      title: isNew ? 'إضافة مشرف جديد' : 'تعديل صلاحيات المشرف',
      sub: isNew ? 'يُنشأ حسابه فورًا ويستطيع الدخول بالبريد وكلمة المرور، ولا يتأثر دخولك.' : a.email,
      body,
      buttons: [
        { label: 'إلغاء', className: 'btn--ghost', onClick: closeModal },
        {
          label: isNew ? 'إنشاء الحساب' : 'حفظ',
          className: 'btn--primary',
          onClick: async (btn) => {
            const perms = { form_scope: rSel.checked ? 'selected' : 'all', form_ids: formChecks.filter((c) => c.checked).map((c) => c.value) };
            PERM_FIELDS.forEach((f) => { perms[f.key] = permChecks[f.key].checked; });
            const name = nameInput.value.trim();
            if (!name) { toast('اكتب اسم المشرف.', true); return; }
            if (isNew && !emailInput.value.trim()) { toast('اكتب بريد المشرف.', true); return; }
            if (isNew && pwInput.value.length < 8) { toast('كلمة المرور ٨ أحرف على الأقل.', true); return; }
            if (!isNew && pwInput.value && pwInput.value.length < 8) { toast('كلمة المرور ٨ أحرف على الأقل.', true); return; }
            if (perms.form_scope === 'selected' && !perms.form_ids.length) { toast('اختر فورمًا واحدًا على الأقل أو اختر جميع الفورمات.', true); return; }
            btn.disabled = true;
            try {
              if (isNew) await db.addAdmin(name, emailInput.value.trim(), pwInput.value, perms);
              else await db.updateAdmin(a.email, name, a.is_active, perms, pwInput.value || null);
              closeModal();
              toast(isNew ? 'تمت إضافة المشرف.' : 'تم حفظ الصلاحيات.');
              loadAdmins();
            } catch (error) {
              btn.disabled = false;
              toast('تعذّر الحفظ: ' + adminErr(error), true);
            }
          }
        }
      ]
    });
  }

  /* ------------------------------------------------------------
     الدخول والصلاحيات
     ------------------------------------------------------------ */

  function showLoginError(message) {
    const box = el('loginError');
    box.textContent = message;
    box.classList.remove('hidden');
  }

  function hideLoginError() {
    el('loginError').classList.add('hidden');
  }

  function friendlyAuthError(error) {
    const message = (error && error.message) || '';
    if (/invalid login credentials/i.test(message)) return 'البريد الإلكتروني أو كلمة المرور غير صحيحة.';
    if (/email not confirmed/i.test(message)) return 'لم يتم تأكيد البريد الإلكتروني بعد. راجع بريدك.';
    if (/rate limit|too many/i.test(message)) return 'محاولات كثيرة. انتظر قليلًا ثم أعد المحاولة.';
    return message || 'تعذّر تسجيل الدخول.';
  }

  async function enterApp(session) {
    try {
      state.access = await db.myAccess();
      if (!state.access || state.access.is_active === false) {
        await client().auth.signOut();
        showLoginError('هذا الحساب لا يملك صلاحية الوصول إلى لوحة التحكم، أو تم إيقافه.');
        showView('viewLogin');
        return;
      }
    } catch (error) {
      console.error(error);
      showLoginError('تعذّر التحقق من الصلاحيات. تأكد من تنفيذ ملف schema-current.sql.');
      showView('viewLogin');
      return;
    }

    el('userEmail').textContent = (session && session.user && session.user.email) || '—';
    showView('viewApp');
    applyAccess();
    switchTab(state.tab);
    await loadAll();
  }

  /* ------------------------------------------------------------
     الأحداث
     ------------------------------------------------------------ */

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  el('btnExport').addEventListener('click', exportExcel);
  el('btnNewForm').addEventListener('click', () => { if (isSuper()) openNewFormModal(); });
  el('btnDeleteForm').addEventListener('click', () => { if (isSuper()) confirmDeleteForm(); });
  el('btnDupForm').addEventListener('click', () => { if (isSuper()) openDuplicateModal(); });
  el('btnBackup').addEventListener('click', runBackup);

  el('btnAddQuestion').addEventListener('click', () => openQuestionModal(null));

  el('btnRefresh').addEventListener('click', async () => {
    await loadAll();
    toast('تم تحديث البيانات.');
  });

  let searchTimer = null;
  el('searchInput').addEventListener('input', (event) => {
    state.search = event.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderTable, 140);
  });

  el('btnQrDownload').addEventListener('click', downloadQr);

  function onSettingsEdit(event) {
    const t = event.target;
    if (!t || t.id === 'toggleOpen') return;
    if (t.id === 'setSlug') {
      clearTimeout(slugTimer);
      slugTimer = setTimeout(checkSlug, 350);
    }
    setDirty(true);
  }
  el('tabSettings').addEventListener('input', onSettingsEdit);
  el('tabSettings').addEventListener('change', onSettingsEdit);

  el('btnCopyLink').addEventListener('click', async () => {
    const link = formLink();
    try {
      await navigator.clipboard.writeText(link);
      toast('تم نسخ رابط الاستمارة.');
    } catch (_) {
      toast('انسخ الرابط يدويًا من الحقل.', true);
    }
  });

  el('toggleOpen').addEventListener('change', async (event) => {
    const isOpen = event.target.checked;
    try {
      await db.saveSettings({ is_open: isOpen });
      state.settings.is_open = isOpen;
      el('openStateHint').textContent = isOpen ? 'مفتوحة — يستقبل الزوار البيانات الآن.' : 'مغلقة — تظهر للزوار رسالة الإغلاق أدناه.';
      el('toggleOpenText').textContent = isOpen ? 'مفتوحة' : 'مغلقة';
      toast(isOpen ? 'الاستمارة مفتوحة الآن.' : 'تم إغلاق الاستمارة أمام الزوار.');
    } catch (error) {
      event.target.checked = !isOpen;
      toast('تعذّر تغيير الحالة.', true);
    }
  });

  /** تأكيد تغيير الرابط المختصر لفورم قائم: الروابط وأكواد QR القديمة ستتوقف */
  function confirmSlugChange(oldSlug, newSlug) {
    return new Promise((resolve) => {
      const body = document.createElement('div');
      body.style.display = 'flex';
      body.style.flexDirection = 'column';
      body.style.gap = '12px';
      const p = document.createElement('p');
      p.className = 'card-text';
      p.style.marginTop = '0';
      p.textContent = 'تغيير الرابط المختصر سيُوقف الروابط وأكواد QR القديمة عن العمل، وكل من يملك الرابط القديم سيصل إلى صفحة غير موجودة. ستحتاج إلى مشاركة الرابط الجديد وطباعة أكواد QR من جديد.';
      body.appendChild(p);
      const row = document.createElement('p');
      row.className = 'card-text';
      row.dir = 'ltr';
      row.style.margin = '0';
      row.textContent = oldSlug + '  →  ' + newSlug;
      body.appendChild(row);
      let done = false;
      const finish = (v) => { if (done) return; done = true; closeModal(); resolve(v); };
      openModal({
        title: 'تغيير الرابط المختصر؟',
        body,
        buttons: [
          { label: 'إلغاء', className: 'btn--ghost', onClick: () => finish(false) },
          { label: 'نعم، غيّر الرابط', className: 'btn--danger', onClick: () => finish(true) }
        ]
      });
    });
  }

  el('btnSaveSettings').addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    const maxRaw = el('capMax').value.trim();
    const max = maxRaw ? Math.floor(Number(maxRaw)) : null;
    if (maxRaw && !(max > 0)) {
      toast('الحد الأقصى لازم يكون رقمًا أكبر من صفر.', true);
      return;
    }
    const openAt = fromLocalInput(el('openAt').value);
    const closeAt = fromLocalInput(el('closeAt').value);
    if (openAt && closeAt && new Date(closeAt) <= new Date(openAt)) {
      toast('موعد الإغلاق لازم يكون بعد موعد الفتح.', true);
      return;
    }
    const linkUrl = el('setLinkUrl').value.trim();
    if (linkUrl && !/^https?:\/\//i.test(linkUrl)) {
      toast('الرابط لازم يبدأ بـ https://', true);
      return;
    }

    const slugVal = el('setSlug').value.trim().toLowerCase();
    const slugOk = await checkSlug();
    if (slugOk !== true) {
      toast(slugOk === null ? 'جارٍ التحقق من الرابط، أعد المحاولة.' : 'عدّل الرابط المختصر أولًا.', true);
      el('setSlug').focus();
      return;
    }

    const curSlug = (curForm() || {}).slug;
    if (curSlug && slugVal !== curSlug) {
      const okChange = await confirmSlugChange(curSlug, slugVal);
      if (!okChange) return;
    }

    btn.disabled = true;
    try {
      await db.saveSettings({
        is_open: el('toggleOpen').checked,
        form_title: el('setTitle').value.trim(),
        form_subtitle: el('setSubtitle').value.trim(),
        closed_message: el('setClosed').value.trim(),
        start_button_text: el('setStartBtn').value.trim() || 'ابدأ الآن',
        thanks_message: el('setThanks').value.trim() || 'شكرًا لك، وصلت بياناتك وتم حفظها.',
        footer_text: el('setFooter').value.trim(),
        link_text: el('setLinkText').value.trim(),
        link_url: linkUrl,
        max_capacity: max,
        open_at: openAt,
        close_at: closeAt,
        block_dup_phone: el('togDupPhone').checked,
        block_dup_device: el('togDupDevice').checked,
        phone_format: el('phoneFormat').value,
        admin_name: el('setAdminName').value.trim(),
        slug: slugVal,
        hide_phone: el('togHidePhone').checked,
        name_placeholder: el('setNamePh').value.trim(),
        phone_placeholder: el('setPhonePh').value.trim(),
        wa_template: el('setWaTpl').value.trim()
      });

      const nq = systemQuestion('full_name');
      const pq = systemQuestion('phone');
      const nl = el('setNameLabel').value.trim();
      const pl = el('setPhoneLabel').value.trim();
      if (nq && nl && nl !== nq.label) await db.updateQuestion(nq.id, { label: nl });
      if (pq && pl && pl !== pq.label) await db.updateQuestion(pq.id, { label: pl });

      await loadAll();
      toast('تم حفظ التغييرات بنجاح.');
    } catch (error) {
      const em = String((error && error.message) || '') + String((error && error.code) || '');
      toast(/23505|forms_slug_key|duplicate/i.test(em) ? 'هذا الرابط المختصر مستخدم لفورم آخر.' : 'تعذّر الحفظ: ' + ((error && error.message) || ''), true);
    } finally {
      btn.disabled = false;
    }
  });

  el('btnAddSubmission').addEventListener('click', () => openEditSubmission(null));
  el('btnBulkDelete').addEventListener('click', confirmBulkDelete);
  el('btnReset').addEventListener('click', confirmReset);

  el('btnChangePw').addEventListener('click', async (event) => {
    const a = el('pwNew').value;
    const b = el('pwNew2').value;
    if (a.length < 8) { toast('كلمة المرور ٨ أحرف على الأقل.', true); return; }
    if (a !== b) { toast('كلمتا المرور غير متطابقتين.', true); return; }
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      await db.changePassword(a);
      el('pwNew').value = '';
      el('pwNew2').value = '';
      toast('تم تغيير كلمة المرور.');
    } catch (error) {
      toast('تعذّر التغيير: ' + ((error && error.message) || ''), true);
    } finally {
      btn.disabled = false;
    }
  });

  el('btnAddAdmin').addEventListener('click', () => openAdminModal(null));

  el('loginForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (DEMO) return;

    hideLoginError();

    const email = el('loginEmail').value.trim();
    const password = el('loginPass').value;

    if (!email || !password) {
      showLoginError('اكتب البريد الإلكتروني وكلمة المرور.');
      return;
    }

    const btn = el('loginBtn');
    btn.disabled = true;
    btn.textContent = 'جارٍ الدخول…';

    try {
      const { data, error } = await client().auth.signInWithPassword({ email, password });
      if (error) throw error;
      await enterApp(data.session);
    } catch (error) {
      showLoginError(friendlyAuthError(error));
    } finally {
      btn.disabled = false;
      btn.textContent = 'دخول';
    }
  });

  el('btnLogout').addEventListener('click', async () => {
    if (DEMO) {
      toast('وضع المعاينة — لا توجد جلسة.');
      return;
    }
    await client().auth.signOut();
    state.access = null;
    showView('viewLogin');
  });

  /* ------------------------------------------------------------
     التشغيل
     ------------------------------------------------------------ */

  async function boot() {
    if (DEMO) {
      document.body.classList.add('has-banner');
      el('demoBanner').classList.remove('hidden');
      el('userEmail').textContent = 'وضع المعاينة';
      state.access = { is_super: true };
      showView('viewApp');
      await loadAll();
      return;
    }

    if (!CONFIGURED) {
      showView('viewSetup');
      return;
    }

    client().auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') showView('viewLogin');
    });

    try {
      const { data } = await client().auth.getSession();
      if (data && data.session) {
        await enterApp(data.session);
      } else {
        showView('viewLogin');
      }
    } catch (error) {
      console.error(error);
      showView('viewLogin');
    }
  }

  boot();
})();

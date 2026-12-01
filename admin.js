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
  const el = (id) => document.getElementById(id);

  const TYPE_LABELS = {
    text: 'نص قصير',
    textarea: 'نص طويل',
    phone: 'رقم هاتف',
    number: 'رقم',
    email: 'بريد إلكتروني',
    select: 'قائمة اختيارات'
  };

  const SYSTEM_KEYS = ['full_name', 'phone'];

  const state = {
    settings: {},
    questions: [],
    submissions: [],
    tab: 'responses',
    search: ''
  };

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
    async getSettings() {
      return must(await client().from('form_settings').select('*').eq('id', 1).maybeSingle()) || {};
    },
    async saveSettings(patch) {
      must(await client().from('form_settings').update(Object.assign({ updated_at: new Date().toISOString() }, patch)).eq('id', 1));
    },
    async listQuestions() {
      return must(await client().from('form_questions').select('*').order('position', { ascending: true })) || [];
    },
    async insertQuestion(row) {
      return must(await client().from('form_questions').insert(row).select().single());
    },
    async updateQuestion(id, patch) {
      must(await client().from('form_questions').update(patch).eq('id', id));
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
      return must(await client().from('submissions').select('*').order('created_at', { ascending: false })) || [];
    },
    async updateSubmission(id, patch) {
      must(await client().from('submissions').update(Object.assign({ updated_at: new Date().toISOString() }, patch)).eq('id', id));
    },
    async deleteSubmission(id) {
      must(await client().from('submissions').delete().eq('id', id));
    },
    async isAdmin() {
      const res = await client().rpc('is_admin');
      if (res.error) throw res.error;
      return res.data === true;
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
    { id: 'q-notes', field_key: null, label: 'ملاحظات إضافية', field_type: 'textarea', is_required: false, position: 5, options: [] }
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
        { id: 'q-notes', label: 'ملاحظات إضافية', value: 'أفضل التواصل مساءً' }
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
    async getSettings() { return Object.assign({}, demoStore.settings); },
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
    async isAdmin() { return true; }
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
    const startWeek = startToday - 6 * 86400000;

    let today = 0;
    let week = 0;

    state.submissions.forEach((s) => {
      const t = new Date(s.created_at).getTime();
      if (!Number.isNaN(t)) {
        if (t >= startToday) today += 1;
        if (t >= startWeek) week += 1;
      }
    });

    el('statTotal').textContent = toAr(state.submissions.length);
    el('statToday').textContent = toAr(today);
    el('statWeek').textContent = toAr(week);
    el('navCount').textContent = toAr(state.submissions.length);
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
    ['#', 'التاريخ', 'الاسم الكامل', 'رقم الهاتف'].concat(cols.map((c) => c.label)).concat(['إجراءات'])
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
      tr.appendChild(name);

      const phone = document.createElement('td');
      phone.className = 'cell-phone';
      phone.textContent = s.phone || '—';
      tr.appendChild(phone);

      cols.forEach((c) => {
        const td = document.createElement('td');
        td.className = 'cell-clip';
        const value = answerValue(s, c.id);
        if (value) td.textContent = value;
        else { td.textContent = '—'; td.classList.add('cell-empty'); }
        tr.appendChild(td);
      });

      const actions = document.createElement('td');
      const box = document.createElement('div');
      box.className = 'row-actions';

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

      box.appendChild(edit);
      box.appendChild(del);
      actions.appendChild(box);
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
      item.className = 'q-item';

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
      chipType.textContent = TYPE_LABELS[q.field_type] || q.field_type || 'نص';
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

      if (q.field_type === 'select' && q.options && q.options.length) {
        const chipOpts = document.createElement('span');
        chipOpts.className = 'chip chip--muted';
        chipOpts.textContent = toAr(q.options.length) + ' خيارات';
        meta.appendChild(chipOpts);
      }

      body.appendChild(meta);

      const actions = document.createElement('div');
      actions.className = 'q-actions';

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
      list.appendChild(item);
    });
  }

  /* ------------------------------------------------------------
     الإعدادات
     ------------------------------------------------------------ */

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

    const link = new URL('./index.html', location.href).href;
    el('shareLink').textContent = link;
  }

  function renderAll() {
    renderStats();
    renderTable();
    renderQuestions();
    renderSettings();
  }

  async function loadAll() {
    try {
      const results = await Promise.all([db.getSettings(), db.listQuestions(), db.listSubmissions()]);
      state.settings = results[0] || {};
      state.questions = (results[1] || []).slice().sort((a, b) => (a.position || 0) - (b.position || 0));
      state.submissions = results[2] || [];
      renderAll();
    } catch (error) {
      console.error(error);
      toast('تعذّر تحميل البيانات: ' + (error.message || 'خطأ غير معروف'), true);
    }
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

    const typeSelect = makeInput('select', 'form-input');
    Object.keys(TYPE_LABELS).forEach((key) => {
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = TYPE_LABELS[key];
      typeSelect.appendChild(opt);
    });
    typeSelect.value = q.field_type || 'text';
    if (isSystem) typeSelect.disabled = true;
    body.appendChild(makeField(isSystem ? 'نوع الحقل (ثابت للأسئلة الأساسية)' : 'نوع الحقل', typeSelect));

    const optionsWrap = document.createElement('div');
    const optionsArea = makeInput('textarea', 'form-input');
    optionsArea.value = (q.options || []).join('\n');
    optionsArea.placeholder = 'اكتب كل خيار في سطر مستقل';
    optionsWrap.appendChild(makeField('خيارات القائمة (خيار في كل سطر)', optionsArea));
    body.appendChild(optionsWrap);

    const toggleOptions = () => optionsWrap.classList.toggle('hidden', typeSelect.value !== 'select');
    typeSelect.addEventListener('change', toggleOptions);
    toggleOptions();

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

            const type = isSystem ? q.field_type : typeSelect.value;
            const options = type === 'select'
              ? optionsArea.value.split('\n').map((s) => s.trim()).filter(Boolean)
              : [];

            if (type === 'select' && !options.length) {
              toast('أضف خيارًا واحدًا على الأقل للقائمة.', true);
              return;
            }

            btn.disabled = true;

            try {
              if (isNew) {
                const maxPos = state.questions.reduce((m, item) => Math.max(m, item.position || 0), -1);
                await db.insertQuestion({
                  label,
                  field_type: type,
                  options,
                  is_required: reqInput.checked,
                  position: maxPos + 1,
                  is_active: true,
                  field_key: null
                });
              } else {
                await db.updateQuestion(q.id, { label, field_type: type, options, is_required: reqInput.checked });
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

  function openEditSubmission(submission) {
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
    body.appendChild(makeField((phoneQ && phoneQ.label) || 'رقم الهاتف', phoneInput));

    const cols = dynamicColumns();
    const inputs = [];

    cols.forEach((col) => {
      const q = state.questions.find((x) => x.id === col.id);
      const value = answerValue(submission, col.id);
      let input;

      if (q && q.field_type === 'textarea') {
        input = makeInput('textarea', 'form-input');
      } else if (q && q.field_type === 'select' && (q.options || []).length) {
        input = makeInput('select', 'form-input');
        const blank = document.createElement('option');
        blank.value = '';
        blank.textContent = '— بدون إجابة —';
        input.appendChild(blank);
        q.options.forEach((option) => {
          const op = document.createElement('option');
          op.value = option;
          op.textContent = option;
          input.appendChild(op);
        });
        if (value && q.options.indexOf(value) === -1) {
          const op = document.createElement('option');
          op.value = value;
          op.textContent = value;
          input.appendChild(op);
        }
      } else {
        input = makeInput('input', 'form-input', 'text');
      }

      input.value = value;
      inputs.push({ id: col.id, label: col.label, input });
      body.appendChild(makeField(col.label, input));
    });

    openModal({
      title: 'تعديل السجل',
      sub: 'التعديل يُحفظ مباشرة في قاعدة البيانات.',
      body,
      buttons: [
        { label: 'إلغاء', className: 'btn--ghost', onClick: closeModal },
        {
          label: 'حفظ التعديل',
          className: 'btn--primary',
          onClick: async (btn) => {
            const phone = String(phoneInput.value || '').replace(/[\s\u00A0\u200e\u200f\-().]/g, '').trim();
            if (!phone) {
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
                answers[idx] = { id: item.id, label: item.label, value };
              } else {
                answers.splice(idx, 1);
              }
            });

            btn.disabled = true;

            try {
              await db.updateSubmission(submission.id, {
                full_name: nameInput.value.trim(),
                phone,
                answers
              });
              closeModal();
              await loadAll();
              toast('تم حفظ التعديل.');
            } catch (error) {
              console.error(error);
              const message = error && error.code === '23505'
                ? 'هذا الرقم مسجّل لسجل آخر بالفعل.'
                : ('تعذّر الحفظ: ' + ((error && error.message) || ''));
              toast(message, true);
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

  /* ------------------------------------------------------------
     تصدير Excel
     ------------------------------------------------------------ */

  function exportExcel() {
    if (!window.XLSX) {
      toast('تعذّر تحميل مكتبة Excel. تحقّق من الاتصال بالإنترنت.', true);
      return;
    }

    if (!state.submissions.length) {
      toast('لا توجد بيانات لتصديرها بعد.', true);
      return;
    }

    const cols = dynamicColumns();
    const header = ['تاريخ ووقت التسجيل', 'الاسم الكامل', 'رقم الهاتف'].concat(cols.map((c) => c.label));

    const rows = state.submissions.map((s) =>
      [fmtDate(s.created_at), s.full_name || '', s.phone || ''].concat(cols.map((c) => answerValue(s, c.id)))
    );

    const ws = XLSX.utils.aoa_to_sheet([header].concat(rows));

    // عمود الهاتف كنص للحفاظ على الصفر البادئ
    for (let r = 1; r <= rows.length; r++) {
      const addr = XLSX.utils.encode_cell({ c: 2, r });
      const value = rows[r - 1][2];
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
    XLSX.writeFile(wb, 'بيانات_عبدالله_خميس.xlsx');

    toast('تم تصدير ' + toAr(rows.length) + ' سجلًا إلى ملف Excel.');
  }

  /* ------------------------------------------------------------
     التبويبات
     ------------------------------------------------------------ */

  const TAB_META = {
    responses: { title: 'الاستجابات', sub: 'كل من أرسل بياناته عبر الاستمارة' },
    questions: { title: 'الأسئلة', sub: 'أضف وعدّل ورتّب أسئلة الاستمارة' },
    settings: { title: 'الإعدادات', sub: 'حالة الاستمارة ونصوصها ورابط المشاركة' }
  };

  function switchTab(tab) {
    state.tab = tab;

    ['responses', 'questions', 'settings'].forEach((name) => {
      const panel = el('tab' + name.charAt(0).toUpperCase() + name.slice(1));
      if (panel) panel.classList.toggle('hidden', name !== tab);
    });

    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.tab === tab);
    });

    el('tabTitle').textContent = TAB_META[tab].title;
    el('tabSub').textContent = TAB_META[tab].sub;
    el('btnExport').classList.toggle('hidden', tab !== 'responses');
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
      const allowed = await db.isAdmin();
      if (!allowed) {
        await client().auth.signOut();
        showLoginError('هذا الحساب لا يملك صلاحية الوصول إلى لوحة التحكم. أضف بريده إلى جدول admins.');
        showView('viewLogin');
        return;
      }
    } catch (error) {
      console.error(error);
      showLoginError('تعذّر التحقق من الصلاحيات. تأكد من تنفيذ ملف supabase-schema.sql بالكامل.');
      showView('viewLogin');
      return;
    }

    el('userEmail').textContent = (session && session.user && session.user.email) || '—';
    showView('viewApp');
    await loadAll();
  }

  /* ------------------------------------------------------------
     الأحداث
     ------------------------------------------------------------ */

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  el('btnExport').addEventListener('click', exportExcel);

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

  el('btnCopyLink').addEventListener('click', async () => {
    const link = new URL('./index.html', location.href).href;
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
      renderSettings();
      toast(isOpen ? 'الاستمارة مفتوحة الآن.' : 'تم إغلاق الاستمارة أمام الزوار.');
    } catch (error) {
      event.target.checked = !isOpen;
      toast('تعذّر تغيير الحالة.', true);
    }
  });

  el('btnSaveSettings').addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      await db.saveSettings({
        is_open: el('toggleOpen').checked,
        form_title: el('setTitle').value.trim(),
        form_subtitle: el('setSubtitle').value.trim(),
        closed_message: el('setClosed').value.trim()
      });
      await loadAll();
      toast('تم حفظ الإعدادات.');
    } catch (error) {
      toast('تعذّر الحفظ: ' + ((error && error.message) || ''), true);
    } finally {
      btn.disabled = false;
    }
  });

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

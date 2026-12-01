/* ============================================================
   استمارة التسجيل — منطق واجهة الزوار (index.html)
   يعمل مع Supabase، وله وضع معاينة (?demo=1) بدون قاعدة بيانات.
   ============================================================ */

/* رابط تطبيق الويب (Google Apps Script) لرفع الملفات إلى Google Drive.
   ضع هنا الرابط الذي ينتهي بـ /exec بعد نشر السكربت. */
const APPS_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbyQKkdZ-e6yX6u3DZ2mwRfDQoKqMCtoRmWBsarq5gAmWNFY1RW9FHe1LxXHanek-ZDuCw/exec';

/* الحد الأقصى الافتراضي لحجم الملف بالميجابايت */
const DEFAULT_MAX_FILE_MB = 15;
const HARD_MAX_FILE_MB = 70;

/* مفتاح التحقق مع سكربت الرفع (يرفض السكربت أي طلب بدونه) */
const UPLOAD_TOKEN = '80e4fd9fcf4edc58e734f1328562e43467695cefb319ef70';

/* أنواع الملفات المسموحة: المفتاح ← الامتدادات */
const FILE_TYPES = {
  img:   { label: 'صور',                ext: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif'] },
  pdf:   { label: 'PDF',                ext: ['pdf'] },
  doc:   { label: 'مستندات Word',       ext: ['doc', 'docx', 'odt', 'rtf'] },
  xls:   { label: 'جداول Excel',        ext: ['xls', 'xlsx', 'csv'] },
  ppt:   { label: 'عروض PowerPoint',    ext: ['ppt', 'pptx'] }
};
const DEFAULT_FILE_TYPES = ['img', 'pdf', 'doc'];

(() => {
  'use strict';

  /* ------------------------------------------------------------
     الإعدادات العامة
     ------------------------------------------------------------ */

  const CFG = window.APP_CONFIG || {};
  const params = new URLSearchParams(location.search);
  const FORCE_DEMO = params.get('demo') === '1';
  const CONFIGURED = Boolean(
    CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY &&
    !/YOUR|EXAMPLE|XXXX/i.test(String(CFG.SUPABASE_URL) + String(CFG.SUPABASE_ANON_KEY))
  );
  const DEMO = FORCE_DEMO || !CONFIGURED;
  const SLUG = (params.get('f') || '').trim().toLowerCase();

  /* ------------------------------------------------------------
     أدوات مساعدة
     ------------------------------------------------------------ */

  const AR = '٠١٢٣٤٥٦٧٨٩';
  const FA = '۰۱۲۳۴۵۶۷۸۹';

  function toLatinDigits(value) {
    return String(value == null ? '' : value)
      .replace(/[٠-٩]/g, (d) => String(AR.indexOf(d)))
      .replace(/[۰-۹]/g, (d) => String(FA.indexOf(d)));
  }

  function toArabicDigits(value) {
    return String(value == null ? '' : value).replace(/[0-9]/g, (d) => AR[Number(d)]);
  }

  /** توحيد رقم الهاتف: أرقام إنجليزية + إزالة المسافات والرموز */
  function normalizePhone(raw) {
    return toLatinDigits(raw)
      .replace(/[\s\u00A0\u200e\u200f\-().]/g, '')
      .trim();
  }

  /** صيغة الهاتف من إعدادات اللوحة: eg11 (الافتراضية) أو intl12 */
  function phoneFormat() {
    return state.settings && state.settings.phone_format === 'intl12' ? 'intl12' : 'eg11';
  }

  function isValidPhone(phone) {
    if (phoneFormat() === 'intl12') return /^(?!01)[0-9]{12}$/.test(phone);
    // رقم مصري: ١١ رقمًا إنجليزية بالضبط ويبدأ بـ 01
    return /^01[0-9]{9}$/.test(phone);
  }

  function phoneErrorText() {
    return phoneFormat() === 'intl12'
      ? 'رقم الهاتف لازم يكون ١٢ رقمًا بالأرقام الإنجليزية، ولا يبدأ بـ 01.'
      : 'رقم الهاتف لازم يكون ١١ رقمًا بالأرقام الإنجليزية، ويبدأ بـ 01.';
  }

  function phonePlaceholder() {
    return phoneFormat() === 'intl12' ? '123456789012' : '01012345678';
  }

  /** معرّف الجهاز (يُحفظ في المتصفح، منع التكرار هنا على أفضل جهد) */
  function deviceId() {
    // مفتاح معزول لكل فورم: ak_form_portal_<form_id>
    const FID = String((state.settings && state.settings.id) || 'demo');
    const KEY = 'ak_form_portal_' + FID;
    let id = null;
    try { id = localStorage.getItem(KEY); } catch (_) { /* ignore */ }
    if (!id) {
      const m = document.cookie.match(new RegExp('(?:^|; )ak_device_' + FID + '=([^;]+)'));
      if (m) id = m[1];
    }
    if (!id) {
      id = (window.crypto && crypto.randomUUID)
        ? crypto.randomUUID()
        : 'd-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
    }
    try { localStorage.setItem(KEY, id); } catch (_) { /* ignore */ }
    document.cookie = 'ak_device_' + FID + '=' + id + '; max-age=315360000; path=/; SameSite=Lax';
    return id;
  }

  /** هل يحتوي النص على أرقام عربية (هندية)؟ */
  function hasArabicDigits(value) {
    return /[\u0660-\u0669\u06F0-\u06F9]/.test(String(value || ''));
  }

  /** الاسم: حروف عربية فقط، وأربعة أجزاء (رباعي) */
  const ARABIC_WORD = /^[\u0621-\u064A\u0671-\u06D3\u064B-\u0652]+$/;
  function isValidFullName(value) {
    const parts = String(value || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length !== 4) return false;
    return parts.every((w) => ARABIC_WORD.test(w));
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const el = (id) => document.getElementById(id);

  /** سؤال من نوع «ملف»: يُحفظ كنص في الخيارات: __file__[:الحجم[:الأنواع]] مثل __file__:10:img,pdf */
  const FILE_OPT_RE = /^__file__(?::(\d{1,3}))?(?::([a-z,]*))?$/;
  function isFileQ(q) {
    return Boolean(q && Array.isArray(q.options) && q.options.length && FILE_OPT_RE.test(String(q.options[0])));
  }

  function fileMaxMB(q) {
    const m = String((q.options || [])[0] || '').match(FILE_OPT_RE);
    const n = m && m[1] ? Number(m[1]) : DEFAULT_MAX_FILE_MB;
    return Math.min(HARD_MAX_FILE_MB, Math.max(1, n || DEFAULT_MAX_FILE_MB));
  }

  function fileTypes(q) {
    const m = String((q.options || [])[0] || '').match(FILE_OPT_RE);
    const list = m && m[2] ? m[2].split(',').filter((k) => FILE_TYPES[k]) : [];
    return list.length ? list : DEFAULT_FILE_TYPES.slice();
  }

  function fileExt(name) {
    const m = String(name || '').toLowerCase().match(/\.([a-z0-9]{1,6})$/);
    return m ? m[1] : '';
  }

  function fileAllowedExts(types) {
    return types.reduce((a, k) => a.concat(FILE_TYPES[k].ext), []);
  }

  function fmtSize(bytes) {
    if (bytes >= 1048576) return toArabicDigits((bytes / 1048576).toFixed(1)) + ' م.ب';
    return toArabicDigits(Math.max(1, Math.round(bytes / 1024))) + ' ك.ب';
  }

  /* ------------------------------------------------------------
     رفع الملفات: مباشرة من المتصفح إلى Google Drive (جلسة رفع قابلة للاستئناف).
     Apps Script لا يستقبل بايتات الملف أبدًا: يتحقق ويعطينا رابط جلسة الرفع، ثم يتحقق من الملف بعد الرفع.
     ------------------------------------------------------------ */
  const UPLOAD_CHUNK = 8 * 1048576; // مضاعف لـ 256 ك.ب كما يشترط Drive
  const UPLOAD_ERRORS = {
    'unauthorized': 'تعذّر التحقق من الطلب.',
    'unknown form': 'الاستمارة غير معروفة.',
    'unknown question': 'سؤال الملف غير معروف أو غير مفعّل.',
    'file type not allowed': 'نوع الملف غير مسموح.',
    'file too large': 'حجم الملف أكبر من الحد المسموح.',
    'file content does not match type': 'محتوى الملف لا يطابق نوعه.',
    'daily upload limit reached': 'تم الوصول للحد اليومي للرفع. حاول لاحقًا.',
    'daily limit reached': 'تم الوصول للحد اليومي للرفع. حاول لاحقًا.',
    'form storage limit reached': 'امتلأت مساحة الملفات المخصصة لهذه الاستمارة.',
    'storage full': 'مساحة التخزين ممتلئة حاليًا.',
    'verify failed': 'تعذّر التحقق من الملف بعد الرفع. حاول مرة أخرى.',
    'no file data': 'الملف فارغ.'
  };

  async function uploadApi(payload) {
    // عند الضغط الشديد يردّ Google بصفحة خطأ بدل JSON: نعيد المحاولة بتأخير عشوائي متزايد
    const body = JSON.stringify(Object.assign({ token: UPLOAD_TOKEN }, payload));
    let data = null;
    for (let i = 0; i < 6; i++) {
      try {
        const res = await fetch(APPS_SCRIPT_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body });
        data = await res.json();
      } catch (e) { data = null; }
      if (data) break;
      await sleep(Math.round((700 * Math.pow(1.8, i)) * (0.5 + Math.random())));
    }
    if (!data || !data.ok) {
      const code = data && data.error;
      const err = new Error(UPLOAD_ERRORS[code] || 'فشل رفع الملف.');
      err.fatal = Boolean(code && code !== 'upload failed');
      throw err;
    }
    return data;
  }

  /** PUT واحد إلى جلسة Drive. الاستجابة 308 تعني: استلمت الجزء وأنتظر الباقي. */
  function putRange(url, blob, start, end, total, onProgress) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('PUT', url);
      x.timeout = 10 * 60 * 1000;
      if (end > start) x.setRequestHeader('Content-Range', 'bytes ' + start + '-' + (end - 1) + '/' + total);
      else x.setRequestHeader('Content-Range', 'bytes */' + total);
      if (x.upload && onProgress) x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(start + e.loaded); };
      x.onload = () => resolve({ status: x.status, text: x.responseText });
      x.onerror = () => reject(new Error('network'));
      x.ontimeout = () => reject(new Error('network'));
      x.send(end > start ? blob.slice(start, end) : null);
    });
  }

  async function putWithRetry(url, file, start, end, total, onProgress) {
    let last = null;
    for (let i = 0; i < 4; i++) {
      try { return await putRange(url, file, start, end, total, onProgress); }
      catch (e) { last = e; await sleep(800 * Math.pow(2, i)); }
    }
    throw last || new Error('network');
  }

  async function uploadOnce(file, formName, cfg) {
    const started = await uploadApi({
      action: 'start',
      formName: formName || '',
      questionId: cfg.questionId,
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      size: file.size
    });
    const total = file.size;
    const report = (n) => { if (cfg.onProgress) cfg.onProgress(Math.min(100, Math.floor((n / total) * 100))); };
    let offset = 0;
    let done = null;
    while (offset < total) {
      const end = Math.min(offset + UPLOAD_CHUNK, total);
      const r = await putWithRetry(started.uploadUrl, file, offset, end, total, report);
      if (r.status === 308) { offset = end; report(offset); continue; }
      if (r.status === 200 || r.status === 201) {
        try { done = JSON.parse(r.text); } catch (e) { done = null; }
        offset = total;
        break;
      }
      const err = new Error('فشل رفع الملف إلى التخزين (' + r.status + ').');
      err.fatal = r.status >= 400 && r.status < 500;
      throw err;
    }
    if (!done || !done.id) throw new Error('فشل رفع الملف.');
    report(total);
    const fin = await uploadApi({ action: 'finalize', formName: formName || '', questionId: cfg.questionId, fileId: done.id });
    return { fileId: fin.fileId, url: fin.url, name: fin.name || file.name };
  }

  /** رفع ملف إلى Google Drive مباشرة من المتصفح (محاولة ثانية كاملة عند فشل الشبكة) */
  async function uploadToDrive(file, formName, cfg) {
    if (DEMO) {
      await sleep(600);
      return { fileId: 'DEMO_FILE_ID', url: 'https://drive.google.com/file/d/DEMO_FILE_ID/view', name: file.name };
    }
    if (!APPS_SCRIPT_URL) throw new Error('رفع الملفات غير مفعّل بعد.');
    cfg = cfg || {};
    try {
      return await uploadOnce(file, formName, cfg);
    } catch (e) {
      if (e && e.fatal) throw e;
      await sleep(1500);
      return await uploadOnce(file, formName, cfg);
    }
  }

  /* ------------------------------------------------------------
     الحالة
     ------------------------------------------------------------ */

  const state = {
    settings: {},
    questions: [],
    index: 0,
    answers: new Map(),
    files: new Map(),
    submitting: false
  };

  /* ------------------------------------------------------------
     بيانات وضع المعاينة
     ------------------------------------------------------------ */

  const DEMO_SETTINGS = {
    is_open: true,
    form_title: 'استمارة التسجيل',
    form_subtitle: 'سؤال واحد في كل خطوة، أقل من دقيقة. املأ بياناتك بدقة وسنتواصل معك.',
    closed_message: 'نعتذر، استقبال البيانات متوقف مؤقتًا. يمكنك المحاولة لاحقًا.',
    phone_format: 'eg11',
    start_button_text: 'ابدأ الآن',
    thanks_message: 'شكرًا لك، وصلت بياناتك وتم حفظها.',
    footer_text: '',
    link_text: '',
    link_url: ''
  };

  const DEMO_QUESTIONS = [
    { id: 'q-name', field_key: 'full_name', label: 'الاسم الكامل', field_type: 'text', is_required: true, position: 0, options: [] },
    { id: 'q-phone', field_key: 'phone', label: 'رقم الهاتف', field_type: 'phone', is_required: true, position: 1, options: [] },
    { id: 'q-year', field_key: null, label: 'الفرقة الدراسية', field_type: 'select', is_required: true, position: 2, options: ['الفرقة الأولى', 'الفرقة الثانية', 'الفرقة الثالثة', 'الفرقة الرابعة'] },
    { id: 'q-dept', field_key: null, label: 'التخصص أو القسم', field_type: 'text', is_required: false, position: 3, options: [] },
    { id: 'q-teams', field_key: null, label: 'هل لديك حساب على Teams؟', field_type: 'select', is_required: false, position: 4, options: ['نعم', 'لا'] },
    { id: 'q-notes', field_key: null, label: 'ملاحظات إضافية', field_type: 'textarea', is_required: false, position: 5, options: [] },
    { id: 'q-file', field_key: null, label: 'صورة أو ملف يخصك', field_type: 'text', is_required: false, position: 6, options: ['__file__'], hint: 'صورة أو PDF حتى ١٥ ميجابايت' }
  ];

  const demoRows = [];

  const demoApi = {
    async getForm() {
      await sleep(400);
      return {
        settings: Object.assign({}, DEMO_SETTINGS),
        questions: DEMO_QUESTIONS.map((q) => Object.assign({}, q))
      };
    },
    async openForms() { return []; },
    async status() { return { accepting: true, reason: 'open' }; },
    async submit(payload) {
      await sleep(750);
      if (demoRows.some((r) => r.phone === payload.phone)) return { duplicate: true };
      demoRows.push(payload);
      return { ok: true };
    }
  };

  /* ------------------------------------------------------------
     طبقة Supabase
     ------------------------------------------------------------ */

  let sb = null;

  function client() {
    if (!sb) {
      sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
      });
    }
    return sb;
  }

  const liveApi = {
    async getForm() {
      const c = client();
      const formRes = await c.from('forms').select('*').eq('slug', SLUG).maybeSingle();
      if (formRes.error) throw formRes.error;
      if (!formRes.data) return { settings: null, questions: [] };

      const questionsRes = await c.from('form_questions')
        .select('id,field_key,label,field_type,is_required,position,options,hint,show_if')
        .eq('form_id', formRes.data.id)
        .eq('is_active', true)
        .order('position', { ascending: true });
      if (questionsRes.error) throw questionsRes.error;

      return { settings: formRes.data, questions: questionsRes.data || [] };
    },

    async openForms() {
      const { data, error } = await client().rpc('open_forms');
      if (error) throw error;
      return data || [];
    },

    async status() {
      const { data, error } = await client().rpc('form_status', { p_form: state.settings.id });
      if (error) throw error;
      return data || { accepting: true, reason: 'open' };
    },

    async receipt() {
      try {
        const { data, error } = await client().rpc('my_receipt', { p_form: state.settings.id, p_device: deviceId() });
        if (error) return null;
        return data || null;
      } catch (_) { return null; }
    },

    async submit(payload) {
      // المعرّف يُنشأ هنا ليُشتق منه رقم البطاقة الثابت (أول ٨ أحرف من UUID التسجيل)
      const subId = newUuid();
      const { error } = await client().from('submissions').insert({
        id: subId,
        form_id: state.settings.id,
        full_name: payload.full_name,
        phone: payload.phone,
        answers: payload.answers,
        device_id: payload.device_id || null
      });

      if (!error) return { ok: true, id: subId };
      const msg = String(error.message || '');
      if (/NAME_DUPLICATE|submissions_full_name_key/.test(msg)) return { duplicate: true, by: 'name' };
      if (/DEVICE_DUPLICATE/.test(msg)) return { duplicate: true, by: 'device' };
      if (/PHONE_DUPLICATE/.test(msg) || error.code === '23505') return { duplicate: true, by: 'phone' };
      if (/PHONE_FORMAT/.test(msg)) return { badPhone: true };
      if (error.code === '42501' || /row-level security|violates row-level/i.test(msg)) {
        return { closed: true };
      }
      throw error;
    }
  };

  const api = DEMO ? demoApi : liveApi;

  /* ------------------------------------------------------------
     العرض
     ------------------------------------------------------------ */

  const VIEWS = ['viewList', 'viewWelcome', 'viewLoading', 'viewClosed', 'viewDone', 'viewBlocked', 'viewError', 'viewForm'];

  /** منع التكرار من نفس الجهاز: ak_submitted_<form.id> في localStorage وكوكي */
  function submittedKey(id) { return 'ak_submitted_' + id; }

  function hasSubmittedMark(id) {
    const k = submittedKey(id);
    try { if (localStorage.getItem(k)) return true; } catch (_) { /* ignore */ }
    try { if (document.cookie.split('; ').some((c) => c.indexOf(k + '=') === 0)) return true; } catch (_) { /* ignore */ }
    return false;
  }

  function markSubmitted(id) {
    clearDraft(id);
    const k = submittedKey(id);
    try { localStorage.setItem(k, 'true'); } catch (_) { /* ignore */ }
    try { document.cookie = k + '=true; max-age=31536000; path=/; SameSite=Lax'; } catch (_) { /* ignore */ }
  }

  /* ---- مسودة الإجابات: ak_draft_<form.id> ---- */
  function draftKey(id) { return 'ak_draft_' + id; }
  function clearDraft(id) { try { localStorage.removeItem(draftKey(id)); } catch (_) { /* ignore */ } }
  function persistDraft(includeCurrent) {
    if (DEMO || !state.settings || !state.settings.id || state.done) return;
    const all = state.allQuestions || state.questions;
    const o = {};
    state.answers.forEach((v, k) => {
      const q = all.find((x) => x.id === k);
      if (!q || isFileQ(q)) return;
      if (String(v == null ? '' : v) !== '') o[k] = v;
    });
    const cur = state.questions[state.index];
    if (includeCurrent && cur && !isFileQ(cur)) {
      try { const v = readCurrent(cur); if (String(v == null ? '' : v) !== '') o[cur.id] = v; else delete o[cur.id]; } catch (_) { /* ignore */ }
    }
    try { localStorage.setItem(draftKey(state.settings.id), JSON.stringify({ a: o, q: cur ? cur.id : null, t: Date.now() })); } catch (_) { /* ignore */ }
  }
  let draftTimer = null;
  function persistDraftSoon() { clearTimeout(draftTimer); draftTimer = setTimeout(() => persistDraft(true), 250); }
  function restoreDraft() {
    if (DEMO || !state.settings || !state.settings.id) return false;
    let d = null;
    try { d = JSON.parse(localStorage.getItem(draftKey(state.settings.id)) || 'null'); } catch (_) { d = null; }
    if (!d || !d.a) return false;
    const all = state.allQuestions || state.questions;
    let n = 0;
    Object.keys(d.a).forEach((id) => { if (all.some((q) => q.id === id)) { state.answers.set(id, d.a[id]); n += 1; } });
    if (!n) return false;
    recomputeQuestions();
    let i = state.questions.findIndex((q) => q.id === d.q);
    if (i < 0) { i = state.questions.findIndex((q) => !state.answers.has(q.id)); }
    state.index = Math.max(0, i);
    return true;
  }

  /* ---- بطاقة الإيصال ---- */
  function newUuid() {
    try { if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID(); } catch (_) { /* ignore */ }
    const b = new Uint8Array(16);
    (window.crypto || window.msCrypto).getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  /** رقم البطاقة: أول ٨ أحرف من UUID التسجيل بأحرف كبيرة (ثابت لا يتغير) */
  function receiptCode(r) {
    if (r && r.id) return '#' + String(r.id).replace(/-/g, '').slice(0, 8).toUpperCase();
    return '#' + String((r && r.serial) || 0).padStart(4, '0'); // تسجيلات قديمة بلا معرّف محفوظ
  }
  function receiptKey(id) { return 'ak_receipt_' + id; }
  function readReceipt(id) { try { return JSON.parse(localStorage.getItem(receiptKey(id)) || 'null'); } catch (_) { return null; } }
  function saveReceipt(id, r) { try { localStorage.setItem(receiptKey(id), JSON.stringify(r)); } catch (_) { /* ignore */ } }
  function fmtReceiptDate(iso) {
    try { return new Date(iso).toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' }); } catch (_) { return String(iso || ''); }
  }
  function showReceipt(viewId, r) {
    const wrap = el('receiptWrap');
    if (!r || !wrap) { if (wrap) wrap.classList.add('hidden'); return; }
    const formName = (state.settings.form_title || '').trim() || state.settings.slug || '';
    el('rcForm').textContent = formName;
    el('rcName').textContent = r.name || '';
    el('rcSerial').textContent = receiptCode(r);
    el('rcDate').textContent = fmtReceiptDate(r.at);
    const host = el(viewId);
    const foot = host.querySelector('.card-foot');
    host.insertBefore(wrap, foot || null);
    wrap.classList.remove('hidden');
  }
  async function saveReceiptImage() {
    const btn = el('btnSaveReceipt');
    if (!window.html2canvas) { toast('تعذّر تحميل أداة الحفظ. تحقّق من الاتصال.', true); return; }
    btn.disabled = true;
    try {
      const canvas = await window.html2canvas(el('receiptCard'), { scale: 2, backgroundColor: '#FAF7F2', useCORS: true });
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'بطاقة-تسجيل-' + (el('rcSerial').textContent || '').replace('#', '') + '.png';
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast('تم حفظ البطاقة كصورة.');
    } catch (e) {
      console.error(e);
      toast('تعذّر حفظ البطاقة.', true);
    } finally { btn.disabled = false; }
  }

  async function prepareReceipt(info) {
    const id = state.settings.id;
    let r = null;
    const local = readReceipt(id);
    const got = await api.receipt();
    const subId = (info && info.id) || (got && got.id) || (local && local.id) || null;
    if (got && (got.serial || got.id)) r = { name: got.full_name || (info && info.name) || '', serial: got.serial, id: subId, at: got.created_at };
    else if (info && info.id) r = { name: info.name || '', id: info.id, at: (local && local.at) || new Date().toISOString() };
    if (r) saveReceipt(id, r);
    return r || local;
  }

  function clearSubmittedMark(id) {
    const k = submittedKey(id);
    try { localStorage.removeItem(k); } catch (_) { /* ignore */ }
    try { document.cookie = k + '=; max-age=0; path=/; SameSite=Lax'; } catch (_) { /* ignore */ }
  }

  /** هل سمح المدير لهذا الجهاز بالتسجيل مجددًا؟ (يُستهلك السماح عند أول فحص) */
  async function deviceReallowed(formId) {
    try {
      const r = await client().rpc('consume_device_allowance', { p_form: formId, p_device: deviceId() });
      return !r.error && r.data === true;
    } catch (_) { return false; }
  }

  function showBlocked() {
    const linkUrl = (state.settings.link_url || '').trim();
    const linkText = (state.settings.link_text || '').trim();
    const linkEl = el('blockedLink');
    if (/^https?:\/\//i.test(linkUrl) && linkText) {
      linkEl.href = linkUrl;
      linkEl.querySelector('span').textContent = linkText;
      linkEl.classList.remove('hidden');
    } else {
      linkEl.classList.add('hidden');
    }
    showView('viewBlocked');
    if (!DEMO) {
      const local = readReceipt(state.settings.id);
      showReceipt('viewBlocked', local);
      if (!local) prepareReceipt(null).then((r) => { if (r) showReceipt('viewBlocked', r); });
    }
  }

  function showView(id) {
    VIEWS.forEach((v) => el(v).classList.toggle('hidden', v !== id));
  }

  function applyBranding() {
    const title = (state.settings.form_title || CFG.SITE_TITLE || 'استمارة التسجيل').trim();
    const subtitle = (state.settings.form_subtitle || '').trim();

    document.title = 'عبدالله خميس — ' + title;
    el('formTitle').textContent = title;
    el('formSubtitle').textContent = subtitle;
    el('welcomeTitle').textContent = title;

    if (subtitle) {
      el('welcomeText').textContent = subtitle;
    }

    const startText = (state.settings.start_button_text || '').trim();
    if (startText) el('btnStartLabel').textContent = startText;

    const footerText = (state.settings.footer_text || '').trim();
    if (footerText) el('footerText').textContent = footerText;

    const linkUrl = (state.settings.link_url || '').trim();
    const linkText = (state.settings.link_text || '').trim();
    const linkEl = el('doneLink');
    if (/^https?:\/\//i.test(linkUrl) && linkText) {
      linkEl.href = linkUrl;
      linkEl.querySelector('span').textContent = linkText;
      linkEl.dataset.enabled = '1';
    } else {
      linkEl.dataset.enabled = '';
    }
  }

  const REASON_TEXT = {
    not_yet: 'الاستمارة لم تفتح بعد.',
    ended: 'انتهى موعد استقبال البيانات.',
    full: 'اكتمل العدد المطلوب، ولم يعد التسجيل متاحًا.'
  };

  function fmtWhen(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat('ar-EG', { dateStyle: 'full', timeStyle: 'short' }).format(d);
  }

  function showClosedFor(status) {
    const reason = status && status.reason;
    let text = REASON_TEXT[reason];
    if (reason === 'not_yet' && status.open_at) text += ' موعد الفتح: ' + fmtWhen(status.open_at) + '.';
    if (!text) text = (state.settings.closed_message || '').trim() || 'نعتذر، استقبال البيانات متوقف في الوقت الحالي.';
    el('closedMessage').textContent = text;
    showView('viewClosed');
  }

  function showClosed() {
    el('closedMessage').textContent =
      (state.settings.closed_message || '').trim() || 'نعتذر، استقبال البيانات متوقف في الوقت الحالي.';
    showView('viewClosed');
  }

  function showError(message) {
    el('errorText').textContent = message || 'حدث خطأ غير متوقع. حدّث الصفحة وحاول مرة أخرى.';
    showView('viewError');
  }

  /* ------------------------------------------------------------
     التخزين المحلي (منع التكرار من نفس الجهاز)
     ------------------------------------------------------------ */

  function readLocal() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function writeLocal(data) {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(data));
    } catch (_) { /* التصفح الخاص قد يمنع التخزين */ }
  }

  /* ------------------------------------------------------------
     بناء الحقول
     ------------------------------------------------------------ */

  function buildInput(question) {
    const type = question.field_type || 'text';
    let input;

    if (isFileQ(question)) return buildFileInput(question);

    if (window.QT && QT.isCustom(question)) {
      return QT.buildControl(question, {
        id: 'f_' + question.id,
        name: question.id,
        describedBy: 'err_' + question.id,
        value: state.answers.get(question.id) || ''
      });
    }

    if (type === 'textarea') {
      input = document.createElement('textarea');
      input.rows = 3;
      input.placeholder = 'اكتب إجابتك هنا';
    } else if (type === 'select') {
      input = document.createElement('select');
      const first = document.createElement('option');
      first.value = '';
      first.textContent = 'اختر من القائمة';
      input.appendChild(first);
      (question.options || []).forEach((opt) => {
        const o = document.createElement('option');
        o.value = opt;
        o.textContent = opt;
        input.appendChild(o);
      });
    } else {
      input = document.createElement('input');
      if (type === 'phone') {
        input.type = 'tel';
        input.inputMode = 'tel';
        input.autocomplete = 'tel';
        input.placeholder = phonePlaceholder();
        input.classList.add('is-ltr');
        input.maxLength = 16;
        input.dir = 'ltr';
      } else if (type === 'number') {
        input.type = 'number';
        input.inputMode = 'decimal';
        input.placeholder = 'اكتب رقمًا';
        input.classList.add('is-ltr');
      } else if (type === 'email') {
        input.type = 'email';
        input.autocomplete = 'email';
        input.placeholder = 'name@example.com';
        input.classList.add('is-ltr');
      } else {
        input.type = 'text';
        input.autocomplete = 'off';
        input.placeholder = 'اكتب إجابتك هنا';
      }
    }

    input.className = (input.className ? input.className + ' ' : '') + 'field-input';
    input.id = 'f_' + question.id;
    input.name = question.id;
    input.setAttribute('aria-describedby', 'err_' + question.id);
    input.value = state.answers.get(question.id) || '';

    const phName = String((state.settings && state.settings.name_placeholder) || '').trim();
    const phPhone = String((state.settings && state.settings.phone_placeholder) || '').trim();
    if (question.field_key === 'full_name' && phName) input.placeholder = phName;
    if (question.field_key === 'phone' && phPhone) input.placeholder = phPhone;

    return input;
  }

  function buildFileInput(question) {
    const maxMB = fileMaxMB(question);
    const types = fileTypes(question);
    const allowedExts = fileAllowedExts(types);
    const typesLabel = types.map((k) => FILE_TYPES[k].label).join('، ');
    const wrap = document.createElement('div');
    wrap.className = 'dropzone field-input';
    wrap.id = 'f_' + question.id;
    wrap.tabIndex = 0;
    wrap.setAttribute('role', 'button');
    wrap.setAttribute('aria-describedby', 'err_' + question.id);

    const input = document.createElement('input');
    input.type = 'file';
    input.accept = allowedExts.map((e) => '.' + e).join(',');
    input.className = 'dropzone-native';
    input.tabIndex = -1;

    const icon = document.createElement('div');
    icon.className = 'dropzone-ico';
    icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 16V5m0 0L8 9m4-4l4 4M4.5 15v3a1.5 1.5 0 001.5 1.5h12a1.5 1.5 0 001.5-1.5v-3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const title = document.createElement('div');
    title.className = 'dropzone-title';
    title.textContent = 'اسحب الملف وأفلته هنا، أو اضغط للاختيار';
    const sub = document.createElement('div');
    sub.className = 'dropzone-sub';
    sub.textContent = typesLabel + ' · الحد الأقصى ' + toArabicDigits(maxMB) + ' ميجابايت';
    const chosen = document.createElement('div');
    chosen.className = 'dropzone-file hidden';

    wrap.appendChild(input);
    wrap.appendChild(icon);
    wrap.appendChild(title);
    wrap.appendChild(sub);
    wrap.appendChild(chosen);

    const show = () => {
      const f = state.files.get(question.id);
      chosen.classList.toggle('hidden', !f);
      wrap.classList.toggle('has-file', Boolean(f));
      if (f) chosen.textContent = '✓ \u2068' + f.name + '\u2069 · ' + fmtSize(f.size);
    };

    const setFile = (f) => {
      if (!f) return;
      if (allowedExts.indexOf(fileExt(f.name)) === -1) {
        state.files.delete(question.id);
        show();
        showFieldError(question, 'نوع الملف غير مسموح. المسموح: ' + typesLabel + '.');
        return;
      }
      if (f.size > maxMB * 1048576) {
        state.files.delete(question.id);
        show();
        showFieldError(question, 'حجم الملف أكبر من ' + toArabicDigits(maxMB) + ' ميجابايت. اختر ملفًا أصغر.');
        return;
      }
      state.files.set(question.id, f);
      clearError();
      show();
    };

    input.addEventListener('change', () => setFile(input.files && input.files[0]));
    wrap.addEventListener('click', (e) => { if (e.target !== input) input.click(); });
    wrap.addEventListener('keydown', (e) => {
      if (e.key === ' ') { e.preventDefault(); input.click(); }
    });
    ['dragenter', 'dragover'].forEach((ev) => wrap.addEventListener(ev, (e) => { e.preventDefault(); wrap.classList.add('is-drag'); }));
    ['dragleave', 'drop'].forEach((ev) => wrap.addEventListener(ev, (e) => { e.preventDefault(); wrap.classList.remove('is-drag'); }));
    wrap.addEventListener('drop', (e) => setFile(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]));
    show();
    return wrap;
  }

  function currentInput() {
    return el('stepsHost').querySelector('.field-input');
  }

  function readCurrent(question) {
    if (isFileQ(question)) {
      const f = state.files.get(question.id);
      return f ? f.name : '';
    }
    const input = currentInput();
    if (!input) return '';
    return String(input.value || '').trim();
  }

  function clearError() {
    const field = el('stepsHost').querySelector('.field');
    if (field) field.classList.remove('has-error');
  }

  function showFieldError(question, message) {
    const field = el('stepsHost').querySelector('.field');
    const err = el('err_' + question.id);
    if (field) field.classList.add('has-error');
    if (err) err.textContent = message;
    const input = currentInput();
    if (input) input.focus({ preventScroll: true });
  }

  /* ------------------------------------------------------------
     التحقق
     ------------------------------------------------------------ */

  function validate(question, value) {
    const type = question.field_type || 'text';

    if (question.is_required && !value) {
      showFieldError(question, 'هذا الحقل مطلوب، من فضلك اكتب إجابتك.');
      return false;
    }

    if (!value) return true;

    if (question.field_key === 'full_name') {
      const rawName = String(value).trim();
      const parts = rawName.split(/\s+/).filter(Boolean);
      if (!parts.every((w) => ARABIC_WORD.test(w))) {
        showFieldError(question, 'اكتب الاسم بالحروف العربية فقط، من غير أرقام أو حروف إنجليزية.');
        return false;
      }
      if (parts.length !== 4) {
        showFieldError(question, 'اكتب الاسم رباعيًا: أربعة أسماء (الاسم الأول، واسم الأب، والجد، والعائلة).');
        return false;
      }
    }

    if (type === 'phone') {
      const rawPhone = String(value).trim();
      if (hasArabicDigits(rawPhone)) {
        showFieldError(question, 'اكتب رقم الهاتف بالأرقام الإنجليزية فقط (0-9).');
        return false;
      }
      if (!isValidPhone(normalizePhone(rawPhone))) {
        showFieldError(question, phoneErrorText());
        return false;
      }
    }

    if (type === 'number' && Number.isNaN(Number(toLatinDigits(value)))) {
      showFieldError(question, 'من فضلك اكتب رقمًا صحيحًا.');
      return false;
    }

    if (type === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(value)) {
      showFieldError(question, 'صيغة البريد الإلكتروني غير صحيحة.');
      return false;
    }

    if (window.QT) {
      const qtErr = QT.check(question, value);
      if (qtErr) {
        showFieldError(question, qtErr);
        return false;
      }
    }

    return true;
  }

  /* ------------------------------------------------------------
     رسم الخطوة
     ------------------------------------------------------------ */

  function updateProgress() {
    const total = state.questions.length;
    const i = state.index;
    const pct = Math.round(((i + 1) / total) * 100);

    el('progressFill').style.width = pct + '%';
    el('stepLabel').innerHTML = 'السؤال <b>' + toArabicDigits(i + 1) + '</b> من ' + toArabicDigits(total);
    el('progressPct').textContent = toArabicDigits(pct) + '٪';

    const dots = el('progressDots');
    dots.innerHTML = '';
    for (let d = 0; d < total; d++) {
      const span = document.createElement('span');
      if (d < i) span.className = 'is-done';
      else if (d === i) span.className = 'is-active';
      dots.appendChild(span);
    }

    el('btnPrev').style.visibility = i === 0 ? 'hidden' : 'visible';
    el('btnNextLabel').textContent = i === total - 1 ? 'إرسال البيانات' : 'التالي';
    el('formIntro').classList.toggle('is-hidden', i > 0);
  }

  function renderStep(direction) {
    const question = state.questions[state.index];
    const host = el('stepsHost');
    host.innerHTML = '';

    const step = document.createElement('div');
    step.className = 'step' + (direction < 0 ? ' from-back' : '');

    const label = document.createElement('label');
    label.className = 'step-label';
    label.htmlFor = 'f_' + question.id;
    label.appendChild(document.createTextNode(question.label || 'سؤال'));

    const flag = document.createElement('span');
    if (question.is_required) {
      flag.className = 'req';
      flag.textContent = '*';
    } else {
      flag.className = 'opt';
      flag.textContent = 'اختياري';
    }
    label.appendChild(flag);
    step.appendChild(label);

    if (question.hint && String(question.hint).trim()) {
      const hintEl = document.createElement('p');
      hintEl.className = 'step-hint';
      hintEl.textContent = question.hint;
      step.appendChild(hintEl);
    }

    const field = document.createElement('div');
    field.className = 'field';

    const input = buildInput(question);
    field.appendChild(input);

    const err = document.createElement('p');
    err.className = 'field-error';
    err.id = 'err_' + question.id;
    field.appendChild(err);

    step.appendChild(field);

    const type = question.field_type || 'text';
    const qk = window.QT ? QT.kind(question) : type;
    if (['textarea', 'select', 'radio', 'checkbox', 'rating', 'scale', 'file'].indexOf(qk) === -1) {
      const hint = document.createElement('div');
      hint.className = 'enter-hint';
      const kbd = document.createElement('kbd');
      kbd.textContent = 'Enter';
      hint.appendChild(kbd);
      hint.appendChild(document.createTextNode('للمتابعة'));
      step.appendChild(hint);
    }

    host.appendChild(step);
    updateProgress();

    setTimeout(() => {
      const first = currentInput();
      if (first && window.innerWidth > 900) first.focus({ preventScroll: true });
    }, 140);
  }

  /* ------------------------------------------------------------
     التنقل والإرسال
     ------------------------------------------------------------ */

  function startForm() {
    state.index = 0;
    const restored = restoreDraft();
    showView('viewForm');
    renderStep(1);
    if (restored) toast('تم استرجاع إجاباتك المحفوظة. أكمل من حيث توقفت.');
  }

  function setBusy(busy) {
    state.submitting = busy;
    const btn = el('btnNext');
    btn.disabled = busy;
    el('btnPrev').disabled = busy;

    if (busy) {
      btn.innerHTML = '<span class="spin"></span><span>جارٍ الإرسال…</span>';
    } else {
      btn.innerHTML = '<span id="btnNextLabel">' + (state.index === state.questions.length - 1 ? 'إرسال البيانات' : 'التالي') + '</span>' +
        '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="M14 6l-6 6 6 6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      updateProgress();
    }
  }

  async function goNext() {
    if (state.submitting) return;

    const question = state.questions[state.index];
    const value = readCurrent(question);

    if (!validate(question, value)) return;

    const type = question.field_type || 'text';
    const clean = type === 'phone' ? normalizePhone(value) : (window.QT ? QT.normalize(question, value) : value);
    state.answers.set(question.id, clean);
    recomputeQuestions();

    if (state.index < state.questions.length - 1) {
      state.index += 1;
      persistDraft(false);
      renderStep(1);
    } else {
      await submitAll();
    }
  }

  function goPrev() {
    if (state.submitting || state.index === 0) return;
    const question = state.questions[state.index];
    state.answers.set(question.id, readCurrent(question));
    recomputeQuestions();
    state.index -= 1;
    persistDraft(false);
    renderStep(-1);
  }

  function systemQuestion(key) {
    return state.questions.find((q) => q.field_key === key);
  }

  /** ظهور مشروط: السؤال يتبع إجابة سؤال سابق (يُتجاهل الشرط إن كان المصدر لاحقًا أو محذوفًا) */
  function isShown(q, all) {
    const c = q.show_if;
    if (!c || !c.q) return true;
    const si = all.findIndex((x) => x.id === c.q);
    const mi = all.findIndex((x) => x.id === q.id);
    if (si < 0 || si >= mi) return true;
    const src = all[si];
    if (!isShown(src, all)) return false;
    const raw = String(state.answers.get(src.id) || '').trim();
    const op = c.op || 'eq';
    if (op === 'filled') return raw !== '';
    const want = String(c.v == null ? '' : c.v).trim();
    const vals = (window.QT && QT.kind(src) === 'checkbox') ? QT.splitMulti(raw) : [raw];
    const hit = vals.some((x) => String(x).trim() === want);
    return op === 'neq' ? !hit : hit;
  }

  function recomputeQuestions() {
    const all = state.allQuestions || state.questions;
    state.questions = all.filter((q) => isShown(q, all));
  }

  async function submitAll() {
    if (state.submitting) return;

    const nameQ = systemQuestion('full_name') || state.questions[0];
    const phoneQ = (state.settings && state.settings.hide_phone) ? null : (systemQuestion('phone') || state.questions[1] || state.questions[0]);

    const fullName = String(state.answers.get(nameQ && nameQ.id) || '').trim();
    const phone = normalizePhone(state.answers.get(phoneQ && phoneQ.id) || '');

    const answers = state.questions
      .filter((q) => q.id !== (nameQ && nameQ.id) && q.id !== (phoneQ && phoneQ.id))
      .map((q) => ({ id: q.id, label: q.label || '', value: String(state.answers.get(q.id) || '') }))
      .filter((a) => a.value !== '');

    setBusy(true);

    try {
      // رفع الملفات إلى Google Drive قبل حفظ الإجابات
      for (const a of answers) {
        const q = state.questions.find((x) => x.id === a.id);
        const f = isFileQ(q) ? state.files.get(q.id) : null;
        if (!f) { if (isFileQ(q)) a.value = ''; continue; }
        const btnLabel = el('btnNext').querySelector('span:last-child');
        btnLabel.textContent = 'جارٍ رفع الملف…';
        try {
          const up = await uploadToDrive(f, state.settings.slug, {
            maxMB: fileMaxMB(q),
            types: fileTypes(q),
            questionId: q.id,
            onProgress: (pct) => { btnLabel.textContent = 'جارٍ رفع الملف… ' + toArabicDigits(pct) + '٪'; }
          });
          a.value = up.url;
          a.file = { id: up.fileId, url: up.url, name: up.name, type: f.type || '' };
        } catch (upErr) {
          console.error(upErr);
          setBusy(false);
          toast('تعذّر رفع الملف: ' + (upErr.message || 'خطأ غير معروف') + '. حاول مرة أخرى.', true);
          return;
        }
      }
      for (let i = answers.length - 1; i >= 0; i--) if (answers[i].value === '') answers.splice(i, 1);

      const res = await api.submit({ full_name: fullName, phone, answers, device_id: DEMO ? null : deviceId() });

      if (res.duplicate) {
        setBusy(false);
        const key = res.by === 'name' ? 'full_name' : (res.by === 'phone' ? 'phone' : null);
        if (key) {
          const q = systemQuestion(key);
          state.index = Math.max(0, state.questions.findIndex((x) => q && x.id === q.id));
          renderStep(-1);
          showFieldError(state.questions[state.index], key === 'phone'
            ? 'هذا الرقم مسجّل لدينا بالفعل. لا يمكن التسجيل برقم مكرر.'
            : 'هذا الاسم مسجّل لدينا بالفعل. لا يمكن التسجيل باسم مكرر.');
        } else {
          if (!DEMO) markSubmitted(state.settings.id);
          showDone({ name: fullName }, true);
        }
        return;
      }

      if (res.badPhone) {
        setBusy(false);
        state.index = Math.max(0, state.questions.findIndex((q) => q.id === (phoneQ && phoneQ.id)));
        renderStep(-1);
        showFieldError(state.questions[state.index], phoneErrorText());
        return;
      }

      if (res.closed) {
        setBusy(false);
        let status = null;
        try { status = await api.status(); } catch (_) { /* ignore */ }
        showClosedFor(status);
        return;
      }

      if (!DEMO) markSubmitted(state.settings.id);
      showDone({ name: fullName, id: res.id || null }, false);
    } catch (error) {
      console.error(error);
      setBusy(false);
      toast('تعذّر إرسال البيانات. تحقّق من الاتصال ثم حاول مرة أخرى.', true);
    }
  }

  function showDone(info, already) {
    el('doneTitle').textContent = already ? 'تم تسجيل بياناتك مسبقًا' : 'تم تسجيل بياناتك بنجاح';
    el('doneText').textContent = already
      ? 'هذا الرقم أو هذا الجهاز مسجّل لدينا بالفعل، ولا حاجة لإرسال البيانات مرة أخرى.'
      : ((state.settings.thanks_message || '').trim() || 'شكرًا لك، وصلت بياناتك وتم حفظها.');
    const linkEl = el('doneLink');
    linkEl.classList.toggle('hidden', already || !linkEl.dataset.enabled);
    el('donePill').textContent = (info && info.name) ? info.name : '';

    const foot = el('viewDone').querySelector('.card-foot');
    if (foot) {
      foot.textContent = DEMO ? 'وضع المعاينة: لم تُحفظ البيانات فعليًا' : 'يمكنك إغلاق الصفحة الآن';
    }

    showView('viewDone');
    state.done = true;
    if (!DEMO) {
      const local = readReceipt(state.settings.id);
      if (already && local) showReceipt('viewDone', local);
      else {
        const wrap = el('receiptWrap'); if (wrap) wrap.classList.add('hidden');
        prepareReceipt(info).then((r) => { if (r) showReceipt('viewDone', r); });
      }
    }
  }

  /* ------------------------------------------------------------
     تنبيه صغير
     ------------------------------------------------------------ */

  let toastTimer = null;

  function toast(message, isError) {
    const box = el('toast');
    box.textContent = message;
    box.classList.toggle('is-error', Boolean(isError));
    box.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => box.classList.remove('is-visible'), 4200);
  }

  /* ------------------------------------------------------------
     التشغيل
     ------------------------------------------------------------ */

  async function showFormList() {
    document.title = 'عبدالله خميس — الاستمارات';
    const forms = await api.openForms();
    const host = el('listHost');
    host.textContent = '';
    if (!forms.length) {
      el('closedMessage').textContent = 'أهلًا بك. لا توجد استمارات مفتوحة حاليًا، يمكنك العودة لاحقًا.';
      showView('viewClosed');
      return;
    }
    forms.forEach((f) => {
      const a = document.createElement('a');
      a.className = 'form-link-card';
      a.href = './?f=' + encodeURIComponent(f.slug);
      const t = document.createElement('b');
      t.textContent = f.form_title || f.slug;
      a.appendChild(t);
      if (f.form_subtitle) {
        const d = document.createElement('span');
        d.textContent = f.form_subtitle;
        a.appendChild(d);
      }
      host.appendChild(a);
    });
    showView('viewList');
  }

  async function boot() {
    if (DEMO) {
      document.body.classList.add('has-banner');
      el('demoBanner').classList.remove('hidden');
      el('demoBannerText').textContent = FORCE_DEMO
        ? 'وضع المعاينة — بيانات وهمية، ولن يُحفظ أي شيء'
        : 'وضع المعاينة — لم تُربط قاعدة البيانات بعد، ولن يُحفظ أي شيء';
    }

    showView('viewLoading');

    try {
      if (!DEMO && !SLUG) {
        await showFormList();
        return;
      }

      const form = await api.getForm();
      if (!form.settings) {
        showError('هذا الرابط غير صحيح أو أن الفورم لم يعد موجودًا.');
        return;
      }

      state.settings = form.settings || {};
      state.questions = (form.questions || [])
        .slice()
        .sort((a, b) => (a.position || 0) - (b.position || 0));
      if (state.settings.hide_phone) state.questions = state.questions.filter((q) => q.field_key !== 'phone');
      state.allQuestions = state.questions.slice();
      recomputeQuestions();

      applyBranding();

      if (!DEMO && state.settings.block_dup_device !== false && hasSubmittedMark(state.settings.id)) {
        if (await deviceReallowed(state.settings.id)) {
          clearSubmittedMark(state.settings.id);
        } else {
          showBlocked();
          return;
        }
      }

      const status = await api.status();
      if (status && status.accepting === false) {
        showClosedFor(status);
        return;
      }

      if (!state.questions.length) {
        showError('لم تُضف أي أسئلة إلى الاستمارة بعد.');
        return;
      }

      const count = state.questions.length;
      el('welcomeMetaCount').textContent = toArabicDigits(count) + (count === 1 ? ' سؤال' : count === 2 ? ' سؤالان' : count <= 10 ? ' أسئلة' : ' سؤالًا');

      state.index = 0;
      showView('viewWelcome');
    } catch (error) {
      console.error(error);
      showError('تعذّر الاتصال بقاعدة البيانات. حدّث الصفحة وحاول مرة أخرى.');
    }
  }

  /* ------------------------------------------------------------
     الأحداث
     ------------------------------------------------------------ */

  el('btnNext').addEventListener('click', goNext);
  el('btnPrev').addEventListener('click', goPrev);
  el('btnRetry').addEventListener('click', boot);
  el('btnStart').addEventListener('click', startForm);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (!el('viewForm').classList.contains('hidden')) { event.preventDefault(); goPrev(); }
      return;
    }
    if (event.key !== 'Enter') return;
    if (el('viewForm').classList.contains('hidden')) return;
    const target = event.target;
    if (target && target.tagName === 'TEXTAREA') return;
    event.preventDefault();
    goNext();
  });

  el('stepsHost').addEventListener('input', () => { clearError(); persistDraftSoon(); });
  el('stepsHost').addEventListener('change', () => { clearError(); persistDraftSoon(); });
  el('btnSaveReceipt').addEventListener('click', saveReceiptImage);

  boot();
})();

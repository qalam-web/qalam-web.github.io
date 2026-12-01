/* qtypes.js — أنواع الأسئلة المشتركة بين صفحة الزوار (app.js) ولوحة التحكم (admin.js)
   الترميز متوافق مع قيد قاعدة البيانات على field_type:
   - الأنواع القديمة تبقى كما هي (text, textarea, number, phone, email, select).
   - الأنواع الجديدة تُحفظ بنوع قديم مسموح + علامة في أول عنصر من options: __t:<النوع>[:<رقم>]
   - سؤال الملف يبقى كما هو: __file__[:الحجم[:الأنواع]] */
(function (g) {
  'use strict';

  var AR = '٠١٢٣٤٥٦٧٨٩';
  var FA = '۰۱۲۳۴۵۶۷۸۹';
  function toAr(v) { return String(v == null ? '' : v).replace(/[0-9]/g, function (d) { return AR[Number(d)]; }); }
  function toLat(v) {
    return String(v == null ? '' : v)
      .replace(/[٠-٩]/g, function (d) { return String(AR.indexOf(d)); })
      .replace(/[۰-۹]/g, function (d) { return String(FA.indexOf(d)); });
  }

  var FILE_RE = /^__file__(?::(\d{1,3}))?(?::([a-z,]*))?$/;
  var MARK_RE = /^__t:([a-z]+)(?::(\d{1,5}))?$/;
  var MARK_KINDS = ['radio', 'checkbox', 'rating', 'scale', 'date', 'time', 'url', 'textarea'];
  var OPTION_KINDS = ['select', 'radio', 'checkbox'];
  var SEP = ', ';
  var SEARCH_MIN = 8;

  var LABELS = {
    text: 'نص قصير',
    textarea: 'نص طويل',
    number: 'رقم',
    email: 'بريد إلكتروني',
    radio: 'اختيار واحد (بطاقات)',
    select: 'قائمة منسدلة (مع بحث)',
    checkbox: 'اختيارات متعددة',
    rating: 'تقييم بالنجوم (١ إلى ٥)',
    scale: 'مقياس رقمي (١ إلى ١٠)',
    date: 'تاريخ',
    time: 'وقت',
    url: 'رابط (URL)',
    file: 'ملف (يُرفع إلى Google Drive)',
    phone: 'رقم هاتف'
  };

  function opt0(q) { var o = q && q.options; return Array.isArray(o) && o.length ? String(o[0]) : ''; }
  function marker(q) {
    var m = opt0(q).match(MARK_RE);
    return m && MARK_KINDS.indexOf(m[1]) !== -1 ? { kind: m[1], n: m[2] ? Number(m[2]) : 0 } : null;
  }
  function kind(q) {
    if (!q) return 'text';
    if (FILE_RE.test(opt0(q))) return 'file';
    var mk = marker(q);
    if (mk) return mk.kind;
    return q.field_type || 'text';
  }
  function options(q) {
    var arr = Array.isArray(q && q.options) ? q.options.map(String) : [];
    if (arr.length && (FILE_RE.test(arr[0]) || marker(q))) arr = arr.slice(1);
    return arr.filter(function (s) { return s !== ''; });
  }
  function maxLen(q) { var mk = marker(q); return mk && mk.kind === 'textarea' ? mk.n : 0; }
  function hasOptions(k) { return OPTION_KINDS.indexOf(k) !== -1; }

  /** يحوّل (النوع + الإعدادات) إلى الحقول التي تُحفظ في قاعدة البيانات */
  function encode(k, cfg) {
    cfg = cfg || {};
    var opts = (cfg.options || []).map(function (s) { return String(s).trim(); }).filter(Boolean);
    switch (k) {
      case 'text': case 'number': case 'email': case 'phone':
        return { field_type: k, options: [] };
      case 'textarea':
        return { field_type: 'textarea', options: cfg.maxLen ? ['__t:textarea:' + cfg.maxLen] : [] };
      case 'select':
        return { field_type: 'select', options: opts };
      case 'radio': case 'checkbox':
        return { field_type: 'select', options: ['__t:' + k].concat(opts) };
      case 'rating': case 'scale': case 'date': case 'time': case 'url':
        return { field_type: 'text', options: ['__t:' + k] };
      case 'file':
        return { field_type: 'text', options: [cfg.fileOpt || '__file__'] };
    }
    return { field_type: 'text', options: [] };
  }

  function splitMulti(v) {
    var s = String(v == null ? '' : v).trim();
    return s ? s.split(/\s*,\s*/).filter(Boolean) : [];
  }

  function stars(n, total) {
    var s = '';
    for (var i = 1; i <= total; i++) s += i <= n ? '★' : '☆';
    return s;
  }

  function normalize(q, v) {
    v = String(v == null ? '' : v).trim();
    if (!v) return '';
    var k = kind(q);
    if (k === 'url' && !/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) v = 'https://' + v;
    if (k === 'rating' || k === 'scale') v = toLat(v);
    return v;
  }

  /** رسالة خطأ بالعربية أو نص فارغ إن كانت القيمة سليمة (القيمة غير فارغة) */
  function check(q, v) {
    var k = kind(q);
    v = String(v == null ? '' : v).trim();
    if (!v) return '';
    var opts = options(q);
    if (k === 'url') {
      var u;
      try { u = new URL(normalize(q, v)); } catch (e) { u = null; }
      if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:') || u.hostname.indexOf('.') === -1 || /\s/.test(v)) {
        return 'الرابط غير صحيح. مثال: https://example.com';
      }
    } else if (k === 'date') {
      var m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      var d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
      if (!m || !d || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3]) || Number(m[1]) < 1900 || Number(m[1]) > 2100) {
        return 'اختر تاريخًا صحيحًا.';
      }
    } else if (k === 'time') {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) return 'اختر وقتًا صحيحًا.';
    } else if (k === 'rating') {
      if (!/^[1-5]$/.test(toLat(v))) return 'اختر تقييمًا من ١ إلى ٥ نجوم.';
    } else if (k === 'scale') {
      if (!/^([1-9]|10)$/.test(toLat(v))) return 'اختر رقمًا من ١ إلى ١٠.';
    } else if (k === 'radio' || k === 'select') {
      if (opts.length && opts.indexOf(v) === -1) return 'اختر إجابة من الخيارات المتاحة.';
    } else if (k === 'checkbox') {
      var bad = splitMulti(v).some(function (x) { return opts.indexOf(x) === -1; });
      if (opts.length && bad) return 'اختر من الخيارات المتاحة فقط.';
    } else if (k === 'textarea') {
      var mx = maxLen(q);
      if (mx && v.length > mx) return 'الحد الأقصى ' + toAr(mx) + ' حرفًا.';
    }
    return '';
  }

  /** نص عادي للإجابة (Excel والطباعة) */
  function plain(q, v) {
    v = String(v == null ? '' : v);
    if (!q || !v) return v;
    var k = kind(q);
    if (k === 'rating') { var n = Number(toLat(v)); return n >= 1 && n <= 5 ? stars(n, 5) + ' (' + n + ' من 5)' : v; }
    if (k === 'scale') { var s = Number(toLat(v)); return s >= 1 && s <= 10 ? s + ' من 10' : v; }
    if (k === 'checkbox') return splitMulti(v).join(SEP);
    return v;
  }

  /** عنصر DOM منسّق للجدول والمعاينة (أو null ليُعرض النص العادي) */
  function node(q, v) {
    v = String(v == null ? '' : v);
    if (!q || !v) return null;
    var k = kind(q);
    var el;
    if (k === 'rating') {
      var n = Number(toLat(v));
      if (!(n >= 1 && n <= 5)) return null;
      el = document.createElement('span');
      el.className = 'qt-show-rating';
      el.title = n + ' من 5';
      var st = document.createElement('span');
      st.className = 'qt-show-stars';
      st.setAttribute('dir', 'ltr');
      for (var i = 1; i <= 5; i++) {
        var one = document.createElement('i');
        one.textContent = '★';
        if (i > n) one.className = 'off';
        st.appendChild(one);
      }
      var num = document.createElement('b');
      num.textContent = toAr(n) + '/٥';
      el.appendChild(st);
      el.appendChild(num);
      return el;
    }
    if (k === 'scale') {
      var s = Number(toLat(v));
      if (!(s >= 1 && s <= 10)) return null;
      el = document.createElement('span');
      el.className = 'qt-show-scale';
      el.title = s + ' من 10';
      var bar = document.createElement('span');
      bar.className = 'qt-show-bar';
      var fill = document.createElement('span');
      fill.style.width = (s * 10) + '%';
      bar.appendChild(fill);
      var t = document.createElement('b');
      t.textContent = toAr(s) + '/١٠';
      el.appendChild(t);
      el.appendChild(bar);
      return el;
    }
    if (k === 'checkbox') {
      var items = splitMulti(v);
      if (!items.length) return null;
      el = document.createElement('span');
      el.className = 'qt-show-chips';
      items.forEach(function (x) {
        var c = document.createElement('span');
        c.textContent = x;
        el.appendChild(c);
      });
      return el;
    }
    if (k === 'url') {
      var a = document.createElement('a');
      a.className = 'qt-show-link';
      a.href = /^https?:\/\//i.test(v) ? v : '#';
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.dir = 'ltr';
      a.textContent = v;
      return a;
    }
    return null;
  }

  function norm(s) {
    return String(s || '').toLowerCase()
      .replace(/[\u064B-\u0652\u0640]/g, '')
      .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
  }

  function mk(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function defineValue(wrap, get, set) {
    Object.defineProperty(wrap, 'value', { get: get, set: set, configurable: true });
  }

  function fire(wrap) {
    wrap.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /* ---------------- عناصر الإدخال ---------------- */

  function ctlCards(q, multi, o) {
    var opts = options(q);
    var wrap = mk('div', 'field-input qt-ctl qt-cards' + (multi ? ' is-multi' : ''));
    wrap.setAttribute('role', multi ? 'group' : 'radiogroup');
    wrap.tabIndex = -1;
    var sel = [];
    var btns = [];
    function paint() {
      btns.forEach(function (b) {
        var on = sel.indexOf(b.__v) !== -1;
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        b.tabIndex = multi || on || (!sel.length && b === btns[0]) ? 0 : -1;
      });
    }
    opts.forEach(function (text) {
      var b = mk('button', 'qt-card');
      b.type = 'button';
      b.__v = text;
      b.setAttribute('role', multi ? 'checkbox' : 'radio');
      b.appendChild(mk('span', 'qt-card-mark'));
      b.appendChild(mk('span', 'qt-card-text', text));
      b.addEventListener('click', function () {
        var i = sel.indexOf(text);
        if (multi) { if (i === -1) sel.push(text); else sel.splice(i, 1); }
        else sel = (i === -1) ? [text] : sel;
        paint();
        fire(wrap);
      });
      if (!multi) {
        b.addEventListener('keydown', function (e) {
          var k = e.key;
          if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].indexOf(k) === -1) return;
          e.preventDefault();
          e.stopPropagation();
          var i = btns.indexOf(b);
          var step = (k === 'ArrowDown' || k === 'ArrowLeft') ? 1 : -1;
          var nb = btns[(i + step + btns.length) % btns.length];
          nb.click();
          nb.focus();
        });
      }
      btns.push(b);
      wrap.appendChild(b);
    });
    defineValue(wrap, function () {
      return btns.filter(function (b) { return sel.indexOf(b.__v) !== -1; }).map(function (b) { return b.__v; }).join(SEP);
    }, function (v) {
      sel = multi ? splitMulti(v) : (v ? [String(v)] : []);
      paint();
    });
    if (o && o.value) wrap.value = o.value;
    paint();
    return wrap;
  }

  function ctlRating(q, o) {
    var wrap = mk('div', 'field-input qt-ctl qt-rating');
    wrap.setAttribute('role', 'radiogroup');
    wrap.setAttribute('dir', 'ltr');
    wrap.tabIndex = -1;
    var val = 0;
    var btns = [];
    var hint = mk('div', 'qt-rating-hint');
    var row = mk('div', 'qt-rating-row');
    function paint(hover) {
      var upTo = hover || val;
      btns.forEach(function (b, i) {
        b.classList.toggle('is-on', i + 1 <= upTo);
        b.setAttribute('aria-checked', i + 1 === val ? 'true' : 'false');
      });
      hint.textContent = val ? toAr(val) + ' من ٥' : 'اضغط على النجمة';
    }
    for (var i = 1; i <= 5; i++) {
      (function (n) {
        var b = mk('button', 'qt-star', '★');
        b.type = 'button';
        b.setAttribute('role', 'radio');
        b.setAttribute('aria-label', n + ' من 5');
        b.addEventListener('click', function () { val = (val === n) ? 0 : n; paint(); fire(wrap); });
        b.addEventListener('mouseenter', function () { paint(n); });
        b.addEventListener('mouseleave', function () { paint(); });
        b.addEventListener('keydown', function (e) {
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault();
            e.stopPropagation();
            var nn = Math.min(5, Math.max(1, n + (e.key === 'ArrowRight' ? 1 : -1)));
            val = nn; paint(); fire(wrap); btns[nn - 1].focus();
          }
        });
        btns.push(b);
        row.appendChild(b);
      })(i);
    }
    wrap.appendChild(row);
    wrap.appendChild(hint);
    defineValue(wrap, function () { return val ? String(val) : ''; }, function (v) {
      var n = Number(toLat(v));
      val = n >= 1 && n <= 5 ? n : 0;
      paint();
    });
    if (o && o.value) wrap.value = o.value;
    paint();
    return wrap;
  }

  function ctlScale(q, o) {
    var wrap = mk('div', 'field-input qt-ctl qt-scale');
    wrap.setAttribute('role', 'radiogroup');
    wrap.tabIndex = -1;
    var val = 0;
    var btns = [];
    var grid = mk('div', 'qt-scale-grid');
    function paint() {
      btns.forEach(function (b, i) {
        b.classList.toggle('is-on', i + 1 === val);
        b.setAttribute('aria-checked', i + 1 === val ? 'true' : 'false');
      });
    }
    for (var i = 1; i <= 10; i++) {
      (function (n) {
        var b = mk('button', 'qt-num', toAr(n));
        b.type = 'button';
        b.setAttribute('role', 'radio');
        b.setAttribute('aria-label', String(n));
        b.addEventListener('click', function () { val = (val === n) ? 0 : n; paint(); fire(wrap); });
        btns.push(b);
        grid.appendChild(b);
      })(i);
    }
    wrap.appendChild(grid);
    var ends = mk('div', 'qt-scale-ends');
    ends.appendChild(mk('span', null, '١ = الأقل'));
    ends.appendChild(mk('span', null, '١٠ = الأعلى'));
    wrap.appendChild(ends);
    defineValue(wrap, function () { return val ? String(val) : ''; }, function (v) {
      var n = Number(toLat(v));
      val = n >= 1 && n <= 10 ? n : 0;
      paint();
    });
    if (o && o.value) wrap.value = o.value;
    paint();
    return wrap;
  }

  function ctlCombo(q, o) {
    var opts = options(q);
    var wrap = mk('div', 'field-input qt-ctl qt-combo');
    wrap.tabIndex = -1;
    var val = '';
    var open = false;
    var hi = -1;
    var shown = [];

    var btn = mk('button', 'qt-combo-btn');
    btn.type = 'button';
    btn.setAttribute('aria-haspopup', 'listbox');
    var btnText = mk('span', 'qt-combo-val', 'اختر من القائمة');
    btn.appendChild(btnText);
    btn.appendChild(mk('span', 'qt-combo-chev'));

    var panel = mk('div', 'qt-combo-panel');
    panel.hidden = true;
    var search = mk('input', 'qt-combo-search');
    search.type = 'text';
    search.placeholder = 'ابحث في القائمة…';
    search.autocomplete = 'off';
    search.setAttribute('aria-label', 'بحث في القائمة');
    var list = mk('ul', 'qt-combo-list');
    list.setAttribute('role', 'listbox');
    var empty = mk('div', 'qt-combo-empty', 'لا توجد نتائج مطابقة');
    empty.hidden = true;
    panel.appendChild(search);
    panel.appendChild(list);
    panel.appendChild(empty);
    wrap.appendChild(btn);
    wrap.appendChild(panel);

    function renderList() {
      var term = norm(search.value.trim());
      shown = opts.filter(function (t) { return !term || norm(t).indexOf(term) !== -1; });
      list.innerHTML = '';
      shown.forEach(function (t, i) {
        var li = mk('li', 'qt-combo-opt' + (t === val ? ' is-on' : '') + (i === hi ? ' is-hi' : ''), t);
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', t === val ? 'true' : 'false');
        li.addEventListener('mousedown', function (e) { e.preventDefault(); });
        li.addEventListener('click', function () { choose(t); });
        list.appendChild(li);
      });
      empty.hidden = shown.length > 0;
    }
    function paintBtn() {
      btnText.textContent = val || 'اختر من القائمة';
      btn.classList.toggle('has-val', Boolean(val));
    }
    function setOpen(on) {
      open = on;
      panel.hidden = !on;
      wrap.classList.toggle('is-open', on);
      btn.setAttribute('aria-expanded', on ? 'true' : 'false');
      if (on) {
        search.value = '';
        hi = Math.max(0, opts.indexOf(val));
        renderList();
        setTimeout(function () {
          search.focus({ preventScroll: true });
          var cur = list.querySelector('.is-hi') || list.querySelector('.is-on');
          if (cur) list.scrollTop = Math.max(0, cur.offsetTop - 60);
        }, 30);
      }
    }
    function choose(t) {
      val = t;
      paintBtn();
      setOpen(false);
      btn.focus({ preventScroll: true });
      fire(wrap);
    }
    btn.addEventListener('click', function () { setOpen(!open); });
    search.addEventListener('input', function () { hi = 0; renderList(); });
    search.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault(); e.stopPropagation();
        if (shown.length) choose(shown[Math.max(0, hi)]);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); e.stopPropagation();
        if (!shown.length) return;
        hi = (Math.max(0, hi) + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
        renderList();
        var cur = list.querySelector('.is-hi');
        if (cur) cur.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation();
        setOpen(false);
        btn.focus({ preventScroll: true });
      }
    });
    btn.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
    });
    document.addEventListener('mousedown', function (e) {
      if (open && !wrap.contains(e.target)) setOpen(false);
    });
    document.addEventListener('touchstart', function (e) {
      if (open && !wrap.contains(e.target)) setOpen(false);
    }, { passive: true });

    defineValue(wrap, function () { return val; }, function (v) {
      v = String(v == null ? '' : v);
      val = opts.indexOf(v) !== -1 ? v : '';
      paintBtn();
    });
    if (o && o.value) wrap.value = o.value;
    paintBtn();
    return wrap;
  }

  function ctlTextarea(q, o) {
    var mx = maxLen(q);
    var ta = mk('textarea', 'field-input');
    ta.rows = 4;
    ta.placeholder = 'اكتب إجابتك هنا';
    if (mx) ta.maxLength = mx;
    if (!mx) return ta;
    var wrap = mk('div', 'qt-ta');
    var cnt = mk('div', 'qt-counter');
    function upd() {
      var n = ta.value.length;
      cnt.textContent = toAr(n) + ' / ' + toAr(mx);
      cnt.classList.toggle('is-near', n >= mx * 0.9);
      cnt.classList.toggle('is-full', n >= mx);
    }
    ta.addEventListener('input', upd);
    wrap.appendChild(ta);
    wrap.appendChild(cnt);
    wrap.__field = ta;
    wrap.__upd = upd;
    upd();
    return wrap;
  }

  /** يبني عنصر الإدخال. o: { id, name, describedBy, value } — يرجع العنصر؛ الحقل الفعلي في el.__field أو العنصر نفسه */
  function buildControl(q, o) {
    o = o || {};
    var k = kind(q);
    var el;
    var field;
    if (k === 'radio') el = ctlCards(q, false, o);
    else if (k === 'checkbox') el = ctlCards(q, true, o);
    else if (k === 'rating') el = ctlRating(q, o);
    else if (k === 'scale') el = ctlScale(q, o);
    else if (k === 'select') {
      if (options(q).length >= SEARCH_MIN) el = ctlCombo(q, o);
      else {
        el = mk('select', 'field-input');
        el.appendChild(Object.assign(mk('option', null, 'اختر من القائمة'), { value: '' }));
        options(q).forEach(function (t) { el.appendChild(Object.assign(mk('option', null, t), { value: t })); });
      }
    } else if (k === 'textarea') el = ctlTextarea(q, o);
    else if (k === 'date' || k === 'time') {
      el = mk('input', 'field-input is-ltr qt-native');
      el.type = k;
      if (k === 'date') { el.min = '1900-01-01'; el.max = '2100-12-31'; }
    } else if (k === 'url') {
      el = mk('input', 'field-input is-ltr');
      el.type = 'url';
      el.inputMode = 'url';
      el.autocomplete = 'url';
      el.placeholder = 'https://example.com';
    } else if (k === 'number') {
      el = mk('input', 'field-input is-ltr');
      el.type = 'number';
      el.inputMode = 'decimal';
      el.placeholder = 'اكتب رقمًا';
    } else if (k === 'email') {
      el = mk('input', 'field-input is-ltr');
      el.type = 'email';
      el.placeholder = 'name@example.com';
    } else {
      el = mk('input', 'field-input');
      el.type = 'text';
      el.placeholder = 'اكتب إجابتك هنا';
    }
    field = el.__field || el;
    if (o.id) field.id = o.id;
    if (o.name) field.name = o.name;
    if (o.describedBy) field.setAttribute('aria-describedby', o.describedBy);
    if (o.value != null && o.value !== '') { field.value = o.value; if (el.__upd) el.__upd(); }
    return el;
  }

  /** هل يُرسم هذا السؤال بواسطة qtypes.js في صفحة الزوار؟ (الأنواع القديمة البسيطة تبقى كما هي) */
  function isCustom(q) {
    var k = kind(q);
    if (k === 'select') return options(q).length >= SEARCH_MIN;
    if (k === 'textarea') return maxLen(q) > 0;
    return ['radio', 'checkbox', 'rating', 'scale', 'date', 'time', 'url'].indexOf(k) !== -1;
  }

  g.QT = {
    LABELS: LABELS, SEP: SEP, SEARCH_MIN: SEARCH_MIN,
    kind: kind, options: options, maxLen: maxLen, hasOptions: hasOptions, encode: encode,
    splitMulti: splitMulti, normalize: normalize, check: check, plain: plain, node: node,
    buildControl: buildControl, isCustom: isCustom, toAr: toAr, toLat: toLat
  };
})(window);

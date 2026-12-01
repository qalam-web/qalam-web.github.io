/**
 * Google Apps Script: file upload endpoint for qalam-web (uploads go DIRECT from the browser to Google Drive).
 *
 * Deploy: script.google.com -> project -> paste this file -> Deploy -> Manage deployments -> edit the
 * existing Web app deployment -> Version: New version (keeps the same /exec URL).
 * (Execute as: Me, Who has access: Anyone.)
 *
 * Script properties (Project Settings -> Script Properties). NEVER write real values in this file,
 * the repository is public:
 *   UPLOAD_TOKEN       the same value as UPLOAD_TOKEN in app.js (requests without it are rejected)
 *   SUPABASE_URL       https://YOUR-PROJECT-REF.supabase.co
 *   SUPABASE_ANON_KEY  the publishable/anon key (used only to read the form and its file question)
 * Optional properties: FORM_CAP_MB (default 10240 = 10 GB per form), ALLOWED_ORIGIN (default https://qalam-web.github.io)
 *
 * How uploads work (file bytes never pass through Apps Script):
 *   1. action "start":    the browser sends only metadata (form slug, question id, file name, type, size).
 *                         The script checks the token, the form, the question's own size limit (read from the
 *                         database, 1 to 70 MB), the type allowlist, the daily/per-form/Drive-space quotas, then asks
 *                         Drive for a resumable upload session whose declared length is the file size
 *                         (Drive itself rejects any upload that is longer or shorter) and returns the session URL.
 *   2. the browser PUTs the file straight to that session URL (CORS is enabled for ALLOWED_ORIGIN).
 *   3. action "finalize": the script re-reads the file from Drive, re-checks size, extension, MIME and magic bytes,
 *                         and permanently deletes the file if anything is wrong. Files that are never finalized are
 *                         swept (deleted) after 6 hours.
 * Files are created by the owner account and are private (no link sharing). The admin dashboard previews them
 * only for a viewer signed in to Google as that owner; others get an "open in Drive (sign in required)" button.
 * Old clients that still send base64 (no "action") keep working through the legacy path (15 MB max).
 */
const PROPS = PropertiesService.getScriptProperties();
const ROOT_FOLDER_NAME = 'ملفات_الموقع';
const UPLOAD_TOKEN = PROPS.getProperty('UPLOAD_TOKEN');
const SUPABASE_URL = PROPS.getProperty('SUPABASE_URL');
const SUPABASE_ANON_KEY = PROPS.getProperty('SUPABASE_ANON_KEY');
const HARD_MAX_BYTES = 15 * 1024 * 1024;
const HARD_MAX_MB = 70;
const DEFAULT_MAX_MB = 15;
const FILE_RE = /^__file__(?::(\d{1,3}))?(?::([a-z,]*))?$/;
const SESSION_MAX_AGE_MS = 6 * 3600 * 1000;
const DRIVE_RESERVE_BYTES = 1024 * 1024 * 1024; // always keep 1 GB of Drive space free
const DAILY_FILES_V2 = 1500;
const DAILY_BYTES_V2 = 25 * 1024 * 1024 * 1024;
const FORM_CAP_BYTES = Number(PROPS.getProperty('FORM_CAP_MB') || 10240) * 1024 * 1024;
const ALLOWED_ORIGIN = PROPS.getProperty('ALLOWED_ORIGIN') || 'https://qalam-web.github.io';
const MAX_FILES_PER_DAY = 300;
const MAX_BYTES_PER_DAY = 1024 * 1024 * 1024;
const TYPES = {
  img: { ext: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif'], mime: ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic', 'image/heif'] },
  pdf: { ext: ['pdf'], mime: ['application/pdf'] },
  doc: { ext: ['doc', 'docx', 'odt', 'rtf'], mime: ['application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.oasis.opendocument.text', 'application/rtf', 'text/rtf'] },
  xls: { ext: ['xls', 'xlsx', 'csv'], mime: ['application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv'] },
  ppt: { ext: ['ppt', 'pptx'], mime: ['application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'] }
};
const GENERIC_MIME = ['', 'application/octet-stream'];

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function fail_(msg) { return json_({ ok: false, error: msg }); }

function getOrCreateFolder_(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}
function getRoot_() {
  const it = DriveApp.getFoldersByName(ROOT_FOLDER_NAME);
  return it.hasNext() ? it.next() : DriveApp.createFolder(ROOT_FOLDER_NAME);
}

function formExists_(slug) {
  const cache = CacheService.getScriptCache();
  const key = 'form_' + Utilities.base64EncodeWebSafe(slug).substring(0, 80);
  if (cache.get(key) === '1') return true;
  const res = UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/forms?select=slug&slug=eq.' + encodeURIComponent(slug) + '&limit=1', {
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + SUPABASE_ANON_KEY },
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) return false;
  const rows = JSON.parse(res.getContentText());
  const ok = Array.isArray(rows) && rows.length > 0 && rows[0].slug === slug;
  if (ok) cache.put(key, '1', 600);
  return ok;
}

function u_(b) { return b < 0 ? b + 256 : b; }
function magicOk_(ext, bytes) {
  const b = bytes.slice(0, 12).map(u_);
  const startsWith = (arr) => arr.every((v, i) => b[i] === v);
  const ascii = (s) => s.split('').map((c) => c.charCodeAt(0));
  switch (ext) {
    case 'jpg': case 'jpeg': return startsWith([0xFF, 0xD8, 0xFF]);
    case 'png': return startsWith([0x89, 0x50, 0x4E, 0x47]);
    case 'gif': return startsWith(ascii('GIF8'));
    case 'webp': return startsWith(ascii('RIFF')) && b[8] === 87 && b[9] === 69 && b[10] === 66 && b[11] === 80;
    case 'heic': case 'heif': return b[4] === 102 && b[5] === 116 && b[6] === 121 && b[7] === 112;
    case 'pdf': return startsWith(ascii('%PDF'));
    case 'docx': case 'xlsx': case 'pptx': case 'odt': return startsWith([0x50, 0x4B]);
    case 'doc': case 'xls': case 'ppt': return startsWith([0xD0, 0xCF, 0x11, 0xE0]);
    case 'rtf': return startsWith(ascii('{\\rtf'));
    case 'csv': return bytes.slice(0, 2000).every((x) => u_(x) !== 0);
    default: return false;
  }
}

function bump_(size) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const props = PropertiesService.getScriptProperties();
    const day = Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyyMMdd');
    const kc = 'cnt_' + day, kb = 'bytes_' + day;
    const c = Number(props.getProperty(kc) || 0), by = Number(props.getProperty(kb) || 0);
    if (c + 1 > MAX_FILES_PER_DAY || by + size > MAX_BYTES_PER_DAY) return false;
    props.setProperty(kc, String(c + 1));
    props.setProperty(kb, String(by + size));
    Object.keys(props.getProperties()).forEach((k) => {
      if ((k.indexOf('cnt_') === 0 || k.indexOf('bytes_') === 0) && k.split('_')[1] !== day) props.deleteProperty(k);
    });
    return true;
  } finally { lock.releaseLock(); }
}

function legacyPost_(e) {
  try {
    if (!e || !e.postData || !e.postData.contents || e.postData.contents.length > 24 * 1024 * 1024) return fail_('bad request');
    const data = JSON.parse(e.postData.contents);
    if (!UPLOAD_TOKEN || !data.token || String(data.token) !== UPLOAD_TOKEN) return fail_('unauthorized');

    const slug = String(data.formName || '');
    if (!/^[A-Za-z0-9_\-\u0600-\u06FF]{1,60}$/.test(slug) || !formExists_(slug)) return fail_('unknown form');

    // allowed types: the client may only narrow the global allowlist
    let keys = Array.isArray(data.types) ? data.types.filter((k) => TYPES[k]) : [];
    if (!keys.length) keys = ['img', 'pdf', 'doc'];
    const exts = keys.reduce((a, k) => a.concat(TYPES[k].ext), []);
    const mimes = keys.reduce((a, k) => a.concat(TYPES[k].mime), []);
    const maxBytes = Math.min(HARD_MAX_BYTES, Math.max(1, Number(data.maxMB) || 15) * 1024 * 1024);

    const fileName = String(data.fileName || '').replace(/[\\\/:*?"<>|\u0000-\u001f]/g, '-').substring(0, 120);
    const m = fileName.toLowerCase().match(/\.([a-z0-9]{1,6})$/);
    const ext = m ? m[1] : '';
    if (!fileName || exts.indexOf(ext) === -1) return fail_('file type not allowed');
    const mimeType = String(data.mimeType || '').toLowerCase().split(';')[0];
    if (GENERIC_MIME.indexOf(mimeType) === -1 && mimes.indexOf(mimeType) === -1) return fail_('file type not allowed');

    const b64 = String(data.base64 || '').replace(/^data:[^;]+;base64,/, '');
    if (!b64) return fail_('no file data');
    if (b64.length * 0.75 > maxBytes + 4) return fail_('file too large');
    const bytes = Utilities.base64Decode(b64);
    if (bytes.length > maxBytes) return fail_('file too large');
    if (bytes.length < 4 || !magicOk_(ext, bytes)) return fail_('file content does not match type');

    if (!bump_(bytes.length)) return fail_('daily upload limit reached');

    const safeMime = GENERIC_MIME.indexOf(mimeType) === -1 ? mimeType : (TYPES[keys.filter((k) => TYPES[k].ext.indexOf(ext) !== -1)[0]].mime[0]);
    const blob = Utilities.newBlob(bytes, safeMime, fileName);
    const folder = getOrCreateFolder_(getRoot_(), slug);
    const file = folder.createFile(blob);
    file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); // files stay private (no link sharing)
    return json_({ ok: true, fileId: file.getId(), url: 'https://drive.google.com/file/d/' + file.getId() + '/view', name: file.getName() });
  } catch (err) {
    return fail_('upload failed');
  }
}

function doGet() { return json_({ ok: true, message: 'Upload endpoint is running' }); }


/* ============================================================
   Direct-to-Drive uploads (v2)
   ============================================================ */
function tok_() { return ScriptApp.getOAuthToken(); }
function authHdr_() { return { Authorization: 'Bearer ' + tok_() }; }
function fetchJson_(url, opts) {
  const r = UrlFetchApp.fetch(url, Object.assign({ muteHttpExceptions: true }, opts || {}));
  let body = null;
  try { body = JSON.parse(r.getContentText() || 'null'); } catch (e) { body = null; }
  return { code: r.getResponseCode(), body: body, headers: r.getHeaders() };
}

/** the question's own limits, read from the database (the client is not trusted) */
function questionCfg_(slug, qid) {
  if (!/^[0-9a-fA-F-]{36}$/.test(qid)) return null;
  const res = UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/form_questions?select=options,is_active,forms!inner(slug)&id=eq.' + encodeURIComponent(qid) + '&limit=1', {
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + SUPABASE_ANON_KEY },
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) return null;
  const rows = JSON.parse(res.getContentText());
  if (!Array.isArray(rows) || !rows.length) return null;
  const row = rows[0];
  const fslug = row.forms && (Array.isArray(row.forms) ? row.forms[0] && row.forms[0].slug : row.forms.slug);
  if (fslug !== slug || row.is_active === false) return null;
  const m = String((row.options || [])[0] || '').match(FILE_RE);
  if (!m) return null;
  const mb = Math.min(HARD_MAX_MB, Math.max(1, Number(m[1]) || DEFAULT_MAX_MB));
  const types = (m[2] ? m[2].split(',') : []).filter((k) => TYPES[k]);
  return { maxBytes: mb * 1024 * 1024, types: types.length ? types : ['img', 'pdf', 'doc'] };
}

function usage_() {
  const props = PropertiesService.getScriptProperties();
  const day = Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyyMMdd');
  let u = {};
  try { u = JSON.parse(props.getProperty('usage2') || '{}'); } catch (e) { u = {}; }
  if (u.day !== day) u = { day: day, cnt: 0, bytes: 0, forms: u.forms || {} };
  u.forms = u.forms || {};
  return { props: props, u: u };
}
/** reserve quota before creating a session; returns '' when ok, otherwise an error code */
function reserve_(slug, size) {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const s = usage_(), u = s.u;
    if (u.cnt + 1 > DAILY_FILES_V2 || u.bytes + size > DAILY_BYTES_V2) return 'daily limit reached';
    if ((u.forms[slug] || 0) + size > FORM_CAP_BYTES) return 'form storage limit reached';
    u.cnt += 1; u.bytes += size; u.forms[slug] = (u.forms[slug] || 0) + size;
    s.props.setProperty('usage2', JSON.stringify(u));
    return '';
  } finally { lock.releaseLock(); }
}
function release_(slug, size) {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const s = usage_(), u = s.u;
    u.forms[slug] = Math.max(0, (u.forms[slug] || 0) - size);
    if (!u.forms[slug]) delete u.forms[slug];
    s.props.setProperty('usage2', JSON.stringify(u));
  } finally { lock.releaseLock(); }
}
function driveFreeBytes_() {
  const cache = CacheService.getScriptCache();
  const c = cache.get('driveFree');
  if (c !== null) return Number(c);
  const r = fetchJson_('https://www.googleapis.com/drive/v3/about?fields=storageQuota', { headers: authHdr_() });
  const q = r.body && r.body.storageQuota;
  let free = Infinity;
  if (q && q.limit) free = Number(q.limit) - Number(q.usage || 0);
  cache.put('driveFree', String(free === Infinity ? 1e18 : free), 30);
  return free;
}
function folderId_(slug) {
  const cache = CacheService.getScriptCache();
  const key = 'fid_' + Utilities.base64EncodeWebSafe(slug).substring(0, 80);
  const c = cache.get(key);
  if (c) return c;
  const id = getOrCreateFolder_(getRoot_(), slug).getId();
  cache.put(key, id, 3600);
  return id;
}
function delFile_(id) {
  UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id), { method: 'delete', headers: authHdr_(), muteHttpExceptions: true });
}
/** delete unfinished upload sessions' files older than 6 hours and give their reserved space back */
function sweep_() {
  const cutoff = new Date(Date.now() - SESSION_MAX_AGE_MS).toISOString();
  const q = "appProperties has { key='st' and value='p' } and modifiedTime < '" + cutoff + "' and trashed = false";
  const r = fetchJson_('https://www.googleapis.com/drive/v3/files?pageSize=50&fields=files(id,appProperties)&q=' + encodeURIComponent(q), { headers: authHdr_() });
  ((r.body && r.body.files) || []).forEach((f) => {
    delFile_(f.id);
    const ap = f.appProperties || {};
    release_(String(ap.slug || ''), Number(ap.sz) || 0);
  });
}

function sanitizeName_(n) { return String(n || '').replace(/[\\\/:*?"<>|\u0000-\u001f]/g, '-').substring(0, 120); }
function allowedFor_(types) {
  return { exts: types.reduce((a, k) => a.concat(TYPES[k].ext), []), mimes: types.reduce((a, k) => a.concat(TYPES[k].mime), []) };
}

function startUpload_(data) {
  const slug = String(data.formName || '');
  if (!/^[A-Za-z0-9_\-\u0600-\u06FF]{1,60}$/.test(slug) || !formExists_(slug)) return fail_('unknown form');
  const qid = String(data.questionId || '');
  const cfg = questionCfg_(slug, qid);
  if (!cfg) return fail_('unknown question');
  const size = Math.floor(Number(data.size));
  if (!(size >= 4)) return fail_('no file data');
  if (size > cfg.maxBytes) return fail_('file too large');
  const al = allowedFor_(cfg.types);
  const fileName = sanitizeName_(data.fileName);
  const m = fileName.toLowerCase().match(/\.([a-z0-9]{1,6})$/);
  const ext = m ? m[1] : '';
  if (!fileName || al.exts.indexOf(ext) === -1) return fail_('file type not allowed');
  const mimeType = String(data.mimeType || '').toLowerCase().split(';')[0];
  if (GENERIC_MIME.indexOf(mimeType) === -1 && al.mimes.indexOf(mimeType) === -1) return fail_('file type not allowed');
  const kind = cfg.types.filter((k) => TYPES[k].ext.indexOf(ext) !== -1)[0];
  const safeMime = GENERIC_MIME.indexOf(mimeType) === -1 ? mimeType : TYPES[kind].mime[0];

  if (driveFreeBytes_() < size + DRIVE_RESERVE_BYTES) return fail_('storage full');
  const rej = reserve_(slug, size);
  if (rej) return fail_(rej);
  let ok = false;
  try {
    const meta = { name: fileName, mimeType: safeMime, parents: [folderId_(slug)], appProperties: { st: 'p', slug: slug, q: qid, sz: String(size), ext: ext } };
    const r = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id', {
      method: 'post',
      contentType: 'application/json; charset=UTF-8',
      headers: { Authorization: 'Bearer ' + tok_(), 'X-Upload-Content-Type': safeMime, 'X-Upload-Content-Length': String(size), Origin: ALLOWED_ORIGIN },
      payload: JSON.stringify(meta),
      muteHttpExceptions: true
    });
    const hd = r.getHeaders();
    const loc = hd['Location'] || hd['location'];
    if (r.getResponseCode() !== 200 || !loc) return fail_('upload failed');
    ok = true;
    if (Math.random() < 0.05) { try { sweep_(); } catch (e) { /* ignore */ } }
    return json_({ ok: true, uploadUrl: loc, size: size, name: fileName });
  } finally { if (!ok) release_(slug, size); }
}

function finalizeUpload_(data) {
  const slug = String(data.formName || '');
  if (!/^[A-Za-z0-9_\-\u0600-\u06FF]{1,60}$/.test(slug)) return fail_('unknown form');
  const id = String(data.fileId || '');
  if (!/^[A-Za-z0-9_-]{10,100}$/.test(id)) return fail_('bad request');
  const qid = String(data.questionId || '');
  const meta = fetchJson_('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) + '?fields=id,name,size,mimeType,appProperties,trashed,parents', { headers: authHdr_() });
  const f = meta.body;
  if (meta.code !== 200 || !f || f.trashed) return fail_('verify failed');
  const ap = f.appProperties || {};
  if (ap.slug !== slug || ap.q !== qid || (ap.st !== 'p' && ap.st !== 'd')) return fail_('verify failed');
  if (ap.st === 'd') return json_({ ok: true, fileId: f.id, url: 'https://drive.google.com/file/d/' + f.id + '/view', name: f.name });
  const declared = Number(ap.sz);
  const cfg = questionCfg_(slug, qid);
  let bad = '';
  if (!cfg) bad = 'unknown question';
  else if (Number(f.size) !== declared || declared > cfg.maxBytes) bad = 'file too large';
  else {
    const al = allowedFor_(cfg.types);
    const m = String(f.name || '').toLowerCase().match(/\.([a-z0-9]{1,6})$/);
    const ext = m ? m[1] : '';
    if (al.exts.indexOf(ext) === -1 || ext !== ap.ext) bad = 'file type not allowed';
    else {
      const rr = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) + '?alt=media', { headers: { Authorization: 'Bearer ' + tok_(), Range: 'bytes=0-2047' }, muteHttpExceptions: true });
      const code = rr.getResponseCode();
      const bytes = rr.getContent();
      if ((code !== 200 && code !== 206) || bytes.length < 4 || !magicOk_(ext, bytes)) bad = 'file content does not match type';
    }
  }
  if (bad) {
    delFile_(id);
    release_(slug, declared || 0);
    return fail_(bad);
  }
  const up = fetchJson_('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) + '?fields=id', {
    method: 'patch', contentType: 'application/json; charset=UTF-8', headers: authHdr_(), payload: JSON.stringify({ appProperties: { st: 'd' } })
  });
  if (up.code !== 200) return fail_('verify failed');
  return json_({ ok: true, fileId: f.id, url: 'https://drive.google.com/file/d/' + f.id + '/view', name: f.name });
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) return fail_('bad request');
    if (e.postData.contents.length > 24 * 1024 * 1024) return fail_('bad request');
    let data = null;
    try { data = JSON.parse(e.postData.contents); } catch (x) { return fail_('bad request'); }
    if (!data || !UPLOAD_TOKEN || !data.token || String(data.token) !== UPLOAD_TOKEN) return fail_('unauthorized');
    if (data.action === 'start') return startUpload_(data);
    if (data.action === 'finalize') return finalizeUpload_(data);
    return legacyPost_(e);
  } catch (err) {
    return fail_('upload failed');
  }
}

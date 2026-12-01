/**
 * Google Apps Script: file upload endpoint for qalam-web (uploads to Google Drive).
 *
 * Deploy: script.google.com -> New project -> paste this file -> Project Settings ->
 * Script properties, then Deploy -> New deployment -> Web app
 * (Execute as: Me, Who has access: Anyone). Put the /exec URL in APPS_SCRIPT_URL in app.js.
 *
 * Script properties (Project Settings -> Script Properties). NEVER write real values in this file,
 * the repository is public:
 *   UPLOAD_TOKEN       the same value as UPLOAD_TOKEN in app.js (requests without it are rejected)
 *   SUPABASE_URL       https://YOUR-PROJECT-REF.supabase.co
 *   SUPABASE_ANON_KEY  the publishable/anon key (used only to check that the form slug exists)
 *
 * Where files are saved: in the Google Drive of the account that owns the deployment (My Drive),
 * inside the folder ROOT_FOLDER_NAME, in one sub-folder per form slug (created automatically):
 *   My Drive / ROOT_FOLDER_NAME / <form-slug> / <file name>
 * The folders themselves are private (not shared). Uploaded files are private too: doPost does not
 * share them, and sets them explicitly to private (DriveApp.Access.PRIVATE) so no link sharing applies.
 * Only the Drive account that owns the deployment (and anyone the owner shares a file with directly)
 * can open them. The admin dashboard therefore previews/downloads a file only when the viewer is
 * signed in to Google as that owner; otherwise it shows an "open in Drive (sign in required)" button.
 * To share files with other admins, share the Drive folder with them from Drive itself.
 *
 * Limits enforced here: max 15 MB per file, file type allowlist (extension + MIME + magic bytes),
 * 300 files and 1 GB per day.
 */
const PROPS = PropertiesService.getScriptProperties();
const ROOT_FOLDER_NAME = 'ملفات_الموقع';
const UPLOAD_TOKEN = PROPS.getProperty('UPLOAD_TOKEN');
const SUPABASE_URL = PROPS.getProperty('SUPABASE_URL');
const SUPABASE_ANON_KEY = PROPS.getProperty('SUPABASE_ANON_KEY');
const HARD_MAX_BYTES = 15 * 1024 * 1024;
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

function doPost(e) {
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


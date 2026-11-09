// Google 雲端硬碟：在使用者的雲端硬碟建立專用資料夾「斗內預算管家」，裡面放一個設定檔。
//
// 權限只用 drive.file：擴充功能只看得到「自己建立的檔案與資料夾」，看不到雲端硬碟裡的其他任何東西。
// 同一個 Google 帳號在別台電腦登入時，同一個擴充功能（同一個 OAuth 用戶端）也看得到這些檔案，所以能跨電腦同步。
//
// 登入用 chrome.identity.getAuthToken（manifest 的 oauth2.client_id，設定方式見 docs/Google雲端同步設定.md）。
// 這個檔案只負責 Drive 的讀寫，什麼時候上傳／下載由 background.js 依 settings-sync.js 的 decide() 判斷。

export const FOLDER_NAME = '斗內預算管家';
export const FILE_NAME = 'stream-budget-settings.json';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export class DriveError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** manifest 裡的 OAuth 用戶端還是範本值時，同步功能無法使用 */
export function clientConfigured(manifest = chrome.runtime.getManifest()) {
  const id = manifest.oauth2?.client_id || '';
  return /\.apps\.googleusercontent\.com$/.test(id) && !/^YOUR_/.test(id);
}

async function getToken(interactive) {
  if (!chrome.identity?.getAuthToken) throw new DriveError('no-permission', '還沒允許「登入 Google 帳號」權限');
  try {
    const r = await chrome.identity.getAuthToken({ interactive });
    const token = typeof r === 'string' ? r : r?.token;
    if (!token) throw new DriveError('not-signed-in', '尚未登入 Google 帳號');
    return token;
  } catch (e) {
    if (e instanceof DriveError) throw e;
    const msg = String(e?.message || e);
    if (/not granted|revoked|user did not approve|canceled|cancelled/i.test(msg)) throw new DriveError('not-signed-in', '尚未授權存取 Google 雲端硬碟');
    if (/client id|oauth2|bad client/i.test(msg)) throw new DriveError('client', 'OAuth 用戶端設定有誤（manifest 的 oauth2.client_id）');
    throw new DriveError('auth', `Google 登入失敗：${msg}`);
  }
}

/** 呼叫 Drive API；token 過期（401）時清掉快取重拿一次 */
async function call(url, opts = {}, ctx) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: `Bearer ${ctx.token}` } });
    if (res.status === 401 && attempt === 0) {
      await chrome.identity.removeCachedAuthToken({ token: ctx.token }).catch(() => {});
      ctx.token = await getToken(ctx.interactive);
      continue;
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new DriveError(`http-${res.status}`, `Google 雲端硬碟回應 ${res.status}${body ? `：${body.slice(0, 200)}` : ''}`);
    }
    return res;
  }
  throw new DriveError('auth', 'Google 登入已過期，請重新連結');
}

const q = (s) => encodeURIComponent(s);
const esc = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

async function findOne(ctx, query) {
  const res = await call(`${API}/files?q=${q(query)}&spaces=drive&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=1`, {}, ctx);
  return (await res.json()).files?.[0] || null;
}

async function ensureFolder(ctx, cachedId) {
  if (cachedId) {
    const res = await fetch(`${API}/files/${cachedId}?fields=id,trashed`, { headers: { Authorization: `Bearer ${ctx.token}` } }).catch(() => null);
    if (res?.ok && !(await res.json()).trashed) return cachedId;
  }
  const found = await findOne(ctx, `name = '${esc(FOLDER_NAME)}' and mimeType = '${FOLDER_MIME}' and trashed = false`);
  if (found) return found.id;
  const res = await call(`${API}/files?fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: FOLDER_NAME, mimeType: FOLDER_MIME }),
  }, ctx);
  return (await res.json()).id;
}

/**
 * 連上雲端硬碟並找到設定檔。
 * @param ids 上次記下的 { folderId, fileId }，可省略
 * @returns { ctx, folderId, fileId|null }
 */
export async function open({ interactive = false, ids = {} } = {}) {
  const ctx = { token: await getToken(interactive), interactive };
  const folderId = await ensureFolder(ctx, ids.folderId);
  const file = await findOne(ctx, `name = '${esc(FILE_NAME)}' and '${folderId}' in parents and trashed = false`);
  return { ctx, folderId, fileId: file?.id || null };
}

export async function readFile(conn) {
  if (!conn.fileId) return null;
  const res = await call(`${API}/files/${conn.fileId}?alt=media`, {}, conn.ctx);
  try { return JSON.parse(await res.text()); } catch { return null; }
}

export async function writeFile(conn, data) {
  const body = JSON.stringify(data, null, 2);
  if (conn.fileId) {
    await call(`${UPLOAD}/files/${conn.fileId}?uploadType=media`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body,
    }, conn.ctx);
    return conn.fileId;
  }
  const boundary = `sb${Date.now().toString(36)}`;
  const meta = { name: FILE_NAME, parents: [conn.folderId], mimeType: 'application/json' };
  const multipart =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${body}\r\n--${boundary}--`;
  const res = await call(`${UPLOAD}/files?uploadType=multipart&fields=id`, {
    method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body: multipart,
  }, conn.ctx);
  conn.fileId = (await res.json()).id;
  return conn.fileId;
}

/** 中斷連結：撤銷這台電腦的授權（雲端硬碟上的檔案保留） */
export async function signOut() {
  if (!chrome.identity?.getAuthToken) return;
  const r = await chrome.identity.getAuthToken({ interactive: false }).catch(() => null);
  const token = typeof r === 'string' ? r : r?.token;
  if (!token) return;
  await chrome.identity.removeCachedAuthToken({ token }).catch(() => {});
  await fetch(`https://oauth2.googleapis.com/revoke?token=${q(token)}`, { method: 'POST' }).catch(() => {});
}

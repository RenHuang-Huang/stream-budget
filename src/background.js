import { DEFAULT_SETTINGS, summarize, monthKey, newAlerts, toTWD, previewSpend, withDefaults, badgeText } from './lib/budget.js';
import { packSettings, readPack, applyRemote, decide } from './lib/settings-sync.js';
import * as drive from './lib/drive.js';
import { autoMatch } from './lib/automatch.js';
import { backfillUrls, isTabDoneKey, connectables, contentScriptsOf } from './lib/platforms.js';

const get = (keys) => chrome.storage.local.get(keys);
const set = (obj) => chrome.storage.local.set(obj);

async function getSettings() {
  const { settings } = await get('settings');
  return withDefaults(settings);
}

/**
 * 寫入設定。touch：這是使用者層級的修改（要同步到雲端），會記下修改時間並排程上傳；
 * 只改這台電腦自己的欄位（例如連結平台）或剛從雲端下載下來的，不 touch。
 */
async function saveSettingsLocal(settings, { touch = true } = {}) {
  await set(touch ? { settings, settingsUpdatedAt: Date.now() } : { settings });
  if (touch) scheduleDrivePush();
}

async function getRecords() {
  const { records } = await get('records');
  return records || {};
}

async function currentSummary(month = monthKey(new Date())) {
  const [settings, records] = await Promise.all([getSettings(), getRecords()]);
  // prefs：平台網頁上的狀態條要不要顯示、放哪裡（content script 依這個決定）
  return { ...summarize(Object.values(records), settings, month), prefs: settings.display };
}

async function refreshBadgeAndAlerts() {
  const summary = await currentSummary();
  const color = { ok: '#2e7d32', warn: '#f5a000', over: '#d32f2f' }[summary.totalLevel];
  await chrome.action.setBadgeText({ text: badgeText(summary, summary.prefs.badge) });
  await chrome.action.setBadgeBackgroundColor({ color });

  const { alertsSent = [] } = await get('alertsSent');
  const alerts = newAlerts(summary, alertsSent);
  // 關掉通知時一樣記下「已提醒」，之後打開才不會一次跳出一堆舊的
  if (summary.prefs.notify !== false) for (const a of alerts) {
    chrome.notifications.create(a.key, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: '斗內預算提醒',
      message: a.msg,
    });
  }
  if (alerts.length) await set({ alertsSent: [...alertsSent, ...alerts.map((a) => a.key)] });
  return summary;
}

/** 第一次看到的 Google 付款資料加進設定（預設計入），讓使用者在選項頁勾選 */
async function rememberGpayProfiles(list) {
  const names = [...new Set(list.map((r) => r?.gpayProfile).filter(Boolean))];
  if (!names.length) return;
  const settings = await getSettings();
  const profiles = { ...(settings.gpayProfiles || {}) };
  if (names.some((n) => n !== '未知')) delete profiles['未知'];
  const fresh = names.filter((n) => !(n in profiles));
  if (!fresh.length) return;
  fresh.forEach((n) => (profiles[n] = true));
  await saveSettingsLocal({ ...settings, gpayProfiles: profiles });
}

// 多個分頁同時送資料時，storage 的「讀→改→寫」會互相覆蓋，所以全部排隊依序執行
let queue = Promise.resolve();
const serial = (fn) => (queue = queue.then(fn, fn));

async function ingest(list) {
  await rememberGpayProfiles(list);
  const records = await getRecords();
  // 讀不到付款資料名稱時暫存為「未知」；一旦有真名稱的紀錄進來，這些就是重複的，清掉
  if (list.some((r) => r?.gpayProfile && r.gpayProfile !== '未知'))
    for (const [id, r] of Object.entries(records)) if (r.gpayProfile === '未知') delete records[id];
  let added = 0;
  for (const r of list) {
    if (!r?.id || !Number.isFinite(r.amount)) continue;
    if (!records[r.id]) added++;
    records[r.id] = { ...records[r.id], ...r };
  }
  await set({ records });
  if (added) await runAutoMatch(records);
  const summary = await refreshBadgeAndAlerts();
  return { added, summary };
}

/** 把未對應的頻道自動歸到直播主（補別名或新增），設定有變才寫回 */
async function runAutoMatch(records, { force = false } = {}) {
  const settings = await getSettings();
  if (settings.autoMatch === false && !force) return { added: [], extended: [], skipped: [] };
  const channels = Object.values(records || (await getRecords())).map((r) => ({ platform: r.platform, channel: r.channel }));
  const res = autoMatch(channels, settings);
  if (res.added.length || res.extended.length) {
    await saveSettingsLocal(res.settings);
    console.log('[SB] 自動對應：新增', res.added, '補別名', res.extended);
  }
  return { added: res.added, extended: res.extended, skipped: res.skipped || [] };
}

// ── 匯入過去紀錄 ──
// 開背景分頁到各平台的紀錄頁，由各頁的 content script 自動翻頁；進度記在 storage.backfill
// 超過 30 分鐘沒有任何進度視為結束（例如分頁被關掉、沒登入卡住）。
// 以「最後一次進度」計時而不是開始時間，匯入「全部」翻很多頁時才不會做到一半被當成結束。
const BACKFILL_TTL = 30 * 60 * 1000;

function isRunning(backfill) {
  if (!backfill || backfill.finishedAt) return false;
  const last = Math.max(backfill.startedAt, ...Object.values(backfill.progress || {}).map((p) => p.at || 0));
  return Date.now() - last < BACKFILL_TTL;
}

async function getBackfill() {
  const { backfill } = await get('backfill');
  return isRunning(backfill) ? backfill : null;
}

/**
 * 開背景分頁開始抓紀錄。
 * - 匯入過去紀錄：months 個月前到現在；months = 0 表示全部（kind = 'backfill'）
 * - 自動更新：since 指定起點（上次更新的前一天），只抓最近的（kind = 'sync'），分頁開在使用者那個平台頁面的視窗
 */
async function startBackfill({ months = 6, since, kind = 'backfill', windowId, index } = {}) {
  if (!since && !months) since = new Date(0).toISOString(); // 全部：一路翻到最舊
  if (!since) {
    const d = new Date();
    d.setMonth(d.getMonth() - months);
    d.setHours(0, 0, 0, 0);
    since = d.toISOString();
  }
  const backfill = { kind, months, since, startedAt: Date.now(), tabIds: [], progress: {} };
  await set({ backfill, ...(kind === 'backfill' ? { setupDone: true } : {}) });
  // 只開使用者有連結的平台的紀錄頁（見 lib/platforms.js）
  const urls = backfillUrls(await activeConnections());
  for (const [i, url] of urls.entries()) {
    const opts = { url, active: false };
    if (windowId != null) Object.assign(opts, { windowId }, index != null ? { index: index + 1 + i } : {});
    const tab = await chrome.tabs.create(opts).catch(() => chrome.tabs.create({ url, active: false }));
    backfill.tabIds.push(tab.id);
    await set({ backfill }); // 每開一個就存，分頁載入後問 getBackfill 時才認得自己
  }
  if (!urls.length) { backfill.finishedAt = Date.now(); await set({ backfill }); }
  return backfill;
}

// ── 連結平台 ──
// 使用者在設定頁勾選並授權網站存取後，才註冊該平台的 content scripts；沒連結的網站完全不碰。
// 實際生效 = 設定裡勾選 && 網站權限還在（使用者可能從 chrome://extensions 收回權限）。
async function activeConnections() {
  const { connected = {} } = await getSettings();
  const out = {};
  for (const item of connectables())
    if (connected[item.key] && (await chrome.permissions.contains({ origins: item.connect.origins }))) out[item.key] = true;
  return out;
}

async function syncConnections() {
  const active = await activeConnections();
  const want = connectables().filter((item) => active[item.key]).flatMap(contentScriptsOf);
  const have = await chrome.scripting.getRegisteredContentScripts();
  if (have.length) await chrome.scripting.unregisterContentScripts({ ids: have.map((x) => x.id) });
  if (want.length) await chrome.scripting.registerContentScripts(want);
  return active;
}

/** 舊版（網站存取寫死在 manifest）升級上來：權限還在的平台視為已連結 */
async function migrateConnections() {
  const settings = await getSettings();
  if (settings.connected) return;
  const connected = {};
  for (const item of connectables())
    if (await chrome.permissions.contains({ origins: item.connect.origins })) connected[item.key] = true;
  await saveSettingsLocal({ ...settings, connected }, { touch: false });
}

chrome.permissions.onAdded.addListener(() => serial(syncConnections));
chrome.permissions.onRemoved.addListener(() => serial(syncConnections));

// ── 自動更新 ──
// 每 15 分鐘檢查一次是否到期（設定的間隔）；到期了也要「使用者正開著 HiveBee／YouTube／Twitch 任一頁面」才跑，
// 否則等下次打開平台頁面（presence.js 回報）時再跑。平常不會自己開分頁。
const SYNC_ALARM = 'sync-check';
// 已存在就不要重建：service worker 常被喚醒，每次重建都會把計時歸零，可能永遠不觸發
chrome.alarms.get(SYNC_ALARM).then((a) => a || chrome.alarms.create(SYNC_ALARM, { periodInMinutes: 15 }));
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name !== SYNC_ALARM) return;
  serial(() => maybeSync());
  serial(() => driveSync({ quiet: true }));
});

/** 目前開著的平台頁面（presence.js 回報的分頁，確認還存在） */
async function livePlatformTab() {
  const { presence = {} } = await chrome.storage.session.get('presence');
  for (const id of Object.keys(presence).map(Number)) {
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (tab) return tab;
    delete presence[id];
  }
  await chrome.storage.session.set({ presence });
  return null;
}

async function maybeSync({ force = false, tab } = {}) {
  const settings = await getSettings();
  const interval = settings.syncInterval ?? DEFAULT_SETTINGS.syncInterval; // 分鐘，0 = 關閉
  if (!force && !interval) return { started: false, reason: 'off' };
  const { lastSyncAt = 0 } = await get('lastSyncAt');
  if (!force && Date.now() - lastSyncAt < interval * 60 * 1000) return { started: false, reason: 'notDue' };
  if (await getBackfill()) return { started: false, reason: 'busy' };
  const host = tab || (await livePlatformTab());
  if (!host && !force) return { started: false, reason: 'noPlatformTab' };
  // 從上次更新的前一天抓起（第一次則抓 7 天），各頁讀到比這更舊就停
  const since = new Date((lastSyncAt || Date.now() - 6 * 86400000) - 86400000).toISOString();
  await set({ lastSyncAt: Date.now() });
  await startBackfill({ kind: 'sync', since, windowId: host?.windowId, index: host?.index });
  return { started: true };
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { presence = {} } = await chrome.storage.session.get('presence');
  if (presence[tabId]) { delete presence[tabId]; await chrome.storage.session.set({ presence }); }
});

async function backfillProgress({ key, info }) {
  const { backfill } = await get('backfill');
  if (!backfill) return null;
  backfill.progress[key] = { ...backfill.progress[key], ...info, at: Date.now() };
  await set({ backfill });
  return backfill;
}

async function backfillDone({ key }, sender) {
  const { backfill } = await get('backfill');
  if (!backfill) return null;
  backfill.progress[key] = { ...backfill.progress[key], done: true, at: Date.now() };
  // 平台的紀錄頁一個分頁一個 key（例如 hivebee:sponsorship）；Google 分頁要等全部付款資料做完（key = 'gpay'）才關
  const tabId = sender?.tab?.id;
  if (tabId != null && backfill.tabIds.includes(tabId) && isTabDoneKey(key)) {
    backfill.tabIds = backfill.tabIds.filter((id) => id !== tabId);
    chrome.tabs.remove(tabId).catch(() => {});
  }
  if (!backfill.tabIds.length) backfill.finishedAt = Date.now();
  await set({ backfill });
  return backfill;
}

// 匯入中的分頁被使用者關掉：從清單移除，全部關掉就結束
chrome.tabs.onRemoved.addListener((tabId) =>
  serial(async () => {
    const { backfill } = await get('backfill');
    if (!backfill?.tabIds?.includes(tabId) || backfill.finishedAt) return;
    backfill.tabIds = backfill.tabIds.filter((id) => id !== tabId);
    if (!backfill.tabIds.length) backfill.finishedAt = Date.now();
    await set({ backfill });
  }),
);

const handlers = {
  ingest: ({ records }) => serial(() => ingest(records)),
  gpaySeen: ({ profile }) => serial(() => rememberGpayProfiles([{ gpayProfile: profile }])),
  // 只回給「匯入／自動更新自己開的分頁」；使用者自己開著的紀錄頁不要被自動翻頁
  getBackfill: async (_msg, sender) => {
    const bf = await getBackfill();
    return bf && sender?.tab && bf.tabIds.includes(sender.tab.id) ? bf : null;
  },
  getBackfillStatus: async () => {
    const { backfill } = await get('backfill');
    return backfill ? { ...backfill, running: isRunning(backfill) } : null;
  },
  startBackfill: (msg) => serial(() => startBackfill(msg)),
  backfillProgress: (msg) => serial(() => backfillProgress(msg)),
  backfillDone: (msg, sender) => serial(() => backfillDone(msg, sender)),
  runAutoMatch: () => serial(async () => { const r = await runAutoMatch(null, { force: true }); await refreshBadgeAndAlerts(); return r; }),
  platformOpen: async (_msg, sender) => {
    const id = sender?.tab?.id;
    if (id == null) return null;
    const { presence = {} } = await chrome.storage.session.get('presence');
    presence[id] = Date.now();
    await chrome.storage.session.set({ presence });
    // 自動更新自己開的分頁不算（避免連鎖觸發）
    const { backfill } = await get('backfill');
    if (backfill?.tabIds?.includes(id)) return null;
    return serial(() => maybeSync({ tab: sender.tab }));
  },
  syncNow: () => serial(async () => {
    if (!Object.keys(await activeConnections()).length) return { started: false, reason: 'noConnection' };
    return maybeSync({ force: true });
  }),
  getSyncStatus: async () => {
    const [{ lastSyncAt = 0 }, settings] = await Promise.all([get('lastSyncAt'), getSettings()]);
    return { lastSyncAt, interval: settings.syncInterval ?? DEFAULT_SETTINGS.syncInterval, platformOpen: !!(await livePlatformTab()) };
  },
  getSetupDone: async () => !!(await get('setupDone')).setupDone,
  skipSetup: () => set({ setupDone: true }),
  getSummary: ({ month }) => currentSummary(month),
  // 送出前提醒：這筆送出去之後會不會超過上限
  checkSpend: async ({ platform, channel, amount, currency }) => {
    const [settings, summary] = await Promise.all([getSettings(), currentSummary()]);
    return { ...previewSpend(summary, settings, platform, channel, toTWD({ amount, currency }, settings)), enabled: settings.display.guard !== false };
  },
  getSettings: () => getSettings(),
  getConnections: () => activeConnections(),
  // 設定頁已經先向使用者要到（或收回）網站權限，這裡只記下勾選狀態並重新註冊
  setConnected: ({ key, on }) => serial(async () => {
    const settings = await getSettings();
    await saveSettingsLocal({ ...settings, connected: { ...settings.connected, [key]: !!on } }, { touch: false });
    return syncConnections();
  }),
  // 連結狀態只由 setConnected 改，避免設定頁手上的舊設定蓋掉
  saveSettings: ({ settings }) => serial(async () => {
    const { connected } = await getSettings();
    await saveSettingsLocal(withDefaults({ ...settings, connected }));
    return refreshBadgeAndAlerts();
  }),
  getRecords: async ({ month }) => {
    const all = Object.values(await getRecords());
    return (month ? all.filter((r) => monthKey(r.time) === month) : all).sort((a, b) => b.time.localeCompare(a.time));
  },
  addManual: ({ record }) =>
    serial(() => ingest([{ ...record, id: `manual:${Date.now()}`, platform: record.platform || 'manual', counted: true }])),
  deleteRecord: async ({ id }) => {
    const records = await getRecords();
    delete records[id];
    await set({ records });
    return refreshBadgeAndAlerts();
  },
  // 匯入：設定檔（只有設定）或完整備份（設定＋紀錄）。這台電腦的連結狀態保留；沒有紀錄的檔案不動既有紀錄
  importData: ({ data }) => serial(async () => {
    const pack = readPack(data);
    if (!pack) throw new Error('不是斗內預算管家的檔案');
    await saveSettingsLocal(applyRemote(await getSettings(), pack.settings));
    if (pack.records) await set({ records: pack.records });
    await syncConnections();
    return { records: !!pack.records, summary: await refreshBadgeAndAlerts() };
  }),
  exportData: async () => ({ ...packSettings(await getSettings(), { device: await deviceName() }), records: await getRecords() }),
  exportSettings: async () => packSettings(await getSettings(), { updatedAt: (await get('settingsUpdatedAt')).settingsUpdatedAt || Date.now(), device: await deviceName() }),
  // ── Google 雲端硬碟同步 ──
  driveStatus: () => driveStatus(),
  driveConnect: () => serial(async () => {
    await setDrive({ enabled: true, lastError: null });
    return driveSync({ interactive: true });
  }),
  driveSyncNow: () => serial(() => driveSync({ interactive: true })),
  driveDisconnect: () => serial(async () => {
    await drive.signOut();
    await setDrive({ enabled: false, syncedAt: 0, lastError: null, folderId: null, fileId: null });
    return driveStatus();
  }),
  clearRecords: async () => { await set({ records: {}, alertsSent: [] }); return refreshBadgeAndAlerts(); },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const fn = handlers[msg?.type];
  if (!fn) return false;
  Promise.resolve(fn(msg, sender))
    .then((data) => sendResponse({ ok: true, data }))
    .catch((e) => sendResponse({ ok: false, error: String(e) }));
  return true; // async response
});

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  const { settings } = await get('settings');
  if (!settings) await set({ settings: withDefaults(DEFAULT_SETTINGS) });
  else if (reason === 'update') await migrateConnections();
  await serial(syncConnections);
  await serial(dropBadHints);
  await serial(() => runAutoMatch()); // 安裝／更新後，把既有紀錄裡的未對應頻道也對應一次
  await refreshBadgeAndAlerts();
  // 第一次安裝：打開選項頁，詢問要不要匯入過去紀錄
  if (reason === 'install') chrome.runtime.openOptionsPage();
});

chrome.runtime.onStartup.addListener(async () => {
  await serial(syncConnections);
  await serial(() => driveSync({ quiet: true }));
  await refreshBadgeAndAlerts();
});

// ── Google 雲端硬碟同步設定檔（見 lib/drive.js、lib/settings-sync.js）──
// 狀態存在 storage.local 的 drive：{ enabled, folderId, fileId, syncedAt, lastError, lastAction, remoteDevice }
// settingsUpdatedAt：這台電腦最後一次修改設定的時間（同步下載下來的設定，記成雲端那份的時間）
async function getDrive() { return (await get('drive')).drive || { enabled: false }; }
async function setDrive(patch) { const d = { ...(await getDrive()), ...patch }; await set({ drive: d }); return d; }

async function deviceName() {
  let { deviceId } = await get('deviceId');
  if (!deviceId) { deviceId = Math.random().toString(36).slice(2, 8); await set({ deviceId }); }
  const os = navigator.userAgentData?.platform || (/Mac/.test(navigator.userAgent) ? 'macOS' : /Win/.test(navigator.userAgent) ? 'Windows' : 'Linux');
  return `${os}（${deviceId}）`;
}

async function driveStatus() {
  const d = await getDrive();
  const permitted = await chrome.permissions.contains({ permissions: ['identity'] }).catch(() => false);
  return { ...d, configured: drive.clientConfigured(), permitted, folderName: drive.FOLDER_NAME, fileName: drive.FILE_NAME, device: await deviceName() };
}

/**
 * 跟雲端比對一次：雲端比較新就下載套用，這台比較新就上傳。
 * quiet：背景自動執行（未啟用、沒權限、還沒設定 OAuth 時直接略過，不記錯誤）
 */
async function driveSync({ interactive = false, quiet = false } = {}) {
  const d = await getDrive();
  if (!d.enabled) return driveStatus();
  if (!drive.clientConfigured() || !(await chrome.permissions.contains({ permissions: ['identity'] }).catch(() => false))) {
    if (!quiet) await setDrive({ lastError: drive.clientConfigured() ? '還沒允許「登入 Google 帳號」權限' : '這個版本還沒設定 Google 登入用的 OAuth 用戶端' });
    return driveStatus();
  }
  try {
    const conn = await drive.open({ interactive, ids: d });
    const remote = readPack(await drive.readFile(conn));
    const { settingsUpdatedAt = 0 } = await get('settingsUpdatedAt');
    const action = decide({ localUpdatedAt: settingsUpdatedAt, syncedAt: d.syncedAt || 0, remoteUpdatedAt: remote ? remote.updatedAt : null });
    const local = await getSettings();
    if (action === 'pull') {
      await saveSettingsLocal(applyRemote(local, remote.settings), { touch: false });
      await set({ settingsUpdatedAt: remote.updatedAt });
      await syncConnections();
      await refreshBadgeAndAlerts();
    } else if (action === 'push') {
      const updatedAt = settingsUpdatedAt || Date.now();
      if (!settingsUpdatedAt) await set({ settingsUpdatedAt: updatedAt });
      await drive.writeFile(conn, packSettings(local, { updatedAt, device: await deviceName() }));
    }
    await setDrive({
      folderId: conn.folderId, fileId: conn.fileId, syncedAt: Date.now(), lastError: null, lastAction: action,
      remoteDevice: action === 'pull' ? remote.device : action === 'push' ? await deviceName() : d.remoteDevice,
    });
  } catch (e) {
    console.warn('[SB] 雲端同步失敗', e);
    await setDrive({ lastError: e.message || String(e), lastErrorCode: e.code || '' });
  }
  return driveStatus();
}

// 改完設定 3 秒後上傳（連續修改只傳一次）；service worker 被關掉也沒關係，15 分鐘的定時檢查會補上
let pushTimer;
function scheduleDrivePush() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => serial(() => driveSync({ quiet: true })), 3000);
}

// 0.1.0 的 ytchat.js 會把「傳送超級留言」面板裡的預覽卡當成已送出，而且每秒記一筆
// （預覽卡沒有訊息 ID，退而用「金額|現在時間」當 key）。真的訊息一定有 ID，key 不含「|」。
async function dropBadHints() {
  const records = await getRecords();
  let n = 0;
  for (const [id, r] of Object.entries(records))
    if (r.hint && id.startsWith('youtube:schint:') && id.includes('|')) { delete records[id]; n++; }
  if (n) await set({ records });
}

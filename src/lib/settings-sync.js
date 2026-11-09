// 設定檔的打包格式與同步判斷。純函式，雲端同步（drive.js）和設定頁的「匯出／匯入設定」共用。
//
// 設定檔（stream-budget-settings.json）：
//   { app: 'stream-budget', kind: 'settings', schema: 1, updatedAt: <毫秒>, device: '<裝置名稱>', settings: {…} }
// settings 包含每月上限、直播主與別名（含鎖定狀態）、自訂平台與項目、顯示與提醒、Google 付款資料勾選等；
// 不包含交易紀錄，也不包含只對這台電腦有意義的欄位（LOCAL_ONLY）。
import { withDefaults } from './budget.js';

/** 每台電腦各自的設定：網站權限是各台 Chrome 分別允許的，同步過去也沒有權限 */
export const LOCAL_ONLY = ['connected'];

export function syncable(settings) {
  const out = { ...settings };
  for (const k of LOCAL_ONLY) delete out[k];
  return out;
}

export function packSettings(settings, { updatedAt = Date.now(), device = '' } = {}) {
  return { app: 'stream-budget', kind: 'settings', schema: 1, updatedAt, device, settings: syncable(settings) };
}

/**
 * 讀設定檔：接受 packSettings 的格式，或「匯出全部」的 { settings, records }。
 * 不是本擴充功能的檔案回傳 null。
 */
export function readPack(data) {
  if (!data || typeof data !== 'object' || !data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings)) return null;
  if (!Array.isArray(data.settings.streamers)) return null;
  return {
    settings: data.settings,
    updatedAt: Number(data.updatedAt) || 0,
    device: typeof data.device === 'string' ? data.device : '',
    records: data.records && typeof data.records === 'object' && !Array.isArray(data.records) ? data.records : null,
  };
}

/** 套用別處來的設定：保留這台電腦自己的欄位，補上新版欄位 */
export function applyRemote(local, remoteSettings) {
  const out = withDefaults({ ...remoteSettings });
  for (const k of LOCAL_ONLY) out[k] = local?.[k] ?? out[k];
  return out;
}

/**
 * 該上傳還是下載：比較兩邊「最後修改設定的時間」，新的贏。
 * - 雲端沒有檔案 → push
 * - 這台從沒同步過（syncedAt = 0）且雲端已有檔案 → pull（新電腦第一次連上，用雲端的設定）
 */
export function decide({ localUpdatedAt = 0, syncedAt = 0, remoteUpdatedAt = null }) {
  if (remoteUpdatedAt == null) return 'push';
  if (!syncedAt) return 'pull';
  if (remoteUpdatedAt > localUpdatedAt) return 'pull';
  if (localUpdatedAt > remoteUpdatedAt) return 'push';
  return 'same';
}

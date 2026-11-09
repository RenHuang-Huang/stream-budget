// 0.2.0 的設定功能，在真的 Chromium 載入擴充功能驗證（npm run e2e:settings）：
// 自訂平台與項目、顯示與提醒開關、直播主鎖定、匯出／匯入設定、Google 雲端硬碟同步（用假的 Drive，不連 Google）
import { createRequire } from 'node:module';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { makeTestExtension, connectAll, root } from './test-extension.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const fixture = readFileSync(path.join(root, 'test/fixtures/hivebee-sponsorship.html'), 'utf8');
const ext = makeTestExtension({ identity: true });
const ctx = await chromium.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'sb-')), {
  channel: 'chromium', timezoneId: 'Asia/Taipei', locale: 'zh-TW',
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
const out = process.env.SHOTS_DIR;
const ok = (msg) => console.log(`✓ ${msg}`);
try {
  let [sw] = ctx.serviceWorkers();
  sw ??= await ctx.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;
  const url = (p) => `chrome-extension://${extId}/${p}`;
  await new Promise((r) => setTimeout(r, 1500)); // 等安裝初始化

  // 假的 Google 雲端硬碟：放在 service worker 的全域，換掉 chrome.identity 與 fetch
  await sw.evaluate(() => {
    const files = new Map(); // id -> { name, mimeType, parents, body, trashed }
    let n = 0;
    globalThis.__drive = files;
    chrome.identity.getAuthToken = async () => ({ token: 'fake-token' });
    chrome.identity.removeCachedAuthToken = async () => {};
    const realFetch = globalThis.fetch;
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
    globalThis.fetch = async (input, opts = {}) => {
      const u = new URL(typeof input === 'string' ? input : input.url);
      if (!/googleapis\.com$/.test(u.hostname)) return realFetch(input, opts);
      if (u.hostname === 'oauth2.googleapis.com') return json({});
      const m = u.pathname.match(/\/files\/?([^/]*)$/);
      const id = m?.[1];
      const method = opts.method || 'GET';
      if (u.pathname.startsWith('/drive/v3/files') && !id && method === 'GET') {
        const q = u.searchParams.get('q');
        const name = q.match(/name = '([^']+)'/)?.[1];
        const parent = q.match(/'([^']+)' in parents/)?.[1];
        const list = [...files].filter(([, f]) => !f.trashed && f.name === name && (!parent || f.parents?.includes(parent)))
          .map(([fid, f]) => ({ id: fid, name: f.name, modifiedTime: new Date().toISOString() }));
        return json({ files: list });
      }
      if (u.pathname.startsWith('/drive/v3/files') && !id && method === 'POST') {
        const meta = JSON.parse(opts.body);
        const fid = `f${++n}`;
        files.set(fid, { ...meta, body: '' });
        return json({ id: fid });
      }
      if (u.pathname.startsWith('/drive/v3/files/') && method === 'GET') {
        const f = files.get(id);
        if (!f) return json({ error: 'not found' }, 404);
        return u.searchParams.get('alt') === 'media' ? new Response(f.body) : json({ id, trashed: !!f.trashed });
      }
      if (u.pathname.startsWith('/upload/drive/v3/files') && method === 'POST') {
        const parts = opts.body.split(/--sb[a-z0-9]+/).filter((x) => x.includes('{'));
        const meta = JSON.parse(parts[0].slice(parts[0].indexOf('{')));
        const body = parts[1].slice(parts[1].indexOf('{')).trim();
        const fid = `f${++n}`;
        files.set(fid, { ...meta, body });
        return json({ id: fid });
      }
      if (u.pathname.startsWith('/upload/drive/v3/files/') && method === 'PATCH') {
        files.get(id).body = opts.body;
        return json({ id });
      }
      return json({ error: 'unhandled', path: u.pathname, method }, 400);
    };
  });

  const opts = await ctx.newPage();
  await opts.setViewportSize({ width: 1180, height: 900 });
  await opts.goto(url('options/options.html'));
  await connectAll(opts, ['hivebee']);
  const msg = (type, payload = {}) => opts.evaluate(([type, payload]) => chrome.runtime.sendMessage({ type, ...payload }).then((r) => r.data), [type, payload]);

  // ── 1. 自訂平台與項目 ──
  await opts.fill('#newPlatName', '買動漫');
  await opts.click('#addPlat');
  const row = opts.locator('#platList li', { hasText: '' }).filter({ has: opts.locator('input[name=label]') });
  await row.locator('.chip-add').fill('周邊');
  await row.locator('.chip-add').press('Enter');
  const yt = opts.locator('#platList li[data-key=youtube] .chip-add');
  await yt.fill('應援周邊');
  await yt.press('Enter');
  // ── 2. 顯示與提醒 ──
  await opts.uncheck('#dispBanner');
  await opts.selectOption('#dispBadge', 'remaining');
  await opts.uncheck('#dispGuard');
  await opts.click('#save');
  await opts.waitForTimeout(500);
  let s = await msg('getSettings');
  const buy = s.customPlatforms[0];
  assert.equal(buy.label, '買動漫');
  assert.deepEqual(s.platformItems[buy.key], ['周邊']);
  assert.deepEqual(s.platformItems.youtube, ['應援周邊']);
  assert.equal(s.display.banner, false);
  assert.equal(s.display.badge, 'remaining');
  assert.equal(s.display.guard, false);
  ok('自訂平台「買動漫」與項目、顯示與提醒設定已儲存');

  // 彈出視窗：選買動漫 → 項目只有周邊；新增一筆
  const popup = await ctx.newPage();
  await popup.setViewportSize({ width: 360, height: 700 });
  await popup.goto(url('popup/popup.html'));
  await popup.waitForSelector('#manualPlatform option', { state: 'attached' });
  await popup.locator('details.fold').nth(1).evaluate((d) => (d.open = true));
  await popup.selectOption('#manualPlatform', buy.key);
  assert.deepEqual(await popup.locator('#manualKind option').allInnerTexts(), ['周邊']);
  await popup.selectOption('#manualPlatform', 'youtube');
  assert.deepEqual(await popup.locator('#manualKind option').allInnerTexts(), ['Super Chat', '會員', '贈送會員', '寶石', '應援周邊']);
  await popup.selectOption('#manualPlatform', buy.key);
  await popup.locator('details.fold').nth(1).evaluate((d) => (d.open = true));
  await popup.fill('[name=amount]', '880');
  await popup.click('#manual button');
  await popup.waitForTimeout(500);
  const sum = await msg('getSummary', {});
  assert.equal(sum.streamers[0].byPlatform[buy.key], 880);
  assert.equal(sum.prefs.banner, false);
  ok('彈出視窗：項目跟著平台變，手動新增「買動漫／周邊 NT$880」計入心可可');
  if (out) await popup.screenshot({ path: `${out}/v2-popup.png`, fullPage: true });

  // 徽章：剩餘金額
  const badge = await sw.evaluate(() => chrome.action.getBadgeText({}));
  assert.equal(badge, `${((3000 - 880) / 1000).toFixed(1)}k`);
  ok(`工具列徽章改成剩餘金額：${badge}`);

  // 狀態條關閉：HiveBee 交易紀錄頁讀得到紀錄，但不顯示狀態條
  await ctx.route('https://www.hivebee.com.tw/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture }));
  const hb = await ctx.newPage();
  const logs = [];
  hb.on('console', (m) => logs.push(m.text()));
  await hb.goto('https://www.hivebee.com.tw/member/history?tab=sponsorship');
  await hb.waitForFunction(() => true);
  await hb.waitForTimeout(2500);
  assert.ok(logs.some((l) => /送出 \d+ 筆/.test(l)), '應該有讀到紀錄');
  assert.equal(await hb.locator('#sb-banner').count(), 0);
  ok('關掉狀態條後，平台頁照樣讀紀錄但不顯示狀態條');
  // 送出前提醒關閉
  const guard = await msg('checkSpend', { platform: 'hivebee', channel: 'cocor0', amount: 100, currency: 'TWD' });
  assert.equal(guard.enabled, false);
  ok('關掉送出前提醒後，checkSpend 回傳 enabled: false');
  await hb.close();

  // ── 3. 直播主鎖定：自己設定的（心可可）不會被自動對應改到 ──
  s = await msg('getSettings');
  const before = JSON.stringify(s.streamers.find((x) => x.id === 'cocoro').aliases);
  await msg('ingest', { records: [{ id: 'yt:test1', platform: 'youtube', channel: 'cocor0 ch.心可可 Cocoro', amount: 100, currency: 'TWD', time: new Date().toISOString(), counted: true },
    { id: 'tw:test1', platform: 'twitch', channel: 'cocoro_tw', amount: 100, currency: 'TWD', time: new Date().toISOString(), counted: true }] });
  const r = await msg('runAutoMatch');
  s = await msg('getSettings');
  assert.equal(JSON.stringify(s.streamers.find((x) => x.id === 'cocoro').aliases), before);
  ok(`立即對應不會改到已鎖定的直播主（新增 ${r.added.length}、補別名 ${r.extended.length}、略過 ${r.skipped.join('、') || '無'}）`);

  // ── 4. 匯出設定 → 匯入：交易紀錄不受影響 ──
  const pack = await msg('exportSettings');
  assert.equal(pack.app, 'stream-budget');
  assert.equal('records' in pack, false);
  assert.ok(pack.settings.streamers.find((x) => x.id === 'cocoro').locked !== false);
  const nRecords = (await msg('getRecords')).length;
  pack.settings.totalLimit = 4321;
  const imp = await msg('importData', { data: pack });
  assert.equal(imp.records, false);
  assert.equal((await msg('getRecords')).length, nRecords);
  assert.equal((await msg('getSettings')).totalLimit, 4321);
  ok(`匯入只有設定的檔案：設定更新、${nRecords} 筆交易紀錄不變`);

  // ── 5. Google 雲端硬碟同步（假的 Drive）──
  let st = await msg('driveConnect');
  assert.equal(st.lastError, null);
  assert.equal(st.lastAction, 'push');
  const driveFiles = () => sw.evaluate(() => [...globalThis.__drive].map(([id, f]) => ({ id, name: f.name, mimeType: f.mimeType, parents: f.parents, body: f.body })));
  let files = await driveFiles();
  const folder = files.find((f) => f.mimeType === 'application/vnd.google-apps.folder');
  const file = files.find((f) => f.name === 'stream-budget-settings.json');
  assert.equal(folder.name, '斗內預算管家');
  assert.deepEqual(file.parents, [folder.id]);
  assert.equal(JSON.parse(file.body).settings.totalLimit, 4321);
  ok('連結後在雲端硬碟建立「斗內預算管家」資料夾並上傳設定檔');

  // 改設定 → 約 3 秒後自動上傳
  s = await msg('getSettings');
  await msg('saveSettings', { settings: { ...s, totalLimit: 5000 } });
  await opts.waitForTimeout(4500);
  files = await driveFiles();
  assert.equal(JSON.parse(files.find((f) => f.name === 'stream-budget-settings.json').body).settings.totalLimit, 5000);
  ok('改完設定後自動上傳（總額上限 5000）');

  // 另一台電腦改了雲端的設定（較新）→ 這台同步時套用，連結狀態保留
  await sw.evaluate(() => {
    for (const f of globalThis.__drive.values()) if (f.name === 'stream-budget-settings.json') {
      const d = JSON.parse(f.body);
      d.updatedAt = Date.now() + 60000;
      d.device = 'macOS（zz99）';
      d.settings.totalLimit = 6000;
      d.settings.streamers.push({ id: 'mac', name: '另一台加的直播主', limit: 500, locked: true, aliases: { hivebee: [], youtube: [], twitch: [] } });
      f.body = JSON.stringify(d);
    }
  });
  st = await msg('driveSyncNow');
  assert.equal(st.lastAction, 'pull');
  assert.equal(st.remoteDevice, 'macOS（zz99）');
  s = await msg('getSettings');
  assert.equal(s.totalLimit, 6000);
  assert.ok(s.streamers.some((x) => x.id === 'mac'));
  assert.deepEqual(s.connected, { hivebee: true });
  ok('雲端較新時下載套用（來自 macOS 的設定），這台的連結平台保留');

  // 新電腦第一次連上：用雲端的設定
  await sw.evaluate(() => chrome.storage.local.set({ drive: { enabled: true, syncedAt: 0 }, settingsUpdatedAt: Date.now() + 999999 }));
  s = await msg('getSettings');
  await sw.evaluate((st) => chrome.storage.local.set({ settings: st }), { ...s, totalLimit: 1 });
  st = await msg('driveSyncNow');
  assert.equal(st.lastAction, 'pull');
  assert.equal((await msg('getSettings')).totalLimit, 6000);
  ok('新電腦第一次連上時，以雲端的設定為準');

  if (out) {
    await opts.reload();
    await opts.waitForTimeout(1500);
    await opts.addStyleTag({ content: '#savebar{display:none!important}' });
    for (const id of ['sec-display', 'sec-platforms', 'sec-cloud', 'sec-streamers', 'sec-data'])
      await opts.locator(`#${id}`).screenshot({ path: `${out}/v2-${id}.png` });
  }

  st = await msg('driveDisconnect');
  assert.equal(st.enabled, false);
  ok('中斷連結');
  console.log('E2E SETTINGS OK');
} finally {
  await ctx.close();
}

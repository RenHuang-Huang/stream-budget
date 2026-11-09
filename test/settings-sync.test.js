import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, withDefaults, badgeText } from '../src/lib/budget.js';
import { packSettings, readPack, applyRemote, decide, syncable } from '../src/lib/settings-sync.js';

const S = withDefaults({ ...DEFAULT_SETTINGS, connected: { hivebee: true } });

test('設定檔不含交易紀錄與這台電腦的連結狀態，但包含直播主（含鎖定）與自訂平台', () => {
  const s = { ...S, streamers: [{ id: 'a', name: '心可可', limit: 1000, locked: true, aliases: { hivebee: ['cocor0'] } }],
    customPlatforms: [{ key: 'c-1', label: '買動漫', color: '--series-5' }], platformItems: { 'c-1': ['周邊'] } };
  const pack = packSettings(s, { updatedAt: 123, device: 'Windows（ab12）' });
  assert.equal(pack.app, 'stream-budget');
  assert.equal(pack.updatedAt, 123);
  assert.equal('connected' in pack.settings, false);
  assert.equal('records' in pack, false);
  assert.deepEqual(pack.settings.streamers[0].locked, true);
  assert.deepEqual(pack.settings.customPlatforms[0].label, '買動漫');
  assert.deepEqual(syncable(s).platformItems, { 'c-1': ['周邊'] });
});

test('readPack 接受設定檔與完整備份，拒絕其他 JSON', () => {
  assert.equal(readPack(null), null);
  assert.equal(readPack({ foo: 1 }), null);
  assert.equal(readPack({ settings: { totalLimit: 1 } }), null); // 沒有 streamers
  const p = readPack(packSettings(S, { updatedAt: 5 }));
  assert.equal(p.updatedAt, 5);
  assert.equal(p.records, null);
  const full = readPack({ settings: S, records: { x: { id: 'x' } } });
  assert.deepEqual(Object.keys(full.records), ['x']);
});

test('套用雲端設定時保留這台電腦的連結狀態，並補上新欄位', () => {
  const remote = { ...syncable(S), totalLimit: 5000, display: { banner: false } };
  delete remote.customPlatforms;
  const out = applyRemote({ ...S, connected: { twitch: true } }, remote);
  assert.equal(out.totalLimit, 5000);
  assert.deepEqual(out.connected, { twitch: true });
  assert.equal(out.display.banner, false);
  assert.equal(out.display.guard, true); // 缺的欄位用預設
  assert.deepEqual(out.customPlatforms, []);
});

test('同步方向：新的贏；新電腦第一次連上用雲端；雲端沒檔案就上傳', () => {
  assert.equal(decide({ localUpdatedAt: 10, syncedAt: 0, remoteUpdatedAt: null }), 'push');
  assert.equal(decide({ localUpdatedAt: 99, syncedAt: 0, remoteUpdatedAt: 10 }), 'pull');
  assert.equal(decide({ localUpdatedAt: 10, syncedAt: 50, remoteUpdatedAt: 20 }), 'pull');
  assert.equal(decide({ localUpdatedAt: 30, syncedAt: 50, remoteUpdatedAt: 20 }), 'push');
  assert.equal(decide({ localUpdatedAt: 20, syncedAt: 50, remoteUpdatedAt: 20 }), 'same');
});

test('工具列徽章：比例、剩餘金額、不顯示', () => {
  const s = { total: 1605, totalLimit: 3500 };
  assert.equal(badgeText(s, 'percent'), '46%');
  assert.equal(badgeText(s, 'remaining'), '1.9k');
  assert.equal(badgeText({ total: 3700, totalLimit: 3500 }, 'remaining'), '-200');
  assert.equal(badgeText({ total: 0, totalLimit: 30000 }, 'remaining'), '30k');
  assert.equal(badgeText(s, 'off'), '');
});

test('舊版設定補上顯示與提醒預設值', () => {
  const old = { ...DEFAULT_SETTINGS };
  delete old.display;
  const s = withDefaults(old);
  assert.deepEqual(s.display, { banner: true, bannerPosition: 'auto', guard: true, notify: true, badge: 'percent' });
  assert.deepEqual(withDefaults({ ...old, display: { badge: 'off' } }).display.badge, 'off');
});

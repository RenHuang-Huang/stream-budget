import { monthKey } from '../src/lib/budget.js';
import { platformLabel, manualPlatforms, platformItems, useSettings } from '../src/lib/platforms.js';

const $ = (s) => document.querySelector(s);
const send = (type, payload = {}) =>
  chrome.runtime.sendMessage({ type, ...payload }).then((r) => (r?.ok ? r.data : Promise.reject(r?.error)));


function meter(spent, limit, lvl) {
  const pct = limit ? Math.min(100, (spent / limit) * 100) : 0;
  return `<div class="meter ${lvl}" role="progressbar" aria-valuemin="0" aria-valuemax="${limit}" aria-valuenow="${spent}"><span style="width:${pct}%"></span></div>`;
}
const fmt = (n) => Math.round(n).toLocaleString('zh-TW');
const STATUS = { warn: '接近上限', over: '超過上限' };
const status = (lvl) => (STATUS[lvl] ? `<span class="status ${lvl}">${STATUS[lvl]}</span>` : '');

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

async function render() {
  const s = await send('getSummary', { month: $('#month').value });

  const left = s.totalLimit - s.total;
  $('#total').innerHTML = `
    <div class="k"><span>本月總額</span>${status(s.totalLevel)}</div>
    <div class="v num"><b>NT$${fmt(s.total)}</b><span>/ ${fmt(s.totalLimit)}</span></div>
    ${meter(s.total, s.totalLimit, s.totalLevel)}
    <div class="d"><span>${left >= 0 ? `剩餘 NT$${fmt(left)}` : `超出 NT$${fmt(-left)}`}</span><span>共 ${s.count} 筆</span></div>`;

  // 只列本月有花費的，花最多的排前面
  const list = s.streamers.filter((x) => x.spent).sort((a, b) => b.spent - a.spent || a.name.localeCompare(b.name));
  $('#streamerCount').textContent = `${list.length} / ${s.streamers.length} 位有花費`;
  $('#streamers').innerHTML = list.map((x) => `
    <li>
      <div class="row"><span class="name">${esc(x.name)}</span>${status(x.level)}<span class="amt num"><b>${fmt(x.spent)}</b> / ${fmt(x.limit)}</span></div>
      ${meter(x.spent, x.limit, x.level)}
      <div class="plat">${Object.entries(x.byPlatform).map(([p, v]) => `${platformLabel(p)} ${fmt(v)}`).join('・')}</div>
    </li>`).join('') || `<li class="empty">${s.streamers.length ? '這個月還沒有花費' : '還沒有設定直播主'}</li>`;

  $('#unmatchedCount').textContent = s.unmatched.length || '';
  $('#unmatched').innerHTML = s.unmatched
    .map((u) => `<li><span class="chip">${esc(platformLabel(u.platform))}</span><span class="ch">${esc(u.channel || '(無名稱)')}</span><span class="amt num">NT$${fmt(u.spent)}</span></li>`).join('')
    || '<li class="muted">沒有未對應的頻道</li>';

  if (!$('#manualPlatform').options.length) {
    $('#manualPlatform').innerHTML = manualPlatforms().map((p) => `<option value="${p.key}">${esc(p.label)}</option>`).join('');
    renderKinds();
  }
  $('#manualStreamer').innerHTML = s.streamers.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('');
}

// 項目跟著平台變（內建項目＋設定頁「平台與項目」加的）
function renderKinds() {
  $('#manualKind').innerHTML = platformItems($('#manualPlatform').value).map((k) => `<option>${esc(k)}</option>`).join('') || '<option>其他</option>';
}
$('#manualPlatform').addEventListener('change', renderKinds);

useSettings(await send('getSettings'));
$('#month').value = monthKey(new Date());
$('#month').addEventListener('change', render);
document.querySelector('[name=date]').valueAsDate = new Date();

$('#manual').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  const streamer = [...$('#manualStreamer').options].find((o) => o.value === f.streamerId);
  await send('addManual', {
    record: {
      platform: f.platform,
      streamerId: f.streamerId,
      channel: streamer?.textContent || '',
      kind: f.kind,
      amount: Number(f.amount),
      currency: 'TWD',
      time: new Date(`${f.date}T12:00:00`).toISOString(),
    },
  });
  e.target.amount.value = '';
  render();
});

// ── 立即更新：開背景分頁抓各已連結平台的最新紀錄，完成後重畫 ──
const fmtTime = (t) => new Date(t).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
let syncTimer;
async function renderSync() {
  const [bf, st] = await Promise.all([send('getBackfillStatus'), send('getSyncStatus')]);
  const running = !!bf?.running;
  $('#syncNow').disabled = running;
  $('#syncNow span').textContent = running ? '更新中…' : '立即更新';
  if (running) {
    const n = Object.values(bf.progress || {}).reduce((a, p) => a + (p.count || 0), 0);
    $('#syncLine').textContent = `${bf.kind === 'sync' ? '更新' : '匯入'}中，已讀 ${n} 筆（背景分頁完成後會自動關閉）`;
  } else {
    $('#syncLine').textContent = st.lastSyncAt ? `上次更新：${fmtTime(st.lastSyncAt)}` : '';
  }
  clearTimeout(syncTimer);
  if (running) syncTimer = setTimeout(async () => { await render(); renderSync(); }, 1500);
}
$('#syncNow').addEventListener('click', async () => {
  const r = await send('syncNow');
  if (!r.started && r.reason === 'noConnection') { $('#syncLine').textContent = '還沒有連結任何平台，請到「設定」連結'; return; }
  renderSync();
});

$('#openStats').addEventListener('click', () => { chrome.tabs.create({ url: chrome.runtime.getURL('stats/stats.html') }); });
$('#openOptions').addEventListener('click', () => { chrome.runtime.openOptionsPage(); });

render();
renderSync();

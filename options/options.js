import { aliasPlatforms, connectables, allPlatforms, builtinItems, useSettings, CUSTOM_COLORS } from '../src/lib/platforms.js';

const $ = (s) => document.querySelector(s);
const send = (type, payload = {}) =>
  chrome.runtime.sendMessage({ type, ...payload }).then((r) => (r?.ok ? r.data : Promise.reject(r?.error)));

const PLATS = aliasPlatforms().map((p) => p.key);

// 直播主表格：每個支援別名的平台一欄（平台清單見 src/lib/platforms.js）
$('#cols').innerHTML = `<col class="c-name"><col class="c-limit">${'<col>'.repeat(PLATS.length)}<col class="c-lock"><col class="c-del">`;
$('#heads').innerHTML = '<th>名稱</th><th>月上限 NT$</th>' +
  aliasPlatforms().map((p) => `<th><span class="plat"><i style="background:var(${p.color})"></i>${p.label} 別名</span></th>`).join('') +
  '<th title="鎖定的直播主，自動對應不會修改他的別名">鎖定</th><th aria-label="刪除"></th>';
let settings;
// 平台與項目的編輯中狀態（按儲存才寫回設定）
let draft = { customPlatforms: [], platformItems: {} };
// 每個平台已有幾筆紀錄：有紀錄的自訂平台不能刪（刪了那些紀錄就不知道是哪個平台）
let recordCounts = {};
// 刪掉的「自動」直播主的頻道：儲存時加進 autoMatchIgnore，之後不再自動建立
const pendingIgnore = new Set();

function rowHtml(s) {
  const tr = document.createElement('tr');
  tr.dataset.id = s.id;
  if (s.auto) tr.dataset.auto = '1';
  tr.innerHTML = `
    <td><div class="namecell"><input name="name">${s.auto ? '<span class="badge" title="由系統依頻道名稱自動建立">自動</span>' : ''}</div></td>
    <td><input name="limit" type="number" min="0"></td>
    ${PLATS.map((p) => `<td><input name="${p}" placeholder="—"></td>`).join('')}
    <td class="lockcell"><input type="checkbox" name="locked" aria-label="鎖定（自動對應不會修改）" title="鎖定：自動對應不會修改這位直播主的別名"></td>
    <td><button class="del" title="刪除" aria-label="刪除"><svg class="i" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg></button></td>`;
  tr.querySelector('[name=name]').value = s.name;
  tr.querySelector('[name=limit]').value = s.limit ?? settings.defaultStreamerLimit;
  for (const p of PLATS) tr.querySelector(`[name=${p}]`).value = (s.aliases?.[p] || []).join(', ');
  tr.querySelector('[name=locked]').checked = s.locked ?? !s.auto;
  tr.querySelector('.del').onclick = () => {
    if (s.auto) for (const p of PLATS) for (const a of s.aliases?.[p] || []) pendingIgnore.add(a);
    tr.remove();
    markDirty();
  };
  return tr;
}

function render() {
  useSettings(settings);
  const d = settings.display;
  $('#dispBanner').checked = d.banner !== false;
  $('#dispBannerPos').value = d.bannerPosition || 'auto';
  $('#dispBannerPos').disabled = d.banner === false;
  $('#dispGuard').checked = d.guard !== false;
  $('#dispNotify').checked = d.notify !== false;
  $('#dispBadge').value = d.badge || 'percent';
  draft = {
    customPlatforms: (settings.customPlatforms || []).map((p) => ({ ...p })),
    platformItems: Object.fromEntries(Object.entries(settings.platformItems || {}).map(([k, v]) => [k, [...v]])),
  };
  renderPlatforms();
  for (const k of ['totalLimit', 'defaultStreamerLimit', 'warnRatio', 'bitsToTWD']) $(`#${k}`).value = settings[k];
  $('#autoMatch').checked = settings.autoMatch !== false;
  $('#usdToTWD').value = settings.fxRates?.USD ?? 32;
  $('#syncInterval').value = String(settings.syncInterval ?? 360);
  $('#rows').replaceChildren(...settings.streamers.map(rowHtml));
  const profiles = Object.entries(settings.gpayProfiles || {});
  $('#gpayProfiles').replaceChildren(
    ...(profiles.length
      ? profiles.map(([name, on]) => {
          const l = Object.assign(document.createElement('label'), { className: 'switch' });
          const cb = Object.assign(document.createElement('input'), { type: 'checkbox', checked: on !== false });
          cb.dataset.name = name;
          l.append(cb, name);
          return l;
        })
      : [Object.assign(document.createElement('span'), { className: 'empty', textContent: '尚未讀到任何付款資料' })]),
  );
}

// ── 儲存列：有改動就提示「尚未儲存」 ──
function setSaveState(state, text) {
  $('#savebar').className = `savebar ${state}`;
  $('#status').textContent = text;
}
function markDirty() { setSaveState('dirty', '有尚未儲存的變更'); }
const markClean = () => setSaveState('', '設定都已儲存');
for (const id of ['#sec-limits', '#sec-display', '#sec-streamers', '#sec-platforms', '#sec-gpay']) {
  $(id).addEventListener('input', markDirty);
  $(id).addEventListener('change', markDirty);
}

function collect() {
  const num = (id) => Number($(`#${id}`).value);
  const split = (v) => v.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
  return {
    ...settings,
    totalLimit: num('totalLimit'),
    defaultStreamerLimit: num('defaultStreamerLimit'),
    warnRatio: num('warnRatio'),
    bitsToTWD: num('bitsToTWD'),
    autoMatch: $('#autoMatch').checked,
    display: {
      ...settings.display,
      banner: $('#dispBanner').checked,
      bannerPosition: $('#dispBannerPos').value,
      guard: $('#dispGuard').checked,
      notify: $('#dispNotify').checked,
      badge: $('#dispBadge').value,
    },
    customPlatforms: draft.customPlatforms.map((p) => ({ ...p, label: p.label.trim() })).filter((p) => p.label),
    platformItems: Object.fromEntries(Object.entries(draft.platformItems).filter(([, v]) => v.length)),
    fxRates: { ...(settings.fxRates || {}), USD: num('usdToTWD') || 32 },
    syncInterval: Number($('#syncInterval').value),
    autoMatchIgnore: [...new Set([...(settings.autoMatchIgnore || []), ...pendingIgnore])],
    gpayProfiles: Object.fromEntries(
      [...document.querySelectorAll('#gpayProfiles input[type=checkbox]')].map((cb) => [cb.dataset.name, cb.checked]),
    ),
    streamers: [...$('#rows').children]
      .map((tr) => ({
        id: tr.dataset.id,
        name: tr.querySelector('[name=name]').value.trim(),
        limit: Number(tr.querySelector('[name=limit]').value),
        aliases: Object.fromEntries(PLATS.map((p) => [p, split(tr.querySelector(`[name=${p}]`).value)])),
        locked: tr.querySelector('[name=locked]').checked,
        ...(tr.dataset.auto ? { auto: true } : {}),
      }))
      .filter((s) => s.name),
  };
}

$('#add').onclick = () => {
  const tr = rowHtml({ id: `s${Date.now()}`, name: '', limit: Number($('#defaultStreamerLimit').value) });
  $('#rows').appendChild(tr);
  tr.querySelector('[name=name]').focus();
  markDirty();
};

$('#runAutoMatch').onclick = async () => {
  // 先存下目前表單，避免對應完重畫時把還沒儲存的修改蓋掉
  settings = collect();
  await send('saveSettings', { settings });
  pendingIgnore.clear();
  const r = await send('runAutoMatch');
  settings = await send('getSettings');
  render();
  markClean();
  const skipped = r.skipped?.length ? `；${r.skipped.join('、')} 已鎖定，相近的頻道留在「未對應」` : '';
  $('#autoMatchStatus').textContent =
    (r.added.length || r.extended.length
      ? `新增 ${r.added.length} 位${r.added.length ? `（${r.added.join('、')}）` : ''}；補別名 ${r.extended.length} 位`
      : '沒有可以自動對應的頻道') + skipped;
};

$('#dispBanner').addEventListener('change', (e) => { $('#dispBannerPos').disabled = !e.target.checked; });

// ── 平台與項目 ──
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const X = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
const COLOR_NAMES = { '--series-1': '藍', '--series-2': '橘', '--series-3': '綠', '--series-4': '黃', '--series-5': '粉', '--series-6': '紫' };

function renderPlatforms() {
  // 用草稿裡的自訂平台列出（還沒儲存的新平台也要出現）
  useSettings({ ...settings, customPlatforms: draft.customPlatforms.filter((p) => p.label.trim()), platformItems: draft.platformItems });
  const list = allPlatforms();
  const drafts = new Map(draft.customPlatforms.map((p) => [p.key, p]));
  for (const p of draft.customPlatforms) if (!list.some((x) => x.key === p.key)) list.splice(list.length - 1, 0, { ...p, custom: true, color: p.color });
  $('#platList').replaceChildren(...list.map((p) => {
    const li = document.createElement('li');
    li.dataset.key = p.key;
    const cp = drafts.get(p.key);
    const n = recordCounts[p.key] || 0;
    li.innerHTML = cp
      ? `<div class="plat-head"><i class="sw" style="background:var(${cp.color})"></i>
           <input name="label" maxlength="20" aria-label="平台名稱" value="${esc(cp.label)}">
           <select name="color" aria-label="顏色">${CUSTOM_COLORS.map((c) => `<option value="${c}" ${c === cp.color ? 'selected' : ''}>${COLOR_NAMES[c]}</option>`).join('')}</select></div>`
      : `<div class="plat-head"><i class="sw" style="background:var(${p.color})"></i><span>${esc(p.label)}</span><small>內建</small></div>`;
    const chips = document.createElement('div');
    chips.className = 'chips';
    chips.innerHTML =
      builtinItems(p.key).map((it) => `<span class="chip" title="內建項目">${esc(it)}</span>`).join('') +
      (draft.platformItems[p.key] || []).map((it, i) => `<span class="chip extra">${esc(it)}<button type="button" data-i="${i}" aria-label="移除 ${esc(it)}">${X}</button></span>`).join('') +
      `<input class="chip-add" maxlength="20" placeholder="＋ 新增項目" aria-label="替 ${esc(p.label)} 新增項目">`;
    li.appendChild(chips);
    const del = document.createElement('div');
    if (cp) {
      del.innerHTML = `<button class="del" type="button" aria-label="刪除平台" ${n ? 'disabled' : ''} title="${n ? `已有 ${n} 筆紀錄，不能刪除（可以改名）` : '刪除平台'}">${X}</button>`;
      del.querySelector('button').onclick = () => {
        draft.customPlatforms = draft.customPlatforms.filter((x) => x.key !== p.key);
        delete draft.platformItems[p.key];
        markDirty();
        renderPlatforms();
      };
    }
    li.appendChild(del);
    // 事件
    if (cp) {
      li.querySelector('[name=label]').oninput = (e) => { cp.label = e.target.value; };
      li.querySelector('[name=color]').onchange = (e) => { cp.color = e.target.value; li.querySelector('.sw').style.background = `var(${cp.color})`; };
    }
    chips.querySelectorAll('button[data-i]').forEach((b) => (b.onclick = () => {
      draft.platformItems[p.key].splice(Number(b.dataset.i), 1);
      markDirty();
      renderPlatforms();
    }));
    const input = chips.querySelector('.chip-add');
    const add = () => {
      const v = input.value.trim();
      if (!v) return;
      const items = (draft.platformItems[p.key] ||= []);
      if (!builtinItems(p.key).includes(v) && !items.includes(v)) items.push(v);
      markDirty();
      renderPlatforms();
      $(`#platList li[data-key="${p.key}"] .chip-add`)?.focus();
    };
    input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
    input.onblur = add;
    return li;
  }));
}

$('#addPlat').onclick = () => {
  const label = $('#newPlatName').value.trim();
  if (!label) { $('#platStatus').textContent = '請先輸入平台名稱'; $('#newPlatName').focus(); return; }
  if (allPlatforms().some((p) => p.label === label) || draft.customPlatforms.some((p) => p.label === label)) {
    $('#platStatus').textContent = `已經有「${label}」`;
    return;
  }
  const used = new Set(draft.customPlatforms.map((p) => p.color));
  const color = CUSTOM_COLORS.find((c) => !used.has(c)) || CUSTOM_COLORS[0];
  draft.customPlatforms.push({ key: `c-${Date.now().toString(36)}`, label, color });
  $('#newPlatName').value = '';
  $('#platStatus').textContent = `已新增「${label}」，可以替它加項目，記得按儲存`;
  markDirty();
  renderPlatforms();
};
$('#newPlatName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#addPlat').click(); } });

// ── 雲端同步 ──
const fmtTime = (t) => new Date(t).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
async function renderCloud(st) {
  st ||= await send('driveStatus');
  $('#cloudFolder').textContent = st.folderName;
  const box = $('#cloudBox');
  const on = st.enabled && st.permitted;
  $('#cloudConnect').hidden = on;
  $('#cloudSync').hidden = !on;
  $('#cloudOff').hidden = !st.enabled;
  $('#cloudConnect').disabled = !st.configured;
  let text, state;
  if (!st.configured) {
    text = '這個版本還沒設定 Google 登入用的 OAuth 用戶端，暫時無法使用（開發者請見 docs/Google雲端同步設定.md）';
    state = 'warn';
  } else if (!st.enabled) {
    text = '尚未連結。連結後，這台電腦的設定會和雲端硬碟上的設定檔保持一致。';
    state = '';
  } else if (st.lastError) {
    text = `同步失敗：${st.lastError}`;
    state = 'error';
  } else if (st.syncedAt) {
    const what = { push: '已上傳這台電腦的設定', pull: `已套用雲端的設定${st.remoteDevice ? `（來自 ${st.remoteDevice}）` : ''}`, same: '設定已是最新' }[st.lastAction] || '已同步';
    text = `${what}・${fmtTime(st.syncedAt)}`;
    state = 'on';
  } else {
    text = '已連結，等待第一次同步…';
    state = 'on';
  }
  box.dataset.state = state;
  $('#cloudStatus').textContent = text;
}
async function afterCloudAction(st) {
  await renderCloud(st);
  if (st?.lastAction === 'pull') { settings = await send('getSettings'); render(); markClean(); }
}
$('#cloudConnect').onclick = async () => {
  // 權限要在點擊當下要（前面不能有 await）
  const ok = await chrome.permissions.request({ permissions: ['identity'] }).catch(() => false);
  if (!ok) { $('#cloudStatus').textContent = '需要允許「登入 Google 帳號」權限才能同步'; return; }
  $('#cloudStatus').textContent = '連結中…（請在跳出的視窗選擇 Google 帳號並允許）';
  await afterCloudAction(await send('driveConnect').catch((e) => ({ lastError: String(e) })));
};
$('#cloudSync').onclick = async () => {
  $('#cloudStatus').textContent = '同步中…';
  await afterCloudAction(await send('driveSyncNow'));
};
$('#cloudOff').onclick = async () => {
  await renderCloud(await send('driveDisconnect'));
  await chrome.permissions.remove({ permissions: ['identity'] }).catch(() => {});
  renderCloud();
};

$('#save').onclick = async () => {
  settings = collect();
  pendingIgnore.clear();
  await send('saveSettings', { settings });
  settings = await send('getSettings');
  render();
  setTimeout(() => renderCloud(), 4500); // 約 3 秒後上傳雲端，之後更新狀態
  setSaveState('saved', '已儲存');
  setTimeout(() => $('#savebar').classList.contains('saved') && markClean(), 2000);
};

function download(data, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = `${name}-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
}
$('#exportSettings').onclick = async () => download(await send('exportSettings'), 'stream-budget-settings');
$('#export').onclick = async () => download(await send('exportData'), 'stream-budget');

$('#import').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  let data;
  try { data = JSON.parse(await file.text()); } catch { data = null; }
  let r;
  try { r = await send('importData', { data }); } catch {
    setSaveState('dirty', '這不是斗內預算管家匯出的 JSON 檔，沒有匯入');
    return;
  }
  settings = await send('getSettings');
  render();
  setSaveState('saved', r.records
    ? '已匯入設定與交易紀錄；換電腦或改裝商店版時，請到「連結平台」重新允許網站存取'
    : '已匯入設定（交易紀錄沒有變動）');
  setTimeout(() => $('#savebar').classList.contains('saved') && markClean(), 6000);
};

$('#clear').onclick = async () => {
  // 不用 confirm()：彈窗會卡住自動化測試，改成按兩次確認
  const b = $('#clear');
  if (b.dataset.armed) { await send('clearRecords'); b.textContent = '已清除'; delete b.dataset.armed; return; }
  b.dataset.armed = '1';
  b.textContent = '再按一次確認清除';
};

// ── 自動更新 ──
async function renderSync() {
  const st = await send('getSyncStatus');
  const last = st.lastSyncAt ? new Date(st.lastSyncAt).toLocaleString('zh-TW') : '尚未更新過';
  let next = '';
  if (st.interval) {
    const due = st.lastSyncAt + st.interval * 60000;
    next = due <= Date.now()
      ? (st.platformOpen ? '・即將更新' : '・已到更新時間，打開 HiveBee／YouTube／Twitch 任一頁面時執行')
      : `・下次約 ${new Date(due).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
  }
  $('#syncStatus').textContent = `上次更新：${last}${next}`;
}
$('#syncInterval').onchange = async () => {
  settings = { ...settings, syncInterval: Number($('#syncInterval').value) };
  await send('saveSettings', { settings });
  renderSync();
};
$('#syncNow').onclick = async () => {
  const r = await send('syncNow');
  $('#syncStatus').textContent = r.started ? '更新中…（背景分頁完成後會自動關閉）'
    : r.reason === 'busy' ? '目前已有匯入／更新在進行'
    : r.reason === 'noConnection' ? '請先在上方連結至少一個平台' : '無法開始';
  renderBackfill();
  setTimeout(renderSync, 4000);
};

// ── 匯入過去紀錄 ──
const fmtDate = (s) => (s ? new Date(s.length === 10 ? `${s}T12:00:00` : s).toLocaleDateString('zh-TW') : '—');
let pollTimer;
async function renderBackfill() {
  const bf = await send('getBackfillStatus');
  const running = !!bf?.running;
  $('#backfillStart').disabled = !!running;
  $('#backfillStart').textContent = running ? '匯入中…' : '開始匯入';
  if (!running && !Object.values(connections).some(Boolean)) $('#backfillStart').disabled = true;
  const items = Object.entries(bf?.progress || {}).filter(([k, p]) => k !== 'gpay' && p.label);
  $('#backfillProgress').replaceChildren(
    ...items.map(([, p]) => {
      const li = document.createElement('li');
      li.className = p.done ? 'done' : '';
      const dot = Object.assign(document.createElement('span'), { className: 'dot' });
      const text = Object.assign(document.createElement('span'), {
        textContent: `${p.label}${p.done ? '（完成）' : ''}：已讀 ${p.count ?? 0} 筆，最舊到 ${fmtDate(p.oldest)}`,
      });
      li.append(dot, text);
      return li;
    }),
  );
  if (bf?.finishedAt) {
    const li = Object.assign(document.createElement('li'), { className: 'summary' });
    li.textContent = bf.kind === 'sync'
      ? `自動更新完成（${new Date(bf.finishedAt).toLocaleString('zh-TW')}）`
      : `匯入結束（${new Date(bf.finishedAt).toLocaleString('zh-TW')}，${bf.months ? `近 ${bf.months} 個月` : '全部'}）`;
    $('#backfillProgress').appendChild(li);
  }
  clearTimeout(pollTimer);
  if (running) pollTimer = setTimeout(renderBackfill, 1500);
  // 付款資料清單可能多了；表單有還沒儲存的修改時不重畫，免得蓋掉
  else if (bf?.finishedAt && !$('#savebar').classList.contains('dirty')) { settings = await send('getSettings'); render(); renderSync(); }
}

// ── 連結平台 ──
// 勾選：先向使用者要網站權限（chrome.permissions.request 要在點擊當下呼叫，前面不能有 await），允許後才記下並註冊
// 取消：收回網站權限。實際狀態以背景回傳的 getConnections 為準（使用者也可能從 chrome://extensions 收回）。
let connections = {};
const hostOf = (o) => o.replace(/^https:\/\//, '').replace(/\/\*$/, '');
function renderConnections() {
  $('#connectList').replaceChildren(...connectables().map((item) => {
    const on = !!connections[item.key];
    const li = document.createElement('li');
    li.className = on ? 'on' : '';
    li.innerHTML = `
      <label class="switch"><input type="checkbox" ${on ? 'checked' : ''} aria-label="連結 ${item.label}"></label>
      <div><div class="name">${item.color ? `<i style="background:var(${item.color})"></i>` : ''}${item.label}<span class="state">${on ? '已連結' : '未連結'}</span></div>
      <div class="about">${item.connect.desc}</div></div>
      <div class="sites">${[...new Set(item.connect.origins.map(hostOf))].join('、')}</div>`;
    li.querySelector('input').onchange = (e) => toggleConnection(item, e.target.checked, e.target);
    return li;
  }));
  $('#backfillStart').title = Object.values(connections).some(Boolean) ? '' : '請先在上方連結至少一個平台';
}

function toggleConnection(item, on, input) {
  const origins = item.connect.origins;
  const ask = on ? chrome.permissions.request({ origins }) : chrome.permissions.remove({ origins });
  ask.then(async (ok) => {
    if (on && !ok) { input.checked = false; return; } // 使用者在 Chrome 的詢問視窗按了拒絕
    connections = await send('setConnected', { key: item.key, on });
    renderConnections();
    renderBackfill();
  }).catch((e) => { input.checked = !on; alertLine(`連結 ${item.label} 失敗：${e.message || e}`); });
}
const alertLine = (msg) => $('#connectList').after(Object.assign(document.createElement('p'), { className: 'hint', role: 'alert', textContent: msg }));

$('#backfillStart').onclick = async () => {
  $('#welcome').hidden = true;
  $('#backfillSkip').hidden = true;
  await send('startBackfill', { months: Number($('#backfillMonths').value) });
  renderBackfill();
};
$('#backfillSkip').onclick = async () => {
  await send('skipSetup');
  $('#welcome').hidden = true;
  $('#backfillSkip').hidden = true;
};

settings = await send('getSettings');
for (const r of await send('getRecords')) recordCounts[r.platform] = (recordCounts[r.platform] || 0) + 1;
render();
// 打開設定頁時跟雲端比對一次（另一台電腦改過設定的話，這裡就會套用）
renderCloud().then(async () => {
  const st = await send('driveStatus');
  if (st.enabled && st.permitted && st.configured) await afterCloudAction(await send('driveSyncNow'));
});
connections = await send('getConnections');
renderConnections();
if (!(await send('getSetupDone'))) {
  $('#connectWelcome').hidden = Object.values(connections).some(Boolean);
  $('#welcome').hidden = false;
  $('#backfillSkip').hidden = false;
}
renderBackfill();
renderSync();

// ── 左側導覽：捲到哪一區就標示哪一項 ──
const navLinks = [...document.querySelectorAll('.nav a')];
const io = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      navLinks.forEach((a) => a.classList.toggle('on', a.getAttribute('href') === `#${e.target.id}`));
    }
  },
  { rootMargin: '-20% 0px -70% 0px' },
);
document.querySelectorAll('.main > section').forEach((sec) => io.observe(sec));
navLinks[0]?.classList.add('on');
// 最後幾區太短、到不了偵測線：捲到底時直接標示最後一區
addEventListener('scroll', () => {
  if (innerHeight + scrollY < document.documentElement.scrollHeight - 4) return;
  navLinks.forEach((a, i) => a.classList.toggle('on', i === navLinks.length - 1));
}, { passive: true });

// ── 外觀：跟隨系統／淺色／深色（存在 localStorage，三個頁面共用，見 ui/theme.js）──
function renderTheme() {
  const pref = window.SBTheme.get();
  for (const b of $('#themePick').children) b.setAttribute('aria-checked', String(b.dataset.v === pref));
  const sysDark = matchMedia('(prefers-color-scheme: dark)').matches;
  $('#themeSys').textContent = `（目前${sysDark ? '深色' : '淺色'}）`;
}
$('#themePick').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) window.SBTheme.set(b.dataset.v);
});
addEventListener('sb-themechange', renderTheme);
renderTheme();

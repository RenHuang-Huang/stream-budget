# Chrome Web Store 上架資料

上架與送審用的資訊。改到 `manifest.json` 的權限、網站存取、說明或資料處理方式時，這份要一起更新。

最後更新：2026-11-09（對應 manifest `version` 0.2.0）

## 商店資訊

| 欄位 | 內容 |
|---|---|
| 名稱 | 斗內預算管家 |
| 簡短說明（≤132 字元） | 整理 HiveBee / YouTube / Twitch 的贊助紀錄，依直播主與總額設定每月上限。 |
| 類別 | 生產力工具（Productivity） |
| 語言 | 中文（台灣） |
| 圖示 | `icons/icon128.png` |
| 發布方式（Visibility） | **不公開（Unlisted）**：不會出現在搜尋結果，只有拿到商店連結的人能安裝；仍會審查，裝了之後會自動更新 |
| 隱私權政策網址 | <https://github.com/RenHuang-Huang/stream-budget/blob/main/PRIVACY.md> |
| 支援網址 | <https://github.com/RenHuang-Huang/stream-budget/issues> |

### 詳細說明（草稿）

幫你掌握每個月花在直播贊助上的錢。

- 自動整理 HiveBee 付費贊助與 VIP 訂閱、YouTube 會員與超級留言（從 Google 付款中心）、Twitch 訂閱與 Bits 的紀錄
- 依直播主與總額設定每月上限，接近或超過時提醒
- 在贊助按鈕旁顯示「送出後本月會變成多少」（只提醒，不影響送出）
- 自己選要連結哪些平台，沒連結的網站完全不讀取
- 可以自訂平台與項目（例如買動漫的周邊），手動記錄其他地方的花費
- 設定檔可同步到你自己的 Google 雲端硬碟（選用），多台電腦保持一致
- 跨平台自動把同一位直播主的頻道對應在一起
- 每月趨勢、平台比例、日曆熱力圖等統計圖表
- 所有資料只存在你的電腦，不會上傳到任何伺服器

### 商店圖片

`npm run store:shots` 從 `docs/images/` 的教學截圖（虛構資料）產生，輸出到 `docs/store/`：

- [x] 截圖 1280×800：`screenshot-1-stats.png`（每月圖表）、`screenshot-2-popup.png`（彈出視窗）、`screenshot-3-guard.png`（送出前提醒）、`screenshot-4-connect.png`（連結平台）、`screenshot-5-streamers.png`（直播主對應）
- [x] 小型宣傳圖塊 440×280：`promo-small-440x280.png`

截圖與圖示都沒有使用 YouTube、Twitch、HiveBee、Google 的 logo；平台名稱只用來描述支援哪些網站。介面改版後先跑 `npm run docs:shots` 再跑 `npm run store:shots`。

## 單一用途說明

追蹤使用者自己在直播平台（HiveBee、YouTube、Twitch）的贊助花費，並依使用者設定的每月預算提醒。

## 權限使用理由

| 權限 | 理由 | 程式位置 |
|---|---|---|
| `storage` | 在本機儲存使用者的設定（每月上限、直播主別名）與讀到的贊助紀錄；`storage.session` 記錄目前開著哪些平台頁面與匯入進度 | `src/background.js` |
| `notifications` | 某位直播主或本月總額達到提醒門檻、超過上限時通知使用者 | `src/background.js` |
| `scripting` | 使用者在選項頁勾選要連結的平台並允許網站存取後，才為那些網站註冊讀取紀錄與顯示提醒的腳本；取消連結時移除。沒連結的網站不會注入任何腳本 | `src/background.js`（`syncConnections`） |
| `alarms` | 依使用者選擇的頻率（關閉／每小時／每 6 小時／每天）定期檢查是否需要自動更新紀錄；開啟雲端同步時，同一個定時檢查也比對雲端設定檔 | `src/background.js` |
| `identity`（選用，`optional_permissions`） | 使用者在設定頁「雲端同步」按「連結 Google 雲端硬碟」時才要求，用 `chrome.identity.getAuthToken` 取得 Google 授權，把設定檔存到使用者自己的雲端硬碟。授權範圍只有 `drive.file`（只能存取擴充功能自己建立的資料夾與檔案）。按「中斷連結」會撤銷授權並移除權限 | `src/lib/drive.js`、`src/background.js`（`driveSync`） |

未要求 `tabs` 權限：`chrome.tabs.create/remove/get` 只用來開關擴充功能自己開的背景分頁，不讀取分頁網址或標題。

## 網站存取（選用，使用者勾選才要求）

所有網站都放在 `optional_host_permissions`，安裝時不要求任何網站權限。使用者在選項頁「連結平台」打開某個平台時，Chrome 才詢問是否允許讀取該網站；允許後才註冊該平台的腳本。關掉開關會同時收回權限。


| 網站 | 理由 |
|---|---|
| `https://www.hivebee.com.tw/*`、`https://hivebee.com.tw/*` | 讀取使用者「交易紀錄」頁的付費贊助、VIP 訂閱；在贊助頁顯示送出前提醒 |
| `https://www.youtube.com/*` | 在直播頁顯示本月狀態；在直播聊天室偵測使用者自己送出的超級留言（補上付款紀錄缺的頻道名稱），並在超級留言面板顯示送出前提醒 |
| `https://pay.google.com/gp/w/*` | 讀取 Google 付款中心目前選擇的付款資料名稱，讓使用者決定哪些付款資料要計入 |
| `https://payments.google.com/payments/u/*/timelineview*` | 讀取 Google 付款中心「活動」清單裡的 YouTube 與 Google Play（Twitch）交易 |
| `https://www.twitch.tv/*` | 讀取錢包頁的付款紀錄與 Bits 使用紀錄；在聊天室顯示 Cheer 的送出前提醒 |

`web_accessible_resources`：`src/lib/gpay.js` 只開放給 `https://payments.google.com/*`，讓付款中心 iframe 裡的 content script 以模組方式載入解析程式。

`twitch-main.js` 以 `"world": "MAIN"` 執行：Twitch 錢包頁的交易資料只存在網頁的 React 元件裡，隔離環境讀不到。這支腳本只讀取資料、寫到 `<tr data-sb>` 屬性，不修改頁面、不送出任何請求。

`oauth2`：`client_id` 是 Google Cloud 上「Chrome 擴充功能」類型的 OAuth 用戶端（綁定商店版的擴充功能 ID），`scopes` 只有 `https://www.googleapis.com/auth/drive.file`。建立方式見 [docs/Google雲端同步設定.md](docs/Google雲端同步設定.md)；`npm run pack` 發現還是範本值時會警告。

## 遠端程式碼

不使用。所有程式碼都包在擴充功能裡；圖表函式庫 Chart.js 與 D3 放在 `vendor/`（附授權檔），不從 CDN 載入。

## 資料使用揭露（Privacy practices）

| 項目 | 是否收集 | 說明 |
|---|---|---|
| 財務與付款資訊 | 是 | 贊助交易的日期、金額、頻道、方案名稱；**只存在使用者本機的 `chrome.storage.local`** |
| 網站內容 | 是 | 只讀取上述交易紀錄頁與贊助頁需要的欄位 |
| 個人識別資訊 | 是 | Google 付款資料的名稱（用來讓使用者選擇要計入哪些付款資料）；只存在本機 |
| 驗證資訊、健康、位置、網頁瀏覽紀錄、使用者活動、個人通訊 | 否 | — |

承諾（三項都勾選）：

- 不將使用者資料出售或轉移給第三方
- 不將使用者資料用於與單一用途無關的目的
- 不將使用者資料用於判斷信用或放款

不需要也沒有任何後端伺服器。唯一的網路請求是使用者自己開啟「雲端同步」後，呼叫 Google Drive API（`www.googleapis.com`）讀寫使用者自己雲端硬碟裡的設定檔；設定檔不含交易紀錄。沒開雲端同步時，擴充功能不會發出任何網路請求。

### 隱私權政策

- [x] 本 repo 的 [`PRIVACY.md`](PRIVACY.md)（中文＋英文摘要），網址見上方「商店資訊」。repo 是公開的，推到 `main` 後網址就能開。改到資料處理方式時要同步更新這份與上面的揭露表。

## 送審注意事項

- 需要使用者先登入各平台帳號才能讀到紀錄；審查人員沒有帳號時，可在說明附上測試步驟，或提供操作影片。
- 「匯入過去紀錄」和自動更新會在背景開啟分頁並自動翻頁，完成後關閉；只開使用者已連結的平台，自動更新只在使用者開著已連結平台的頁面時才執行。
- 審查步驟：安裝後在選項頁「連結平台」打開要測試的平台並按「允許」，再到該平台頁面操作。

## 上架步驟

1. 註冊 [Chrome Web Store 開發人員帳戶](https://chrome.google.com/webstore/devconsole)（一次性 US$5，需開啟 Google 帳戶兩步驟驗證）；交易者身分選「非交易者」。
2. `npm test` 確認通過，`npm run pack` 產生 `dist/stream-budget-<version>.zip`（只含 `manifest.json`、`icons/`、`src/`、`popup/`、`options/`、`stats/`、`ui/`、`vendor/`）。
3. 開發人員主控台 →「新增項目」→ 上傳 zip。
4. **商品詳細資料**：照「商店資訊」填寫名稱、說明、類別、語言；上傳 `docs/store/` 的圖片。
5. **隱私權**：填「單一用途說明」、每個權限的理由（照「權限使用理由」與「網站存取」兩張表）、遠端程式碼選「否」、資料使用勾選「資料使用揭露」表中的項目與三項承諾、隱私權政策網址。
6. **發布設定**：瀏覽權限選「不公開」；地區保留全部或只選台灣。
7. 「測試說明」欄貼上下方的審查步驟後送審。通過後把商店連結給使用者。

### 給審查人員的測試說明（英文，貼到 Test instructions）

> No account or server is needed to see the extension's core UI. After installing, open the options page → "連結平台" (Connect platforms) and toggle a platform; Chrome will ask for that site's permission. Transaction pages require the reviewer's own logged-in account on HiveBee / Google Payments / Twitch, so they may show no records. You can instead use "手動新增一筆" (Add manually) in the popup to add a record and see the monthly budget progress, notifications and charts. All data stays in chrome.storage.local; the extension makes no network requests.

### 從「載入未封裝項目」改用商店版

商店版的擴充功能 ID 和本機載入的不同，資料不會自動帶過去：

1. 在舊版設定頁「資料」按「匯出 JSON」。
2. 安裝商店版，到設定頁「資料」按「匯入 JSON」。
3. 到「連結平台」把要用的平台重新打開並允許網站存取（權限跟著擴充功能 ID，不會隨檔案匯入）。
4. 在 `chrome://extensions` 移除舊的未封裝版本，避免兩個同時讀取、重複提醒。

## 變更紀錄

| 日期 | 版本 | 權限／資料相關變更 |
|---|---|---|
| 2026-11-09 | 0.2.0 | 新增選用權限 `identity` 與 `oauth2`（`drive.file`），只在使用者開啟「雲端同步」時要求；同步內容只有設定（不含交易紀錄），存在使用者自己的 Google 雲端硬碟。PRIVACY.md 同步更新 |
| 2026-11-06 | 0.1.2 | 首次送審（不公開）；權限與資料處理無變更；新增隱私權政策 `PRIVACY.md` |
| 2026-11-05 | 0.1.0 | 網站存取改為選用（`optional_host_permissions`），使用者在「連結平台」勾選並允許後才讀取；新增 `scripting` 權限用來動態註冊腳本 |
| 2026-11-05 | 0.1.0 | 初版：`storage`、`notifications`、`alarms`；HiveBee、YouTube、Google 付款中心、Twitch 網站存取 |

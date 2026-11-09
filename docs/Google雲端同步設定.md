# Google 雲端同步設定（開發者／發布者做一次）

設定頁「雲端同步」用 Chrome 內建的 Google 登入（`chrome.identity.getAuthToken`），需要一個綁定擴充功能 ID 的 OAuth 用戶端。
`manifest.json` 裡的 `oauth2.client_id` 預設是範本值 `YOUR_CLIENT_ID.apps.googleusercontent.com`，這時設定頁會顯示「還沒設定 OAuth 用戶端」，連結按鈕無法使用。

一般使用者不用做這些：發布者設定好、上架後，使用者只要按「連結 Google 雲端硬碟」並選擇帳號。

## 1. 確認擴充功能 ID

OAuth 用戶端綁定擴充功能 ID，ID 不同就無法登入。

- **商店版**：開發人員主控台 → 該項目 → 「套件」頁上方的項目 ID（32 個小寫英文字母）。上架前可以先上傳一次草稿取得 ID。
- **本機載入（未封裝）**：`chrome://extensions` 卡片上的 ID。每台電腦、每個資料夾路徑的 ID 都可能不同；要固定的話，把商店版的公開金鑰填進 manifest 的 `"key"`（主控台 →「套件」→「公開金鑰」），本機版就會和商店版同一個 ID。

## 2. 在 Google Cloud 建立專案並啟用 Drive API

1. 打開 <https://console.cloud.google.com/>，建立新專案（例如 `stream-budget`）。
2. 「API 和服務」→「程式庫」→ 搜尋 **Google Drive API** → 啟用。

## 3. 設定 OAuth 同意畫面

1. 「API 和服務」→「OAuth 同意畫面」（Google Auth Platform）。
2. 使用者類型選 **外部**。
3. 應用程式名稱填「斗內預算管家」，使用者支援電子郵件與開發人員聯絡資訊填自己的信箱。
4. 範圍（資料存取）加入 `https://www.googleapis.com/auth/drive.file`。這是非機密範圍，只能存取應用程式自己建立的檔案。
5. 只給自己和朋友用的話，發布狀態維持「測試」，並在「測試使用者」加入要用的 Google 帳號（最多 100 個）。要給所有人用就按「發布應用程式」。

## 4. 建立 OAuth 用戶端

1. 「API 和服務」→「憑證」→「建立憑證」→「OAuth 用戶端 ID」。
2. 應用程式類型選 **Chrome 擴充功能**。
3. 「項目 ID」填第 1 步的擴充功能 ID。
4. 建立後複製用戶端 ID（`…apps.googleusercontent.com`）。

商店版和本機版 ID 不同時，各建立一個用戶端（或照第 1 步用 `"key"` 讓兩者同一個 ID）。

## 5. 填進 manifest

```json
"oauth2": {
  "client_id": "123456789-abc….apps.googleusercontent.com",
  "scopes": ["https://www.googleapis.com/auth/drive.file"]
}
```

到 `chrome://extensions` 重新載入擴充功能，設定頁「雲端同步」就能按「連結 Google 雲端硬碟」。`npm run pack` 時如果還是範本值會跳出警告。

## 運作方式

- 第一次連結時，在使用者的雲端硬碟根目錄建立資料夾「斗內預算管家」，裡面放 `stream-budget-settings.json`。
- 每台電腦記錄自己最後修改設定的時間；同步時和雲端檔案的 `updatedAt` 比較，新的覆蓋舊的。新電腦第一次連結時一律以雲端為準。
- 改設定後約 3 秒上傳；另外每 15 分鐘、Chrome 啟動時、打開設定頁時各檢查一次。
- 不同步交易紀錄與「連結平台」狀態（`src/lib/settings-sync.js` 的 `LOCAL_ONLY`）。
- 只支援 Google Chrome。`getAuthToken` 在 Edge 等其他 Chromium 瀏覽器不能用。

## 常見錯誤

| 設定頁顯示 | 原因 |
|---|---|
| 還沒設定 Google 登入用的 OAuth 用戶端 | manifest 還是範本值 |
| OAuth 用戶端設定有誤 | 用戶端類型不是「Chrome 擴充功能」，或項目 ID 和目前擴充功能 ID 不符 |
| 尚未授權存取 Google 雲端硬碟 | 使用者在登入視窗按了取消；或同意畫面在「測試」狀態，而這個帳號不在測試使用者名單 |
| Google 雲端硬碟回應 403 | 專案沒有啟用 Google Drive API |

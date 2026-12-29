# 校園無人商店與點數獎勵系統

學生完成任務得到點數，用平板掃描商品 QR Code 送出兌換，教師核准後領取。

**[打開體驗版](https://ctassistant-rgb.github.io/campus-shop/)**：不用安裝或登入，選一個測試身分就能操作。資料都是假的，只存在你的瀏覽器，不同裝置之間不會同步。

正式使用時，每所學校需架在自己的伺服器上，資料各自保存。

- **想在貴校使用：** 先看 [設定清單.md](設定清單.md)，列出要自行準備與設定的項目。
- **想在自己的電腦試用完整系統：** 看下方「本機試用」，不需要網域或 Google 設定。
- **功能與規則的決策：** 見 [需求定稿.md](需求定稿.md)。

學生端在 `/`，教師與管理員後台在 `/admin`。

## 本機試用

需要 Windows、Node.js 24 以上與 PostgreSQL 17。在本資料夾依序執行：

```powershell
npm.cmd ci
```

```powershell
npm.cmd run dev
```

第一次執行會建立獨立的測試資料庫（埠號 5433），不影響電腦上既有的資料庫。若 PostgreSQL 不在預設安裝位置，請先以環境變數 `PG_BIN` 指定它的 `bin` 資料夾。

開啟 <http://localhost:3000>，直接選擇測試帳號，不需要 Google 登入。測試登入只接受本機連線，設定成其他網址時系統會拒絕啟動。

| 指令 | 用途 |
|---|---|
| `npm.cmd run dev -- --reset` | 清除並重建測試資料 |
| `npm.cmd run dev:stop-db` | 停止測試資料庫 |
| `npm.cmd test` | 執行自動測試（使用獨立的 `shop_test` 資料庫） |

同一個瀏覽器只能維持一個登入身分。要同時看學生與教師畫面，請另開無痕視窗。

## 正式部署（Windows 主機）

開始前，先完成 [設定清單.md](設定清單.md) 的「開始前先確認」。

### 1. 安裝

1. 安裝 Node.js 24 以上版本，以及 PostgreSQL 17（安裝程式會建立 Windows 服務）。PostgreSQL 只需接受本機連線，不要對外開放 5432 埠。
2. 把本資料夾複製到伺服器，例如 `C:\campus-shop`，不必複製 `node_modules`。
3. 在該資料夾執行 `npm.cmd ci --omit=dev`。
4. 建立資料庫：

```powershell
& "C:\Program Files\PostgreSQL\17\bin\createdb.exe" -U postgres -E UTF8 -T template0 campus_shop
```

### 2. 設定 Google 登入

由 Google Workspace 管理員在 Google Cloud Console 操作：

1. 建立專案，OAuth 同意畫面的使用者類型選「內部」。
2. 建立「網頁應用程式」類型的 OAuth 用戶端。
3. 已授權的重新導向 URI 填 `https://你的網域/auth/callback`。
4. 把用戶端 ID 與密鑰填入 `.env`。

系統只要求 `openid email`，不讀取姓名、照片或雲端硬碟。只有已在後台建檔的帳號能登入。若多所學校共用同一個帳號網域，其他學校的帳號也會因為沒有建檔而被拒絕。

### 3. 設定並建立資料庫結構

1. 把 `.env.example` 複製成 `.env`，把 `.env.admin.example` 複製成 `.env.admin`，填入設定。
2. 執行：

```powershell
npm.cmd run migrate
```

```powershell
npm.cmd run create-admin -- 管理員帳號@學校網域 顯示名稱
```

3. 完成後把 `.env.admin` 移到只有管理者能讀取的位置。`.env` 也要限制讀取權限。

### 4. 啟動

先用 `npm.cmd start` 確認可以登入，再以「工作排程器」設定開機自動啟動：

- 觸發程序：啟動時。勾選「不論使用者登入與否均執行」，並使用權限受限的專用帳號。
- 程式：`C:\Program Files\nodejs\node.exe`
- 引數：`--env-file=.env server/index.mjs`
- 開始位置：`C:\campus-shop`
- 設定：失敗時每 1 分鐘重新啟動，並取消「執行超過以下時間即停止工作」。

防火牆只需對校內網路開放 HTTPS 埠。更換憑證後要重新啟動。

### 5. 備份

每天備份一次，並定期試著還原：

```powershell
& "C:\Program Files\PostgreSQL\17\bin\pg_dump.exe" -U postgres -Fc -f "D:\backup\campus_shop.dump" campus_shop
```

## 環境變數

| 變數 | 必填 | 說明 |
|---|---|---|
| `PUBLIC_URL` | 是 | 對外網址，必須是 https（localhost 例外） |
| `DATABASE_URL` | 是 | 以 `shop_app` 連線的資料庫網址 |
| `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET` | 是 | OAuth 用戶端 |
| `GOOGLE_DOMAIN` | 是 | 允許的學校帳號網域 |
| `HOST`、`PORT` | 否 | 監聽位址與埠，預設 `127.0.0.1:3000` |
| `TLS_CERT_FILE`、`TLS_KEY_FILE` | 否 | 由本程式直接提供 HTTPS 時的憑證與私鑰 |
| `ADMIN_DATABASE_URL`、`APP_DB_PASSWORD` | 僅建置時 | 放在 `.env.admin` |

## 初次使用

1. 管理員在「系統管理」新增班級與教職員，指派班級。需要管理商品的教師，勾選「可以管理商品與庫存」。
2. 教師在「學生」貼上名單，一行一位：`代碼,學校帳號電子郵件`。代碼請用匿名編號。
3. 新增商品並上架，列印 QR 標籤貼在貨架上。
4. 新增任務並發點數。使用 Google 表單測驗時，核發方式選「匯入成績」，表單需開啟收集電子郵件地址。

共用平板的學生每次用完要登出商店，也要登出 Google 帳號，否則下一位可能選到前一位的帳號。建議使用 Chromebook 受管理的訪客工作階段，或讓學生以自己的帳號登入裝置。學生閒置 15 分鐘會自動登出商店。

學生畢業或轉出時，先停用帳號，再由管理員按「移除個資」。這會永久清除代碼、電子郵件與 Google 連結，點數與兌換紀錄則保留。

## 資料庫結構

| 資料表 | 內容 |
|---|---|
| `classes`、`users`、`teacher_classes` | 班級、所有帳號、教師負責的班級 |
| `groups`、`group_members` | 班級或年級小組與組員 |
| `accounts` | 個人與小組的點數餘額 |
| `point_ledger` | 點數異動帳本，只能新增 |
| `tasks` | 任務 |
| `products`、`product_images` | 商品、庫存與圖片 |
| `stock_ledger` | 庫存異動帳本，只能新增 |
| `redemptions` | 兌換申請與處理結果 |
| `settings`、`sessions` | 每日上限、登入狀態 |

安全設計：

- 系統以 `shop_app` 連線。這個角色不能直接改寫餘額、庫存、帳本或兌換紀錄，只能呼叫 `db/002_functions.sql` 的交易函式。
- 兌換在同一筆交易內鎖定學生、商品與帳戶，再檢查資格、扣點、扣庫存。任何一步失敗都會全部復原。
- 每次確認兌換都有唯一編號，重送只會得到原本的結果。
- 資料列權限（RLS）限制學生只能讀自己與所屬小組的資料，教師只能讀寫被授權的班級。

修改結構時，在 `db` 新增下一個編號的 SQL 檔，再執行 `npm.cmd run migrate`。不要改動已套用過的檔案。

## 驗收測試

`npm.cmd test` 會以真實的 PostgreSQL 驗證：重複送出、點數不足、售完、下架、限購、12 人同時兌換最後一件、核准與駁回同時發生、退款、小組權限、教師權限、登入檢查，以及所有餘額等於帳本加總。

上線前還需要在學校環境手動確認：

- [ ] 以真正的學校 Google 帳號登入，並確認未建檔的帳號被拒絕。
- [ ] 用學校平板的相機掃描印出的標籤，直向與橫向各一次。
- [ ] 兩台平板同時兌換同一件商品。
- [ ] 重新開機後，系統與資料庫自動啟動。
- [ ] 從備份還原一次。

## 體驗版（作者維護用）

`npm.cmd run build:demo` 會在 `dist-demo` 產生靜態網站，內容發布在 `gh-pages` 分支。它以 [PGlite](https://pglite.dev) 在瀏覽器內執行同一套資料表、權限與交易函式，只有登入改成選擇測試身分。

## 使用條款

可以下載並在貴校使用，也可以自行修改你下載的那一份。作者的儲存庫只由作者更新。完整條款與第三方元件授權見 [LICENSE.md](LICENSE.md)。

# Gallery Frame · iPad 美術館級離線數位相框

專為 **iPad Air 3（10.5 吋 2224×1668）** 與現代 iPadOS 打造的純靜態離線 PWA 數位相框。

* **美術館留白裱框風（Gallery Matte）**：照片完整不裁切，預設深霧黑底色（支援切換暖象牙白紙色、日白夜黑自動切換，以及柔和模糊背景）。
* **底部留白銘牌區（零重疊）**：左下顯示拍攝日期與中文地點（例如 `2024.10 · 日本 京都`），右下顯示極簡 24 小時制時鐘與日期，絕不遮擋照片。
* **慢節奏畫作輪播**：預設 5 分鐘柔緩淡入淡出、不重複隨機洗牌，左右滑動切換、輕點螢幕喚出控制列。
* **100% 本機離線＆零雲端隱私**：GitHub Pages 只放「空白程式殼」，照片全數存在 iPad 本機 `IndexedDB`，一張都不會上傳網路；安裝後開飛航模式也能運作。
* **雙模式匯入**：支援直接在 iPad 選圖匯入，也內附 Windows 批次相片打包工具（完美支援 Google 相簿下載檔、Google Takeout JSON、EXIF 日期與 GPS 自動轉中文地名）。
* **夜間純黑自動休眠**：排程時間自動切全黑並暫停輪播，半夜輕點可短暫喚醒 5 分鐘。

---

## 專案目錄結構

```text
ipad-gallery-frame/
├── docs/                  # GitHub Pages 靜態網站（空白 PWA 離線相框程式，不含任何照片）
│   ├── index.html
│   ├── manifest.webmanifest
│   ├── sw.js
│   ├── css/styles.css
│   ├── js/                # app.js, db.js, exif.js, zip-reader.js, importer.js
│   └── icons/             # apple-touch-icon.png, icon-192.png, icon-512.png, icon.svg
├── tools/                 # Windows 批次相片整理與打包工具
│   ├── pack_photos.py     # 縮圖 + EXIF/Takeout JSON 解析 + GPS 轉中文地名 + ZIP 打包
│   ├── pack_photos.bat    # Windows 拖曳一鍵打包捷徑
│   └── requirements.txt
└── README.md
```

---

## 第一步：3 分鐘部署到 GitHub Pages（只需做一次）

> **隱私說明**：這個 Repo 裡面**只有空白相框程式碼**，請絕對不要把個人照片 commit 進去（`.gitignore` 已預設排除 `.zip`）。

1. 到你的 GitHub 建立一個新的 Repository（例如命名為 `ipad-gallery-frame`，設為 **Public** 即可免費啟用 GitHub Pages）。
2. 在本機專案資料夾初始化 Git 並推送到 GitHub：
   ```powershell
   cd C:\Users\William\.gemini\antigravity\scratch\ipad-gallery-frame
   git init
   git add .
   git commit -m "Initial commit: iPad offline gallery photo frame PWA"
   git branch -M main
   git remote add origin https://github.com/<你的GitHub帳號>/ipad-gallery-frame.git
   git push -u origin main
   ```
3. 打開 GitHub Repo 頁面 → **Settings** → 左側選單 **Pages**：
   * **Source**：選擇 `Deploy from a branch`
   * **Branch**：選擇 `main`，資料夾選擇 **`/docs`**，按下 **Save**。
4. 等待約 1～2 分鐘，頁面頂部就會出現你的專屬網址：
   ```text
   https://<你的GitHub帳號>.github.io/ipad-gallery-frame/
   ```

---

## 第二步：在 iPad Air 3 安裝成「離線全螢幕 App」

1. 在 iPad Air 3 用 **Safari** 打開你的 GitHub Pages 網址。
2. 點右上角的 **分享按鈕** → 選擇 **「加入主畫面」** → 按「新增」。
3. 回到 iPad 主畫面，**從主畫面圖示點開「數位相框」**（以後都只點這個圖示，不再開 Safari）。
   * 此時已成為無網址列真全螢幕 App，Service Worker 會自動把程式碼完整快取進本機。
   * 可以先點 **「載入 3 幅示範畫作預覽效果」**，立刻體驗深霧黑／暖象牙白裱框與手勢操作！

---

## 第三步：匯入照片（兩種模式任選）

### 模式 A：直接在 iPad 內挑選照片（適合平常隨手新增幾張）
1. 輕點螢幕喚出頂部控制列 → 點 **「設定與相片」** → 切到 **「匯入與管理照片」**。
2. 點 **「＋ 從 iPad 選取照片」**，從 iPad 照片圖庫或檔案勾選多張圖片即可自動縮圖並讀取拍攝日期與地點。
3. 匯入後，點縮圖列表裡的任一張照片，都能直接在 iPad 上**微調拍攝日期與地點文字**或單獨刪除。

### 模式 B：Windows 批次整理 Google 相簿 → 產出離線 `.zip` 相片包（適合一次匯入數十～數百張）
1. **初次安裝縮圖套件（強烈建議，可自動縮到 iPad Air 3 原生 2224px 並大幅省空間）**：
   ```powershell
   pip install -r tools\requirements.txt
   ```
   *(如果照片包含蘋果 `.HEIC` 檔，請一併安裝 `pip install pillow-heif`)*
2. **從 Google 相簿取得精選照片**：
   * 在電腦瀏覽器開啟 Google 相簿的精選相簿 → 右上角選單點 **「全部下載」**，得到一個 `.zip`（或把整理好的照片放進同一個資料夾）。
3. **一鍵打包**：
   * **最簡單**：直接把「照片資料夾」或「Google 相簿下載的 `.zip`」**拖曳到 `tools\pack_photos.bat`** 圖示上！
   * **或用指令行**（支援指定預設地點、跳過網路查地名等參數）：
     ```powershell
     python tools\pack_photos.py "D:\Photos\KyotoTrip" --default-location "日本 · 京都"
     ```
4. 工具會自動把照片轉正、縮放成 2224px、解析 EXIF／Takeout JSON 日期、將 GPS 座標轉成繁體中文地名（並快取在 `tools\.geocode_cache.json` 加速後續打包），產出一個 `gallery-pack-xxx.zip`。
5. 把這個 `.zip` 透過 AirDrop、iCloud 雲碟、Google 雲端硬碟或傳輸線存進 iPad 的 **「檔案」App**。
6. 打開 iPad 相框 →「設定與相片」→「匯入與管理照片」→ 點 **「匯入相片包 (.zip)」**，即可 **100% 離線高速匯入**！
   *(建議把這包 `.zip` 留在電腦當備份，未來萬一需要重裝只要 30 秒就能還原整批照片與地名。)*

---

## 第四步：iPadOS 夜間自動變暗與防休眠設定（重要！）

由於 iPadOS 鎖定休眠後無法自動解鎖，最穩定的做法是 **「關閉自動鎖定 ＋ 夜間純黑畫面 ＋ 捷徑自動壓暗背光」**：

### 1. 基礎系統設定
* **永不自動鎖定**：`設定` → `螢幕顯示與亮度` → `自動鎖定` → 選 **「永不」**。
* **避免通知跳出干擾**：開啟 **「勿擾模式」**（專注模式）。
* **（選配）防誤觸鎖定**：`設定` → `輔助使用` → `引導使用模式` 開啟；開啟相框後連按三下 Home 鍵可鎖定在相框中（平常放自己書桌也可不開，方便隨時操作）。

### 2. 設定 iPadOS 捷徑自動化（搭配相框 23:00–08:00 休眠）
打開 iPad 內建的 **「捷徑（Shortcuts）」App** → 底部切到 **「自動化」** → 點右上角 **`+`**：

* **自動化 1：晚上自動全暗（23:00）**
  1. 觸發條件選 **「特定時間」** → 設 `23:00` → 重複選「每天」→ 務必勾選 **「立即執行」**（關閉「執行時通知」）。
  2. 新增動作 1：搜尋 **「設定亮度」** → 調成 **`0%`**。
  3. 新增動作 2：搜尋 **「設定白點值」**（降低白點值）→ 設為 **「開啟」**。
     *(開啟降低白點值可以把 iPad Air 3 液晶螢幕在 0% 亮度時的殘餘微光再大幅壓暗，夜間幾乎全黑！)*

* **自動化 2：早上自動恢復白天亮度（08:00）**
  1. 觸發條件選 **「特定時間」** → 設 `08:00` → 每天 → **「立即執行」**。
  2. 新增動作 1：**「設定白點值」** → 設為 **「關閉」**。
  3. 新增動作 2：**「設定亮度」** → 調成 **`40%`**（依你的書桌環境光微調在 30%～50% 最像實體相紙且護眼）。

---

## 第五步：舊電池保護與書桌質感小物建議

* **防電池膨脹（強烈建議）**：舊 iPad 24 小時插電維持 100% 滿電容易讓鋰電池膨脹。建議配一顆 **智慧插座**（約 NT\$250–350，如 Tapo / 小米）或機械定時插座，排程每天只通電 2～3 小時補電，或搭配低瓦數 **5V/1A～2A 慢充頭**減少發熱。
* **藏線**：iPad Air 3 使用 **Lightning** 充電孔，橫放立在桌面支架上時，搭配一條 **90 度 L 型彎頭 Lightning 線**，線材會直接往背後彎折，正面幾乎看不到接頭。
* **消除反光**：貼一張 **霧面抗反光保護貼（AG 防眩光或類紙膜）**，可大幅減少書桌檯燈倒影，搭配美術館留白裱框風，視覺質感會非常接近印刷相片！

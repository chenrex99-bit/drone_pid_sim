# FAI F9A-B 3v3 無人機足球 3D 模擬器設計文件（`arena_sim`）

## 1. 專案目標與定位

`arena_sim` 建置於 `drone_pid_sim/arena_sim/` 子目錄下（完全保留既有 Python 腳本、`results/` 與 `demo.html`），旨在提供一套貼近 **FAI F9A-B 3v3 無人機足球比賽規則** 的 Web 3D 物理與控制模擬平台，滿足兩項核心需求：

1. **單獨／多人連線實戰練習**：支援瀏覽器 **Gamepad API（USB 連接 ELRS / EdgeTX 遙控器或一般搖桿，Mode 2 美國手）** 與鍵盤備援，採 **場邊 LOS 飛手視角**（可切換追尾與全場視角），並提供免註冊輸入暱稱建房／加入房間、各席位彈性配置「真人 / AI / 關閉」。
2. **比賽情境下之 PID 參數科學比較**：將原本 `quadrotor.py` 與 `controller.py` 的 6-DoF 物理與串級 PID 1:1 移植至前後端共用 ES Module（`arena_sim/shared/`），支援「人機 3v3 練習賽」與「固定亂數種子標準化 AI 對決壓測（Benchmark）」，賽後自動產出比賽與控制指標對照表、局部碰撞 Blackbox 波形，並匯出 **CSV / JSON** 供專題論文繪圖分析。

---

## 2. 系統架構與技術選型

### 2.1 零建置原生 ES Modules（Zero-Build Architecture）
考量專案同時在 Windows（無本機 Node.js）與 Linux Docker（`peta1`：`nginx:alpine` + `node:22-alpine`）執行，`arena_sim` 採用原生 `.mjs`（ECMAScript Modules）搭配 JSDoc 型別註解與瀏覽器 `<script type="importmap">`（Three.js ESM CDN）：

```text
drone_pid_sim/
├── arena_sim/
│   ├── shared/                 # 前後端共用物理、PID、碰撞、F9A-B 規則、AI、遙測
│   │   ├── presets.json        # 與 config.py 數值 100% 同步的參數規格
│   │   ├── presets.mjs         # 跨瀏覽器／Node.js 無相依參數匯出
│   │   ├── physics.mjs         # 6-DoF 剛體動力學 + 3D 球籠/護網/球門剛體碰撞
│   │   ├── controller.mjs      # 串級 Angle/Acro PID + D-on-Measurement + 撞後 I 項凍結
│   │   ├── rules.mjs           # FAI F9A-B 3v3 賽制、攻擊手得分、進球後全隊退回中線判定
│   │   ├── ai.mjs              # 攻擊手 / 門將 / 攔截手戰術 AI（直接輸出遙控桿量）
│   │   ├── telemetry.mjs       # 比賽指標 + 控制指標 + 碰撞前後 Blackbox 波形錄製 + CSV/JSON
│   │   └── engine.mjs          # 1000 Hz 定步長模擬引擎與標準化 Benchmark 執行器
│   ├── web/                    # 瀏覽器 3D 前端（單人與壓測純本地 0 ms 延遲執行）
│   │   ├── index.html          # HUD、大廳、房間席位設定、遙控校準、Blackbox 面板
│   │   ├── styles.css
│   │   ├── renderer.mjs        # Three.js 10×5×3m 球場、60cm 圓框、20cm 球籠與 3 種鏡頭
│   │   ├── input.mjs           # Gamepad API（Mode 2 + 校準）與鍵盤操作
│   │   ├── blackbox_ui.mjs     # 賽後 PID 對照表、碰撞波形 Canvas 與匯出
│   │   └── app.mjs             # 模式調度（單人練習 / AI Benchmark / WebSocket 多人）
│   ├── server/                 # Node.js 22 WebSocket 權威多人房間伺服器
│   │   ├── package.json        # 唯一外部相依：ws
│   │   └── index.mjs           # HTTP 靜態服務 + /ws & /arena/ws 房間與權威 60Hz 同步
│   └── Dockerfile              # node:22-alpine 容器映像
├── docker/nginx.conf           # 保留 / (demo.html) 與 /results/，新增 /arena/ 與 /arena/ws 代理
└── docker-compose.yml          # 新增 arena 服務並由 web (nginx) 統一對外掛載於 10008
```

### 2.2 網路與運行模式
- **單人練習 & AI Benchmark**：完全在瀏覽器內執行 `ArenaMatchEngine`（0 ms 延遲，亦可離線於本機 `python -m http.server` 開啟）。
- **多人連線**：採用 **Server-Authoritative（伺服器權威運算）**，由 `arena_sim/server/index.mjs` 以固定 `1000 Hz` 物理子步長（每 `16.67 ms` 進行 16–17 步積分）推進全場 6 台球機，並以 `60 Hz` 廣播狀態快照至所有連線玩家與觀戰者，確保球機互撞與進球判定完全公平。

---

## 3. 座標系、物理引擎與碰撞模型

### 3.1 座標系轉換（ENU 物理 ↔ Three.js Y-up 渲染）
- **物理核心座標（與 `quadrotor.py` 一致，右手系 ENU）**：
  - $+x$：前（紅隊進攻方向，藍門側）
  - $+y$：左
  - $+z$：上（重力沿 $-z$）
- **Three.js 渲染座標（右手系 Y-up）**：
  - $X_{\text{three}} = x_{\text{enu}},\quad Y_{\text{three}} = z_{\text{enu}},\quad Z_{\text{three}} = -y_{\text{enu}}$
  - 旋轉矩陣透過正交基底變換 $R_{\text{three}} = P\, R_{\text{enu}}\, P^T$（$\det(P)=+1$）轉換後再取四元數，保證右手性與姿態翻滾完全不鏡像。

### 3.2 6-DoF 剛體與串級 PID（1:1 對應 Python 版）
- 支援 `config.py` 全五組預設：`A_預設`、`B_手動調參`、`C_手動調參+抗積分飽和`、`D_P過低D過高`、`E_天穹有刷機`（`100 g / 118 mm 軸距 / 1020 有刷 / 2S`，`QUAD_BRUSHED_1020`），並支援單機自訂微調。
- 內建陀螺儀白雜訊（固定亂數種子可重現）、90 Hz 陀螺儀 LPF、100 Hz D-term LPF、2 ms 控制延遲緩衝、Airmode 混控飽和平移、馬達一階延遲（無刷 `20 ms` / 有刷 `40 ms`），以及角加速度 $> 3000\text{ rad/s}^2$ 觸發的 `impact_iterm_freeze`（歸零並凍結 I 項 `0.15 s`）。

### 3.3 3D 剛體球籠、護網與球門框碰撞
1. **球機對撞（`r = 0.10 m`）**：
   - 依真實質量比 $m_1, m_2$（如 `0.28 kg` 無刷撞 `0.10 kg` 有刷）計算動量守恆法向衝量 $j_n$（恢復係數 $e = 0.72$）。
   - 依切向相對速度與球籠表面摩擦係數 $\mu_t = 0.35$ 產生切向摩擦衝量 $j_t$，透過力矩 $\mathbf{r}_c \times \mathbf{j}_t$ 轉換至各機本體座標產生真實 **偏心角速度突變 $\Delta\boldsymbol{\omega}$**，直接誘發飛控 I 項積分飽和或觸發抗飽和凍結。
2. **護網牆面碰撞（`x ∈ [-5, 5], y ∈ [-2.5, 2.5], z ∈ [0, 3]`）**：
   - 採用低彈性阻尼反彈（牆網 $e = 0.35$、地板 $e = 0.25$）並附帶切向摩擦擾動；禁止球機穿牆逃逸。
3. **60 cm 懸吊球門框碰撞（Torus 圓環剛體）**：
   - 兩側球門位於 $x = \pm 3.2\text{ m}$、中心高度 $z = 1.85\text{ m}$、內圈半徑 $R = 0.30\text{ m}$、框管半徑 $r_{\text{tube}} = 0.035\text{ m}$。
   - 計算球心至圓環骨架的最短距離，若距離小於 $r_{\text{ball}} + r_{\text{tube}}$ 則依圓環法線施加剛體反彈與切向旋轉力矩；若從正面完整穿過內圈則觸發進球判定。

---

## 4. FAI F9A-B 3v3 比賽規則與 AI 設計

### 4.1 F9A-B 核心規則狀態機（`rules.mjs`）
- **場地與編制**：`10 m × 5 m × 3 m` 籠場；紅隊（`R1` 攻擊手、`R2/R3` 防守手）進攻 $+x$ 藍門，藍隊（`B1` 攻擊手、`B2/B3` 防守手）進攻 $-x$ 紅門。
- **得分與退回中線（Offside Reset）**：
  - 僅雙方 **攻擊手（Striker）** 由己方半場方向完整穿越對方球門平面內圈時得分（`+1`）。
  - **進球後越位／退回規則**：任一方得分後，該得分隊進入 `needsRetreat` 狀態，必須 **全隊所有存活球機** 退回己方半場（紅隊 $x < 0$、藍隊 $x > 0$）後方可解除越位；未退回前再次穿越球門不予計分，HUD 同步提示「退回中線重置中」。
- **賽制與翻覆處理**：
  - **正式比賽模式**：3 局 × 180 秒（可設單局測試）；機身倒扣（$R_{zz} < 0.2$）且高度接近地面或持續無法回正超過 `1.5 s` 即判定「翻覆失能（Disabled）」。
  - **練習模式開關**：無限時間、不計失能，翻覆後 **3 秒自動復位懸停**。

### 4.2 戰術 AI 與標準化 PID 壓測模式（`ai.mjs` / `engine.mjs`）
- AI 並不直接修改位置或速度，而是輸出標準飛手遙控指令（`{ throttle, yaw, pitch, roll, mode: 'angle' }`）送進同一套 `FlightController`，確保**不同 PID 參數的追蹤速度、超調與抗撞恢復會真實決定 AI 勝負與比賽表現**。
- **角色分工**：
  - **Striker**：繞過攔截手切入對方球門內圈；進球後立即全速撤回己方半場中線後方。
  - **Defender 1（門將）**：駐守己方 60 cm 球門前區域，動態追蹤對方攻擊手 $y, z$ 投影進行封阻。
  - **Defender 2（攔截手）**：預測對方攻擊手速度向量進行主動迎擊碰撞（可調低／中／高碰撞積極度）。
- **標準化 PID 比賽壓測（Benchmark）**：使用固定亂數種子讓相同 AI 策略駕駛指定 PID 組對戰（例如 `C_抗積分飽和` vs `B_手動調參`、`B` vs `E_天穹有刷機`），排除真人操控差異，產出可重現的論文對照數據。

---

## 5. 操控、視角與賽後 Blackbox 遙測

### 5.1 操控與鏡頭（`input.mjs` / `renderer.mjs`）
- **輸入裝置**：支援瀏覽器 **Gamepad API**（Mode 2 美國手預設，內建軸映射偵測、死區與正反轉校準並存於 `localStorage`）＋鍵盤備援（`W/S` 油門、`A/D` 偏航、`方向鍵` 或 `I/J/K/L` 俯仰滾轉、`M` 切換 Angle/Acro、`C` 切換視角、`R` 重置）。
- **三種鏡頭**：
  1. **場邊 LOS 飛手視角**（預設，模擬站立於場邊護網外目視飛行，搭配球籠高亮度紅／藍 LED 與攻擊手光環標記）。
  2. **後方追尾視角**（跟隨玩家操控機後方）。
  3. **全場觀戰視角**（高角度俯視全場，支援滑鼠拖曳／縮放）。

### 5.2 賽後指標與 Blackbox 匯出（`telemetry.mjs` / `blackbox_ui.mjs`）
- **比賽指標**：進球數、射門嘗試、攔截擋球次數、進球後平均回防耗時（s）、翻覆失能次數。
- **控制指標**：球機／球框碰撞次數、平均撞後恢復時間（回正至傾角 $< 5^\circ$ 且維持 `0.25 s`）、最大傾角（°）、二次反彈次數、I 項飽和佔比（%）、抗飽和凍結觸發次數、馬達飽和佔比（%）、姿態追蹤誤差 RMS（°）。
- **Blackbox 波形檢視與匯出**：每場自動留存關鍵碰撞事件前後 `±0.4 s` 的高頻取樣（傾角、Roll/Pitch 角速度、I-term、飽和狀態），賽後可直接點擊單次碰撞繪製波形圖，並一鍵下載 **CSV** 與 **JSON**。

---

## 6. `peta1` Docker 整合方式

- 新增服務 `arena`（建置 `./arena_sim/Dockerfile`，對外不直接開新 port，統一經由 `web` Nginx 反向代理）：
  - `http://<host>:10008/` → 舊版 `demo.html`（完整保留）
  - `http://<host>:10008/results/` → 舊版 Python 實驗圖表目錄（完整保留）
  - `http://<host>:10008/arena/` → 新版 3D F9A-B 模擬器前端
  - `ws://<host>:10008/arena/ws` → Node.js 22 WebSocket 多人連線端點

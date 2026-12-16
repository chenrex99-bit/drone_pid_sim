# `drone_pid_sim` 專案交接與開發紀錄摘要（給學校 DGX 參考）

> 本文件整理自專題開發與伺服器部署對話紀錄，提供專題背景、程式架構、物理參數調整、最新模擬結果，以及 `peta1`（學校伺服器）Docker 部署現況，方便接續開發或排查問題。

---

## 一、專題基本資訊

- **專題題目**：無人機足球機之 PID 調參比較與碰撞恢復控制研究
- **學校與系所**：金門大學電機系
- **報告組員**：陳彥竹、黃士豪、李杰恩、杜宗翰
- **指導老師**：李金譚
- **GitHub Repository**：`https://github.com/chenrex99-bit/drone_pid_sim.git`（Private，Branch：`main`）

---

## 二、專案檔案結構與現況

| 路徑 | 用途 |
|---|---|
| `config.py` | 機體物理參數（`QUAD` 無刷機、`QUAD_BRUSHED_1020` 天穹有刷機）、感測器雜訊／濾波設定、碰撞條件、5 組實驗參數 `PID_SETS` |
| `quadrotor.py` | 四元數姿態＋牛頓－歐拉 6-DoF 剛體動力學、X 型 Airmode 混控與飽和處理 |
| `controller.py` | 仿 Betaflight Angle 模式串級 PID（外環角度 P → 內環角速度 PID + D-on-Measurement）、撞後 I 項清除凍結（`impact_iterm_freeze`） |
| `simulate.py` | 2 kHz（`dt = 0.0005 s`）主迴圈與量化指標計算 |
| `run_experiments.py` | 一鍵執行步階響應、單次碰撞、強度掃描（5–35 rad/s），支援各組套用獨立 `quad`（`cfg_for()`），輸出 PNG 與 `metrics.csv` |
| `demo.html` | 單檔互動式雙機即時碰撞模擬網頁（2 kHz JS 物理引擎，支援各機獨立切換機體物理模型與即時滑桿調參） |
| `results/` | 產出 `1_step_response.png`、`2_impact_response.png`、`3_impact_sweep.png`、`metrics.csv` |
| `docs/beamer_presentation/main.tex` | Overleaf 專用 8 頁 Beamer 簡報（`aspectratio=43` + `Madrid` 主題 + `xeCJK` 繁體中文，編譯器需選 **XeLaTeX**） |
| `docs/beamer_presentation_overleaf.zip` | 已打包之 Overleaf 上傳檔（含 `main.tex` 與 `figures/*.png`） |
| `Dockerfile` / `docker-compose.yml` / `docker/nginx.conf` / `requirements.txt` / `.dockerignore` | 伺服器 Docker 部署組態（詳見第四節） |

---

## 三、核心修改與參數設計說明

### 1. Overleaf LaTeX Beamer 簡報（8 頁）
- **設定**：`\documentclass[aspectratio=43, 10pt]{beamer}`、`\usetheme{Madrid}`、`xeCJK`（優先使用 `Noto Sans CJK TC`，Windows 後備 `Microsoft JhengHei`）。
- **已修正細節**：
  - 將第 3 頁 TikZ 流程圖含 `#1` 參數的 `stage/.style` 移至導言區 `\tikzset{...}`，避免 Beamer `frame` 巨集展開觸發 `You meant to type ## instead of #` 錯誤。
  - 第 53 行 `\author` 使用 `\texorpdfstring{\\ \small }{，}` 消除 `hyperref` 的 `Token not allowed in a PDF string` 警告。

### 2. E 組改為「天穹有刷機（`E_天穹有刷機`）」
為了讓現有隊伍機種與未來升級的 4S 無刷球機直接同場對比，在 `config.py`、`run_experiments.py` 與 `demo.html` 實作**每組可覆寫機體物理參數**的機制：

| 參數 | 無刷組 A–D (`QUAD`) | 天穹有刷機 E (`QUAD_BRUSHED_1020`) | 來源說明 |
|---|---:|---:|---|
| `mass` | `0.28 kg` | **`0.10 kg`** | 實測起飛重（檢錄規範 `100±5 g`） |
| `arm_length` | `0.07 m` | **`0.059 m`** | 實測軸距 `118 mm ÷ 2`（對角距轉半臂長） |
| 外型尺寸 | 20 cm 球籠 | 200±2 mm 球籠 | 實測規格 |
| 動力配置 | 1507 4000KV / 4S | 1020 有刷 / 2S 7.4V 450mAh | 實測規格 |
| `inertia` | `diag([6.0e-4, 6.0e-4, 1.1e-3])` | `diag([2.2e-4, 2.2e-4, 4.0e-4])` | 依質量比例 `100/280` 估計縮放 |
| `motor_max_thrust` | `4.0 N` | `0.60 N` | 1020 有刷＋2S 單顆最大推力估計（約 61 gf） |
| `motor_tau` | `0.02 s` | `0.04 s` | 有刷馬達響應較無刷慢（估計值） |
| PID (`angle_kp` / `rate_kp, ki, kd`) | 依各組設定 | `6.0` / `[0.008, 0.10, 0.00018]` | 依較小慣量縮放並採保守無抗飽和設定（`i_limit=0.08`, `freeze=False`） |

- `demo.html` 也已同步新增 `QUAD_BRUSHED_1020` 與 `PRESETS.E`，預設開頁即以左機 `E_天穹有刷機` 對照右機 `C_手動調參 + 抗積分飽和`。

---

## 四、最新模擬實驗結果摘要（`results/metrics.csv`）

### 1. Roll 20° 步階響應
| 組別 | 上升時間 (s) | 超調量 (%) | 安定時間 (s) | ITAE |
|---|---:|---:|---:|---:|
| `A_預設` | 0.111 | 1.23 | 0.439 | 0.339 |
| `B_手動調參` | 0.092 | 0.00 | **0.264** | **0.143** |
| `C_手動調參+抗積分飽和` | 0.191 | 0.00 | 0.284 | 0.172 |
| `D_P過低D過高` | 0.088 | 30.78 | 0.974 | 1.177 |
| `E_天穹有刷機` | 0.139 | 0.00 | 0.457 | 0.546 |

### 2. 單次碰撞恢復（$\Delta\omega = [12, 4, 3]\text{ rad/s}$）與強度掃描
| 組別 | 最大傾角 (°) | 恢復時間 (s) | 高度損失 (m) | 馬達飽和時間 (s) |
|---|---:|---:|---:|---:|
| `A_預設` | 27.96 | 0.424 | 0.118 | 0.134 |
| `B_手動調參` | 23.86 | 0.228 | 0.239 | 0.163 |
| **`C_手動調參+抗積分飽和`** | **23.66** | **0.163** | **0.076** | **0.088** |
| `D_P過低D過高` | 31.94 | 1.005 | 0.111 | 0.232 |
| `E_天穹有刷機` | 139.36 | 未恢復 (`nan`) | 1.499 | 0.723 |

- **核心結論**：`C` 組加入撞後凍結 I 項（`0.15 s`）後，完全消除 `B` 組因積分飽和（`-250 mN·m`）造成的二次反彈，恢復時間縮短 **28.5%**、馬達飽和時間減少 **46%**，且在 `5–35 rad/s` 全強度掃描皆維持最佳；`E_天穹有刷機` 在撞擊強度 $\ge 15\text{ rad/s}$ 即無法在時限內回正，定量驗證升級 4S 無刷球機與抗飽和控制的必要性。

---

## 五、伺服器（`peta1` / DGX）Docker 部署現況與踩坑紀錄

### 容器架構（純 CPU，**不需要** NVIDIA Container Toolkit）
1. **`drone_pid_web`**（`nginx:alpine`）：
   - 掛載 `./demo.html`（唯讀）、`./results`（唯讀，開啟 `autoindex on` 與 `no-cache`）及 `./docker/nginx.conf`。
   - 伺服器上 `8080` 已被 `modern-magic-mirror-magic-mirror-1` 佔用，因此對外綁定 **`10008:80`**（Repo 內 `docker-compose.yml` 已設為 `"${WEB_PORT:-8081}:80"`，在伺服器可用 `WEB_PORT=10008` 指定）。
2. **`drone_pid_sim`**（`python:3.12-slim` + `fonts-noto-cjk` + `numpy` + `matplotlib`，設定 `profiles: ["sim"]`）：
   - 掛載 `./config.py:ro` 與 `./results`，改參數可重跑而不必重建 image。
   - `run_experiments.py` 已補上 `Noto Sans CJK TC` 等 Linux 中文字型後備，避免容器產圖出現方框。

### 已解決問題紀錄
- **403 Forbidden (`/results/`)**：伺服器 `results/` 原權限為 `drwx------ (700)`，容器內 Nginx 無法讀取；已透過 `chmod 755 ~/drone_pid_sim/results` 解決。
- **連線方式**：
  - 內網：`http://192.168.60.194:10008/demo.html` 與 `/results/`
  - 校內網（若防火牆放行）：`http://120.125.96.103:10008/demo.html`
  - 外網被防火牆擋住時使用本機 SSH 轉發：`ssh -L 10008:127.0.0.1:10008 s111310232@120.125.96.103` → 瀏覽器開 `http://localhost:10008/`
  - 現場報告備案：直接攜帶 PDF 簡報與單檔 `demo.html` 於本機瀏覽器離線開啟。

---

## 六、後續更新與下階段待辦

### 程式碼與伺服器同步 SOP
1. 本機修改並測試後，透過 GitHub Desktop **Commit & Push** 至 `main`。
2. 至 `peta1` 執行更新（不會自動同步，需手動 `git pull`）：
   ```bash
   cd ~/drone_pid_sim
   git pull
   # 若只改 demo.html：重整瀏覽器即可
   # 若改 config.py：
   docker compose run --rm sim
   # 若改 simulate.py / controller.py / quadrotor.py / run_experiments.py：
   docker compose run --rm --build sim
   # 若改 docker-compose.yml（且先前用 sed 改過 port，先 git checkout -- docker-compose.yml）：
   WEB_PORT=10008 docker compose up -d --force-recreate
   ```

### 專題下一階段（實機與實驗）
1. 採購 20 cm 無刷 BNF（H743 飛控＋Blackbox）、ELRS 2.4G 遙控器、4S 電池與備用槳。
2. 實測無刷機重量與尺寸回填 `config.py` 的 `QUAD`，並用實測推力／階躍響應校正 `QUAD_BRUSHED_1020`。
3. 架設室內安全圍網進行碰撞測試，開啟高頻 Blackbox（1–2 kHz）比較 Betaflight `I-term Relax` 開／關對撞後恢復的影響，或進一步實作客製 `pid.c` 撞後 I 項凍結。

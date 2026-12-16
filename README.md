# 無人機足球機 PID 調參比較與碰撞恢復模擬專案 (`drone_pid_sim`)

本專案建立一套對應 **20cm 無刷球形護籠四旋翼（1507 4000KV / 4S / Betaflight Angle 模式）** 的六自由度（6-DoF）剛體動態與串級 PID 控制模擬環境，供實機到貨前先行驗證控制架構、碰撞恢復指標與抗積分飽和（Anti-Windup / I-term Freeze）策略。

## 檔案結構

| 檔案 | 功能說明 |
|---|---|
| `config.py` | 機體物理參數（質量、轉動慣量、馬達推力與時間常數）、感測器雜訊與濾波延遲、碰撞條件，以及要比較的各組 PID 參數 |
| `quadrotor.py` | 四元數姿態表示、牛頓－歐拉（Newton-Euler）剛體動力學、X 型四軸混控（含 Airmode 平移與飽和判定）、碰撞衝量注入 |
| `controller.py` | 仿 Betaflight Angle 模式之串級控制器（外環角度 P → 內環角速度 PID，D 項取自濾波後陀螺儀）、高度控制、碰撞偵測與 I 項清除／凍結機制 |
| `simulate.py` | 時間步進模擬主迴圈（含陀螺儀低通濾波與控制迴路延遲）與量化評估指標計算（上升時間、超調量、安定時間、ITAE、最大傾角、恢復時間、高度損失、馬達飽和時間） |
| `run_experiments.py` | 一鍵執行三大實驗（步階響應、單次碰撞恢復、不同撞擊強度掃描），輸出 PNG 圖表與 `metrics.csv` |
| `demo.html` | **互動式雙機即時碰撞模擬動畫**（用瀏覽器直接點開即可操作與投影展示） |
| `arena_sim/` | **3D FAI F9A-B 3v3 比賽模擬器**（6m×3m×3m 籠場、WebSocket 多人連線、PID 壓測與 Blackbox） |
| `index.html` | GitHub Pages 專題展示入口首頁（整合 3D 模擬器、2D 展示與實驗圖表） |
| `results/` | 實驗輸出的所有圖表與數據表 |

## 執行方式

在 Windows PowerShell 進入本專案資料夾並執行：

```powershell
cd C:\Users\user\.gemini\antigravity\scratch\drone_pid_sim
C:\Users\user\AppData\Local\Python\bin\python3.14.exe run_experiments.py
```

執行約 40–50 秒後，所有圖表與 `metrics.csv` 會自動產生於 `results/` 資料夾內。

## 如何修改參數做你們自己的實驗

1. **替換實機物理參數**：等無刷球機到貨後，實際秤重（含電池與球籠）並量測軸距，修改 `config.py` 裡的 `QUAD["mass"]` 與 `QUAD["arm_length"]`。
2. **新增或調整 PID 組別**：在 `config.py` 的 `PID_SETS` 字典中新增組別，或調整 `rate_kp`、`rate_ki`、`rate_kd`、`i_limit` 與 `impact_iterm_freeze`。
3. **改變碰撞方向與力道**：調整 `config.py` 的 `IMPACT["delta_omega"]`（角速度突變）與 `IMPACT["delta_vel"]`（線速度突變），或調整 `run_experiments.py` 裡的 `SWEEP_STRENGTH` 清單。

## 線上展示（GitHub Pages）

不需安裝任何環境或連線伺服器，即可直接透過瀏覽器開啟：
- **專題入口首頁**：https://chenrex99-bit.github.io/drone_pid_sim/
- **3D FAI F9A-B 3v3 模擬器**：https://chenrex99-bit.github.io/drone_pid_sim/arena_sim/web/
- **2D 雙機慢動作展示**：https://chenrex99-bit.github.io/drone_pid_sim/demo.html

> 註：GitHub Pages 提供完整 3D 單人／人機 3v3、PS5/ELRS 遙控器支援與標準化 PID 壓測（Benchmark）；若需跨裝置「多人連線大廳 (WebSocket)」，請使用下方 Docker 伺服器部署版本。

## Docker 與伺服器部署

專案根目錄已附帶 `Dockerfile`、`docker-compose.yml`、`requirements.txt` 與 `docker/nginx.conf`，可在任意安裝 Docker 的 Linux 伺服器一鍵啟動：

```bash
# 1. 啟動網頁伺服器與 3D 多人模擬後端（預設 8081 port；peta1 伺服器使用 10008）
WEB_PORT=10008 docker compose up -d --build

# 若首次啟動開啟 /results/ 出現 403 Forbidden，補設資料夾讀取權限即可：
chmod 755 results

# 2. 需要重跑 Python 模擬實驗並更新 results/ 時（會直接讀取宿主機的 config.py）
docker compose run --rm --build sim
```

啟動後即可透過瀏覽器連線（請依實際設定的 `WEB_PORT` 替換 `10008`；未設定時預設為 `8081`）：
- 互動展示頁面（舊版 2D 雙機）：`http://<伺服器IP>:10008/`（或 `/demo.html`）
- 3D FAI F9A-B 3v3 比賽模擬器（含多人連線）：`http://<伺服器IP>:10008/arena/`
- 實驗圖表與數據目錄：`http://<伺服器IP>:10008/results/`

> 若校外無法直連伺服器 port，請先在本機 PowerShell 建立 SSH 轉發：`ssh -L 10008:127.0.0.1:10008 <帳號>@<伺服器IP>`，再以瀏覽器開啟 `http://localhost:10008/arena/`。

### 本機單人試飛（Windows 免 Docker / 免 Node.js）
務必先切換至專案根目錄 `drone_pid_sim`，再啟動內建 HTTP 伺服器：
```powershell
cd C:\Users\user\.gemini\antigravity\scratch\drone_pid_sim
python -m http.server 8000
```
接著用瀏覽器開啟 `http://localhost:8000/`（首頁入口）或 `http://localhost:8000/arena_sim/web/`，即可體驗單人練習與標準化 AI 壓測。

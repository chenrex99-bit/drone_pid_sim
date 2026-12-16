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

## Docker 與伺服器部署

專案根目錄已附帶 `Dockerfile`、`docker-compose.yml`、`requirements.txt` 與 `docker/nginx.conf`，可在任意安裝 Docker 的 Linux 伺服器一鍵啟動：

```bash
# 1. 啟動網頁伺服器（預設使用 8081 port；若衝突可用 WEB_PORT=8888 docker compose up -d 指定）
docker compose up -d

# 2. 需要重跑模擬實驗並更新 results/ 時（會直接讀取宿主機的 config.py）
docker compose run --rm --build sim
```

啟動後即可透過瀏覽器連線：
- 互動展示頁面（舊版 2D 雙機）：`http://<伺服器IP>:8081/`（或 `/demo.html`）
- 3D FAI F9A-B 3v3 比賽模擬器：`http://<伺服器IP>:8081/arena/`
- 實驗圖表與數據目錄：`http://<伺服器IP>:8081/results/`

### 本機單人試飛（Windows 免 Docker / 免 Node.js）
```powershell
python -m http.server 8000
```
接著用瀏覽器開啟 `http://localhost:8000/arena_sim/web/` 即可體驗單人練習與標準化 AI 壓測。

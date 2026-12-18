# 無人機足球機 PID 調參比較與碰撞恢復模擬專案 (`drone_pid_sim`)

本專案結合 **Python 6-DoF 科學模擬** 與 **Web 3D 無人機足球模擬器 2.0（`arena_sim`）**，比較不同飛控 PID 增益、抗積分飽和（`impact_iterm_freeze`）與機種規格在實際碰撞與賽場情境下的恢復表現。

## 檔案結構

| 檔案 / 目錄 | 功能說明 |
|---|---|
| `index.html` | 專題整合入口大廳（淺色／深色／跟隨系統模式、一鍵開飛、2D 展示與 Python 實驗圖表） |
| `preview.bat` / `preview.py` | **Windows 一鍵本機即時熱預覽伺服器**（修正 `.mjs` MIME、支援存檔 0.3s 自動刷新，免 `git` 即時看畫面） |
| `arena_sim/` | **Drone Soccer Arena 2.0**：多層運動遊戲大廳、3 大官方場地、3 大實戰機種（含攻擊手尾端小緞帶）、3 種明亮場館、場內新手導覽、Web Audio 音效、AI PID Benchmark 與 WebSocket 多人連線 |
| `demo.html` | **互動式 2D 雙機慢動作碰撞展示**（天穹有刷機 vs 無刷抗飽和 C 組） |
| `config.py` / `quadrotor.py` / `controller.py` / `simulate.py` / `run_experiments.py` | Python 1000 Hz 6-DoF 模擬實驗核心，輸出圖表與統計報表至 `results/` |
| `docs/arena_sim_v2_spec.md` | 模擬器 2.0 正式設計規格與施工紀錄 |

## Arena Sim 2.0 核心特色

- **3 大官方場地規格（精確 Torus 內外徑幾何）**：
  - `fai_f9ab`（`6×3×3m`，40/70 cm 球門）／ `fida_c20`（`8×4×3m`，30/50 cm 球門）／ `fai_f9aa`（`14×7×5m`，60/100 cm 球門）
- **3 大實戰機種（含五維能力雷達圖）**：
  - 天穹 2S 有刷入門機 (`100g / 20cm`)、F9A-B 4S 無刷競技機 (`280g / 20cm`)、Class 40 6S 大型重型球機 (`1.15kg / 40cm`)
  - 紅藍攻擊手皆於機尾下方配備**飄動雙色小緞帶**，可快速辨識攻守與球體頭尾方向
- **多種模式與新手引導**：
  - 單人特訓（自由飛行 / 連續穿環計時 / FAI 10s & FIDA 5s 罰球 / 側風撞擊生存）與 `1v1` / `2v2` / `3v3` / `5v5` 團體賽
  - 進場後提供可略過的**場內一步步新手導覽**，右上角 **`⚙ Setting`** 整合規則圖解、3 關實戰教學、ELRS/PS5/Xbox 自動偵測精靈、美國手/日本手切換與淺色/深色/跟隨系統模式

## 本機免 Git 即時預覽（Windows 推薦）

直接雙擊專案根目錄的 `preview.bat`，即會啟動本機預覽伺服器並自動開啟瀏覽器（修改任何網頁程式存檔後自動刷新）：
- 專題大廳入口：`http://127.0.0.1:8000/`
- 3D 模擬器入口：`http://127.0.0.1:8000/arena_sim/web/`（相容 `/arena/`）

## 執行 Python 實驗與產生圖表

```powershell
cd C:\Users\user\.gemini\antigravity\scratch\drone_pid_sim
C:\Users\user\AppData\Local\Python\pythoncore-3.14-64\python.exe run_experiments.py
```

## 線上展示（GitHub Pages）

- **專題入口首頁**：https://chenrex99-bit.github.io/drone_pid_sim/
- **3D 模擬器 2.0**：https://chenrex99-bit.github.io/drone_pid_sim/arena_sim/web/
- **2D 雙機慢動作展示**：https://chenrex99-bit.github.io/drone_pid_sim/demo.html

## Docker 與伺服器部署（含 WebSocket 多人連線）

```bash
# 在伺服器更新並重建容器（預設 8081 port；peta1 伺服器使用 10008）
git pull
WEB_PORT=10008 docker compose up -d --build
```

啟動後可透過瀏覽器連線：
- 專題大廳首頁：`http://<伺服器IP>:10008/`
- 3D 模擬器（含多人連線 `lobby` / `playing` 房間系統）：`http://<伺服器IP>:10008/arena/`（或 `/arena_sim/web/`）
- 2D 慢動作展示：`http://<伺服器IP>:10008/demo.html`
- 實驗圖表目錄：`http://<伺服器IP>:10008/results/`

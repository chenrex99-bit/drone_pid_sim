# `gpu_opt` — NVIDIA DGX GPU 大規模 PID 尋優與抗撞擊魯棒性評估

本模組將專案既有的 `quadrotor.py` / `controller.py` / `simulate.py` 改寫為 **PyTorch CUDA 向量化批次模擬器**，可在 **NVIDIA DGX** 上一次並行模擬數萬台無人機足球機，自動搜尋最佳串級 PID 與 `impact_iterm_freeze` 參數，並產出帕累托前緣與基準比較報告。

## 檔案說明

| 檔案 | 功能 |
|---|---|
| `batched_sim.py` | 向量化 6-DoF 四旋翼 + Betaflight 風格串級 PID + Airmode 混控 + 控制延遲 + 領域隨機化 |
| `optimize_pid.py` | Cross-Entropy Method（CEM）尋優、帕累托前緣分析、大規模蒙特卡洛驗證與圖表輸出 |
| `run_dgx.sh` | DGX 一鍵執行腳本（自動檢查 `nvidia-smi` 與 PyTorch CUDA） |

## 在 DGX（SSH Host）執行

1. 確認 DGX 上已有最新程式碼（`git pull` 或同步專案）。
2. 安裝相依套件（若環境已安裝 PyTorch CUDA 則無需重裝）：
   ```bash
   pip install numpy matplotlib
   ```
3. 直接執行一鍵腳本：
   ```bash
   chmod +x gpu_opt/run_dgx.sh
   ./gpu_opt/run_dgx.sh
   ```
   預設規模：`25` 代 × `512` 組候選 × `64` 隨機情境（**約 819,200 次 4 秒 2kHz 模擬**），最終以 `2,048` 情境驗證最佳解與 `config.py` 中的 `A/B/C/D` 基準組。

4. 若想加大規模壓滿 DGX 顯存，可覆寫環境變數：
   ```bash
   GENERATIONS=40 POP_SIZE=1024 SCENARIOS=128 VAL_SCENARIOS=4096 MAX_BATCH_DRONES=65536 ./gpu_opt/run_dgx.sh
   ```

## 輸出結果（`results/gpu_opt/`）

- `summary.md`：基準組 vs `OPT_BEST` 的完整對比摘要
- `best_pid_sets.json`：可直接套回 `config.py` 或 `arena_sim` 的最佳 PID 參數
- `baseline_vs_opt.csv`：數值比較表
- `pareto_front.csv`：帕累托前緣候選解清單（恢復時間 vs 功耗）
- `convergence.csv` / `convergence.png`：CEM 收斂曲線
- `pareto_front.png`：恢復時間 vs 功耗帕累托前緣圖
- `robustness_compare.png`：基準組 vs 最佳解長條對比圖

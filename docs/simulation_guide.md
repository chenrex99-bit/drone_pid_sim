# 無人機足球機 PID 調參比較與碰撞恢復模擬報告

本模擬專案針對 **20 cm 無刷球形護籠四旋翼（1507 4000KV / 4S / 2.8 吋槳）** 建立六自由度（6-DoF）剛體動態模型與仿 Betaflight Angle 模式串級控制器，並已完成三項基準實驗。

---

## 一、模擬結果圖表與量化分析

![Roll 20° 步階響應比較](../results/1_step_response.png)

![單次碰撞恢復多維度比較](../results/2_impact_response.png)

![不同撞擊強度下的恢復時間與最大傾角掃描](../results/3_impact_sweep.png)

### 1. Roll 20° 步階響應指標

| 組別 | 上升時間 (s) | 超調量 (%) | 安定時間 (s) | ITAE | 物理意義 |
|---|---:|---:|---:|---:|---|
| `A_預設` | 0.111 | 1.23 | 0.439 | 0.339 | 增益偏保守，收斂較慢 |
| `B_手動調參` | 0.092 | 0.00 | 0.264 | 0.143 | 內外環頻寬匹配佳，無超調快速收斂 |
| `C_手動調參+抗積分飽和` | 0.191 | 0.00 | 0.284 | 0.172 | 馬達飽和期間暫停積分，平滑無超調 |
| `D_P過低D過高` | 0.088 | 30.78 | 0.974 | 1.177 | 濾波相位延遲放大高頻 D 項，產生明顯震盪 |
| `E_我的測試` | **0.091** | **0.00** | **0.228** | **0.118** | 提高 P、D 增益並搭配抗積分飽和，無超調且收斂最快 |

### 2. 單次碰撞恢復指標（碰撞角速度突變 `[12, 4, 3] rad/s`，約 690°/s）

| 組別 | 最大傾角 (°) | 恢復至 ±5° 時間 (s) | 高度損失 (m) | 馬達飽和時間 (s) | 墜機 |
|---|---:|---:|---:|---:|:---:|
| `A_預設` | 27.96 | 0.423 | 0.118 | 0.134 | 否 |
| `B_手動調參` | 23.86 | 0.228 | 0.239 | 0.163 | 否 |
| `C_手動調參+抗積分飽和` | 23.66 | 0.163 | **0.076** | **0.088** | 否 |
| `D_P過低D過高` | 31.94 | 1.005 | 0.111 | 0.232 | 否 |
| `E_我的測試` | **23.33** | **0.145** | 0.083 | 0.092 | 否 |

> [!IMPORTANT]
> **關鍵發現（可直接寫入專題報告的核心貢獻）：**
> 觀察第二張圖右下角的 **Roll I 項** 與左上角的 **傾斜角**：
> 1. **積分飽和造成的二次反彈（Secondary Rebound）**：`B_手動調參`（橘線）雖然比 `A_預設` 快很多，但在撞擊後瞬間角速度高達 690°/s，使 I 項迅速累積至飽和下限（`-250 mN·m`）。當機身在 `t = 1.65 s` 回到水平附近時，卡在 `-250 mN·m` 的 I 項反而把機身往反方向推過頭，造成 **二次反彈至 8.5°**，同時觸發嚴重的 **Airmode 推力暴衝**（左下角高度從 1.5 m 暴衝至 2.4 m，與實機撞牆後常發生的「彈飛衝頂」現象一致）。
> 2. **碰撞偵測＋I 項凍結的效果**：`C_手動調參+抗積分飽和`（綠線）利用角加速度門檻偵測碰撞，瞬間歸零並凍結 I 項 0.15 秒，完全消除二次反彈，**恢復時間從 0.228 s 縮短至 0.163 s（提升 28.5%）**，馬達飽和時間減少 **46%**，高度暴衝也大幅抑制。

---

## 二、數學模型摘要（供專題報告第二、三章引用）

1. **平移動力學**（世界座標系）：
   $$m \dot{\mathbf{v}} = \mathbf{R}(\mathbf{q}) \begin{bmatrix} 0 \\ 0 \\ T \end{bmatrix} - m g \mathbf{e}_z - c_d \mathbf{v}$$
2. **轉動動力學**（機體座標系，牛頓－歐拉方程）：
   $$\mathbf{I} \dot{\boldsymbol{\omega}} = \boldsymbol{\tau} + \boldsymbol{\tau}_{\text{dist}} - \boldsymbol{\omega} \times (\mathbf{I} \boldsymbol{\omega})$$
3. **馬達混控與一階延遲**：
   $$\begin{bmatrix} T \\ \tau_x \\ \tau_y \\ \tau_z \end{bmatrix} = \mathbf{M} \mathbf{f}, \qquad \tau_m \dot{\mathbf{f}} + \mathbf{f} = \mathbf{f}_{\text{cmd}}$$
4. **串級姿態控制與 D-on-Measurement**：
   - 外環（角度 P 控制）：由目前機體 $z$ 軸與目標 $z$ 軸之旋轉向量誤差計算期望角速度 $\boldsymbol{\omega}_{\text{sp}}$。
   - 內環（角速度 PID）：
     $$\boldsymbol{\tau} = \mathbf{K}_p (\boldsymbol{\omega}_{\text{sp}} - \boldsymbol{\omega}_g) + \mathbf{u}_I - \mathbf{K}_d \frac{d \boldsymbol{\omega}_{g,f}}{dt}$$
     其中微分項僅對低通濾波後之陀螺儀角速度 $\boldsymbol{\omega}_{g,f}$ 微分（對應 Betaflight 避免設定值突變引發 D-term spike 之設計）。

---

## 三、專案檔案與操作教學

所有程式碼皆位於專案根目錄：

- [config.py](../config.py)：機體重量、轉動慣量、感測器濾波延遲、碰撞力道與四組 PID 參數設定。
- [quadrotor.py](../quadrotor.py)：四元數運算、6-DoF 動力學、Airmode 馬達混控與碰撞注入。
- [controller.py](../controller.py)：串級 PID、低通濾波器、碰撞角加速度偵測與抗積分飽和邏輯。
- [simulate.py](../simulate.py)：2 kHz 模擬迴圈與步階／碰撞評估指標計算。
- [run_experiments.py](../run_experiments.py)：自動跑完三組實驗並輸出圖表與 [metrics.csv](../results/metrics.csv)。
- [README.md](../README.md)：快速執行與改參數說明。

### 重新執行或修改實驗

打開 PowerShell 執行以下指令即可重跑所有圖表：

```powershell
cd C:\Users\user\.gemini\antigravity\scratch\drone_pid_sim
C:\Users\user\AppData\Local\Python\bin\python3.14.exe run_experiments.py
```

> [!TIP]
> **建議接下來的三個小練習（讓組員快速上手）：**
> 1. 打開 [config.py](../config.py)，新增第五組 `E_無球籠輕量化`，或把 `QUAD["inertia"]` 減半比較「有球籠 vs 無球籠」的恢復時間差異。
> 2. 調整 `IMPACT_DETECT["freeze_time"]`（例如 `0.05`、`0.15`、`0.30` 秒），觀察凍結時間太短或太長對恢復曲線的影響。
> 3. 等實機到貨後，將 Blackbox 匯出的 CSV 欄位（`gyroADC`、`axisI`、`attitude`）用同一套指標函式跑一次，就能直接做出「模擬 vs 實機對照圖」！

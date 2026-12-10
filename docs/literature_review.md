# 文獻回顧：無人機足球機的 PID 調參比較與碰撞恢復

> [!NOTE]
> 下列書目資料由網路搜尋整理，作者、年份、會議名稱已初步比對，但**頁碼與卷期請引用前到 Google Scholar / IEEE Xplore 再確認**。

## 一、PID 調參比較

| # | 文獻 | 重點 | 對你們專題的用途 |
|---|---|---|---|
| P1 | Bouabdallah, Noth, Siegwart, "PID vs LQ Control Techniques Applied to an Indoor Micro Quadrotor," *IEEE/RSJ IROS*, 2004 | 小型室內四旋翼上 PID 與 LQ 實機比較 | 「控制方法比較」的經典範本，可模仿其實驗設計 |
| P2 | Mahony, Kumar, Corke, "Multirotor Aerial Vehicles: Modeling, Estimation, and Control of Quadrotor," *IEEE Robotics & Automation Magazine*, 2012 | 四旋翼建模、串級控制架構 | 第二章理論基礎 |
| P3 | Ziegler–Nichols 與基因演算法 (GA) / 粒子群 (PSO) 調參比較類論文（MDPI *Drones*、*Applied Sciences*、IJCA 等有多篇） | Z-N 超調量大；GA/PSO 以 ITAE 等指標最佳化，追蹤誤差較小 | 可做「手動調參 vs Z-N vs 最佳化演算法」三組比較 |
| P4 | 模糊 PID (Fuzzy PID) 四旋翼姿態控制論文（臺灣博碩士論文系統、中國知網多篇） | 依誤差 e 與誤差變化率 Δe 線上調整增益 | 進階組：固定 PID vs 模糊 PID 抗擾比較 |
| P5 | Betaflight 官方 Wiki：PID Tuning Guide、Blackbox Log 分析 | 實務調參流程（先 P 後 D 再 I、濾波器、Feedforward） | 你們無刷機實際調參的操作依據；Blackbox 數據可當實驗數據 |

**搜尋關鍵字**：`quadrotor PID tuning comparison`、`cascaded PID attitude control`、`fuzzy PID quadcopter`、`PSO / genetic algorithm PID UAV`、四旋翼 串級PID、模糊PID 姿態控制

## 二、碰撞恢復

| # | 文獻 | 重點 | 對你們專題的用途 |
|---|---|---|---|
| C1 | Dicker, Chui, Sharf, "Quadrotor Collision Characterization and Recovery Control," *IEEE ICRA*, 2017 | 有槳葉護圈的四旋翼撞牆：碰撞偵測 → 分階段恢復控制 | **最核心參考**，恢復流程可直接借用 |
| C2 | Dicker, Sharf, Rustagi, "Recovery Control for Quadrotor UAV Colliding with a Pole," *IEEE/RSJ IROS*, 2018 | 撞柱情境（類似撞球門框） | 延伸實驗情境 |
| C3 | Battiston, Sharf, Nahon, "Attitude Estimation for Collision Recovery of a Quadcopter UAV," *Int. J. Robotics Research (IJRR)*, 2019 | 撞擊瞬間 IMU 失真，改良姿態估測濾波器 | 解釋「撞完為何姿態亂掉」，濾波器設定的理論依據 |
| C4 | Liu, Karydis, "Toward Impact-Resilient Quadrotor Design, Collision Characterization and Recovery Control to Sustain Flight after Collisions," *IEEE ICRA*, 2021 | 彈性機架 + 碰撞偵測 + 恢復控制 | 結構吸震與控制結合的範例 |
| C5 | Briod et al., "A Collision-Resilient Flying Robot," *J. Field Robotics*, 2014 | 球形護籠 + 內部框架隔離衝擊 | 球形護籠設計依據 |
| C6 | Mizutani et al., passive rotating spherical shell UAV, *IEEE/RSJ IROS*, 2015 | 可被動旋轉的球殼降低撞擊擾動 | 護籠設計對恢復的影響 |

**搜尋關鍵字**：`quadrotor collision recovery`、`impact-resilient drone`、`collision detection IMU quadrotor`、`integral windup anti-windup`、四旋翼 碰撞 恢復控制、抗積分飽和

## 三、建議專題架構（把兩個主題串起來）

```mermaid
flowchart LR
    A["建立三組 PID 參數<br/>預設 / 手動調參 / 最佳化"] --> B["懸停與步階響應測試<br/>Blackbox 記錄"]
    B --> C["碰撞實驗<br/>撞牆 / 撞門框 / 機對機"]
    C --> D["量測恢復指標"]
    D --> E["比較並結論"]
```

**評估指標**
- 步階響應：上升時間、超調量、安定時間、ITAE
- 碰撞恢復：最大姿態偏角、恢復到 ±5° 所需時間、高度損失、是否墜機（成功率）

**可加入的改良點（作為專題貢獻）**
- 碰撞偵測（加速度閾值）後暫時清除 / 限制 I 項（anti-windup），比較有無此機制的恢復時間
- Betaflight 的 Anti Gravity、I-term relax、TPA 設定對撞後恢復的影響

## 四、下一步
1. 到 IEEE Xplore 下載 C1、C3、P1（學校網路），先精讀 C1。
2. 到 [臺灣博碩士論文系統](https://ndltd.ncl.edu.tw) 以「四旋翼 PID」「模糊PID 無人機」搜尋，挑 2–3 篇中文論文參考寫法。
3. 用 Zotero 建立文獻庫。

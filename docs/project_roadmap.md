# 專題起步路線圖：Betaflight PID 調參比較與碰撞恢復

> [!IMPORTANT]
> 原則：**先能穩定飛 → 再能記錄數據 → 才做比較實驗**。不要一開始就讀很多論文或改程式。

## 階段 0：本週（第 1 週）— 定題與分工
- [ ] 跟指導老師確認題目方向：「無人機足球機之 PID 參數比較與碰撞恢復分析」
- [ ] 確認繳交期限（期中報告、專題展、論文格式）
- [ ] 組員分工建議：
  - A：硬體組裝、焊接、維修
  - B：Betaflight 設定、調參、飛手
  - C：數據分析（Blackbox → Python/Excel 繪圖）、文獻、寫報告
- [ ] 建立共用雲端資料夾 + Zotero 群組

## 階段 1：第 2–4 週 — 讓無刷機飛起來
- [ ] 確認 Drone S11 H743 飛控型號、韌體版本、是否支援 Blackbox（板載 Flash 或 SD 卡）
- [ ] 安裝 Betaflight Configurator，接上電腦
- [ ] 完成基本設定：接收機綁定、馬達方向、加速度計校正、模式開關（Arm、Angle/Acro）
- [ ] **先用預設 PID** 試飛懸停，確認無異常震動、無發燙
- [ ] 每人練飛（可先用模擬器 Liftoff / Uncrashed / VelociDrone 練 Acro）

## 階段 2：第 5–6 週 — 學會記錄與看數據
- [ ] 開啟 Blackbox（記錄頻率建議 1–2 kHz），下載 Blackbox Explorer
- [ ] 練習讀出：gyro、setpoint、PID 各項、馬達輸出
- [ ] 安裝 PIDtoolbox（免費，可畫步階響應）
- [ ] 寫一支 Python 腳本把 CSV 轉成圖（姿態角 vs 時間）

## 階段 3：第 7–8 週 — 讀文獻、定實驗設計
- [ ] 精讀 Dicker 2017（碰撞恢復）、Bouabdallah 2004（控制比較）
- [ ] 決定比較組，例如：
  - 組 1：Betaflight 預設 PID
  - 組 2：手動調參（Blackbox + PIDtoolbox）
  - 組 3：調整 I-term Relax / Anti Gravity 的抗撞版本
- [ ] 設計可重複的碰撞實驗（固定高度、固定速度撞固定障礙物，例如掛起的軟墊或球門框）
- [ ] 定義指標：最大偏角、恢復到 ±5° 時間、高度損失、成功率

## 階段 4：第 9–14 週 — 實驗
- [ ] 每組參數 × 每種碰撞情境 至少 10 次
- [ ] 每次飛行記錄：電池電壓、參數組別、影片（手機慢動作可輔助）

## 階段 5：第 15 週起 — 分析與寫報告
- [ ] 統計各組指標平均值、標準差，畫比較圖
- [ ] 撰寫：緒論 → 文獻探討 → 系統架構 → 實驗方法 → 結果 → 結論

## 常用工具清單（全部免費）
| 工具 | 用途 |
|---|---|
| Betaflight Configurator | 飛控設定、調參 |
| Blackbox Explorer | 檢視飛行紀錄 |
| PIDtoolbox | 步階響應、雜訊分析 |
| Python (pandas, matplotlib) | 數據分析繪圖 |
| Zotero | 文獻管理 |
| Liftoff / Uncrashed（付費但便宜） | 飛行練習模擬器 |

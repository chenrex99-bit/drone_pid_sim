"""
config.py — 物理參數與 PID 參數組設定
============================================
所有數值都可以依你們實機量測結果修改。
單位一律使用 SI 制（kg, m, s, rad, N, N·m）。
"""

import numpy as np

# ---------------------------------------------------------------
# 1. 機體物理參數（20cm 球籠、1507 4000KV、4S、2.8 吋槳 的估計值）
#    之後秤重、量尺寸後請替換成實測值
# ---------------------------------------------------------------
QUAD = {
    "mass": 0.28,             # 全機重量 [kg]（含電池與球籠）
    "arm_length": 0.07,       # 馬達中心到機體中心距離 [m]
    "inertia": np.diag([6.0e-4, 6.0e-4, 1.1e-3]),  # 轉動慣量 Ixx, Iyy, Izz [kg·m²]（球籠會讓它變大）
    "motor_max_thrust": 4.0,  # 單顆馬達最大推力 [N]（約 400 gf）
    "motor_min_thrust": 0.05, # 單顆馬達最小推力 [N]（怠速）
    "motor_tau": 0.02,        # 馬達＋電變的一階延遲時間常數 [s]
    "yaw_coeff": 0.012,       # 反扭力係數：偏航力矩 = yaw_coeff × 推力 [m]
    "drag_coeff": 0.08,       # 線性空氣阻力係數 [N/(m/s)]
    "gravity": 9.81,
}

# 1b. 天穹有刷機實測／估計物理參數（外徑 200±2 mm、起飛重約 100 g、1020 有刷、2S 7.4V 450mAh）
QUAD_BRUSHED_1020 = {
    "mass": 0.10,             # 全機重量 [kg]（檢錄規範 100±5 g）
    "arm_length": 0.059,      # 馬達中心到機體中心距離 [m]（軸距 118 mm ÷ 2）
    "inertia": np.diag([2.2e-4, 2.2e-4, 4.0e-4]),  # 20 cm 護籠＋100 g 轉動慣量估計 [kg·m²]
    "motor_max_thrust": 0.60, # 1020 有刷＋2S 單顆最大推力估計 [N]（約 61 gf）
    "motor_min_thrust": 0.02, # 單顆馬達最小推力 [N]（怠速）
    "motor_tau": 0.04,        # 有刷馬達一階延遲時間常數 [s]（較無刷慢）
    "yaw_coeff": 0.008,       # 反扭力係數 [m]
    "drag_coeff": 0.06,       # 線性空氣阻力係數 [N/(m/s)]
    "gravity": 9.81,
}

# 感測器與擾動
SENSOR = {
    "gyro_noise_std": 0.02,           # 陀螺儀雜訊標準差 [rad/s]
    "gyro_limit": np.deg2rad(2000),   # 陀螺儀量程上限 2000 deg/s（撞擊時可能爆表）
    "gyro_lpf_hz": 90.0,              # 陀螺儀低通濾波 [Hz]（會帶來相位延遲，是 D 項存在的主因之一）
    "control_delay": 0.002,           # 飛控運算＋電變通訊延遲 [s]
    "dterm_lpf_hz": 100.0,            # D 項低通濾波截止頻率 [Hz]（類似 Betaflight D-term LPF）
    "cog_offset_torque": np.array([0.004, -0.003, 0.0]),  # 重心偏移造成的固定擾動力矩 [N·m]（讓 I 項有事做）
}

# 模擬設定
SIM = {
    "dt": 0.0005,          # 積分步長 [s]（2 kHz，與 Betaflight 常見 PID loop 同級）
    "t_end": 4.0,          # 每次模擬總時間 [s]
    "z0": 1.5,             # 初始懸停高度 [m]
    "seed": 0,             # 亂數種子（固定才能重現結果）
}

# 碰撞情境：在 t_impact 時，瞬間改變角速度與速度（模擬被撞一下）
IMPACT = {
    "t_impact": 1.5,                          # 碰撞發生時間 [s]
    "delta_omega": np.array([12.0, 4.0, 3.0]),  # 碰撞造成的角速度突變 [rad/s]（12 rad/s ≈ 690 deg/s）
    "delta_vel": np.array([-1.5, 0.5, 0.0]),    # 碰撞造成的速度突變 [m/s]（被彈回）
}

# ---------------------------------------------------------------
# 2. PID 參數組（要比較的組別都放這裡，可自行增減）
#
#   架構與 Betaflight Angle 模式相同的串級控制：
#     外環（角度環）：角度誤差 × angle_kp → 期望角速度
#     內環（角速度環）：PID → 力矩
#
#   rate_kp / rate_ki / rate_kd  : [roll, pitch, yaw]
#   anti_windup                  : I 項限幅 [N·m]
#   impact_iterm_freeze          : True = 偵測到碰撞後暫停並清除 I 項（本專題的改良點）
# ---------------------------------------------------------------
PID_SETS = {
    "A_預設": {
        "angle_kp": 8.0,
        "max_rate": np.deg2rad(600),
        "rate_kp": np.array([0.020, 0.020, 0.030]),
        "rate_ki": np.array([0.28, 0.28, 0.30]),
        "rate_kd": np.array([0.00050, 0.00050, 0.0]),
        "i_limit": 0.25,
        "impact_iterm_freeze": False,
    },
    "B_手動調參": {
        "angle_kp": 12.0,
        "max_rate": np.deg2rad(800),
        "rate_kp": np.array([0.045, 0.045, 0.035]),
        "rate_ki": np.array([0.60, 0.60, 0.40]),
        "rate_kd": np.array([0.00050, 0.00050, 0.0]),
        "i_limit": 0.25,
        "impact_iterm_freeze": False,
    },
    "C_手動調參+抗積分飽和": {
        "angle_kp": 12.0,
        "max_rate": np.deg2rad(800),
        "rate_kp": np.array([0.045, 0.045, 0.035]),
        "rate_ki": np.array([0.60, 0.60, 0.40]),
        "rate_kd": np.array([0.00050, 0.00050, 0.0]),
        "i_limit": 0.12,
        "impact_iterm_freeze": True,
    },
    "D_P過低D過高": {
        "angle_kp": 12.0,
        "max_rate": np.deg2rad(800),
        "rate_kp": np.array([0.020, 0.020, 0.035]),
        "rate_ki": np.array([0.28, 0.28, 0.30]),
        "rate_kd": np.array([0.00100, 0.00100, 0.0]),
        "i_limit": 0.25,
        "impact_iterm_freeze": False,
    },
    "E_天穹有刷機": {
        "angle_kp": 6.0,
        "max_rate": np.deg2rad(500),
        "rate_kp": np.array([0.008, 0.008, 0.012]),
        "rate_ki": np.array([0.10, 0.10, 0.12]),
        "rate_kd": np.array([0.00018, 0.00018, 0.0]),
        "i_limit": 0.08,
        "impact_iterm_freeze": False,
        "quad": QUAD_BRUSHED_1020,
    },
    "F_DGX_GPU最佳化": {
        "angle_kp": 17.6938,
        "max_rate": np.deg2rad(512.94),
        "rate_kp": np.array([0.03158, 0.03158, 0.01]),
        "rate_ki": np.array([0.196611, 0.196611, 0.102304]),
        "rate_kd": np.array([0.000204, 0.000204, 0.0]),
        "i_limit": 0.0812,
        "impact_iterm_freeze": True,
        "impact_detect": {
            "gyro_jump_threshold": 1866.3,
            "freeze_time": 0.2186,
        },
    },
}

# 碰撞偵測（給 impact_iterm_freeze 用）
IMPACT_DETECT = {
    "gyro_jump_threshold": 3000.0,  # 角加速度門檻 [rad/s²]，超過視為碰撞
    "freeze_time": 0.15,            # 偵測到後暫停 I 項累積的時間 [s]
}

# 高度控制（所有組別共用，避免影響姿態比較）
ALT_PID = {"kp": 6.0, "ki": 2.0, "kd": 4.0}

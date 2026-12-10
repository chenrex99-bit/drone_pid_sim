"""
controller.py — 串級 PID 飛控（仿 Betaflight Angle 模式）
==========================================================
  外環：角度誤差 → 期望角速度（P 控制）
  內環：角速度誤差 → 力矩（PID，D 項取自濾波後陀螺儀＝D on measurement）
  高度：PID → 總推力（含傾斜補償）
  改良：碰撞偵測後暫停並清除 I 項（impact_iterm_freeze）
"""

import numpy as np


class LowPass:
    """一階低通濾波器"""

    def __init__(self, cutoff_hz, dt, init=None):
        rc = 1.0 / (2 * np.pi * cutoff_hz)
        self.alpha = dt / (rc + dt)
        self.y = init

    def __call__(self, x):
        if self.y is None:
            self.y = np.array(x, dtype=float)
        self.y = self.y + self.alpha * (x - self.y)
        return self.y


class FlightController:
    def __init__(self, pid, alt_pid, quad_params, sensor, detect, dt):
        self.pid = pid
        self.alt = alt_pid
        self.qp = quad_params
        self.sensor = sensor
        self.detect = detect
        self.dt = dt
        self.reset()

    def reset(self):
        self.iterm = np.zeros(3)          # I 項（直接以力矩為單位）
        self.alt_i = 0.0
        self.dterm_lpf = LowPass(self.sensor["dterm_lpf_hz"], self.dt)
        self.prev_gyro_f = None
        self.prev_gyro_raw = None
        self.freeze_timer = 0.0
        self.impact_detected_at = []       # 記錄偵測到碰撞的時間
        self.last_saturated = False

    # ----------- 外環：角度 → 期望角速度 -----------
    def angle_loop(self, R, z_des_world):
        """
        用「機體 z 軸 與 期望 z 軸」的夾角當誤差，大角度翻滾時也正確。
        回傳機體座標下的期望角速度 [p, q, r]
        """
        z_b = R[:, 2]
        cross = np.cross(z_b, z_des_world)
        s = np.linalg.norm(cross)
        c = np.clip(np.dot(z_b, z_des_world), -1.0, 1.0)
        angle = np.arctan2(s, c)
        if s < 1e-9:
            axis_world = np.array([1.0, 0, 0]) if c < 0 else np.zeros(3)
        else:
            axis_world = cross / s
        err_body = R.T @ (axis_world * angle)

        rate_sp = np.zeros(3)
        rate_sp[:2] = self.pid["angle_kp"] * err_body[:2]
        n = np.linalg.norm(rate_sp[:2])
        if n > self.pid["max_rate"]:
            rate_sp[:2] *= self.pid["max_rate"] / n
        rate_sp[2] = 0.0  # 偏航維持角速度 0
        return rate_sp

    # ----------- 碰撞偵測 -----------
    def check_impact(self, gyro_raw, t):
        if self.prev_gyro_raw is None:
            self.prev_gyro_raw = gyro_raw.copy()
            return False
        ang_acc = np.linalg.norm(gyro_raw - self.prev_gyro_raw) / self.dt
        self.prev_gyro_raw = gyro_raw.copy()
        if ang_acc > self.detect["gyro_jump_threshold"] and self.freeze_timer <= 0:
            self.impact_detected_at.append(t)
            return True
        return False

    # ----------- 內環：角速度 PID → 力矩 -----------
    def rate_loop(self, rate_sp, gyro, t, gyro_raw=None):
        p = self.pid
        err = rate_sp - gyro

        # 碰撞偵測（用未濾波陀螺儀，反應最快）→ 清除並暫停 I 項
        raw = gyro if gyro_raw is None else gyro_raw
        if p["impact_iterm_freeze"] and self.check_impact(raw, t):
            self.iterm[:] = 0.0
            self.freeze_timer = self.detect["freeze_time"]

        # I 項：飽和或凍結時停止累積（條件積分抗飽和）
        if self.freeze_timer > 0:
            self.freeze_timer -= self.dt
        elif not (p["impact_iterm_freeze"] and self.last_saturated):
            self.iterm += p["rate_ki"] * err * self.dt
            self.iterm = np.clip(self.iterm, -p["i_limit"], p["i_limit"])

        # D 項：對濾波後的陀螺儀微分（D on measurement，避免設定值突變造成尖峰）
        g_f = self.dterm_lpf(gyro)
        if self.prev_gyro_f is None:
            self.prev_gyro_f = g_f.copy()
        d_gyro = (g_f - self.prev_gyro_f) / self.dt
        self.prev_gyro_f = g_f.copy()

        torque = p["rate_kp"] * err + self.iterm - p["rate_kd"] * d_gyro
        return torque

    # ----------- 高度 PID → 總推力 -----------
    def altitude_loop(self, z_ref, z, vz, R, m, g):
        e = z_ref - z
        self.alt_i = np.clip(self.alt_i + e * self.dt, -2.0, 2.0)
        acc_cmd = self.alt["kp"] * e + self.alt["ki"] * self.alt_i - self.alt["kd"] * vz
        tilt_comp = max(R[2, 2], 0.3)  # 傾斜時需要更多推力；翻過頭時不無限放大
        thrust = m * (g + acc_cmd) / tilt_comp
        return float(np.clip(thrust, 0.0, 4 * self.qp["motor_max_thrust"] * 0.9))

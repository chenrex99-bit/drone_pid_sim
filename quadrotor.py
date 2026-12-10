"""
quadrotor.py — 四旋翼剛體動態模型（牛頓-歐拉方程）
====================================================
座標系：
  世界座標 ENU 風格：x 前、y 左、z 上（重力沿 -z）
  機體座標 FLU：x 機頭、y 左、z 上
姿態用四元數表示（避免撞擊翻滾時歐拉角奇異）

馬達配置（X 型，從上往下看）：
      前
   M4    M1         M1 前右 (CW)     M4 前左 (CCW)
     \\  /           M2 後右 (CCW)    M3 後左 (CW)
     /  \\
   M3    M2
      後
"""

import numpy as np


# ---------------- 四元數工具 ----------------
def quat_mult(q, r):
    w0, x0, y0, z0 = q
    w1, x1, y1, z1 = r
    return np.array([
        w0 * w1 - x0 * x1 - y0 * y1 - z0 * z1,
        w0 * x1 + x0 * w1 + y0 * z1 - z0 * y1,
        w0 * y1 - x0 * z1 + y0 * w1 + z0 * x1,
        w0 * z1 + x0 * y1 - y0 * x1 + z0 * w1,
    ])


def quat_to_rotmat(q):
    """機體 → 世界 的旋轉矩陣"""
    w, x, y, z = q
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
        [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
        [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
    ])


def quat_to_euler(q):
    """回傳 roll, pitch, yaw [rad]"""
    w, x, y, z = q
    roll = np.arctan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y))
    pitch = np.arcsin(np.clip(2 * (w * y - z * x), -1.0, 1.0))
    yaw = np.arctan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))
    return np.array([roll, pitch, yaw])


def euler_to_quat(roll, pitch, yaw):
    cr, sr = np.cos(roll / 2), np.sin(roll / 2)
    cp, sp = np.cos(pitch / 2), np.sin(pitch / 2)
    cy, sy = np.cos(yaw / 2), np.sin(yaw / 2)
    return np.array([
        cr * cp * cy + sr * sp * sy,
        sr * cp * cy - cr * sp * sy,
        cr * sp * cy + sr * cp * sy,
        cr * cp * sy - sr * sp * cy,
    ])


# ---------------- 四旋翼模型 ----------------
class Quadrotor:
    def __init__(self, p):
        self.p = p
        self.m = p["mass"]
        self.g = p["gravity"]
        self.I = p["inertia"]
        self.I_inv = np.linalg.inv(self.I)

        a = p["arm_length"] / np.sqrt(2.0)
        k = p["yaw_coeff"]
        # 馬達位置 (x, y)：M1 前右, M2 後右, M3 後左, M4 前左
        rx = np.array([+a, -a, -a, +a])
        ry = np.array([-a, -a, +a, +a])
        spin = np.array([+1, -1, +1, -1])  # 反扭力方向（CW 槳對機身產生 +z 反扭力）

        # 混控矩陣：[總推力, τx, τy, τz]ᵀ = M · [f1, f2, f3, f4]ᵀ
        self.M = np.vstack([
            np.ones(4),
            ry,          # τx = Σ y_i f_i （roll）
            -rx,         # τy = -Σ x_i f_i （pitch）
            spin * k,    # τz （yaw）
        ])
        self.M_inv = np.linalg.inv(self.M)
        self.reset()

    def reset(self, pos=(0, 0, 1.5), quat=(1, 0, 0, 0)):
        self.pos = np.array(pos, dtype=float)
        self.vel = np.zeros(3)
        self.q = np.array(quat, dtype=float)
        self.omega = np.zeros(3)  # 機體角速度 [rad/s]
        hover = self.m * self.g / 4.0
        self.motor = np.full(4, hover)  # 實際馬達推力 [N]

    @property
    def R(self):
        return quat_to_rotmat(self.q)

    def mix(self, thrust, torque):
        """
        把期望總推力與力矩分配到四顆馬達。
        類似 Betaflight 的 airmode：若超出上下限，整體平移以保留力矩，最後再限幅。
        回傳 (馬達命令, 是否飽和)
        """
        fmin, fmax = self.p["motor_min_thrust"], self.p["motor_max_thrust"]
        f = self.M_inv @ np.concatenate([[thrust], torque])
        saturated = False
        if f.max() > fmax:
            f -= f.max() - fmax
            saturated = True
        if f.min() < fmin:
            f += fmin - f.min()
            saturated = saturated or f.max() > fmax
        if f.max() > fmax or f.min() < fmin:
            saturated = True
        return np.clip(f, fmin, fmax), saturated

    def step(self, motor_cmd, dt, dist_torque=np.zeros(3)):
        p = self.p
        # 馬達一階延遲
        self.motor += (motor_cmd - self.motor) * (dt / p["motor_tau"])

        wrench = self.M @ self.motor
        thrust, torque = wrench[0], wrench[1:]

        # 平移：m·a = R·[0,0,T] - m·g·ez - c·v
        R = self.R
        acc = (R @ np.array([0, 0, thrust])) / self.m
        acc[2] -= self.g
        acc -= p["drag_coeff"] * self.vel / self.m

        # 轉動：I·ω̇ = τ - ω × (I·ω)
        w = self.omega
        omega_dot = self.I_inv @ (torque + dist_torque - np.cross(w, self.I @ w))

        # 積分（半隱式歐拉）
        self.vel += acc * dt
        self.pos += self.vel * dt
        self.omega += omega_dot * dt
        dq = 0.5 * quat_mult(self.q, np.concatenate([[0.0], self.omega]))
        self.q += dq * dt
        self.q /= np.linalg.norm(self.q)

    def apply_impact(self, delta_omega, delta_vel):
        """碰撞：瞬間改變角速度（機體座標）與速度（世界座標）"""
        self.omega += np.asarray(delta_omega, dtype=float)
        self.vel += np.asarray(delta_vel, dtype=float)

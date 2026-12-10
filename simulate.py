"""
simulate.py — 模擬主迴圈與評估指標
"""

from collections import deque

import numpy as np

from quadrotor import Quadrotor, quat_to_euler, euler_to_quat, quat_to_rotmat
from controller import FlightController, LowPass


def simulate(pid, cfg, impact=None, roll_step_deg=None, step_time=0.5):
    """
    執行一次模擬。
      pid           : PID 參數組（config.PID_SETS 中的一組）
      cfg           : dict，包含 QUAD, SENSOR, SIM, ALT_PID, IMPACT_DETECT
      impact        : None 或 dict(t_impact, delta_omega, delta_vel)
      roll_step_deg : None 或 roll 步階角度（步階響應測試用）
    回傳 dict，內含時間序列資料
    """
    QUAD, SENSOR, SIM = cfg["QUAD"], cfg["SENSOR"], cfg["SIM"]
    dt, t_end = SIM["dt"], SIM["t_end"]
    rng = np.random.default_rng(SIM["seed"])  # 每組用同樣雜訊序列，比較才公平

    quad = Quadrotor(QUAD)
    quad.reset(pos=(0, 0, SIM["z0"]))
    fc = FlightController(pid, cfg["ALT_PID"], QUAD, SENSOR, cfg["IMPACT_DETECT"], dt)
    # 讓 I 項從「已補償重心偏移」開始，模擬已經穩定懸停一段時間
    fc.iterm = np.clip(-SENSOR["cog_offset_torque"], -pid["i_limit"], pid["i_limit"])

    n = int(round(t_end / dt))
    log = {k: np.zeros((n, 3)) for k in ["pos", "euler", "omega", "rate_sp", "iterm"]}
    log["t"] = np.zeros(n)
    log["tilt"] = np.zeros(n)
    log["motor"] = np.zeros((n, 4))
    log["saturated"] = np.zeros(n, dtype=bool)
    log["roll_sp"] = np.zeros(n)

    impact_done = False
    z_up = np.array([0.0, 0.0, 1.0])
    gyro_lpf = LowPass(SENSOR["gyro_lpf_hz"], dt, init=np.zeros(3))
    n_delay = max(1, int(round(SENSOR["control_delay"] / dt)))
    cmd_buffer = deque([quad.motor.copy()] * n_delay, maxlen=n_delay)

    for i in range(n):
        t = i * dt

        # ---- 碰撞注入 ----
        if impact is not None and not impact_done and t >= impact["t_impact"]:
            quad.apply_impact(impact["delta_omega"], impact["delta_vel"])
            impact_done = True

        # ---- 感測器（陀螺儀：雜訊＋量程限制）----
        gyro = quad.omega + rng.normal(0, SENSOR["gyro_noise_std"], 3)
        gyro = np.clip(gyro, -SENSOR["gyro_limit"], SENSOR["gyro_limit"])
        gyro_raw = gyro
        gyro = gyro_lpf(gyro)
        R = quad.R  # 姿態估測假設理想（實機由 IMU 融合得到）

        # ---- 期望姿態 ----
        roll_sp = 0.0
        if roll_step_deg is not None and t >= step_time:
            roll_sp = np.deg2rad(roll_step_deg)
        z_des = quat_to_rotmat(euler_to_quat(roll_sp, 0, 0))[:, 2] if roll_sp else z_up

        # ---- 飛控 ----
        rate_sp = fc.angle_loop(R, z_des)
        torque = fc.rate_loop(rate_sp, gyro, t, gyro_raw)
        thrust = fc.altitude_loop(SIM["z0"], quad.pos[2], quad.vel[2], R, quad.m, quad.g)
        motor_cmd, sat = quad.mix(thrust, torque)
        fc.last_saturated = sat

        # ---- 記錄 ----
        log["t"][i] = t
        log["pos"][i] = quad.pos
        log["euler"][i] = np.rad2deg(quat_to_euler(quad.q))
        log["omega"][i] = np.rad2deg(quad.omega)
        log["rate_sp"][i] = np.rad2deg(rate_sp)
        log["iterm"][i] = fc.iterm
        log["tilt"][i] = np.rad2deg(np.arccos(np.clip(R[2, 2], -1, 1)))
        log["motor"][i] = quad.motor
        log["saturated"][i] = sat
        log["roll_sp"][i] = np.rad2deg(roll_sp)

        # ---- 動態 ----
        cmd_buffer.append(motor_cmd)          # 控制延遲：使用 n_delay 步前的命令
        quad.step(cmd_buffer[0], dt, SENSOR["cog_offset_torque"])

        # 落地＝墜機，提前結束
        if quad.pos[2] <= 0.0:
            for k in log:
                log[k] = log[k][: i + 1]
            break

    log["impact_detected_at"] = fc.impact_detected_at
    return log


# ===================== 評估指標 =====================
def impact_metrics(log, t_impact, z0, tilt_band=5.0):
    """碰撞恢復指標"""
    t = log["t"]
    after = t >= t_impact
    tilt = log["tilt"][after]
    z = log["pos"][after, 2]
    xy = log["pos"][after, :2]
    ta = t[after]

    crashed = log["pos"][-1, 2] <= 0.0

    # 恢復時間：之後 tilt 一直維持在 band 內的第一個時間點
    outside = np.where(tilt > tilt_band)[0]
    if crashed:
        rec = np.nan
    elif len(outside) == 0:
        rec = 0.0
    elif outside[-1] == len(tilt) - 1:
        rec = np.nan  # 到模擬結束都沒恢復
    else:
        rec = ta[outside[-1] + 1] - t_impact

    xy0 = log["pos"][np.searchsorted(t, t_impact), :2]
    return {
        "最大傾角_deg": float(tilt.max()),
        "恢復時間_s": float(rec),
        "高度損失_m": float(max(0.0, z0 - z.min())),
        "水平漂移_m": float(np.linalg.norm(xy - xy0, axis=1).max()),
        "馬達飽和時間_s": float(log["saturated"][after].sum() * (t[1] - t[0])),
        "墜機": bool(crashed),
    }


def step_metrics(log, step_time, step_deg, band_deg=1.0):
    """Roll 步階響應指標"""
    t = log["t"]
    m = t >= step_time
    y = log["euler"][m, 0]
    ts = t[m] - step_time

    def first_cross(level):
        idx = np.where(y >= level)[0]
        return ts[idx[0]] if len(idx) else np.nan

    rise = first_cross(0.9 * step_deg) - first_cross(0.1 * step_deg)
    overshoot = max(0.0, (y.max() - step_deg) / step_deg * 100)
    outside = np.where(np.abs(y - step_deg) > band_deg)[0]
    settle = ts[outside[-1] + 1] if len(outside) and outside[-1] + 1 < len(ts) else (0.0 if not len(outside) else np.nan)
    dt = t[1] - t[0]
    itae = float(np.sum(ts * np.abs(step_deg - y)) * dt)
    return {
        "上升時間_s": float(rise),
        "超調量_%": float(overshoot),
        "安定時間_s": float(settle),
        "ITAE": itae,
    }

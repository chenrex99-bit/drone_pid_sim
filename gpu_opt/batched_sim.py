"""
batched_sim.py — GPU 向量化 6-DoF 四旋翼與串級 PID 碰撞模擬器（PyTorch）
==========================================================================
完整對應專案既有 quadrotor.py / controller.py / simulate.py 的物理與控制邏輯，
可同時在 NVIDIA DGX GPU 上並行模擬數千至數萬台無人機，用於：
  1. 大規模 PID 參數尋優（Cross-Entropy / Evolutionary / Random Search）
  2. 蒙特卡洛抗撞擊魯棒性評估（Domain Randomization）

支援 device="cuda"（DGX 加速）與 device="cpu"（本機驗證）。
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Dict, Optional, Tuple

import torch


@dataclass
class SimConfig:
    dt: float = 0.0005
    t_end: float = 4.0
    z0: float = 1.5
    t_impact: float = 1.5
    gyro_noise_std: float = 0.02
    gyro_limit: float = math.radians(2000.0)
    gyro_lpf_hz: float = 90.0
    dterm_lpf_hz: float = 100.0
    control_delay_s: float = 0.002
    tilt_band_deg: float = 5.0
    # 高度控制 PID（與 config.py ALT_PID 相同）
    alt_kp: float = 6.0
    alt_ki: float = 2.0
    alt_kd: float = 4.0
    # 預設無刷競技機物理參數（對應 config.QUAD）
    mass: float = 0.28
    arm_length: float = 0.07
    inertia_diag: Tuple[float, float, float] = (6.0e-4, 6.0e-4, 1.1e-3)
    motor_max_thrust: float = 4.0
    motor_min_thrust: float = 0.05
    motor_tau: float = 0.02
    yaw_coeff: float = 0.012
    drag_coeff: float = 0.08
    gravity: float = 9.81
    cog_offset_torque: Tuple[float, float, float] = (0.004, -0.003, 0.0)


@dataclass
class DomainRandConfig:
    """蒙特卡洛領域隨機化範圍（模擬真實賽場與機體製造誤差）"""
    enabled: bool = True
    # 物理參數相對擾動（±百分比）
    mass_scale: Tuple[float, float] = (0.90, 1.12)
    inertia_scale: Tuple[float, float] = (0.85, 1.20)
    thrust_scale: Tuple[float, float] = (0.85, 1.05)   # 涵蓋電池壓降
    tau_scale: Tuple[float, float] = (0.80, 1.30)
    # 碰撞角速度突變範圍 [rad/s]（3D 方向隨機）
    impact_omega_mag: Tuple[float, float] = (8.0, 22.0)  # 約 460 ~ 1260 deg/s
    impact_yaw_omega_std: float = 4.0
    # 碰撞線速度突變範圍 [m/s]
    impact_vel_mag: Tuple[float, float] = (0.5, 3.0)
    # 重心偏移擾動力矩 [N·m]
    cog_torque_std: float = 0.006
    # 碰撞發生時間微擾 [s]
    t_impact_jitter: float = 0.15
    # 陀螺儀雜訊倍率
    gyro_noise_scale: Tuple[float, float] = (0.5, 2.0)


def quat_mult(q: torch.Tensor, r: torch.Tensor) -> torch.Tensor:
    w0, x0, y0, z0 = q.unbind(-1)
    w1, x1, y1, z1 = r.unbind(-1)
    return torch.stack(
        [
            w0 * w1 - x0 * x1 - y0 * y1 - z0 * z1,
            w0 * x1 + x0 * w1 + y0 * z1 - z0 * y1,
            w0 * y1 - x0 * z1 + y0 * w1 + z0 * x1,
            w0 * z1 + x0 * y1 - y0 * x1 + z0 * w1,
        ],
        dim=-1,
    )


def quat_to_rotmat(q: torch.Tensor) -> torch.Tensor:
    """(B, 4) -> (B, 3, 3) 機體到世界座標旋轉矩陣"""
    w, x, y, z = q.unbind(-1)
    r00 = 1.0 - 2.0 * (y * y + z * z)
    r01 = 2.0 * (x * y - w * z)
    r02 = 2.0 * (x * z + w * y)
    r10 = 2.0 * (x * y + w * z)
    r11 = 1.0 - 2.0 * (x * x + z * z)
    r12 = 2.0 * (y * z - w * x)
    r20 = 2.0 * (x * z - w * y)
    r21 = 2.0 * (y * z + w * x)
    r22 = 1.0 - 2.0 * (x * x + y * y)
    return torch.stack(
        [
            torch.stack([r00, r01, r02], dim=-1),
            torch.stack([r10, r11, r12], dim=-1),
            torch.stack([r20, r21, r22], dim=-1),
        ],
        dim=-2,
    )


def sample_scenarios(
    n_scenarios: int,
    sim_cfg: SimConfig,
    dr: DomainRandConfig,
    device: torch.device,
    seed: int = 42,
    dtype: torch.dtype = torch.float32,
) -> Dict[str, torch.Tensor]:
    """
    預先採樣一組蒙特卡洛情境，讓不同 PID 參數組在「完全相同的擾動與雜訊情境」下公平比較（Common Random Numbers）。
    """
    g = torch.Generator(device="cpu").manual_seed(seed)

    def rand_u(lo: float, hi: float, shape=(n_scenarios,)) -> torch.Tensor:
        return torch.empty(shape, dtype=dtype).uniform_(lo, hi, generator=g).to(device)

    if not dr.enabled:
        return {
            "mass": torch.full((n_scenarios,), sim_cfg.mass, dtype=dtype, device=device),
            "inertia": torch.tensor(sim_cfg.inertia_diag, dtype=dtype, device=device).expand(n_scenarios, 3).clone(),
            "motor_max_thrust": torch.full((n_scenarios,), sim_cfg.motor_max_thrust, dtype=dtype, device=device),
            "motor_min_thrust": torch.full((n_scenarios,), sim_cfg.motor_min_thrust, dtype=dtype, device=device),
            "motor_tau": torch.full((n_scenarios,), sim_cfg.motor_tau, dtype=dtype, device=device),
            "cog_torque": torch.tensor(sim_cfg.cog_offset_torque, dtype=dtype, device=device).expand(n_scenarios, 3).clone(),
            "t_impact": torch.full((n_scenarios,), sim_cfg.t_impact, dtype=dtype, device=device),
            "delta_omega": torch.tensor([12.0, 4.0, 3.0], dtype=dtype, device=device).expand(n_scenarios, 3).clone(),
            "delta_vel": torch.tensor([-1.5, 0.5, 0.0], dtype=dtype, device=device).expand(n_scenarios, 3).clone(),
            "gyro_noise_std": torch.full((n_scenarios,), sim_cfg.gyro_noise_std, dtype=dtype, device=device),
        }

    mass = sim_cfg.mass * rand_u(*dr.mass_scale)
    i_scale = rand_u(*dr.inertia_scale, (n_scenarios, 1))
    inertia = torch.tensor(sim_cfg.inertia_diag, dtype=dtype, device=device).unsqueeze(0) * i_scale
    motor_max_thrust = sim_cfg.motor_max_thrust * rand_u(*dr.thrust_scale)
    motor_min_thrust = torch.full((n_scenarios,), sim_cfg.motor_min_thrust, dtype=dtype, device=device)
    motor_tau = sim_cfg.motor_tau * rand_u(*dr.tau_scale)

    base_cog = torch.tensor(sim_cfg.cog_offset_torque, dtype=dtype, device=device).unsqueeze(0)
    cog_noise = torch.randn((n_scenarios, 3), dtype=dtype, generator=g).to(device) * dr.cog_torque_std
    cog_noise[:, 2] = 0.0
    cog_torque = base_cog + cog_noise

    t_impact = sim_cfg.t_impact + rand_u(-dr.t_impact_jitter, dr.t_impact_jitter)

    # 隨機水平方向衝擊角速度（Roll/Pitch 為主，加上 Yaw 隨機擾動）
    theta = rand_u(0.0, 2.0 * math.pi)
    omega_mag = rand_u(*dr.impact_omega_mag)
    d_wx = omega_mag * torch.cos(theta)
    d_wy = omega_mag * torch.sin(theta)
    d_wz = torch.randn((n_scenarios,), dtype=dtype, generator=g).to(device) * dr.impact_yaw_omega_std
    delta_omega = torch.stack([d_wx, d_wy, d_wz], dim=-1)

    phi = rand_u(0.0, 2.0 * math.pi)
    vel_mag = rand_u(*dr.impact_vel_mag)
    delta_vel = torch.stack(
        [vel_mag * torch.cos(phi), vel_mag * torch.sin(phi), torch.zeros(n_scenarios, dtype=dtype, device=device)],
        dim=-1,
    )

    gyro_noise_std = sim_cfg.gyro_noise_std * rand_u(*dr.gyro_noise_scale)

    return {
        "mass": mass,
        "inertia": inertia,
        "motor_max_thrust": motor_max_thrust,
        "motor_min_thrust": motor_min_thrust,
        "motor_tau": motor_tau,
        "cog_torque": cog_torque,
        "t_impact": t_impact,
        "delta_omega": delta_omega,
        "delta_vel": delta_vel,
        "gyro_noise_std": gyro_noise_std,
    }


def _build_mixer_inv(sim_cfg: SimConfig, device: torch.device, dtype: torch.dtype) -> Tuple[torch.Tensor, torch.Tensor]:
    a = sim_cfg.arm_length / math.sqrt(2.0)
    k = sim_cfg.yaw_coeff
    rx = torch.tensor([+a, -a, -a, +a], dtype=dtype, device=device)
    ry = torch.tensor([-a, -a, +a, +a], dtype=dtype, device=device)
    spin = torch.tensor([+1.0, -1.0, +1.0, -1.0], dtype=dtype, device=device)
    M = torch.stack([torch.ones(4, dtype=dtype, device=device), ry, -rx, spin * k], dim=0)
    M_inv = torch.linalg.inv(M)
    return M, M_inv


def simulate_batch(
    pid_params: Dict[str, torch.Tensor],
    scenarios: Dict[str, torch.Tensor],
    sim_cfg: SimConfig,
    noise_seed: int = 1234,
) -> Dict[str, torch.Tensor]:
    """
    批次模擬 B = N_pid * N_scen 台四旋翼（使用展開後的張量，每組 PID 都會跑完所有 scenarios）。

    pid_params 每個張量形狀：
      - angle_kp:            (P,)
      - max_rate:            (P,)          [rad/s]
      - rate_kp:             (P, 3)
      - rate_ki:             (P, 3)
      - rate_kd:             (P, 3)
      - i_limit:             (P,)
      - impact_iterm_freeze: (P,)          bool / 0 or 1 float
      - gyro_jump_threshold: (P,)          [rad/s^2]
      - freeze_time:         (P,)          [s]

    回傳每組 PID × 情境的指標，形狀皆為 (P, S)。
    """
    device = pid_params["angle_kp"].device
    dtype = pid_params["angle_kp"].dtype
    P = pid_params["angle_kp"].shape[0]
    S = scenarios["mass"].shape[0]
    B = P * S
    dt = sim_cfg.dt
    n_steps = int(round(sim_cfg.t_end / dt))

    # 展開 PID (P, ...) -> (P, S, ...) -> (B, ...)
    def exp_p(t: torch.Tensor) -> torch.Tensor:
        if t.ndim == 1:
            return t.unsqueeze(1).expand(P, S).reshape(B)
        return t.unsqueeze(1).expand(P, S, -1).reshape(B, t.shape[-1])

    def exp_s(t: torch.Tensor) -> torch.Tensor:
        if t.ndim == 1:
            return t.unsqueeze(0).expand(P, S).reshape(B)
        return t.unsqueeze(0).expand(P, S, -1).reshape(B, t.shape[-1])

    angle_kp = exp_p(pid_params["angle_kp"])
    max_rate = exp_p(pid_params["max_rate"])
    rate_kp = exp_p(pid_params["rate_kp"])
    rate_ki = exp_p(pid_params["rate_ki"])
    rate_kd = exp_p(pid_params["rate_kd"])
    i_limit = exp_p(pid_params["i_limit"]).unsqueeze(-1)
    use_freeze = exp_p(pid_params["impact_iterm_freeze"].to(dtype)) > 0.5
    gyro_jump_thresh = exp_p(pid_params["gyro_jump_threshold"])
    freeze_time_cfg = exp_p(pid_params["freeze_time"])

    mass = exp_s(scenarios["mass"])
    inertia = exp_s(scenarios["inertia"])
    inertia_inv = 1.0 / inertia
    fmax = exp_s(scenarios["motor_max_thrust"]).unsqueeze(-1)
    fmin = exp_s(scenarios["motor_min_thrust"]).unsqueeze(-1)
    motor_tau = exp_s(scenarios["motor_tau"]).unsqueeze(-1)
    cog_torque = exp_s(scenarios["cog_torque"])
    t_impact = exp_s(scenarios["t_impact"])
    delta_omega = exp_s(scenarios["delta_omega"])
    delta_vel = exp_s(scenarios["delta_vel"])
    gyro_noise_std = exp_s(scenarios["gyro_noise_std"]).unsqueeze(-1)

    M, M_inv = _build_mixer_inv(sim_cfg, device, dtype)
    g_const = sim_cfg.gravity
    drag_c = sim_cfg.drag_coeff
    z0 = sim_cfg.z0
    tilt_band_rad = math.radians(sim_cfg.tilt_band_deg)
    gyro_lim = sim_cfg.gyro_limit

    # LPF 係數
    rc_gyro = 1.0 / (2.0 * math.pi * sim_cfg.gyro_lpf_hz)
    alpha_gyro = dt / (rc_gyro + dt)
    rc_d = 1.0 / (2.0 * math.pi * sim_cfg.dterm_lpf_hz)
    alpha_d = dt / (rc_d + dt)

    # 控制延遲環形緩衝區
    n_delay = max(1, int(round(sim_cfg.control_delay_s / dt)))

    # 初始狀態
    pos = torch.zeros((B, 3), dtype=dtype, device=device)
    pos[:, 2] = z0
    vel = torch.zeros((B, 3), dtype=dtype, device=device)
    q = torch.zeros((B, 4), dtype=dtype, device=device)
    q[:, 0] = 1.0
    omega = torch.zeros((B, 3), dtype=dtype, device=device)
    hover = (mass * g_const / 4.0).unsqueeze(-1)
    motor = hover.expand(B, 4).clone()

    cmd_buf = motor.unsqueeze(0).repeat(n_delay, 1, 1).clone()
    buf_idx = 0

    # 控制器狀態
    iterm = torch.clamp(-cog_torque, -i_limit, i_limit)
    alt_i = torch.zeros(B, dtype=dtype, device=device)
    gyro_f = torch.zeros((B, 3), dtype=dtype, device=device)
    dterm_y = torch.zeros((B, 3), dtype=dtype, device=device)
    prev_gyro_f = torch.zeros((B, 3), dtype=dtype, device=device)
    prev_gyro_raw = torch.zeros((B, 3), dtype=dtype, device=device)
    first_step = True
    freeze_timer = torch.zeros(B, dtype=dtype, device=device)
    last_sat = torch.zeros(B, dtype=torch.bool, device=device)

    impact_done = torch.zeros(B, dtype=torch.bool, device=device)
    alive = torch.ones(B, dtype=torch.bool, device=device)
    crashed = torch.zeros(B, dtype=torch.bool, device=device)

    # 指標累加器（碰撞後）
    max_tilt = torch.zeros(B, dtype=dtype, device=device)
    min_z = torch.full((B,), z0, dtype=dtype, device=device)
    max_drift = torch.zeros(B, dtype=dtype, device=device)
    xy_at_impact = torch.zeros((B, 2), dtype=dtype, device=device)
    sat_steps = torch.zeros(B, dtype=dtype, device=device)
    last_outside_t = torch.full((B,), -1.0, dtype=dtype, device=device)
    energy_j = torch.zeros(B, dtype=dtype, device=device)
    osc_penalty = torch.zeros(B, dtype=dtype, device=device)
    impact_count_detect = torch.zeros(B, dtype=dtype, device=device)

    # 雜訊產生器（以 (S, 3) 產生再展開到 P，確保不同 PID 看到同一個情境的相同雜訊）
    gen = torch.Generator(device=device)
    gen.manual_seed(noise_seed)

    z_up = torch.tensor([0.0, 0.0, 1.0], dtype=dtype, device=device)

    with torch.no_grad():
        for step in range(n_steps):
            t = step * dt

            # ---- 碰撞注入 ----
            do_imp = (~impact_done) & alive & (t >= t_impact)
            if do_imp.any():
                omega = torch.where(do_imp.unsqueeze(-1), omega + delta_omega, omega)
                vel = torch.where(do_imp.unsqueeze(-1), vel + delta_vel, vel)
                xy_at_impact = torch.where(do_imp.unsqueeze(-1), pos[:, :2], xy_at_impact)
                impact_done = impact_done | do_imp

            # ---- 陀螺儀雜訊（同情境共用雜訊）----
            eps_s = torch.randn((S, 3), dtype=dtype, device=device, generator=gen)
            eps = eps_s.unsqueeze(0).expand(P, S, 3).reshape(B, 3)
            gyro_raw = torch.clamp(omega + eps * gyro_noise_std, -gyro_lim, gyro_lim)
            gyro_f = gyro_f + alpha_gyro * (gyro_raw - gyro_f)

            # ---- 旋轉矩陣 ----
            R = quat_to_rotmat(q)
            z_b = R[:, :, 2]

            # ---- 外環角度控制 ----
            cross = torch.cross(z_b, z_up.unsqueeze(0).expand(B, 3), dim=-1)
            s_norm = torch.linalg.norm(cross, dim=-1)
            c_val = torch.clamp(z_b[:, 2], -1.0, 1.0)
            angle = torch.atan2(s_norm, c_val)
            safe_s = torch.where(s_norm > 1e-9, s_norm, torch.ones_like(s_norm))
            axis_w = cross / safe_s.unsqueeze(-1)
            # 若完全倒置（c < 0 且 s ≈ 0）
            flip_mask = (s_norm <= 1e-9) & (c_val < 0.0)
            if flip_mask.any():
                axis_w = torch.where(
                    flip_mask.unsqueeze(-1),
                    torch.tensor([1.0, 0.0, 0.0], dtype=dtype, device=device).expand(B, 3),
                    axis_w,
                )
            axis_w = torch.where(((s_norm > 1e-9) | flip_mask).unsqueeze(-1), axis_w, torch.zeros_like(axis_w))
            err_vec_w = axis_w * angle.unsqueeze(-1)
            err_body = torch.bmm(R.transpose(1, 2), err_vec_w.unsqueeze(-1)).squeeze(-1)

            rate_sp_rp = angle_kp.unsqueeze(-1) * err_body[:, :2]
            rp_norm = torch.linalg.norm(rate_sp_rp, dim=-1)
            scale_rp = torch.clamp(max_rate / torch.clamp(rp_norm, min=1e-9), max=1.0)
            rate_sp_rp = rate_sp_rp * scale_rp.unsqueeze(-1)
            rate_sp = torch.cat([rate_sp_rp, torch.zeros((B, 1), dtype=dtype, device=device)], dim=-1)

            # ---- 內環角速度 PID ----
            err = rate_sp - gyro_f
            if first_step:
                prev_gyro_raw = gyro_raw.clone()
                dterm_y = gyro_f.clone()
                prev_gyro_f = gyro_f.clone()
                first_step = False
                ang_acc = torch.zeros(B, dtype=dtype, device=device)
            else:
                ang_acc = torch.linalg.norm(gyro_raw - prev_gyro_raw, dim=-1) / dt
                prev_gyro_raw = gyro_raw

            trig = use_freeze & alive & (ang_acc > gyro_jump_thresh) & (freeze_timer <= 0.0)
            if trig.any():
                iterm = torch.where(trig.unsqueeze(-1), torch.zeros_like(iterm), iterm)
                freeze_timer = torch.where(trig, freeze_time_cfg, freeze_timer)
                impact_count_detect = impact_count_detect + trig.to(dtype)

            in_freeze = freeze_timer > 0.0
            freeze_timer = torch.where(in_freeze, freeze_timer - dt, freeze_timer)

            accum_ok = alive & (~in_freeze) & (~(use_freeze & last_sat))
            iterm_new = torch.clamp(iterm + rate_ki * err * dt, -i_limit, i_limit)
            iterm = torch.where(accum_ok.unsqueeze(-1), iterm_new, iterm)

            dterm_y = dterm_y + alpha_d * (gyro_f - dterm_y)
            d_gyro = (dterm_y - prev_gyro_f) / dt
            prev_gyro_f = dterm_y

            torque = rate_kp * err + iterm - rate_kd * d_gyro

            # ---- 高度控制 ----
            ez = z0 - pos[:, 2]
            alt_i = torch.where(alive, torch.clamp(alt_i + ez * dt, -2.0, 2.0), alt_i)
            acc_cmd = sim_cfg.alt_kp * ez + sim_cfg.alt_ki * alt_i - sim_cfg.alt_kd * vel[:, 2]
            tilt_comp = torch.clamp(z_b[:, 2], min=0.3)
            thrust = mass * (g_const + acc_cmd) / tilt_comp
            thrust = torch.clamp(thrust, min=torch.zeros_like(thrust), max=4.0 * fmax.squeeze(-1) * 0.9)

            # ---- 混控（Airmode 風格）----
            wrench_cmd = torch.cat([thrust.unsqueeze(-1), torque], dim=-1)
            f = wrench_cmd @ M_inv.T
            f_max_row = f.max(dim=-1, keepdim=True).values
            over = torch.clamp(f_max_row - fmax, min=0.0)
            sat = (f_max_row > fmax).squeeze(-1)
            f = f - over
            f_min_row = f.min(dim=-1, keepdim=True).values
            under = torch.clamp(fmin - f_min_row, min=0.0)
            sat = sat | (f_min_row < fmin).squeeze(-1)
            f = f + under
            sat = sat | (f.max(dim=-1, keepdim=True).values > fmax).squeeze(-1) | (f.min(dim=-1, keepdim=True).values < fmin).squeeze(-1)
            motor_cmd = torch.clamp(f, fmin, fmax)
            last_sat = sat

            # ---- 記錄碰撞後指標 ----
            after = impact_done & alive
            if after.any():
                tilt_rad = torch.acos(torch.clamp(z_b[:, 2], -1.0, 1.0))
                max_tilt = torch.where(after, torch.maximum(max_tilt, tilt_rad), max_tilt)
                min_z = torch.where(after, torch.minimum(min_z, pos[:, 2]), min_z)
                drift = torch.linalg.norm(pos[:, :2] - xy_at_impact, dim=-1)
                max_drift = torch.where(after, torch.maximum(max_drift, drift), max_drift)
                sat_steps = sat_steps + (after & sat).to(dtype)
                out = after & (tilt_rad > tilt_band_rad)
                last_outside_t = torch.where(out, torch.full_like(last_outside_t, t), last_outside_t)
                # 簡易功耗指標：∫ ||f||^2 dt
                energy_j = energy_j + torch.where(after, (motor * motor).sum(dim=-1) * dt, torch.zeros_like(energy_j))
                # D 項高頻抖動 / 振盪懲罰
                osc_penalty = osc_penalty + torch.where(after, (torque * torque).sum(dim=-1) * dt, torch.zeros_like(osc_penalty))

            # ---- 控制延遲緩衝 ----
            delayed_cmd = cmd_buf[buf_idx]
            cmd_buf[buf_idx] = motor_cmd
            buf_idx = (buf_idx + 1) % n_delay

            # ---- 馬達與剛體動態 ----
            motor_new = motor + (delayed_cmd - motor) * (dt / motor_tau)
            motor = torch.where(alive.unsqueeze(-1), motor_new, motor)
            wrench = motor @ M.T
            th_act = wrench[:, 0]
            tq_act = wrench[:, 1:]

            acc = (z_b * th_act.unsqueeze(-1)) / mass.unsqueeze(-1)
            acc[:, 2] = acc[:, 2] - g_const
            acc = acc - (drag_c * vel) / mass.unsqueeze(-1)

            Iw = inertia * omega
            gyro_term = torch.cross(omega, Iw, dim=-1)
            omega_dot = inertia_inv * (tq_act + cog_torque - gyro_term)

            vel_new = vel + acc * dt
            pos_new = pos + vel_new * dt
            omega_new = omega + omega_dot * dt
            q_omega = torch.cat([torch.zeros((B, 1), dtype=dtype, device=device), omega_new], dim=-1)
            dq = 0.5 * quat_mult(q, q_omega)
            q_new = q + dq * dt
            q_new = q_new / torch.clamp(torch.linalg.norm(q_new, dim=-1, keepdim=True), min=1e-9)

            vel = torch.where(alive.unsqueeze(-1), vel_new, vel)
            pos = torch.where(alive.unsqueeze(-1), pos_new, pos)
            omega = torch.where(alive.unsqueeze(-1), omega_new, omega)
            q = torch.where(alive.unsqueeze(-1), q_new, q)

            # ---- 落地墜機判定 ----
            hit_ground = alive & (pos[:, 2] <= 0.0)
            if hit_ground.any():
                crashed = crashed | hit_ground
                alive = alive & (~hit_ground)

    # 計算恢復時間 [s]
    unrecovered = crashed | (last_outside_t >= sim_cfg.t_end - 2.0 * dt)
    recovery_t = torch.where(
        last_outside_t < 0.0,
        torch.zeros_like(last_outside_t),
        torch.clamp(last_outside_t - t_impact, min=0.0),
    )
    recovery_t = torch.where(unrecovered, torch.full_like(recovery_t, sim_cfg.t_end), recovery_t)

    return {
        "max_tilt_deg": torch.rad2deg(max_tilt).view(P, S),
        "recovery_s": recovery_t.view(P, S),
        "alt_loss_m": torch.clamp(z0 - min_z, min=0.0).view(P, S),
        "drift_m": max_drift.view(P, S),
        "sat_time_s": (sat_steps * dt).view(P, S),
        "energy": energy_j.view(P, S),
        "torque_cost": osc_penalty.view(P, S),
        "crashed": crashed.view(P, S),
        "unrecovered": unrecovered.view(P, S),
        "detect_count": impact_count_detect.view(P, S),
    }

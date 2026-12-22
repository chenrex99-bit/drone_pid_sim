/**
 * controller.mjs — 串級 PID 飛控（1:1 移植自 controller.py）
 * 支援 Angle 模式（外環角度 P → 內環角速度 PID）與 Acro 模式（直接角速度控制），
 * 以及碰撞偵測後 I 項清除凍結（impact_iterm_freeze）。
 */

import { eulerToQuat, quatToRotMat } from "./physics.mjs";

const DEG2RAD = Math.PI / 180.0;

export const FEEL_PROFILES = {
  gentle: {
    id: "gentle",
    label: "溫和新手練習",
    maxTiltDeg: 34,
    maxYawDeg: 180,
    tiltExpo: 0.32,
    yawExpo: 0.35,
    thrExpo: 0.35,
    climbRate: 2.2,
    acroDeg: 460,
  },
  standard: {
    id: "standard",
    label: "標準真實比賽",
    maxTiltDeg: 46,
    maxYawDeg: 250,
    tiltExpo: 0.24,
    yawExpo: 0.26,
    thrExpo: 0.25,
    climbRate: 3.0,
    acroDeg: 620,
  },
  race: {
    id: "race",
    label: "競技高敏",
    maxTiltDeg: 58,
    maxYawDeg: 360,
    tiltExpo: 0.15,
    yawExpo: 0.18,
    thrExpo: 0.15,
    climbRate: 4.0,
    acroDeg: 780,
  },
};

export function applyRcExpo(x, expo = 0.42) {
  const v = Math.max(-1.0, Math.min(1.0, Number(x) || 0));
  const e = Math.max(0.0, Math.min(0.9, Number(expo) || 0));
  return v * (1.0 - e) + v * v * v * e;
}

export class LowPass {
  constructor(cutoffHz, dt, init = null) {
    const rc = 1.0 / (2.0 * Math.PI * cutoffHz);
    this.alpha = dt / (rc + dt);
    this.y = init ? [...init] : null;
  }

  filter(x) {
    if (this.y === null) {
      this.y = [...x];
    }
    this.y[0] += this.alpha * (x[0] - this.y[0]);
    this.y[1] += this.alpha * (x[1] - this.y[1]);
    this.y[2] += this.alpha * (x[2] - this.y[2]);
    return [...this.y];
  }
}

export class FlightController {
  constructor(pid, altPid, quadParams, sensor, detect, dt) {
    this.pid = pid;
    this.alt = altPid;
    this.qp = quadParams;
    this.sensor = sensor;
    this.detect = detect;
    this.dt = dt;
    this.reset();
  }

  reset(options = {}) {
    this.iterm = [0, 0, 0];
    this.altI = 0.0;
    this.dtermLpf = new LowPass(this.sensor.dterm_lpf_hz, this.dt);
    this.prevGyroF = null;
    this.prevGyroRaw = null;
    this.freezeTimer = 0.0;
    this.impactDetectedAt = [];
    this.lastSaturated = false;
    this.targetAlt = Number.isFinite(options.targetAlt) ? options.targetAlt : 1.5;
    this.throttleMode = options.throttleMode || this.throttleMode || "alt_hold";
    this.requireArming =
      options.requireArming !== undefined
        ? Boolean(options.requireArming)
        : Boolean(this.requireArming ?? false);
    this.armed =
      options.armed !== undefined ? Boolean(options.armed) : !this.requireArming;
    this.armHoldTimer = 0.0;
  }

  arm() {
    this.armed = true;
    this.armHoldTimer = 0.0;
  }

  disarm() {
    this.armed = false;
    this.armHoldTimer = 0.0;
    this.iterm = [0, 0, 0];
    this.altI = 0.0;
  }

  updateArming(stick, quad, droneRadius = 0.1) {
    if (!this.requireArming) {
      this.armed = true;
      return true;
    }
    if (this.armed) return true;

    const nearGround = quad.pos[2] <= droneRadius + 0.18;
    const inwardSticks =
      stick.throttle < -0.7 &&
      Math.abs(stick.yaw) > 0.55 &&
      stick.pitch < -0.45;

    if (stick.armCmd === true) {
      this.arm();
      return true;
    }

    if (nearGround && inwardSticks) {
      this.armHoldTimer += this.dt;
      if (this.armHoldTimer >= 0.4) {
        this.arm();
        return true;
      }
    } else {
      this.armHoldTimer = 0.0;
    }
    return false;
  }

  /**
   * 外環：由「機體 z 軸」與「期望 z 軸」夾角計算 roll/pitch 期望角速度，並加上 yaw 指令
   */
  angleLoop(R, zDesWorld, yawRateCmd = 0.0) {
    const zb = [R[0][2], R[1][2], R[2][2]];
    const cx = zb[1] * zDesWorld[2] - zb[2] * zDesWorld[1];
    const cy = zb[2] * zDesWorld[0] - zb[0] * zDesWorld[2];
    const cz = zb[0] * zDesWorld[1] - zb[1] * zDesWorld[0];
    const s = Math.hypot(cx, cy, cz);
    const dot = Math.max(-1.0, Math.min(1.0, zb[0] * zDesWorld[0] + zb[1] * zDesWorld[1] + zb[2] * zDesWorld[2]));
    const angle = Math.atan2(s, dot);

    let axW = 0;
    let ayW = 0;
    let azW = 0;
    if (s < 1e-9) {
      if (dot < 0) axW = 1.0;
    } else {
      axW = (cx / s) * angle;
      ayW = (cy / s) * angle;
      azW = (cz / s) * angle;
    }

    // R^T * axisAngleWorld
    const errBodyX = R[0][0] * axW + R[1][0] * ayW + R[2][0] * azW;
    const errBodyY = R[0][1] * axW + R[1][1] * ayW + R[2][1] * azW;

    let rx = this.pid.angle_kp * errBodyX;
    let ry = this.pid.angle_kp * errBodyY;
    const n = Math.hypot(rx, ry);
    if (n > this.pid.max_rate) {
      const scale = this.pid.max_rate / n;
      rx *= scale;
      ry *= scale;
    }
    return [rx, ry, yawRateCmd];
  }

  checkImpact(gyroRaw, t) {
    if (this.prevGyroRaw === null) {
      this.prevGyroRaw = [...gyroRaw];
      return false;
    }
    const dx = gyroRaw[0] - this.prevGyroRaw[0];
    const dy = gyroRaw[1] - this.prevGyroRaw[1];
    const dz = gyroRaw[2] - this.prevGyroRaw[2];
    const angAcc = Math.hypot(dx, dy, dz) / this.dt;
    this.prevGyroRaw = [...gyroRaw];

    const threshold = this.pid.impact_detect?.gyro_jump_threshold ?? this.detect.gyro_jump_threshold;
    if (angAcc > threshold && this.freezeTimer <= 0) {
      this.impactDetectedAt.push(t);
      return true;
    }
    return false;
  }

  rateLoop(rateSp, gyro, t, gyroRaw = null) {
    const p = this.pid;
    const raw = gyroRaw || gyro;

    if (p.impact_iterm_freeze && this.checkImpact(raw, t)) {
      this.iterm = [0, 0, 0];
      this.freezeTimer = p.impact_detect?.freeze_time ?? this.detect.freeze_time;
    }

    if (this.freezeTimer > 0) {
      this.freezeTimer -= this.dt;
    } else if (!(p.impact_iterm_freeze && this.lastSaturated)) {
      for (let i = 0; i < 3; i++) {
        const err = rateSp[i] - gyro[i];
        this.iterm[i] += p.rate_ki[i] * err * this.dt;
        this.iterm[i] = Math.max(-p.i_limit, Math.min(p.i_limit, this.iterm[i]));
      }
    }

    const gF = this.dtermLpf.filter(gyro);
    if (this.prevGyroF === null) {
      this.prevGyroF = [...gF];
    }
    const dGyro = [
      (gF[0] - this.prevGyroF[0]) / this.dt,
      (gF[1] - this.prevGyroF[1]) / this.dt,
      (gF[2] - this.prevGyroF[2]) / this.dt,
    ];
    this.prevGyroF = gF;

    const torque = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      const err = rateSp[i] - gyro[i];
      torque[i] = p.rate_kp[i] * err + this.iterm[i] - p.rate_kd[i] * dGyro[i];
    }
    return torque;
  }

  altitudeLoop(zRef, z, vz, R) {
    const e = zRef - z;
    this.altI = Math.max(-2.0, Math.min(2.0, this.altI + e * this.dt));
    const accCmd = this.alt.kp * e + this.alt.ki * this.altI - this.alt.kd * 1.15 * vz;
    const tiltComp = Math.max(R[2][2], 0.3);
    const thrust = (this.qp.mass * (this.qp.gravity + accCmd)) / tiltComp;
    return Math.max(0.0, Math.min(4.0 * this.qp.motor_max_thrust * 0.92, thrust));
  }

  /**
   * 將飛手遙控桿量 { throttle, yaw, pitch, roll, mode, targetAlt } 轉換為期望推力與角速度設定點
   *   stick:
   *     throttle : [-1, 1]（0 = 維持懸停高度；>0 上升；<0 下降；或直接高度輔助）
   *     yaw      : [-1, 1]（+ 左轉 CCW）
   *     pitch    : [-1, 1]（+ 前傾，朝機頭方向加速）
   *     roll     : [-1, 1]（+ 右傾）
   *     mode     : 'angle' | 'acro'
   */
  computeSetpointFromStick(stick, quad, yawAngle, opts = {}) {
    const arenaHeight = Number.isFinite(opts.arenaHeight) ? opts.arenaHeight : 3.0;
    const droneRadius = Number.isFinite(opts.droneRadius) ? opts.droneRadius : 0.1;
    const locked = Boolean(opts.locked);

    if (locked || !this.armed) {
      this.iterm = [0, 0, 0];
      this.altI = 0.0;
      this.targetAlt = Math.max(droneRadius, quad.pos[2]);
      return { rateSp: [0, 0, 0], thrust: 0.0 };
    }

    const isAi = Boolean(stick.isAi);
    const profile = FEEL_PROFILES[stick.feelPreset] || FEEL_PROFILES.standard;

    const maxTilt = (isAi ? 42.0 : profile.maxTiltDeg) * DEG2RAD;
    const maxYawRate = (isAi ? 240.0 : profile.maxYawDeg) * DEG2RAD;
    const minAlt = Math.max(0.2, droneRadius + 0.12);
    const maxAlt = Math.max(minAlt + 0.5, arenaHeight - droneRadius - 0.1);
    const throttleMode = stick.throttleMode || this.throttleMode || "alt_hold";

    const rollCmd = isAi ? stick.roll || 0 : applyRcExpo(stick.roll || 0, profile.tiltExpo);
    const pitchCmd = isAi ? stick.pitch || 0 : applyRcExpo(stick.pitch || 0, profile.tiltExpo);
    const yawCmd = isAi ? stick.yaw || 0 : applyRcExpo(stick.yaw || 0, profile.yawExpo);
    const thrCmd = isAi ? stick.throttle || 0 : applyRcExpo(stick.throttle || 0, profile.thrExpo);

    let rateSp;
    if (stick.mode === "acro") {
      const acroRate = Math.min(this.pid.max_rate, profile.acroDeg * DEG2RAD);
      rateSp = [
        rollCmd * acroRate,
        pitchCmd * acroRate,
        yawCmd * maxYawRate,
      ];
    } else {
      // Angle 模式：依真實機頭制 ('nose') 或場地鎖向輔助 ('arena') 計算世界目標傾斜方向
      const headingRef =
        !isAi && stick.controlRef === "arena" && Number.isFinite(opts.teamAttackYaw)
          ? opts.teamAttackYaw
          : yawAngle;
      const rollDes = rollCmd * maxTilt;
      const pitchDes = pitchCmd * maxTilt;
      const Rdes = quatToRotMat(eulerToQuat(rollDes, pitchDes, headingRef));
      const zDesWorld = [Rdes[0][2], Rdes[1][2], Rdes[2][2]];
      rateSp = this.angleLoop(quad.R, zDesWorld, yawCmd * maxYawRate);
    }

    let thrust;
    if (throttleMode === "manual") {
      const hoverThrust = this.qp.mass * this.qp.gravity;
      const minThrust = 4.0 * this.qp.motor_min_thrust;
      const maxThrust = 4.0 * this.qp.motor_max_thrust * 0.94;
      const tStick = Math.max(-1.0, Math.min(1.0, thrCmd));
      if (tStick >= 0) {
        thrust = hoverThrust + tStick * (maxThrust - hoverThrust);
      } else {
        thrust = hoverThrust + tStick * (hoverThrust - minThrust);
      }
      this.targetAlt = Math.max(minAlt, Math.min(maxAlt, quad.pos[2]));
    } else {
      // 高度輔助：依油門桿微調目標高度（更貼近場邊 LOS 練習操控感）
      const climbRate = isAi ? 2.6 : profile.climbRate;
      if (typeof stick.targetAlt === "number") {
        this.targetAlt = Math.max(minAlt, Math.min(maxAlt, stick.targetAlt));
      } else {
        this.targetAlt = Math.max(
          minAlt,
          Math.min(maxAlt, this.targetAlt + thrCmd * climbRate * this.dt)
        );
      }
      thrust = this.altitudeLoop(this.targetAlt, quad.pos[2], quad.vel[2], quad.R);
    }

    return { rateSp, thrust };
  }
}

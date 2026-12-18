/**
 * physics.mjs — 6-DoF 四旋翼動力學與 3D 剛體球籠／護網／球門碰撞引擎
 * 座標系（與 quadrotor.py 完全一致）：
 *   世界座標 ENU：+x 前（藍門方向）、+y 左、+z 上（重力沿 -z）
 *   機體座標 FLU：+x 機頭、+y 左、+z 上
 */

/**
 * 決定性高斯亂數產生器（供單人／標準化壓測重現感測雜訊）
 */
export class DeterministicRng {
  constructor(seed = 1234567) {
    this.state = (seed >>> 0) || 1;
  }

  nextUniform() {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  nextGaussian() {
    const u1 = Math.max(1e-7, this.nextUniform());
    const u2 = this.nextUniform();
    return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  }
}

// ---------------- 向量與四元數工具 ----------------

export function quatMult(q, r) {
  const [w0, x0, y0, z0] = q;
  const [w1, x1, y1, z1] = r;
  return [
    w0 * w1 - x0 * x1 - y0 * y1 - z0 * z1,
    w0 * x1 + x0 * w1 + y0 * z1 - z0 * y1,
    w0 * y1 - x0 * z1 + y0 * w1 + z0 * x1,
    w0 * z1 + x0 * y1 - y0 * x1 + z0 * w1,
  ];
}

export function quatToRotMat(q) {
  const [w, x, y, z] = q;
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
  ];
}

export function quatToEuler(q) {
  const [w, x, y, z] = q;
  const roll = Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y));
  const sinp = Math.max(-1.0, Math.min(1.0, 2 * (w * y - z * x)));
  const pitch = Math.asin(sinp);
  const yaw = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
  return [roll, pitch, yaw];
}

export function eulerToQuat(roll, pitch, yaw) {
  const cr = Math.cos(roll * 0.5);
  const sr = Math.sin(roll * 0.5);
  const cp = Math.cos(pitch * 0.5);
  const sp = Math.sin(pitch * 0.5);
  const cy = Math.cos(yaw * 0.5);
  const sy = Math.sin(yaw * 0.5);
  return [
    cr * cp * cy + sr * sp * sy,
    sr * cp * cy - cr * sp * sy,
    cr * sp * cy + sr * cp * sy,
    cr * cp * sy - sr * sp * cy,
  ];
}

function mat3MulVec(R, v) {
  return [
    R[0][0] * v[0] + R[0][1] * v[1] + R[0][2] * v[2],
    R[1][0] * v[0] + R[1][1] * v[1] + R[1][2] * v[2],
    R[2][0] * v[0] + R[2][1] * v[1] + R[2][2] * v[2],
  ];
}

function mat3TransposeMulVec(R, v) {
  return [
    R[0][0] * v[0] + R[1][0] * v[1] + R[2][0] * v[2],
    R[0][1] * v[0] + R[1][1] * v[1] + R[2][1] * v[2],
    R[0][2] * v[0] + R[1][2] * v[1] + R[2][2] * v[2],
  ];
}

function invert4x4(mat) {
  const a = mat.map((r) => [...r]);
  const inv = [
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ];
  for (let i = 0; i < 4; i++) {
    let pivot = i;
    for (let r = i + 1; r < 4; r++) {
      if (Math.abs(a[r][i]) > Math.abs(a[pivot][i])) pivot = r;
    }
    if (pivot !== i) {
      [a[i], a[pivot]] = [a[pivot], a[i]];
      [inv[i], inv[pivot]] = [inv[pivot], inv[i]];
    }
    const div = a[i][i];
    for (let c = 0; c < 4; c++) {
      a[i][c] /= div;
      inv[i][c] /= div;
    }
    for (let r = 0; r < 4; r++) {
      if (r === i) continue;
      const factor = a[r][i];
      for (let c = 0; c < 4; c++) {
        a[r][c] -= factor * a[i][c];
        inv[r][c] -= factor * inv[i][c];
      }
    }
  }
  return inv;
}

// ---------------- 6-DoF 四旋翼剛體模型 ----------------

export class Quadrotor6DoF {
  constructor(params) {
    this.p = params;
    this.m = params.mass;
    this.g = params.gravity;
    this.I = [...params.inertia];
    this.I_inv = [1 / this.I[0], 1 / this.I[1], 1 / this.I[2]];

    const a = params.arm_length / Math.SQRT2;
    const k = params.yaw_coeff;
    const rx = [+a, -a, -a, +a];
    const ry = [-a, -a, +a, +a];
    const spin = [+1, -1, +1, -1];

    // M: [T, tx, ty, tz]^T = M * [f1, f2, f3, f4]^T
    this.M = [
      [1, 1, 1, 1],
      [ry[0], ry[1], ry[2], ry[3]],
      [-rx[0], -rx[1], -rx[2], -rx[3]],
      [spin[0] * k, spin[1] * k, spin[2] * k, spin[3] * k],
    ];
    this.M_inv = invert4x4(this.M);
    this.reset();
  }

  reset(pos = [0, 0, 1.5], quat = [1, 0, 0, 0]) {
    this.pos = [...pos];
    this.vel = [0, 0, 0];
    this.q = [...quat];
    this.omega = [0, 0, 0];
    const hover = (this.m * this.g) / 4.0;
    this.motor = [hover, hover, hover, hover];
    this.R = quatToRotMat(this.q);
  }

  mix(thrust, torque) {
    const fmin = this.p.motor_min_thrust;
    const fmax = this.p.motor_max_thrust;
    const w = [thrust, torque[0], torque[1], torque[2]];
    const f = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) {
      f[i] =
        this.M_inv[i][0] * w[0] +
        this.M_inv[i][1] * w[1] +
        this.M_inv[i][2] * w[2] +
        this.M_inv[i][3] * w[3];
    }

    let saturated = false;
    const maxF = Math.max(f[0], f[1], f[2], f[3]);
    if (maxF > fmax) {
      const shift = maxF - fmax;
      for (let i = 0; i < 4; i++) f[i] -= shift;
      saturated = true;
    }
    const minF = Math.min(f[0], f[1], f[2], f[3]);
    if (minF < fmin) {
      const shift = fmin - minF;
      for (let i = 0; i < 4; i++) f[i] += shift;
      if (Math.max(f[0], f[1], f[2], f[3]) > fmax) saturated = true;
    }
    for (let i = 0; i < 4; i++) {
      if (f[i] > fmax) {
        f[i] = fmax;
        saturated = true;
      } else if (f[i] < fmin) {
        f[i] = fmin;
        saturated = true;
      }
    }
    return { motorCmd: f, saturated };
  }

  step(motorCmd, dt, distTorque = [0, 0, 0], windVelWorld = [0, 0, 0]) {
    const alphaTau = dt / this.p.motor_tau;
    for (let i = 0; i < 4; i++) {
      this.motor[i] += (motorCmd[i] - this.motor[i]) * alphaTau;
    }

    const thrust =
      this.M[0][0] * this.motor[0] +
      this.M[0][1] * this.motor[1] +
      this.M[0][2] * this.motor[2] +
      this.M[0][3] * this.motor[3];
    const tx =
      this.M[1][0] * this.motor[0] +
      this.M[1][1] * this.motor[1] +
      this.M[1][2] * this.motor[2] +
      this.M[1][3] * this.motor[3];
    const ty =
      this.M[2][0] * this.motor[0] +
      this.M[2][1] * this.motor[1] +
      this.M[2][2] * this.motor[2] +
      this.M[2][3] * this.motor[3];
    const tz =
      this.M[3][0] * this.motor[0] +
      this.M[3][1] * this.motor[1] +
      this.M[3][2] * this.motor[2] +
      this.M[3][3] * this.motor[3];

    const R = this.R;
    const invM = 1.0 / this.m;
    const ballR = this.p.ballRadius || 0.1;
    const cLin = Math.max(this.p.drag_coeff, this.m * 0.58);
    const cQuad = 0.5 * 1.225 * 0.42 * Math.PI * ballR * ballR;
    const vRelX = this.vel[0] - (windVelWorld[0] || 0);
    const vRelY = this.vel[1] - (windVelWorld[1] || 0);
    const vRelZ = this.vel[2] - (windVelWorld[2] || 0);
    const vRelMag = Math.hypot(vRelX, vRelY, vRelZ);
    const dragFactor = cLin + cQuad * vRelMag;

    // 近地效應 (Ground Effect)：離地 1~3.5 球半徑內有真實氣墊托力
    let effThrust = thrust;
    if (this.pos[2] < 3.5 * ballR) {
      const geRatio = Math.max(0, 1.0 - Math.max(0, this.pos[2] - ballR) / (2.5 * ballR));
      effThrust = thrust * (1.0 + 0.12 * geRatio * geRatio);
    }

    const ax = (R[0][2] * effThrust - dragFactor * vRelX) * invM;
    const ay = (R[1][2] * effThrust - dragFactor * vRelY) * invM;
    const az = (R[2][2] * effThrust - dragFactor * vRelZ) * invM - this.g;

    const [wx, wy, wz] = this.omega;
    const [Ix, Iy, Iz] = this.I;
    // w x (I * w) + 球籠旋轉空氣阻尼
    const cx = wy * (Iz * wz) - wz * (Iy * wy);
    const cy = wz * (Ix * wx) - wx * (Iz * wz);
    const cz = wx * (Iy * wy) - wy * (Ix * wx);
    const rotDamp = 0.65;

    const oxDot = (tx + distTorque[0] - cx - rotDamp * Ix * wx) * this.I_inv[0];
    const oyDot = (ty + distTorque[1] - cy - rotDamp * Iy * wy) * this.I_inv[1];
    const ozDot = (tz + distTorque[2] - cz - rotDamp * Iz * wz) * this.I_inv[2];

    this.vel[0] += ax * dt;
    this.vel[1] += ay * dt;
    this.vel[2] += az * dt;

    this.pos[0] += this.vel[0] * dt;
    this.pos[1] += this.vel[1] * dt;
    this.pos[2] += this.vel[2] * dt;

    this.omega[0] += oxDot * dt;
    this.omega[1] += oyDot * dt;
    this.omega[2] += ozDot * dt;

    const dq = quatMult(this.q, [0, this.omega[0], this.omega[1], this.omega[2]]);
    this.q[0] += 0.5 * dq[0] * dt;
    this.q[1] += 0.5 * dq[1] * dt;
    this.q[2] += 0.5 * dq[2] * dt;
    this.q[3] += 0.5 * dq[3] * dt;
    const qNorm = Math.hypot(this.q[0], this.q[1], this.q[2], this.q[3]) || 1.0;
    this.q[0] /= qNorm;
    this.q[1] /= qNorm;
    this.q[2] /= qNorm;
    this.q[3] /= qNorm;

    this.R = quatToRotMat(this.q);
  }

  applyImpact(deltaOmegaBody, deltaVelWorld) {
    this.omega[0] += deltaOmegaBody[0];
    this.omega[1] += deltaOmegaBody[1];
    this.omega[2] += deltaOmegaBody[2];
    this.vel[0] += deltaVelWorld[0];
    this.vel[1] += deltaVelWorld[1];
    this.vel[2] += deltaVelWorld[2];
  }
}

// ---------------- 3D 剛體球籠 / 護網 / 球門框碰撞 ----------------

function applyEccentricTorqueImpulse(quad, rWorld, impulseWorld, maxDeltaOmega = 18.0) {
  // tau_imp = r x J (世界座標) → 轉入機體座標，依主軸慣量轉換成 Δω（含上限鉗位防剛體瞬間暴衝）
  const tauWorld = [
    rWorld[1] * impulseWorld[2] - rWorld[2] * impulseWorld[1],
    rWorld[2] * impulseWorld[0] - rWorld[0] * impulseWorld[2],
    rWorld[0] * impulseWorld[1] - rWorld[1] * impulseWorld[0],
  ];
  const tauBody = mat3TransposeMulVec(quad.R, tauWorld);
  let dwx = tauBody[0] * quad.I_inv[0];
  let dwy = tauBody[1] * quad.I_inv[1];
  let dwz = tauBody[2] * quad.I_inv[2];
  const mag = Math.hypot(dwx, dwy, dwz);
  if (maxDeltaOmega > 0 && mag > maxDeltaOmega) {
    const sc = maxDeltaOmega / mag;
    dwx *= sc;
    dwy *= sc;
    dwz *= sc;
  }
  quad.omega[0] += dwx;
  quad.omega[1] += dwy;
  quad.omega[2] += dwz;
}

function resolveSoftNetCollision(drone, nx, ny, nz, penetration, dt, onEvent) {
  const q = drone.quad;
  const r = drone.radius;
  const maxPocket = Math.min(0.14, r * 1.15);
  const vnPre = q.vel[0] * nx + q.vel[1] * ny + q.vel[2] * nz;

  if (onEvent && vnPre < -0.55 && (drone._netEventCooldown ?? 0) <= 0) {
    drone._netEventCooldown = 0.18;
    onEvent({
      type: "net",
      droneId: drone.id,
      otherId: null,
      pos: [...q.pos],
      relSpeed: -vnPre,
    });
  }

  // 張緊尼龍護網：壓縮吸能高、回彈遲滯強（如真實球網兜住卸力，不會像鋼板彈飛）
  const kNet = 190.0;
  const rawSpring = kNet * penetration * (1.0 + 4.0 * penetration);
  const aSpring = vnPre < 0 ? rawSpring : rawSpring * 0.35;
  const dvSpring = aSpring * dt;
  q.vel[0] += nx * dvSpring;
  q.vel[1] += ny * dvSpring;
  q.vel[2] += nz * dvSpring;

  const vnAfter = q.vel[0] * nx + q.vel[1] * ny + q.vel[2] * nz;
  if (vnAfter < 0) {
    const dampStop = Math.min(-vnAfter * 0.95, -36.0 * vnAfter * dt);
    q.vel[0] += nx * dampStop;
    q.vel[1] += ny * dampStop;
    q.vel[2] += nz * dampStop;
  } else if (vnAfter > 0.05) {
    const dampOut = Math.min(vnAfter * 0.5, 10.0 * vnAfter * dt);
    q.vel[0] -= nx * dampOut;
    q.vel[1] -= ny * dampOut;
    q.vel[2] -= nz * dampOut;
  }

  // 網格切向摩擦煞停＋極溫和包覆角動量擾動
  const vnCur = q.vel[0] * nx + q.vel[1] * ny + q.vel[2] * nz;
  const vtx = q.vel[0] - vnCur * nx;
  const vty = q.vel[1] - vnCur * ny;
  const vtz = q.vel[2] - vnCur * nz;
  const tangScale = Math.max(0, 1.0 - 12.0 * dt);
  const dvtx = vtx * (tangScale - 1.0);
  const dvty = vty * (tangScale - 1.0);
  const dvtz = vtz * (tangScale - 1.0);
  q.vel[0] = vnCur * nx + vtx * tangScale;
  q.vel[1] = vnCur * ny + vty * tangScale;
  q.vel[2] = vnCur * nz + vtz * tangScale;

  if (Math.hypot(dvtx, dvty, dvtz) > 1e-5) {
    applyEccentricTorqueImpulse(
      q,
      [-nx * r * 0.08, -ny * r * 0.08, -nz * r * 0.08],
      [dvtx * q.m, dvty * q.m, dvtz * q.m],
      3.0
    );
  }

  if (penetration > maxPocket) {
    const excess = penetration - maxPocket;
    q.pos[0] += nx * excess;
    q.pos[1] += ny * excess;
    q.pos[2] += nz * excess;
    const vnHard = q.vel[0] * nx + q.vel[1] * ny + q.vel[2] * nz;
    if (vnHard < 0) {
      const dvHard = -(1.0 + 0.14) * vnHard;
      q.vel[0] += nx * dvHard;
      q.vel[1] += ny * dvHard;
      q.vel[2] += nz * dvHard;
    }
  }
}

function resolveStaticBoundaryCollision(drone, nx, ny, nz, penetration, restitution, friction, onEvent, maxDeltaOmega = 5.0) {
  const q = drone.quad;
  q.pos[0] += nx * penetration;
  q.pos[1] += ny * penetration;
  q.pos[2] += nz * penetration;

  const vn = q.vel[0] * nx + q.vel[1] * ny + q.vel[2] * nz;
  if (vn >= 0) return;

  const jn = -(1.0 + restitution) * vn * q.m;
  q.vel[0] += (jn * nx) / q.m;
  q.vel[1] += (jn * ny) / q.m;
  q.vel[2] += (jn * nz) / q.m;

  // 切向速度與接觸點偏心摩擦產生角速度衝量
  const vtx = q.vel[0] - vn * nx;
  const vty = q.vel[1] - vn * ny;
  const vtz = q.vel[2] - vn * nz;
  const vtMag = Math.hypot(vtx, vty, vtz);
  if (vtMag > 1e-4) {
    const jt = Math.min(friction * jn, q.m * vtMag * 0.5);
    const jVec = [-(vtx / vtMag) * jt, -(vty / vtMag) * jt, -(vtz / vtMag) * jt];
    q.vel[0] += jVec[0] / q.m;
    q.vel[1] += jVec[1] / q.m;
    q.vel[2] += jVec[2] / q.m;
    // 接觸點在球心 -n * R 處
    const r = drone.radius;
    applyEccentricTorqueImpulse(q, [-nx * r, -ny * r, -nz * r], jVec, maxDeltaOmega);
  }

  if (onEvent && -vn > 0.45) {
    onEvent({
      type: nz > 0.9 ? "ground" : "net",
      droneId: drone.id,
      otherId: null,
      pos: [...q.pos],
      relSpeed: -vn,
    });
  }
}

function resolveGoalSuspensionPostCollision(drone, goalX, arena, onEvent) {
  const q = drone.quad;
  const outerR = arena.goalOuterRadius ?? (arena.goalRadius + arena.goalTubeRadius);
  const zMin = arena.goalHeight + outerR;
  const zMax = arena.height;
  if (zMax <= zMin) return;

  const postRadius = 0.025;
  const rSum = drone.radius + postRadius;
  const zClamped = Math.max(zMin, Math.min(zMax, q.pos[2]));
  const dx = q.pos[0] - goalX;
  const dy = q.pos[1];
  const dz = q.pos[2] - zClamped;
  const distSq = dx * dx + dy * dy + dz * dz;
  if (distSq >= rSum * rSum || distSq < 1e-10) return;

  const dist = Math.sqrt(distSq);
  const nx = dx / dist;
  const ny = dy / dist;
  const nz = dz / dist;
  const penetration = rSum - dist;

  q.pos[0] += nx * penetration;
  q.pos[1] += ny * penetration;
  q.pos[2] += nz * penetration;

  const vn = q.vel[0] * nx + q.vel[1] * ny + q.vel[2] * nz;
  if (vn >= 0) return;

  const e = 0.45;
  const jn = -(1.0 + e) * vn * q.m;
  q.vel[0] += (jn * nx) / q.m;
  q.vel[1] += (jn * ny) / q.m;
  q.vel[2] += (jn * nz) / q.m;

  const vtx = q.vel[0] - vn * nx;
  const vty = q.vel[1] - vn * ny;
  const vtz = q.vel[2] - vn * nz;
  const vtMag = Math.hypot(vtx, vty, vtz);
  if (vtMag > 1e-4) {
    const jt = Math.min(0.22 * jn, q.m * vtMag * 0.45);
    const jVec = [-(vtx / vtMag) * jt, -(vty / vtMag) * jt, -(vtz / vtMag) * jt];
    q.vel[0] += jVec[0] / q.m;
    q.vel[1] += jVec[1] / q.m;
    q.vel[2] += jVec[2] / q.m;
    const r = drone.radius;
    applyEccentricTorqueImpulse(q, [-nx * r, -ny * r, -nz * r], jVec, 6.5);
  }

  if (onEvent && -vn > 0.35) {
    onEvent({
      type: "goal_post",
      droneId: drone.id,
      otherId: goalX > 0 ? "blue_goal" : "red_goal",
      pos: [...q.pos],
      relSpeed: -vn,
    });
  }
}

function resolveTorusGoalCollision(drone, goalX, arena, onEvent) {
  const q = drone.quad;
  const dxRaw = q.pos[0] - goalX;
  const dy = q.pos[1];
  const dz = q.pos[2] - arena.goalHeight;
  const radialYZ = Math.hypot(dy, dz);
  const R = arena.goalRadius;
  const tubeR = arena.goalTubeRadius;
  const extraHalfDepth = Math.max(0, (arena.goalDepth ?? 2 * tubeR) * 0.5 - tubeR);
  const clampedDx = Math.max(-extraHalfDepth, Math.min(extraHalfDepth, dxRaw));
  const dx = dxRaw - clampedDx;
  const rSum = drone.radius + tubeR;

  // 最近圓環中心線點 (goalX + clampedDx, dirY * R, goalHeight + dirZ * R)
  let cy = R;
  let cz = 0;
  if (radialYZ > 1e-6) {
    cy = (dy / radialYZ) * R;
    cz = (dz / radialYZ) * R;
  }
  const nxRaw = dx;
  const nyRaw = dy - cy;
  const nzRaw = dz - cz;
  const dist = Math.hypot(nxRaw, nyRaw, nzRaw);
  if (dist < rSum && dist >= 1e-7) {
    const nx = nxRaw / dist;
    const ny = nyRaw / dist;
    const nz = nzRaw / dist;
    const penetration = rSum - dist;

    q.pos[0] += nx * penetration;
    q.pos[1] += ny * penetration;
    q.pos[2] += nz * penetration;

    const vn = q.vel[0] * nx + q.vel[1] * ny + q.vel[2] * nz;
    if (vn < 0) {
      const e = 0.45;
      const jn = -(1.0 + e) * vn * q.m;
      q.vel[0] += (jn * nx) / q.m;
      q.vel[1] += (jn * ny) / q.m;
      q.vel[2] += (jn * nz) / q.m;

      const vtx = q.vel[0] - vn * nx;
      const vty = q.vel[1] - vn * ny;
      const vtz = q.vel[2] - vn * nz;
      const vtMag = Math.hypot(vtx, vty, vtz);
      if (vtMag > 1e-4) {
        const jt = Math.min(0.22 * jn, q.m * vtMag * 0.45);
        const jVec = [-(vtx / vtMag) * jt, -(vty / vtMag) * jt, -(vtz / vtMag) * jt];
        q.vel[0] += jVec[0] / q.m;
        q.vel[1] += jVec[1] / q.m;
        q.vel[2] += jVec[2] / q.m;
        const r = drone.radius;
        applyEccentricTorqueImpulse(q, [-nx * r, -ny * r, -nz * r], jVec, 6.5);
      }

      if (onEvent && -vn > 0.4) {
        onEvent({
          type: "goal_rim",
          droneId: drone.id,
          otherId: goalX > 0 ? "blue_goal" : "red_goal",
          pos: [...q.pos],
          relSpeed: -vn,
        });
      }
    }
  }

  resolveGoalSuspensionPostCollision(drone, goalX, arena, onEvent);
}

export function resolveArenaCollisions(drones, arena, onCollision, dt = 0.001) {
  const active = drones.filter((d) => d.enabled);
  const halfL = arena.length * 0.5;
  const halfW = arena.width * 0.5;
  for (const d of active) {
    if ((d._netEventCooldown ?? 0) > 0) {
      d._netEventCooldown = Math.max(0, d._netEventCooldown - dt);
    }
  }

  // 1. 球機對撞（動量守恆 + 切向偏心角速度衝量）
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i];
      const b = active[j];
      const qa = a.quad;
      const qb = b.quad;

      const dx = qb.pos[0] - qa.pos[0];
      const dy = qb.pos[1] - qa.pos[1];
      const dz = qb.pos[2] - qa.pos[2];
      const minDist = a.radius + b.radius;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq >= minDist * minDist || distSq < 1e-10) continue;

      const dist = Math.sqrt(distSq);
      const nx = dx / dist;
      const ny = dy / dist;
      const nz = dz / dist;
      const penetration = minDist - dist;

      const invMa = 1.0 / qa.m;
      const invMb = 1.0 / qb.m;
      const invMSum = invMa + invMb;

      // 依質量反比分離穿透量
      qa.pos[0] -= nx * penetration * (invMa / invMSum);
      qa.pos[1] -= ny * penetration * (invMa / invMSum);
      qa.pos[2] -= nz * penetration * (invMa / invMSum);
      qb.pos[0] += nx * penetration * (invMb / invMSum);
      qb.pos[1] += ny * penetration * (invMb / invMSum);
      qb.pos[2] += nz * penetration * (invMb / invMSum);

      const rvx = qb.vel[0] - qa.vel[0];
      const rvy = qb.vel[1] - qa.vel[1];
      const rvz = qb.vel[2] - qa.vel[2];
      const velAlongNormal = rvx * nx + rvy * ny + rvz * nz;
      if (velAlongNormal > 0) continue;

      const restitution = 0.56;
      const jn = (-(1.0 + restitution) * velAlongNormal) / invMSum;
      const impX = jn * nx;
      const impY = jn * ny;
      const impZ = jn * nz;

      qa.vel[0] -= impX * invMa;
      qa.vel[1] -= impY * invMa;
      qa.vel[2] -= impZ * invMa;
      qb.vel[0] += impX * invMb;
      qb.vel[1] += impY * invMb;
      qb.vel[2] += impZ * invMb;

      // 切向摩擦衝量 + 自旋角速度合成 → 真實 Δω 擾動
      const waWorld = mat3MulVec(qa.R, qa.omega);
      const wbWorld = mat3MulVec(qb.R, qb.omega);
      const ra = [nx * a.radius, ny * a.radius, nz * a.radius];
      const rb = [-nx * b.radius, -ny * b.radius, -nz * b.radius];

      const vca = [
        qa.vel[0] + (waWorld[1] * ra[2] - waWorld[2] * ra[1]),
        qa.vel[1] + (waWorld[2] * ra[0] - waWorld[0] * ra[2]),
        qa.vel[2] + (waWorld[0] * ra[1] - waWorld[1] * ra[0]),
      ];
      const vcb = [
        qb.vel[0] + (wbWorld[1] * rb[2] - wbWorld[2] * rb[1]),
        qb.vel[1] + (wbWorld[2] * rb[0] - wbWorld[0] * rb[2]),
        qb.vel[2] + (wbWorld[0] * rb[1] - wbWorld[1] * rb[0]),
      ];
      const relC = [vcb[0] - vca[0], vcb[1] - vca[1], vcb[2] - vca[2]];
      const relCn = relC[0] * nx + relC[1] * ny + relC[2] * nz;
      const tx = relC[0] - relCn * nx;
      const ty = relC[1] - relCn * ny;
      const tz = relC[2] - relCn * nz;
      const tMag = Math.hypot(tx, ty, tz);

      // 即使純正面碰撞，真實球籠肋條不對稱亦會誘發微量偏心擾動
      const mu = 0.25;
      let jVecB = [0, 0, 0];
      if (tMag > 1e-4) {
        const jt = Math.min(mu * jn, tMag / invMSum);
        jVecB = [-(tx / tMag) * jt, -(ty / tMag) * jt, -(tz / tMag) * jt];
        qb.vel[0] += jVecB[0] * invMb;
        qb.vel[1] += jVecB[1] * invMb;
        qb.vel[2] += jVecB[2] * invMb;
        qa.vel[0] -= jVecB[0] * invMa;
        qa.vel[1] -= jVecB[1] * invMa;
        qa.vel[2] -= jVecB[2] * invMa;
      }

      // 依接觸法線偏移（依球徑等比例縮放 ~ 0.18 R）與切向摩擦共同作用力矩
      const cageOffsetA = 0.18 * a.radius;
      const cageOffsetB = 0.18 * b.radius;
      const normalImpB = [impX, impY, impZ];
      const effRb = [rb[0], rb[1], rb[2] + cageOffsetB];
      const effRa = [ra[0], ra[1], ra[2] - cageOffsetA];
      applyEccentricTorqueImpulse(
        qb,
        effRb,
        [normalImpB[0] + jVecB[0], normalImpB[1] + jVecB[1], normalImpB[2] + jVecB[2]],
        14.0
      );
      applyEccentricTorqueImpulse(
        qa,
        effRa,
        [-(normalImpB[0] + jVecB[0]), -(normalImpB[1] + jVecB[1]), -(normalImpB[2] + jVecB[2])],
        14.0
      );

      const relSpeed = -velAlongNormal;
      if (onCollision && relSpeed > 0.35) {
        const mid = [
          (qa.pos[0] + qb.pos[0]) * 0.5,
          (qa.pos[1] + qb.pos[1]) * 0.5,
          (qa.pos[2] + qb.pos[2]) * 0.5,
        ];
        onCollision({
          type: "drone",
          droneId: a.id,
          otherId: b.id,
          pos: mid,
          relSpeed,
        });
      }
    }
  }

  // 2. 護網牆面、地板、天網與球門框
  for (const d of active) {
    const q = d.quad;
    const r = d.radius;
    if (q.pos[0] - r < -halfL) {
      resolveSoftNetCollision(d, 1, 0, 0, -halfL - (q.pos[0] - r), dt, onCollision);
    } else if (q.pos[0] + r > halfL) {
      resolveSoftNetCollision(d, -1, 0, 0, q.pos[0] + r - halfL, dt, onCollision);
    }

    if (q.pos[1] - r < -halfW) {
      resolveSoftNetCollision(d, 0, 1, 0, -halfW - (q.pos[1] - r), dt, onCollision);
    } else if (q.pos[1] + r > halfW) {
      resolveSoftNetCollision(d, 0, -1, 0, q.pos[1] + r - halfW, dt, onCollision);
    }

    if (q.pos[2] - r < 0) {
      resolveStaticBoundaryCollision(d, 0, 0, 1, r - q.pos[2], 0.14, 0.3, onCollision, 5.0);
    } else if (q.pos[2] + r > arena.height) {
      resolveSoftNetCollision(d, 0, 0, -1, q.pos[2] + r - arena.height, dt, onCollision);
    }

    resolveTorusGoalCollision(d, -arena.goalXOffset, arena, onCollision);
    resolveTorusGoalCollision(d, +arena.goalXOffset, arena, onCollision);
  }
}

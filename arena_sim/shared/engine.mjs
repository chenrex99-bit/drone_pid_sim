/**
 * engine.mjs — 統一模擬主引擎（供瀏覽器單人、標準化壓測與 Node.js 多人伺服器共用）
 */

import {
  ALT_PID,
  ARENA,
  IMPACT_DETECT,
  QUAD_CATALOG,
  SENSOR,
  resolvePidConfig,
} from "./presets.mjs";
import {
  DeterministicRng,
  Quadrotor6DoF,
  eulerToQuat,
  resolveArenaCollisions,
} from "./physics.mjs";
import { FlightController, LowPass } from "./controller.mjs";
import { F9ABRulesEngine, SLOT_DEFS } from "./rules.mjs";
import { TacticalAI } from "./ai.mjs";
import { MatchTelemetry } from "./telemetry.mjs";

const DEFAULT_STICK = { throttle: 0, yaw: 0, pitch: 0, roll: 0, mode: "angle" };

export class ArenaMatchEngine {
  /**
   * @param {object} config
   * @param {Array<object>} [config.slots] 每席位 { id, mode: 'human'|'ai'|'off', pidPreset, pidOverrides, playerName }
   * @param {boolean} [config.practiceMode]
   * @param {number} [config.setDuration]
   * @param {number} [config.totalSets]
   * @param {string} [config.aiAggression] 'low' | 'medium' | 'high'
   * @param {number} [config.seed]
   */
  constructor(config = {}) {
    this.arena = { ...ARENA };
    this.dt = this.arena.dt;
    this.seed = Number(config.seed ?? 20261216);
    this.rng = new DeterministicRng(this.seed);
    this.ai = new TacticalAI(config.aiAggression || "medium");
    this.telemetry = new MatchTelemetry();
    this.rules = new F9ABRulesEngine(this.arena, {
      practiceMode: config.practiceMode ?? true,
      setDuration: config.setDuration ?? this.arena.setDuration,
      totalSets: config.totalSets ?? this.arena.totalSets,
    });

    this.humanInputs = new Map();
    this.recentCollisions = [];
    this.initDrones(config.slots || []);
  }

  initDrones(slotConfigs) {
    const byId = new Map((slotConfigs || []).map((s) => [s.id, s]));
    this.drones = SLOT_DEFS.map((def) => {
      const sc = byId.get(def.id) || {};
      const pid = resolvePidConfig(sc.pidPreset || "C_手動調參+抗積分飽和", sc.pidOverrides || null);
      const quadParams = QUAD_CATALOG[pid.quadKey] || QUAD_CATALOG.QUAD;
      const quad = new Quadrotor6DoF(quadParams);
      const controller = new FlightController(pid, ALT_PID, quadParams, SENSOR, IMPACT_DETECT, this.dt);
      const delaySteps = Math.max(1, Math.round(SENSOR.control_delay / this.dt));
      const mode = sc.mode || "ai";

      const drone = {
        id: def.id,
        team: def.team,
        role: def.role,
        subRole: def.subRole,
        label: def.label,
        playerName: sc.playerName || (mode === "ai" ? `AI-${def.id}` : def.id),
        mode, // 'human' | 'ai' | 'off'
        enabled: mode !== "off",
        disabled: false,
        radius: this.arena.ballRadius,
        pid,
        quad,
        controller,
        gyroLpf: new LowPass(SENSOR.gyro_lpf_hz, this.dt, [0, 0, 0]),
        delaySteps,
        cmdQueue: [],
        lastSaturated: false,
        lastStick: { ...DEFAULT_STICK },
        invertedTimer: 0,
      };
      return drone;
    });

    this.telemetry.reset();
    for (const d of this.drones) {
      this.telemetry.registerDrone(d);
    }
    this.rules.resetMatch();
    this.rules.resetSetPositions(this.drones);
  }

  setHumanInput(droneId, stick) {
    this.humanInputs.set(droneId, { ...DEFAULT_STICK, ...stick });
  }

  resetDrone(droneId) {
    const d = this.drones.find((x) => x.id === droneId);
    const def = SLOT_DEFS.find((x) => x.id === droneId);
    if (!d || !def) return;
    d.enabled = d.mode !== "off";
    d.disabled = false;
    d.invertedTimer = 0;
    d.quad.reset([...def.spawn], eulerToQuat(0, 0, def.yaw));
    d.controller.reset();
    d.controller.targetAlt = def.spawn[2];
    const hover = (d.quad.m * d.quad.g) / 4.0;
    d.cmdQueue = Array.from({ length: d.delaySteps }, () => [hover, hover, hover, hover]);
  }

  injectImpact(droneId, deltaOmega, deltaVel) {
    const d = this.drones.find((x) => x.id === droneId);
    if (!d || !d.enabled) return;
    d.quad.applyImpact(deltaOmega, deltaVel);
    const evt = {
      type: "drone",
      droneId: d.id,
      otherId: "manual_test",
      pos: [...d.quad.pos],
      relSpeed: Math.hypot(...deltaVel) + 2.0,
    };
    this.telemetry.recordCollision(evt, d, this.rules.matchTime);
    this.recentCollisions.push({ ...evt, t: this.rules.matchTime });
  }

  stepOnce() {
    if (this.rules.phase === "finished") return;

    const dt = this.dt;
    const t = this.rules.matchTime;

    for (const d of this.drones) {
      if (!d.enabled || d.disabled) continue;

      // 1. 取得飛手或 AI 指令
      let stick;
      if (d.mode === "human") {
        stick = this.humanInputs.get(d.id) || DEFAULT_STICK;
      } else {
        stick = this.ai.computeStick(d, this.drones, this.rules, this.arena, t);
      }
      d.lastStick = stick;

      // 2. 陀螺儀感測（雜訊 + 量程 + 90 Hz LPF）
      const gx = d.quad.omega[0] + this.rng.nextGaussian() * SENSOR.gyro_noise_std;
      const gy = d.quad.omega[1] + this.rng.nextGaussian() * SENSOR.gyro_noise_std;
      const gz = d.quad.omega[2] + this.rng.nextGaussian() * SENSOR.gyro_noise_std;
      const lim = SENSOR.gyro_limit;
      const gyroRaw = [
        Math.max(-lim, Math.min(lim, gx)),
        Math.max(-lim, Math.min(lim, gy)),
        Math.max(-lim, Math.min(lim, gz)),
      ];
      const gyroF = d.gyroLpf.filter(gyroRaw);

      // 3. 串級 PID
      const yawAngle = Math.atan2(
        2 * (d.quad.q[0] * d.quad.q[3] + d.quad.q[1] * d.quad.q[2]),
        1 - 2 * (d.quad.q[2] * d.quad.q[2] + d.quad.q[3] * d.quad.q[3])
      );
      const { rateSp, thrust } = d.controller.computeSetpointFromStick(stick, d.quad, yawAngle);
      const torque = d.controller.rateLoop(rateSp, gyroF, t, gyroRaw);
      d.controller.lastSaturated = d.lastSaturated;

      // 4. X 型混控 + 延遲佇列 + 動力學積分
      const { motorCmd, saturated } = d.quad.mix(thrust, torque);
      d.lastSaturated = saturated;
      d.cmdQueue.push(motorCmd);
      const delayedCmd = d.cmdQueue.shift();

      // 輕微重力偏心擾動，依機體質量縮放使輕機亦合理穩定
      const torqueScale = d.quad.m / 0.28;
      const cogDist = [
        SENSOR.cog_offset_torque[0] * torqueScale,
        SENSOR.cog_offset_torque[1] * torqueScale,
        SENSOR.cog_offset_torque[2] * torqueScale,
      ];
      d.quad.step(delayedCmd, dt, cogDist);
    }

    // 5. 3D 球籠 / 護網 / 球門剛體碰撞
    resolveArenaCollisions(this.drones, this.arena, (evt) => {
      const dA = this.drones.find((x) => x.id === evt.droneId);
      if (dA) this.telemetry.recordCollision(evt, dA, t);
      if (evt.otherId && evt.otherId !== "red_goal" && evt.otherId !== "blue_goal") {
        const dB = this.drones.find((x) => x.id === evt.otherId);
        if (dB) this.telemetry.recordCollision({ ...evt, droneId: dB.id, otherId: dA?.id }, dB, t);
      }
      this.recentCollisions.push({ ...evt, t });
      if (this.recentCollisions.length > 24) this.recentCollisions.shift();
    });

    // 6. 規則推進與遙測採樣
    this.rules.step(this.drones, dt, this.telemetry);
    this.telemetry.stepSample(this.drones, this.rules.matchTime, dt);
  }

  advance(seconds) {
    const steps = Math.max(1, Math.round(seconds / this.dt));
    for (let i = 0; i < steps; i++) {
      this.stepOnce();
      if (this.rules.phase === "finished") break;
    }
  }

  getSnapshot() {
    const now = this.rules.matchTime;
    const fx = this.recentCollisions.filter((c) => now - c.t < 0.45);
    return {
      time: now,
      phase: this.rules.phase,
      practiceMode: this.rules.practiceMode,
      setNumber: this.rules.setNumber,
      totalSets: this.rules.totalSets,
      setTimeRemaining: this.rules.setTimeRemaining,
      score: { ...this.rules.score },
      needsRetreat: { ...this.rules.needsRetreat },
      lastEvent: this.rules.lastEvent,
      collisions: fx,
      drones: this.drones.map((d) => ({
        id: d.id,
        team: d.team,
        role: d.role,
        playerName: d.playerName,
        mode: d.mode,
        enabled: d.enabled,
        disabled: d.disabled,
        pidLabel: d.pid.label,
        quadKey: d.pid.quadKey,
        pos: d.quad.pos.map((v) => Number(v.toFixed(4))),
        vel: d.quad.vel.map((v) => Number(v.toFixed(3))),
        q: d.quad.q.map((v) => Number(v.toFixed(5))),
        R: d.quad.R,
        freezeActive: d.controller.freezeTimer > 0,
        saturated: d.lastSaturated,
        itermMn: Number((d.controller.iterm[0] * 1000).toFixed(1)),
        tiltDeg: Number(((Math.acos(Math.max(-1, Math.min(1, d.quad.R[2][2]))) * 180) / Math.PI).toFixed(1)),
      })),
    };
  }
}

/**
 * 非同步分批執行標準化 AI 比賽壓測（避免凍結瀏覽器主執行緒）
 */
export async function runBenchmarkSuite({
  redPreset,
  bluePreset,
  durationSec = 60,
  aiAggression = "high",
  seed = 20261216,
  onProgress = null,
}) {
  const slots = SLOT_DEFS.map((def) => ({
    id: def.id,
    mode: "ai",
    pidPreset: def.team === "red" ? redPreset : bluePreset,
  }));

  const engine = new ArenaMatchEngine({
    slots,
    practiceMode: false,
    setDuration: durationSec,
    totalSets: 1,
    aiAggression,
    seed,
  });

  const totalSteps = Math.round(durationSec / engine.dt);
  const chunkSteps = 500; // 每批 0.5 秒模擬時間
  for (let done = 0; done < totalSteps; done += chunkSteps) {
    const batch = Math.min(chunkSteps, totalSteps - done);
    for (let i = 0; i < batch; i++) {
      engine.stepOnce();
      if (engine.rules.phase === "finished") break;
    }
    if (onProgress) onProgress(Math.min(1, (done + batch) / totalSteps));
    if (engine.rules.phase === "finished") break;
    await new Promise((r) => setTimeout(r, 0));
  }

  return {
    score: { ...engine.rules.score },
    redPreset,
    bluePreset,
    durationSec,
    seed,
    telemetry: engine.telemetry,
    summary: engine.telemetry.getSummaryRows(),
    collisionEvents: engine.telemetry.collisionEvents,
  };
}

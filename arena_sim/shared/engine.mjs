/**
 * engine.mjs — 統一模擬主引擎 2.0（供瀏覽器單人、標準化壓測與 Node.js 多人伺服器共用）
 */

import {
  ALT_PID,
  IMPACT_DETECT,
  QUAD_CATALOG,
  SENSOR,
  resolveArenaConfig,
  resolveDroneSpec,
  resolvePidConfig,
  sanitizeDroneForArena,
} from "./presets.mjs";
import {
  DeterministicRng,
  Quadrotor6DoF,
  eulerToQuat,
  resolveArenaCollisions,
} from "./physics.mjs";
import { FlightController, LowPass } from "./controller.mjs";
import { F9ABRulesEngine, buildSlotDefs } from "./rules.mjs";
import { TacticalAI } from "./ai.mjs";
import { MatchTelemetry } from "./telemetry.mjs";

const DEFAULT_STICK = {
  throttle: 0,
  yaw: 0,
  pitch: 0,
  roll: 0,
  mode: "angle",
  throttleMode: null,
  armCmd: false,
};

export class ArenaMatchEngine {
  /**
   * @param {object} config
   * @param {string} [config.arenaId] 'fai_f9ab' | 'fida_c20' | 'fai_f9aa'
   * @param {string} [config.venueTheme] 'gymnasium' | 'esports' | 'lab'
   * @param {number} [config.teamSize] 1 | 2 | 3 | 5
   * @param {string} [config.drillMode] 'free' | 'ring_challenge' | 'penalty_fai' | 'penalty_fida' | 'survival'
   * @param {string} [config.throttleMode] 'alt_hold' | 'manual'
   * @param {boolean} [config.requireArming]
   * @param {boolean} [config.skipCountdown]
   * @param {Array<object>} [config.slots]
   * @param {boolean} [config.practiceMode]
   * @param {number} [config.setDuration]
   * @param {number} [config.totalSets]
   * @param {string} [config.aiAggression]
   * @param {number} [config.seed]
   */
  constructor(config = {}) {
    this.arenaId = config.arenaId || "fai_f9ab";
    this.arena = resolveArenaConfig(this.arenaId);
    this.venueTheme = config.venueTheme || "lab";
    this.teamSize = [1, 2, 3, 5].includes(Number(config.teamSize)) ? Number(config.teamSize) : 3;
    this.drillMode = config.drillMode || "free";
    this.throttleMode = config.throttleMode || "alt_hold";
    this.requireArming = Boolean(config.requireArming ?? false);
    this.slotDefs = buildSlotDefs(this.teamSize, this.arena);

    this.dt = this.arena.dt;
    this.seed = Number(config.seed ?? 20261216);
    this.rng = new DeterministicRng(this.seed);
    this.ai = new TacticalAI(config.aiAggression || "medium");
    this.telemetry = new MatchTelemetry();
    this.rules = new F9ABRulesEngine(this.arena, {
      practiceMode: config.practiceMode ?? true,
      teamSize: this.teamSize,
      slotDefs: this.slotDefs,
      setDuration: config.setDuration ?? this.arena.setDuration,
      totalSets: config.totalSets ?? this.arena.totalSets,
      drillMode: this.drillMode,
      skipCountdown: config.skipCountdown,
    });

    this.humanInputs = new Map();
    this.recentCollisions = [];
    this.initDrones(config.slots || []);
  }

  initDrones(slotConfigs) {
    const byId = new Map((slotConfigs || []).map((s) => [s.id, s]));
    this.drones = this.slotDefs.map((def) => {
      const sc = byId.get(def.id) || {};
      const requestedSpec = sc.droneType
        ? resolveDroneSpec(sc.droneType)
        : sc.pidPreset
        ? resolveDroneSpec(resolvePidConfig(sc.pidPreset).quadKey)
        : null;
      const droneSpec = sanitizeDroneForArena(
        requestedSpec ? requestedSpec.id : this.arena.recommendedDrone,
        this.arenaId
      );

      let pid = resolvePidConfig(sc.pidPreset || droneSpec.defaultPidPreset, sc.pidOverrides || null);
      const pidSpec = resolveDroneSpec(pid.quadKey);
      if (pidSpec.ballRadius !== droneSpec.ballRadius) {
        pid = resolvePidConfig(droneSpec.defaultPidPreset, null);
      }

      const resolvedQuadKey = droneSpec.quadKey;
      pid.quadKey = resolvedQuadKey;
      const quadParams = QUAD_CATALOG[resolvedQuadKey] || QUAD_CATALOG.QUAD;
      const radius = Number(quadParams.ballRadius || droneSpec.ballRadius || this.arena.ballRadius || 0.1);

      const quad = new Quadrotor6DoF(quadParams);
      const controller = new FlightController(pid, ALT_PID, quadParams, SENSOR, IMPACT_DETECT, this.dt);
      const delaySteps = Math.max(1, Math.round(SENSOR.control_delay / this.dt));
      const mode = sc.mode || "ai";
      const droneThrottleMode = sc.throttleMode || this.throttleMode;
      const droneRequireArming = mode === "human" && this.requireArming;

      controller.reset({
        targetAlt: def.spawn[2],
        throttleMode: droneThrottleMode,
        requireArming: droneRequireArming,
        armed: !droneRequireArming,
      });

      return {
        id: def.id,
        team: def.team,
        role: def.role,
        subRole: def.subRole,
        label: def.label,
        droneType: droneSpec.id,
        playerName: sc.playerName || (mode === "ai" ? `AI-${def.id}` : def.id),
        mode, // 'human' | 'ai' | 'off'
        enabled: mode !== "off",
        disabled: false,
        radius,
        pid,
        quad,
        controller,
        gyroLpf: new LowPass(SENSOR.gyro_lpf_hz, this.dt, [0, 0, 0]),
        delaySteps,
        cmdQueue: [],
        lastSaturated: false,
        lastStick: { ...DEFAULT_STICK, throttleMode: droneThrottleMode },
        lastRateSp: [0, 0, 0],
        invertedTimer: 0,
      };
    });

    this.telemetry.reset();
    for (const d of this.drones) {
      this.telemetry.registerDrone(d);
    }
    this.rules.resetMatch();
    this.rules.resetSetPositions(this.drones, {
      onGround: !this.rules.skipCountdown || this.rules.phase === "countdown",
    });
  }

  setHumanInput(droneId, stick) {
    this.humanInputs.set(droneId, { ...DEFAULT_STICK, ...stick });
  }

  armDrone(droneId) {
    const d = this.drones.find((x) => x.id === droneId);
    if (d) d.controller.arm();
  }

  resetDrone(droneId) {
    const d = this.drones.find((x) => x.id === droneId);
    const def = this.slotDefs.find((x) => x.id === droneId);
    if (!d || !def) return;
    d.enabled = d.mode !== "off";
    d.disabled = false;
    d.invertedTimer = 0;
    d.quad.reset([...def.spawn], eulerToQuat(0, 0, def.yaw));
    d.controller.reset({
      targetAlt: def.spawn[2],
      throttleMode: d.controller.throttleMode,
      requireArming: d.controller.requireArming,
      armed: !d.controller.requireArming,
    });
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
    const isHoldingPhase = this.rules.phase === "countdown" || this.rules.phase === "intermission";
    const windVec = this.rules.drillState?.windVec || [0, 0, 0];

    for (const d of this.drones) {
      if (!d.enabled || d.disabled) continue;

      let stick;
      if (d.mode === "human") {
        stick = this.humanInputs.get(d.id) || DEFAULT_STICK;
      } else {
        stick = this.ai.computeStick(d, this.drones, this.rules, this.arena, t);
      }
      d.lastStick = stick;

      if (!isHoldingPhase && d.controller.requireArming) {
        d.controller.updateArming(stick, d.quad, d.radius);
      }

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

      const yawAngle = Math.atan2(
        2 * (d.quad.q[0] * d.quad.q[3] + d.quad.q[1] * d.quad.q[2]),
        1 - 2 * (d.quad.q[2] * d.quad.q[2] + d.quad.q[3] * d.quad.q[3])
      );

      const locked = isHoldingPhase || !d.controller.armed;
      const { rateSp, thrust } = d.controller.computeSetpointFromStick(stick, d.quad, yawAngle, {
        arenaHeight: this.arena.height,
        droneRadius: d.radius,
        teamAttackYaw: d.team === "blue" ? Math.PI : 0,
        locked,
      });
      d.lastRateSp = rateSp;

      let motorCmd;
      let saturated = false;
      if (locked) {
        d.controller.iterm = [0, 0, 0];
        motorCmd = [0, 0, 0, 0];
      } else {
        const torque = d.controller.rateLoop(rateSp, gyroF, t, gyroRaw);
        d.controller.lastSaturated = d.lastSaturated;
        const mixed = d.quad.mix(thrust, torque);
        motorCmd = mixed.motorCmd;
        saturated = mixed.saturated;
      }

      d.lastSaturated = saturated;
      d.cmdQueue.push(motorCmd);
      const delayedCmd = d.cmdQueue.shift();

      const torqueScale = d.quad.m / 0.28;
      const cogDist = locked
        ? [0, 0, 0]
        : [
            SENSOR.cog_offset_torque[0] * torqueScale,
            SENSOR.cog_offset_torque[1] * torqueScale,
            SENSOR.cog_offset_torque[2] * torqueScale,
          ];
      d.quad.step(delayedCmd, dt, cogDist, windVec);
    }

    resolveArenaCollisions(this.drones, this.arena, (evt) => {
      const dA = this.drones.find((x) => x.id === evt.droneId);
      if (dA) this.telemetry.recordCollision(evt, dA, t);
      if (evt.otherId && evt.otherId !== "red_goal" && evt.otherId !== "blue_goal") {
        const dB = this.drones.find((x) => x.id === evt.otherId);
        if (dB) this.telemetry.recordCollision({ ...evt, droneId: dB.id, otherId: dA?.id }, dB, t);
      }
      this.recentCollisions.push({ ...evt, t });
      if (this.recentCollisions.length > 24) this.recentCollisions.shift();
    }, dt);

    this.rules.step(this.drones, dt, this.telemetry);

    if (this.rules.drillState?.pendingImpactPulse) {
      const p = this.rules.drillState.pendingImpactPulse;
      this.rules.drillState.pendingImpactPulse = null;
      this.injectImpact(p.droneId, p.deltaOmega, p.deltaVel);
    }

    if (!isHoldingPhase) {
      this.telemetry.stepSample(this.drones, this.rules.matchTime, dt);
    }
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
      matchPhase: this.rules.phase,
      practiceMode: this.rules.practiceMode,
      arenaId: this.arenaId,
      arena: { ...this.arena },
      venueTheme: this.venueTheme,
      teamSize: this.teamSize,
      drillMode: this.drillMode,
      countdown: Number((this.rules.countdown || 0).toFixed(2)),
      intermissionRemaining: Number((this.rules.intermissionRemaining || 0).toFixed(2)),
      setNumber: this.rules.setNumber,
      totalSets: this.rules.totalSets,
      setTimeRemaining: this.rules.setTimeRemaining,
      score: { ...this.rules.score },
      totalScore: { ...this.rules.totalScore },
      setWins: { ...this.rules.setWins },
      setScores: [...this.rules.setScores],
      needsRetreat: { ...this.rules.needsRetreat },
      lastEvent: this.rules.lastEvent,
      drillState: this.rules.drillState ? { ...this.rules.drillState } : null,
      windVec: this.rules.drillState?.windVec ? [...this.rules.drillState.windVec] : [0, 0, 0],
      collisions: fx,
      drones: this.drones.map((d) => {
        const maxF = d.quad.p.motor_max_thrust || 4.0;
        return {
          id: d.id,
          team: d.team,
          role: d.role,
          subRole: d.subRole,
          droneType: d.droneType,
          radius: d.radius,
          playerName: d.playerName,
          mode: d.mode,
          enabled: d.enabled,
          disabled: d.disabled,
          armed: d.controller.armed,
          throttleMode: d.controller.throttleMode,
          pidLabel: d.pid.label,
          quadKey: d.pid.quadKey,
          pos: d.quad.pos.map((v) => Number(v.toFixed(4))),
          vel: d.quad.vel.map((v) => Number(v.toFixed(3))),
          q: d.quad.q.map((v) => Number(v.toFixed(5))),
          R: d.quad.R,
          motor: d.quad.motor.map((v) => Number(v.toFixed(3))),
          motorNorm: d.quad.motor.map((v) => Number(Math.max(0, Math.min(1, v / maxF)).toFixed(3))),
          freezeActive: d.controller.freezeTimer > 0,
          saturated: d.lastSaturated,
          itermMn: Number((d.controller.iterm[0] * 1000).toFixed(1)),
          tiltDeg: Number(((Math.acos(Math.max(-1, Math.min(1, d.quad.R[2][2]))) * 180) / Math.PI).toFixed(1)),
        };
      }),
    };
  }
}

export async function runBenchmarkSuite({
  redPreset,
  bluePreset,
  durationSec = 60,
  aiAggression = "high",
  seed = 20261216,
  arenaId = "fai_f9ab",
  teamSize = 3,
  onProgress = null,
}) {
  const arena = resolveArenaConfig(arenaId);
  const slotDefs = buildSlotDefs(teamSize, arena);
  const slots = slotDefs.map((def) => ({
    id: def.id,
    mode: "ai",
    pidPreset: def.team === "red" ? redPreset : bluePreset,
  }));

  const engine = new ArenaMatchEngine({
    arenaId,
    teamSize,
    slots,
    practiceMode: false,
    skipCountdown: true,
    setDuration: durationSec,
    totalSets: 1,
    aiAggression,
    seed,
  });

  const totalSteps = Math.round(durationSec / engine.dt);
  const chunkSteps = 500;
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

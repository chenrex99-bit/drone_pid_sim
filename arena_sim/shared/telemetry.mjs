/**
 * telemetry.mjs — 比賽遙測、碰撞 Blackbox 波形錄製與 CSV/JSON 匯出
 */

import { quatToEuler } from "./physics.mjs";

export class MatchTelemetry {
  constructor() {
    this.reset();
  }

  reset() {
    this.drones = new Map();
    this.history = new Map(); // rolling buffer at 100 Hz (10ms)
    this.collisionEvents = [];
    this.retreatDurations = { red: [], blue: [] };
    this.sampleAccum = 0;
  }

  registerDrone(drone) {
    this.drones.set(drone.id, {
      id: drone.id,
      team: drone.team,
      role: drone.role,
      pidLabel: drone.pid.label,
      quadKey: drone.pid.quadKey,
      goals: 0,
      shots: 0,
      blocks: 0,
      flips: 0,
      droneCollisions: 0,
      frameCollisions: 0,
      freezeTriggers: 0,
      prevFreezeCount: 0,
      samples: 0,
      satSamples: 0,
      iSatSamples: 0,
      tiltErrSqSum: 0,
      acroRateErrSqSum: 0,
      acroSamples: 0,
      maxTiltDeg: 0,
      recoveryTimes: [],
      secondaryBounces: 0,
      // 追蹤單次碰撞恢復狀態
      activeImpact: null,
    });
    this.history.set(drone.id, []);
  }

  recordGoal(droneId) {
    const s = this.drones.get(droneId);
    if (s) s.goals += 1;
  }

  recordShot(droneId) {
    const s = this.drones.get(droneId);
    if (s) s.shots += 1;
  }

  recordFlip(droneId) {
    const s = this.drones.get(droneId);
    if (s) s.flips += 1;
  }

  recordRetreat(team, durationSec) {
    if (this.retreatDurations[team]) {
      this.retreatDurations[team].push(durationSec);
    }
  }

  recordCollision(evt, drone, time) {
    const s = this.drones.get(drone.id);
    if (!s) return;

    if (evt.type === "drone") {
      s.droneCollisions += 1;
      // 防守手撞擊對方攻擊手視為一次成功攔截干擾
      if (drone.role === "defender" && evt.otherId && evt.otherId.endsWith("1")) {
        s.blocks += 1;
      }
    } else if (
      evt.type === "goal_rim" ||
      evt.type === "goal_post" ||
      evt.type === "net" ||
      evt.type === "ground"
    ) {
      s.frameCollisions += 1;
    }

    // 避免同一碰撞 0.12s 內重複建立 Blackbox 事件
    if (s.activeImpact && time - s.activeImpact.startTime < 0.12) return;

    const ring = this.history.get(drone.id) || [];
    const preSamples = ring.filter((p) => p.t >= time - 0.35).map((p) => ({ ...p }));

    const evRecord = {
      eventId: this.collisionEvents.length + 1,
      droneId: drone.id,
      team: drone.team,
      pidLabel: drone.pid.label,
      type: evt.type,
      otherId: evt.otherId,
      relSpeed: evt.relSpeed,
      startTime: time,
      maxTiltDeg: 0,
      recoveryTimeSec: null,
      bounced: false,
      samples: preSamples,
      closed: false,
      lastOutsideT: time,
      enteredStable: false,
      signAtStart: null,
    };

    s.activeImpact = evRecord;
    if (this.collisionEvents.length < 180) {
      this.collisionEvents.push(evRecord);
    }
  }

  stepSample(drones, time, dt) {
    // 每步累積飽和與傾角 RMS 統計
    for (const d of drones) {
      if (!d.enabled) continue;
      const s = this.drones.get(d.id);
      if (!s) continue;

      const tiltRad = Math.acos(Math.max(-1, Math.min(1, d.quad.R[2][2])));
      const tiltDeg = (tiltRad * 180.0) / Math.PI;
      if (tiltDeg > s.maxTiltDeg) s.maxTiltDeg = tiltDeg;

      s.samples += 1;
      if (d.lastSaturated) s.satSamples += 1;
      const iNorm = Math.max(Math.abs(d.controller.iterm[0]), Math.abs(d.controller.iterm[1]));
      if (iNorm >= d.pid.i_limit * 0.92) s.iSatSamples += 1;

      const fCount = d.controller.impactDetectedAt.length;
      if (fCount > s.prevFreezeCount) {
        s.freezeTriggers += fCount - s.prevFreezeCount;
        s.prevFreezeCount = fCount;
      }

      const [roll, pitch] = quatToEuler(d.quad.q);
      if (d.lastStick && d.lastStick.mode === "acro") {
        const sp = d.lastRateSp || [0, 0, 0];
        const rateErrDegS = Math.hypot(
          ((d.quad.omega[0] - sp[0]) * 180) / Math.PI,
          ((d.quad.omega[1] - sp[1]) * 180) / Math.PI
        );
        s.acroRateErrSqSum += rateErrDegS * rateErrDegS;
        s.acroSamples += 1;
        const eqDeg = rateErrDegS * 0.08;
        s.tiltErrSqSum += eqDeg * eqDeg;
      } else {
        const errDeg = Math.hypot(
          (roll * 180) / Math.PI - (d.lastStick?.roll || 0) * 42,
          (pitch * 180) / Math.PI - (d.lastStick?.pitch || 0) * 42
        );
        s.tiltErrSqSum += errDeg * errDeg;
      }

      // 追蹤最近一次碰撞的恢復狀況
      const imp = s.activeImpact;
      if (imp) {
        if (tiltDeg > imp.maxTiltDeg) imp.maxTiltDeg = tiltDeg;
        if (imp.signAtStart === null && Math.abs(roll) > 0.08) {
          imp.signAtStart = Math.sign(roll);
        } else if (imp.signAtStart !== null && Math.sign(roll) === -imp.signAtStart && Math.abs((roll * 180) / Math.PI) > 7.5) {
          imp.bounced = true;
        }
        if (tiltDeg > 5.0) {
          imp.lastOutsideT = time;
          imp.enteredStable = false;
        } else if (!imp.enteredStable && time - imp.lastOutsideT >= 0.25) {
          imp.enteredStable = true;
          imp.recoveryTimeSec = Math.max(0, imp.lastOutsideT - imp.startTime);
          s.recoveryTimes.push(imp.recoveryTimeSec);
          if (imp.bounced) s.secondaryBounces += 1;
        }
      }
    }

    // 每 10ms (100 Hz) 錄一筆 Blackbox 波形資料
    this.sampleAccum += dt;
    if (this.sampleAccum < 0.01) return;
    this.sampleAccum = 0;

    for (const d of drones) {
      if (!d.enabled) continue;
      const [roll, pitch] = quatToEuler(d.quad.q);
      const tiltDeg = (Math.acos(Math.max(-1, Math.min(1, d.quad.R[2][2]))) * 180.0) / Math.PI;
      const pt = {
        t: Number(time.toFixed(3)),
        tiltDeg: Number(tiltDeg.toFixed(2)),
        rollDeg: Number(((roll * 180) / Math.PI).toFixed(2)),
        pitchDeg: Number(((pitch * 180) / Math.PI).toFixed(2)),
        rollRateDeg: Number(((d.quad.omega[0] * 180) / Math.PI).toFixed(1)),
        itermMn: Number((d.controller.iterm[0] * 1000).toFixed(1)),
        sat: d.lastSaturated ? 1 : 0,
      };

      const ring = this.history.get(d.id);
      if (ring) {
        ring.push(pt);
        if (ring.length > 100) ring.shift();
      }

      const s = this.drones.get(d.id);
      if (s && s.activeImpact && !s.activeImpact.closed) {
        s.activeImpact.samples.push(pt);
        if (time - s.activeImpact.startTime >= 0.65) {
          s.activeImpact.closed = true;
          if (!s.activeImpact.enteredStable && s.activeImpact.bounced) {
            s.secondaryBounces += 1;
          }
          s.activeImpact = null;
        }
      }
    }
  }

  getSummaryRows() {
    const rows = [];
    for (const s of this.drones.values()) {
      const avgRec =
        s.recoveryTimes.length > 0
          ? s.recoveryTimes.reduce((a, b) => a + b, 0) / s.recoveryTimes.length
          : null;
      const teamRetreats = this.retreatDurations[s.team] || [];
      const avgRetreat =
        teamRetreats.length > 0
          ? teamRetreats.reduce((a, b) => a + b, 0) / teamRetreats.length
          : null;
      const n = Math.max(1, s.samples);
      rows.push({
        id: s.id,
        team: s.team,
        role: s.role,
        pidLabel: s.pidLabel,
        quadKey: s.quadKey,
        goals: s.goals,
        shots: s.shots,
        blocks: s.blocks,
        avgRetreatSec: avgRetreat,
        flips: s.flips,
        droneCollisions: s.droneCollisions,
        frameCollisions: s.frameCollisions,
        avgRecoverySec: avgRec,
        maxTiltDeg: s.maxTiltDeg,
        secondaryBounces: s.secondaryBounces,
        freezeTriggers: s.freezeTriggers,
        iSatPct: (s.iSatSamples / n) * 100,
        motorSatPct: (s.satSamples / n) * 100,
        attRmsDeg: Math.sqrt(s.tiltErrSqSum / n),
        acroRateRmsDegPerSec: s.acroSamples > 0 ? Math.sqrt(s.acroRateErrSqSum / s.acroSamples) : 0,
      });
    }
    return rows;
  }

  toJSON(matchInfo = {}) {
    return JSON.stringify(
      {
        matchInfo,
        summary: this.getSummaryRows(),
        collisionEvents: this.collisionEvents,
      },
      null,
      2
    );
  }

  toCSV() {
    const rows = this.getSummaryRows();
    const headers = [
      "id",
      "team",
      "role",
      "pidLabel",
      "quadKey",
      "goals",
      "shots",
      "blocks",
      "avgRetreatSec",
      "flips",
      "droneCollisions",
      "frameCollisions",
      "avgRecoverySec",
      "maxTiltDeg",
      "secondaryBounces",
      "freezeTriggers",
      "iSatPct",
      "motorSatPct",
      "attRmsDeg",
    ];
    const fmt = (v) => (v === null || v === undefined ? "" : typeof v === "number" ? v.toFixed(4) : `"${String(v).replace(/"/g, '""')}"`);
    const lines = [headers.join(",")];
    for (const r of rows) {
      lines.push(headers.map((h) => fmt(r[h])).join(","));
    }
    return "\uFEFF" + lines.join("\n");
  }
}

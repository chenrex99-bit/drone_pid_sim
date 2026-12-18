/**
 * ai.mjs — 2.0 角色戰術 AI（攻擊手 / 門將 / 攔截手 / 自由防守員）
 * 支援 1v1 ~ 5v5 與多尺寸場地動態縮放。
 */

import { quatToEuler } from "./physics.mjs";

const AGGRESSION_PARAMS = {
  low: { maxTiltScale: 0.62, interceptLead: 0.12, ramGain: 0.45 },
  medium: { maxTiltScale: 0.85, interceptLead: 0.22, ramGain: 0.8 },
  high: { maxTiltScale: 1.0, interceptLead: 0.3, ramGain: 1.0 },
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function wrapAngle(rad) {
  let a = rad;
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

export class TacticalAI {
  constructor(aggression = "medium") {
    this.aggression = aggression;
  }

  setAggression(level) {
    if (AGGRESSION_PARAMS[level]) this.aggression = level;
  }

  computeStick(drone, allDrones, rules, arena, simTime) {
    const isRed = drone.team === "red";
    if (rules.phase === "countdown" || rules.phase === "intermission") {
      return {
        throttle: 0,
        yaw: 0,
        pitch: 0,
        roll: 0,
        mode: "angle",
        targetAlt: Math.max(drone.radius || 0.1, drone.quad.pos[2]),
      };
    }

    const ag = AGGRESSION_PARAMS[this.aggression] || AGGRESSION_PARAMS.medium;
    const attackDir = isRed ? 1 : -1;
    const ownGoalX = isRed ? -arena.goalXOffset : arena.goalXOffset;
    const oppGoalX = isRed ? arena.goalXOffset : -arena.goalXOffset;

    const enemyStriker = allDrones.find(
      (d) => d.team !== drone.team && d.role === "striker" && d.enabled && !d.disabled
    );
    const enemyDefenders = allDrones.filter(
      (d) => d.team !== drone.team && d.role === "defender" && d.enabled && !d.disabled
    );

    const pos = drone.quad.pos;
    const vel = drone.quad.vel;
    const r = drone.radius || 0.1;
    const minZ = Math.max(0.55, r + 0.35);
    const maxZ = Math.max(minZ + 0.5, arena.height - r - 0.35);
    const maxY = Math.max(0.6, arena.width * 0.5 - Math.max(0.35, r * 2.0));
    const innerR = arena.goalInnerRadius ?? (arena.goalRadius - arena.goalTubeRadius);
    const cruiseZ = clamp(arena.goalHeight * 0.85, minZ, maxZ);

    let targetPos = [pos[0], pos[1], cruiseZ];
    let speedFactor = ag.maxTiltScale;

    if (rules.needsRetreat[drone.team]) {
      const retreatX = isRed ? -Math.max(0.65, arena.length * 0.12) : Math.max(0.65, arena.length * 0.12);
      targetPos = [retreatX, pos[1] * 0.5, cruiseZ];
      speedFactor = 1.0;
    } else if (drone.role === "striker") {
      const distToGoalX = Math.abs(oppGoalX - pos[0]);
      const sideBias = drone.id === "R1" ? 0.12 : -0.12;
      const alignRadiusY = Math.max(0.16, innerR * 1.15);
      const alignRadiusZ = Math.max(0.15, innerR * 1.05);
      const approachOffset = Math.max(0.45, innerR * 2.2);

      if (distToGoalX > Math.max(0.9, arena.length * 0.16)) {
        let avoidY = Math.sin(simTime * 1.9 + (isRed ? 0 : 2.1)) * (maxY * 0.48) + sideBias;
        let avoidZ = arena.goalHeight + Math.cos(simTime * 1.3) * Math.min(0.45, (maxZ - minZ) * 0.2);
        for (const def of enemyDefenders) {
          const dx = def.quad.pos[0] - pos[0];
          if (dx * attackDir > -0.25 && dx * attackDir < 1.5) {
            const dy = pos[1] - def.quad.pos[1];
            const distYZ = Math.hypot(dy, pos[2] - def.quad.pos[2]);
            if (distYZ < 0.85) {
              avoidY += (dy >= 0 ? 1 : -1) * 0.7;
            }
          }
        }
        targetPos = [
          oppGoalX - attackDir * approachOffset,
          clamp(avoidY, -maxY, maxY),
          clamp(avoidZ, minZ, maxZ),
        ];
      } else if (Math.abs(pos[1]) > alignRadiusY || Math.abs(pos[2] - arena.goalHeight) > alignRadiusZ) {
        targetPos = [oppGoalX - attackDir * approachOffset, 0.0, clamp(arena.goalHeight, minZ, maxZ)];
        speedFactor = 0.82;
      } else {
        targetPos = [
          oppGoalX + attackDir * ((arena.goalDepth ?? 0.1) + r + 0.35),
          0.0,
          clamp(arena.goalHeight, minZ, maxZ),
        ];
        speedFactor = 1.0;
      }
    } else if (drone.subRole === "goalie") {
      const guardX = ownGoalX + attackDir * Math.max(0.32, r + 0.2);
      let guardY = 0.0;
      let guardZ = clamp(arena.goalHeight, minZ, maxZ);
      const trackLim = Math.max(0.28, innerR * 1.4);
      if (enemyStriker) {
        guardY = clamp(enemyStriker.quad.pos[1] * 0.55, -trackLim, trackLim);
        guardZ = clamp(
          enemyStriker.quad.pos[2],
          Math.max(minZ, arena.goalHeight - trackLim),
          Math.min(maxZ, arena.goalHeight + trackLim)
        );
      }
      targetPos = [guardX, guardY, guardZ];
      speedFactor = 0.88;
    } else {
      // 攔截手 / 自由防守員：多機依編號錯開側向路線
      const slotNum = Number(drone.id.slice(1)) || 3;
      const laneBias = slotNum === 4 ? -maxY * 0.35 : slotNum === 5 ? 0 : maxY * 0.35;

      if (enemyStriker) {
        const ep = enemyStriker.quad.pos;
        const ev = enemyStriker.quad.vel;
        const leadT = ag.interceptLead;
        const predX = ep[0] + ev[0] * leadT;
        const predY = ep[1] + ev[1] * leadT;
        const predZ = ep[2] + ev[2] * leadT;

        const ownHalfBound = arena.length * 0.16;
        const ownHalfCheck = isRed ? predX < ownHalfBound : predX > -ownHalfBound;
        if (ownHalfCheck) {
          targetPos = [
            clamp(predX, ownGoalX + attackDir * (r + 0.28), attackDir * ownHalfBound),
            clamp(predY + laneBias * 0.2, -maxY, maxY),
            clamp(predZ, minZ, maxZ),
          ];
          speedFactor = ag.ramGain;
        } else {
          const patrolX = drone.subRole === "sweeper" ? ownGoalX + attackDir * (arena.length * 0.18) : attackDir * -arena.length * 0.08;
          targetPos = [
            patrolX,
            clamp(predY * 0.55 + laneBias * 0.4, -maxY * 0.85, maxY * 0.85),
            clamp(arena.goalHeight, minZ, maxZ),
          ];
          speedFactor = 0.72;
        }
      } else {
        targetPos = [attackDir * -arena.length * 0.08, laneBias, cruiseZ];
      }
    }

    const ex = targetPos[0] - pos[0];
    const ey = targetPos[1] - pos[1];
    const kpPos = 1.85;
    const kdVel = 0.95;

    const axWorld = clamp(kpPos * ex - kdVel * vel[0], -4.5, 4.5);
    const ayWorld = clamp(kpPos * ey - kdVel * vel[1], -4.5, 4.5);

    const [, , yaw] = quatToEuler(drone.quad.q);
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);

    const aFwd = cy * axWorld + sy * ayWorld;
    const aLeft = -sy * axWorld + cy * ayWorld;

    const maxAccel = 4.5;
    const pitchCmd = clamp((aFwd / maxAccel) * speedFactor, -1.0, 1.0);
    const rollCmd = clamp((-aLeft / maxAccel) * speedFactor, -1.0, 1.0);

    const desiredYaw = isRed ? 0.0 : Math.PI;
    const yawErr = wrapAngle(desiredYaw - yaw);
    const yawCmd = clamp(yawErr * 0.9, -0.5, 0.5);

    return {
      throttle: 0,
      yaw: yawCmd,
      pitch: pitchCmd,
      roll: rollCmd,
      mode: "angle",
      throttleMode: "alt_hold",
      targetAlt: targetPos[2],
      isAi: true,
    };
  }
}

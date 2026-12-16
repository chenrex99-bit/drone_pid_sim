/**
 * ai.mjs — FAI F9A-B 角色戰術 AI（攻擊手 / 門將 / 攔截手）
 * 輸出標準飛手桿量 { throttle, yaw, pitch, roll, mode, targetAlt } 給 FlightController，
 * 因此所有 AI 球機的表現都會真實受到各自 PID 增益與抗積分飽和演算法的影響。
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

  /**
   * 計算單台 AI 球機的遙控桿量
   */
  computeStick(drone, allDrones, rules, arena, simTime) {
    const ag = AGGRESSION_PARAMS[this.aggression] || AGGRESSION_PARAMS.medium;
    const isRed = drone.team === "red";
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
    const maxY = Math.max(0.6, arena.width * 0.5 - 0.35);
    let targetPos = [pos[0], pos[1], 1.6];
    let speedFactor = ag.maxTiltScale;

    // 若所屬隊伍處於進球後「退回中線」狀態，優先全速撤回己方半場
    if (rules.needsRetreat[drone.team]) {
      const retreatX = isRed ? -0.65 : 0.65;
      targetPos = [retreatX, pos[1] * 0.5, 1.55];
      speedFactor = 1.0;
    } else if (drone.role === "striker") {
      // 攻擊手：依距離球門遠近進行閃避切入與貫穿射門
      const distToGoalX = Math.abs(oppGoalX - pos[0]);
      const sideBias = drone.id === "R1" ? 0.12 : -0.12;

      if (distToGoalX > 0.9) {
        // 中場突破：閃避最近的敵方攔截手
        let avoidY = Math.sin(simTime * 1.9 + (isRed ? 0 : 2.1)) * 0.55 + sideBias;
        let avoidZ = arena.goalHeight + Math.cos(simTime * 1.3) * 0.25;
        for (const def of enemyDefenders) {
          const dx = def.quad.pos[0] - pos[0];
          if (dx * attackDir > -0.2 && dx * attackDir < 1.2) {
            const dy = pos[1] - def.quad.pos[1];
            const distYZ = Math.hypot(dy, pos[2] - def.quad.pos[2]);
            if (distYZ < 0.75) {
              avoidY += (dy >= 0 ? 1 : -1) * 0.65;
            }
          }
        }
        targetPos = [oppGoalX - attackDir * 0.4, clamp(avoidY, -maxY, maxY), clamp(avoidZ, 0.9, 2.5)];
      } else if (Math.abs(pos[1]) > 0.24 || Math.abs(pos[2] - arena.goalHeight) > 0.22) {
        // 先對準球門內圈入口
        targetPos = [oppGoalX - attackDir * 0.45, 0.0, arena.goalHeight];
        speedFactor = 0.82;
      } else {
        // 已對準圓框：直線衝刺過框
        targetPos = [oppGoalX + attackDir * 0.5, 0.0, arena.goalHeight];
        speedFactor = 1.0;
      }
    } else if (drone.subRole === "goalie") {
      // 門將：守在己方球門前 0.32m 位置，追蹤敵方攻擊手 (y, z) 封阻射門路線
      const guardX = ownGoalX + attackDir * 0.32;
      let guardY = 0.0;
      let guardZ = arena.goalHeight;
      if (enemyStriker) {
        guardY = clamp(enemyStriker.quad.pos[1] * 0.55, -0.35, 0.35);
        guardZ = clamp(enemyStriker.quad.pos[2], arena.goalHeight - 0.28, arena.goalHeight + 0.28);
      }
      targetPos = [guardX, guardY, guardZ];
      speedFactor = 0.88;
    } else {
      // 攔截手：預測敵方攻擊手位置並主動迎撞阻擋
      if (enemyStriker) {
        const ep = enemyStriker.quad.pos;
        const ev = enemyStriker.quad.vel;
        const leadT = ag.interceptLead;
        // 若對方剛進入己方半場或朝我方球門前進，積極迎擊；否則在中線附近巡弋
        const predX = ep[0] + ev[0] * leadT;
        const predY = ep[1] + ev[1] * leadT;
        const predZ = ep[2] + ev[2] * leadT;

        const ownHalfCheck = isRed ? predX < 0.8 : predX > -0.8;
        if (ownHalfCheck) {
          targetPos = [
            clamp(predX, ownGoalX + attackDir * 0.35, attackDir * 0.9),
            clamp(predY, -maxY, maxY),
            clamp(predZ, 0.65, 2.5),
          ];
          speedFactor = ag.ramGain;
        } else {
          targetPos = [attackDir * -0.35, clamp(predY * 0.6, -maxY * 0.8, maxY * 0.8), arena.goalHeight];
          speedFactor = 0.72;
        }
      } else {
        targetPos = [attackDir * -0.45, 0.0, 1.55];
      }
    }

    // PD 位置外環轉成世界加速度需求 → 換成機體目前 Yaw 下的 pitch / roll 桿量
    const ex = targetPos[0] - pos[0];
    const ey = targetPos[1] - pos[1];
    const kpPos = 1.85;
    const kdVel = 0.95;

    const axWorld = clamp(kpPos * ex - kdVel * vel[0], -4.5, 4.5);
    const ayWorld = clamp(kpPos * ey - kdVel * vel[1], -4.5, 4.5);

    const [, , yaw] = quatToEuler(drone.quad.q);
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);

    // 轉到機體水平朝向座標：+fwd 對應 +pitch（朝前傾）、+left 對應 -roll（左傾）
    const aFwd = cy * axWorld + sy * ayWorld;
    const aLeft = -sy * axWorld + cy * ayWorld;

    const maxAccel = 4.5;
    const pitchCmd = clamp((aFwd / maxAccel) * speedFactor, -1.0, 1.0);
    const rollCmd = clamp((-aLeft / maxAccel) * speedFactor, -1.0, 1.0);

    // 讓機頭緩慢朝向目標方向或進攻方向
    const desiredYaw = isRed ? 0.0 : Math.PI;
    const yawErr = wrapAngle(desiredYaw - yaw);
    const yawCmd = clamp(yawErr * 0.9, -0.5, 0.5);

    return {
      throttle: 0,
      yaw: yawCmd,
      pitch: pitchCmd,
      roll: rollCmd,
      mode: "angle",
      targetAlt: targetPos[2],
    };
  }
}

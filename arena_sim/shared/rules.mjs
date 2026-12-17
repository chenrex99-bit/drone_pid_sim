/**
 * rules.mjs — 無人機足球 2.0 比賽與單人訓練規則狀態機
 * 支援：
 *  - 1v1 / 2v2 / 3v3 / 5v5 動態席位編制與多場地尺寸縮放
 *  - 地面起始區 3-2-1 倒數起飛（countdown → playing → intermission → finished）
 *  - 整球穿框計分（Full-Ball Passage）與背面穿入警語
 *  - 正規三戰兩勝局分制（每局比分歸零 + 局間休息）
 *  - 4 種單人訓練模式（free / ring_challenge / penalty_fai / penalty_fida / survival）
 */

import { ARENA } from "./presets.mjs";
import { eulerToQuat } from "./physics.mjs";

export function buildSlotDefs(teamSize = 3, arena = ARENA) {
  const n = [1, 2, 3, 5].includes(Number(teamSize)) ? Number(teamSize) : 3;
  const halfL = arena.length * 0.5;
  const halfW = arena.width * 0.5;
  const goalX = arena.goalXOffset;
  const goalH = arena.goalHeight;
  const airZ = Math.min(arena.height - 0.65, Math.max(1.2, goalH * 0.82));
  const startWallMargin = Math.min(0.85, Math.max(0.45, (halfL - goalX) * 0.55));
  const groundX = -(halfL - startWallMargin);

  const templates = {
    1: [
      { idx: 1, role: "striker", subRole: "striker", title: "攻擊手", spawn: [-halfL * 0.34, 0.0, airZ], ground: [groundX, 0.0, 0.1] },
    ],
    2: [
      { idx: 1, role: "striker", subRole: "striker", title: "攻擊手", spawn: [-halfL * 0.33, 0.0, airZ], ground: [groundX, -halfW * 0.25, 0.1] },
      { idx: 2, role: "defender", subRole: "goalie", title: "門將", spawn: [-(goalX - 0.35), 0.0, goalH], ground: [groundX, halfW * 0.25, 0.1] },
    ],
    3: [
      { idx: 1, role: "striker", subRole: "striker", title: "攻擊手", spawn: [-halfL * 0.333, 0.0, airZ], ground: [groundX, 0.0, 0.1] },
      { idx: 2, role: "defender", subRole: "goalie", title: "門將", spawn: [-(goalX - 0.35), 0.0, goalH], ground: [groundX - 0.1, -halfW * 0.38, 0.1] },
      { idx: 3, role: "defender", subRole: "interceptor", title: "攔截手", spawn: [-halfL * 0.267, halfW * 0.5, airZ], ground: [groundX - 0.1, halfW * 0.38, 0.1] },
    ],
    5: [
      { idx: 1, role: "striker", subRole: "striker", title: "攻擊手", spawn: [-halfL * 0.3, 0.0, airZ], ground: [groundX + 0.15, 0.0, 0.1] },
      { idx: 2, role: "defender", subRole: "goalie", title: "門將", spawn: [-(goalX - 0.42), 0.0, goalH], ground: [groundX - 0.12, 0.0, 0.1] },
      { idx: 3, role: "defender", subRole: "interceptor", title: "左攔截手", spawn: [-halfL * 0.24, halfW * 0.44, airZ], ground: [groundX, halfW * 0.45, 0.1] },
      { idx: 4, role: "defender", subRole: "interceptor", title: "右攔截手", spawn: [-halfL * 0.24, -halfW * 0.44, airZ], ground: [groundX, -halfW * 0.45, 0.1] },
      { idx: 5, role: "defender", subRole: "sweeper", title: "自由防守員", spawn: [-halfL * 0.52, halfW * 0.28, airZ], ground: [groundX - 0.15, halfW * 0.22, 0.1] },
    ],
  };

  const base = templates[n];
  const slots = [];
  for (const t of base) {
    slots.push({
      id: `R${t.idx}`,
      team: "red",
      role: t.role,
      subRole: t.subRole,
      label: `紅隊${t.title} (R${t.idx})`,
      spawn: [...t.spawn],
      groundSpawn: [...t.ground],
      yaw: 0,
    });
  }
  for (const t of base) {
    slots.push({
      id: `B${t.idx}`,
      team: "blue",
      role: t.role,
      subRole: t.subRole,
      label: `藍隊${t.title} (B${t.idx})`,
      spawn: [-t.spawn[0], -t.spawn[1], t.spawn[2]],
      groundSpawn: [-t.ground[0], -t.ground[1], t.ground[2]],
      yaw: Math.PI,
    });
  }
  return slots;
}

export const SLOT_DEFS = buildSlotDefs(3, ARENA);

function buildRingCheckpoints(arena) {
  const halfL = arena.length * 0.5;
  const halfW = arena.width * 0.5;
  const gh = arena.goalHeight;
  const minZ = 0.85;
  const maxZ = Math.max(minZ + 0.5, arena.height - 0.6);
  const clampZ = (z) => Math.max(minZ, Math.min(maxZ, z));
  const r = Math.max(0.28, (arena.goalInnerRadius || 0.2) * 1.65);

  return [
    { index: 1, x: -halfL * 0.22, y: 0.0, z: clampZ(gh * 0.8), radius: r },
    { index: 2, x: 0.0, y: halfW * 0.38, z: clampZ(gh * 1.02), radius: r },
    { index: 3, x: halfL * 0.25, y: -halfW * 0.35, z: clampZ(gh * 0.9), radius: r },
    { index: 4, x: arena.goalXOffset * 0.72, y: 0.0, z: clampZ(gh), radius: r },
    { index: 5, x: arena.goalXOffset, y: 0.0, z: clampZ(gh), radius: arena.goalInnerRadius || 0.2 },
  ];
}

export class F9ABRulesEngine {
  constructor(arena, options = {}) {
    this.arena = arena;
    this.practiceMode = Boolean(options.practiceMode ?? true);
    this.teamSize = [1, 2, 3, 5].includes(Number(options.teamSize)) ? Number(options.teamSize) : 3;
    this.slotDefs = options.slotDefs || buildSlotDefs(this.teamSize, arena);
    this.setDuration = Number(options.setDuration ?? arena.setDuration);
    this.totalSets = Number(options.totalSets ?? arena.totalSets);
    this.drillMode = options.drillMode || "free";
    this.skipCountdown =
      options.skipCountdown !== undefined ? Boolean(options.skipCountdown) : this.practiceMode;
    this.resetMatch();
  }

  resetMatch() {
    this.phase = this.skipCountdown ? "playing" : "countdown"; // 'countdown' | 'playing' | 'intermission' | 'finished'
    this.countdown = this.skipCountdown ? 0 : 3.0;
    this.intermissionRemaining = 0;

    this.score = { red: 0, blue: 0 };
    this.totalScore = { red: 0, blue: 0 };
    this.setWins = { red: 0, blue: 0 };
    this.setScores = [];
    this.setNumber = 1;
    this.setTimeRemaining = this.setDuration;
    this.matchTime = 0;

    this.needsRetreat = { red: false, blue: false };
    this.retreatStartTime = { red: null, blue: null };
    this.goalCooldown = 0;
    this.lastEvent = null;
    this.prevX = new Map();
    this.shotCooldown = new Map();
    this.goalPassState = new Map();

    this.initDrillState();
  }

  initDrillState() {
    const rings = buildRingCheckpoints(this.arena);
    const prevBestRing = this.drillState?.bestTimeSec ?? null;
    const prevBestSurv = this.drillState?.bestSurvivedSec ?? 0;

    if (this.drillMode === "ring_challenge") {
      this.drillState = {
        mode: "ring_challenge",
        rings,
        ringsPassed: 0,
        totalRings: rings.length,
        currentRing: { ...rings[0] },
        elapsedSec: 0,
        completed: false,
        bestTimeSec: prevBestRing,
      };
    } else if (this.drillMode === "penalty_fai" || this.drillMode === "penalty_fida") {
      const limit = this.drillMode === "penalty_fida" ? 5.0 : 10.0;
      this.drillState = {
        mode: this.drillMode,
        timeLimit: limit,
        shotTimer: limit,
        attempt: 1,
        goals: 0,
        misses: 0,
        pendingResetTimer: 0,
      };
    } else if (this.drillMode === "survival") {
      this.drillState = {
        mode: "survival",
        survivedSec: 0,
        bestSurvivedSec: prevBestSurv,
        impactsSurvived: 0,
        nextImpactIn: 2.5,
        windVec: [0, 0, 0],
        intensity: 1.0,
        ended: false,
        pendingImpactPulse: null,
      };
    } else {
      this.drillState = { mode: "free" };
    }
  }

  resetSetPositions(drones, options = {}) {
    const onGround =
      options.onGround !== undefined
        ? Boolean(options.onGround)
        : this.phase === "countdown" || !this.skipCountdown;

    this.needsRetreat.red = false;
    this.needsRetreat.blue = false;
    this.retreatStartTime.red = null;
    this.retreatStartTime.blue = null;
    this.goalCooldown = 0.5;
    this.prevX.clear();
    this.goalPassState.clear();

    for (const d of drones) {
      if (d.mode === "off") {
        d.enabled = false;
        continue;
      }
      d.enabled = true;
      d.disabled = false;
      d.invertedTimer = 0;
      const def = this.slotDefs.find((s) => s.id === d.id);
      const airPos = def ? [...def.spawn] : [0, 0, 1.5];
      const groundPos = def
        ? [def.groundSpawn[0], def.groundSpawn[1], Math.max(def.groundSpawn[2], d.radius || 0.1)]
        : [0, 0, d.radius || 0.1];
      const pos = onGround ? groundPos : airPos;
      const yaw = def ? def.yaw : 0;

      d.quad.reset(pos, eulerToQuat(0, 0, yaw));
      d.controller.reset({
        targetAlt: airPos[2],
        armed: d.controller.requireArming ? false : true,
      });
      d.cmdQueue = [];
      const hover = onGround ? 0.0 : (d.quad.m * d.quad.g) / 4.0;
      for (let i = 0; i < d.delaySteps; i++) {
        d.cmdQueue.push([hover, hover, hover, hover]);
      }
      this.prevX.set(d.id, pos[0]);
    }
  }

  step(drones, dt, telemetry) {
    if (this.phase === "finished") return;

    this.matchTime += dt;
    if (this.goalCooldown > 0) this.goalCooldown = Math.max(0, this.goalCooldown - dt);

    // 0. 起始區 3-2-1 倒數與局間休息狀態機
    if (this.phase === "countdown") {
      this.countdown -= dt;
      if (this.countdown <= 0) {
        this.countdown = 0;
        this.phase = "playing";
        this.lastEvent = {
          type: "kickoff",
          time: this.matchTime,
          text: `第 ${this.setNumber} 局哨音響起，全機起飛！`,
        };
      }
      return;
    }

    if (this.phase === "intermission") {
      this.intermissionRemaining -= dt;
      if (this.intermissionRemaining <= 0) {
        this.intermissionRemaining = 0;
        this.setNumber += 1;
        this.score = { red: 0, blue: 0 };
        this.setTimeRemaining = this.setDuration;
        this.phase = this.skipCountdown ? "playing" : "countdown";
        this.countdown = this.skipCountdown ? 0 : 3.0;
        this.resetSetPositions(drones, { onGround: !this.skipCountdown });
        this.lastEvent = {
          type: "set_start",
          time: this.matchTime,
          text: `第 ${this.setNumber} 局準備起飛`,
        };
      }
      return;
    }

    // 1. 比賽計時與三戰兩勝換局
    if (!this.practiceMode) {
      this.setTimeRemaining -= dt;
      if (this.setTimeRemaining <= 0) {
        this.setTimeRemaining = 0;
        this.setScores.push({
          set: this.setNumber,
          red: this.score.red,
          blue: this.score.blue,
        });
        this.totalScore.red += this.score.red;
        this.totalScore.blue += this.score.blue;
        if (this.score.red > this.score.blue) this.setWins.red += 1;
        else if (this.score.blue > this.score.red) this.setWins.blue += 1;

        const neededWins = Math.ceil(this.totalSets / 2);
        const matchWon = this.setWins.red >= neededWins || this.setWins.blue >= neededWins;
        if (matchWon || this.setNumber >= this.totalSets) {
          this.phase = "finished";
          const winnerText =
            this.setWins.red > this.setWins.blue
              ? "紅隊贏得比賽！"
              : this.setWins.blue > this.setWins.red
              ? "藍隊贏得比賽！"
              : "雙方戰成平手！";
          this.lastEvent = {
            type: "match_end",
            time: this.matchTime,
            text: `比賽結束（${this.setWins.red}:${this.setWins.blue} 局）— ${winnerText}`,
          };
          return;
        }

        this.phase = "intermission";
        this.intermissionRemaining = 5.0;
        this.lastEvent = {
          type: "set_end",
          time: this.matchTime,
          text: `第 ${this.setNumber} 局結束 (${this.score.red}:${this.score.blue})，進入 5 秒局間休息`,
        };
        return;
      }
    }

    // 2. 翻覆失能 / 練習模式自動復位 / 生存測試結束判定
    for (const d of drones) {
      if (!d.enabled || d.disabled) continue;
      if (d.controller.requireArming && !d.controller.armed) {
        d.invertedTimer = 0;
        continue;
      }

      const rzz = d.quad.R[2][2];
      const groundFloor = (d.radius || 0.1) + 0.18;
      const isInverted = rzz < -0.25 || (rzz < 0.25 && d.quad.pos[2] < groundFloor);
      if (isInverted) {
        d.invertedTimer += dt;
        const limit = this.drillMode === "survival" ? 1.2 : this.practiceMode ? 3.0 : 1.5;
        if (d.invertedTimer >= limit) {
          if (telemetry) telemetry.recordFlip(d.id);
          if (this.drillMode === "survival" && d.mode === "human") {
            const ds = this.drillState;
            if (!ds.ended) {
              ds.ended = true;
              ds.bestSurvivedSec = Math.max(ds.bestSurvivedSec || 0, ds.survivedSec);
              this.lastEvent = {
                type: "drill_fail",
                time: this.matchTime,
                text: `生存測試結束！撐過 ${ds.survivedSec.toFixed(1)} 秒 / 扛住 ${ds.impactsSurvived} 次撞擊`,
              };
            }
            const def = this.slotDefs.find((s) => s.id === d.id);
            const yaw = def ? def.yaw : 0;
            const recZ = Math.min(this.arena.height - 0.5, 1.5);
            d.quad.reset([0, 0, recZ], eulerToQuat(0, 0, yaw));
            d.controller.reset({ targetAlt: recZ, armed: true });
            d.invertedTimer = 0;
            ds.survivedSec = 0;
            ds.impactsSurvived = 0;
            ds.nextImpactIn = 2.5;
            ds.intensity = 1.0;
            ds.ended = false;
          } else if (this.practiceMode) {
            const def = this.slotDefs.find((s) => s.id === d.id);
            const yaw = def ? def.yaw : 0;
            const recZ = Math.min(this.arena.height - 0.5, this.arena.goalHeight * 0.82);
            d.quad.reset([d.quad.pos[0], d.quad.pos[1], recZ], eulerToQuat(0, 0, yaw));
            d.controller.reset({ targetAlt: recZ, armed: true });
            d.invertedTimer = 0;
            this.lastEvent = { type: "auto_recover", time: this.matchTime, text: `${d.id} 練習自動復位` };
          } else {
            d.disabled = true;
            d.enabled = false;
            this.lastEvent = { type: "disabled", time: this.matchTime, text: `${d.id} 翻覆失能` };
          }
        }
      } else {
        d.invertedTimer = 0;
      }
    }

    // 3. 進球（整球穿框判定）與進球後退回中線
    const innerBaseR = this.arena.goalInnerRadius ?? (this.arena.goalRadius - this.arena.goalTubeRadius);
    const depthHalf = (this.arena.goalDepth ?? 0.1) * 0.5;

    for (const d of drones) {
      if (!d.enabled || d.disabled) continue;
      const xCurr = d.quad.pos[0];
      const xPrev = this.prevX.has(d.id) ? this.prevX.get(d.id) : xCurr;
      this.prevX.set(d.id, xCurr);

      if (d.role !== "striker") continue;

      const sc = (this.shotCooldown.get(d.id) || 0) - dt;
      this.shotCooldown.set(d.id, Math.max(0, sc));

      const attackDir = d.team === "red" ? 1 : -1;
      const targetGoalX = attackDir * this.arena.goalXOffset;
      const distInRing = Math.hypot(d.quad.pos[1], d.quad.pos[2] - this.arena.goalHeight);
      const innerGoalR = Math.max(0.03, innerBaseR - (d.radius || 0.1) * 0.15);

      if (
        Math.abs(xCurr - targetGoalX) < 0.65 &&
        Math.hypot(d.quad.pos[1], d.quad.pos[2] - this.arena.goalHeight) < innerBaseR + 0.35
      ) {
        if ((this.shotCooldown.get(d.id) || 0) <= 0) {
          if (telemetry) telemetry.recordShot(d.id);
          this.shotCooldown.set(d.id, 2.5);
        }
      }

      const signedCurr = (xCurr - targetGoalX) * attackDir;
      const signedPrev = (xPrev - targetGoalX) * attackDir;
      const frontThreshold = -depthHalf;
      const exitThreshold = depthHalf + (d.radius || 0.1) * 0.85;

      let pass = this.goalPassState.get(d.id) || { active: false, side: null };

      if (distInRing < innerGoalR) {
        if (signedPrev <= frontThreshold && signedCurr > frontThreshold) {
          pass = { active: true, side: "front" };
        } else if (signedPrev >= exitThreshold && signedCurr < exitThreshold) {
          pass = { active: true, side: "back" };
          this.lastEvent = {
            type: "back_entry_warn",
            team: d.team,
            droneId: d.id,
            time: this.matchTime,
            text: `⚠️ ${d.id} 由背面穿入球門，請從正面進攻方向穿框才計分`,
          };
        }

        if (pass.active && pass.side === "front" && signedCurr >= exitThreshold) {
          pass = { active: false, side: null };
          const team = d.team;
          if (!this.needsRetreat[team] && this.goalCooldown <= 0) {
            this.score[team] += 1;
            const isPenalty = this.drillMode === "penalty_fai" || this.drillMode === "penalty_fida";
            if (!isPenalty) {
              this.needsRetreat[team] = true;
              this.retreatStartTime[team] = this.matchTime;
            }
            this.goalCooldown = 1.2;
            if (telemetry) telemetry.recordGoal(d.id, team, this.matchTime);
            const prefix = team === "red" ? "🔴 紅隊" : "🔵 藍隊";
            this.lastEvent = {
              type: "goal",
              team,
              scorer: d.id,
              time: this.matchTime,
              text: isPenalty
                ? `🎯 罰球命中！${prefix} ${d.id} 破門得分`
                : `${prefix} ${d.id} 整球穿框進球！${team === "red" ? "紅隊" : "藍隊"}請退回中線`,
            };

            if (isPenalty && this.drillState) {
              this.drillState.goals += 1;
              this.drillState.attempt += 1;
              this.drillState.shotTimer = this.drillState.timeLimit;
              this.resetSetPositions(drones, { onGround: false });
            }
          }
        }
      } else if (
        distInRing > innerBaseR + 0.12 ||
        signedCurr < frontThreshold - (d.radius || 0.1) * 1.5 ||
        signedCurr > exitThreshold + (d.radius || 0.1) * 1.5
      ) {
        pass = { active: false, side: null };
      }

      this.goalPassState.set(d.id, pass);
    }

    // 4. 檢查越位隊伍是否已全隊退回自己半場
    if (this.needsRetreat.red) {
      const redActive = drones.filter((d) => d.team === "red" && d.enabled && !d.disabled);
      if (redActive.length > 0 && redActive.every((d) => d.quad.pos[0] < -0.05)) {
        this.needsRetreat.red = false;
        const dur = this.matchTime - (this.retreatStartTime.red ?? this.matchTime);
        if (telemetry) telemetry.recordRetreat("red", dur);
        this.lastEvent = {
          type: "retreat_done",
          team: "red",
          time: this.matchTime,
          text: `🔴 紅隊完成退回中線 (${dur.toFixed(1)}s)`,
        };
      }
    }
    if (this.needsRetreat.blue) {
      const blueActive = drones.filter((d) => d.team === "blue" && d.enabled && !d.disabled);
      if (blueActive.length > 0 && blueActive.every((d) => d.quad.pos[0] > 0.05)) {
        this.needsRetreat.blue = false;
        const dur = this.matchTime - (this.retreatStartTime.blue ?? this.matchTime);
        if (telemetry) telemetry.recordRetreat("blue", dur);
        this.lastEvent = {
          type: "retreat_done",
          team: "blue",
          time: this.matchTime,
          text: `🔵 藍隊完成退回中線 (${dur.toFixed(1)}s)`,
        };
      }
    }

    // 5. 單人練習關卡推進
    this.stepDrill(drones, dt);
  }

  stepDrill(drones, dt) {
    const ds = this.drillState;
    if (!ds || ds.mode === "free") return;

    const player = drones.find((d) => d.mode === "human" && d.enabled) || drones.find((d) => d.enabled);
    if (!player) return;

    if (ds.mode === "ring_challenge") {
      if (!ds.completed) {
        ds.elapsedSec += dt;
        const ring = ds.currentRing;
        if (ring) {
          const dist = Math.hypot(
            player.quad.pos[0] - ring.x,
            player.quad.pos[1] - ring.y,
            player.quad.pos[2] - ring.z
          );
          if (dist <= ring.radius + (player.radius || 0.1) * 0.4) {
            ds.ringsPassed += 1;
            if (ds.ringsPassed >= ds.totalRings) {
              ds.completed = true;
              ds.currentRing = null;
              ds.bestTimeSec =
                ds.bestTimeSec === null ? ds.elapsedSec : Math.min(ds.bestTimeSec, ds.elapsedSec);
              this.lastEvent = {
                type: "drill_complete",
                time: this.matchTime,
                text: `🏆 連續穿環挑戰完成！耗時 ${ds.elapsedSec.toFixed(2)} 秒`,
              };
            } else {
              ds.currentRing = { ...ds.rings[ds.ringsPassed] };
              this.lastEvent = {
                type: "ring_pass",
                time: this.matchTime,
                text: `⭕ 通過第 ${ds.ringsPassed}/${ds.totalRings} 環！`,
              };
            }
          }
        }
      }
    } else if (ds.mode === "penalty_fai" || ds.mode === "penalty_fida") {
      ds.shotTimer -= dt;
      if (ds.shotTimer <= 0) {
        ds.misses += 1;
        ds.attempt += 1;
        ds.shotTimer = ds.timeLimit;
        this.resetSetPositions(drones, { onGround: false });
        this.lastEvent = {
          type: "penalty_timeout",
          time: this.matchTime,
          text: `⏱️ 罰球超時未進！進入第 ${ds.attempt} 次射門機會`,
        };
      }
    } else if (ds.mode === "survival") {
      ds.survivedSec += dt;
      ds.intensity = Math.min(2.6, 1.0 + ds.survivedSec * 0.045);
      const windY = Math.sin(this.matchTime * 0.85) * 2.2 * ds.intensity;
      const windX = Math.cos(this.matchTime * 0.45) * 0.9 * ds.intensity;
      ds.windVec = [windX, windY, 0];

      ds.nextImpactIn -= dt;
      if (ds.nextImpactIn <= 0) {
        ds.impactsSurvived += 1;
        const interval = Math.max(1.3, 2.8 - ds.survivedSec * 0.03);
        ds.nextImpactIn = interval;
        const sideSign = ds.impactsSurvived % 2 === 0 ? 1 : -1;
        ds.pendingImpactPulse = {
          droneId: player.id,
          deltaOmega: [sideSign * 5.2 * ds.intensity, 2.1 * ds.intensity, sideSign * 1.4],
          deltaVel: [0.6 * sideSign, -1.8 * sideSign * ds.intensity, 0.35],
        };
      }
    }
  }
}

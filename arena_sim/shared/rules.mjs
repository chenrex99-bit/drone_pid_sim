/**
 * rules.mjs — FAI F9A-B 3v3 無人機足球比賽規則狀態機
 * 包含：1 攻擊手 + 2 防守手編制、僅攻擊手進球有效、進球後全隊退回中線重置（越位判定）、
 * 3 局 × 3 分鐘計時、翻覆失能判定，以及練習模式（無限時間＋3秒自動復位）。
 */

import { eulerToQuat } from "./physics.mjs";

export const SLOT_DEFS = [
  { id: "R1", team: "red", role: "striker", subRole: "striker", label: "紅隊攻擊手 (R1)", spawn: [-1.6, 0.0, 1.5], yaw: 0 },
  { id: "R2", team: "red", role: "defender", subRole: "goalie", label: "紅隊門將 (R2)", spawn: [-2.75, 0.0, 1.8], yaw: 0 },
  { id: "R3", team: "red", role: "defender", subRole: "interceptor", label: "紅隊攔截手 (R3)", spawn: [-1.1, 1.25, 1.5], yaw: 0 },
  { id: "B1", team: "blue", role: "striker", subRole: "striker", label: "藍隊攻擊手 (B1)", spawn: [1.6, 0.0, 1.5], yaw: Math.PI },
  { id: "B2", team: "blue", role: "defender", subRole: "goalie", label: "藍隊門將 (B2)", spawn: [2.75, 0.0, 1.8], yaw: Math.PI },
  { id: "B3", team: "blue", role: "defender", subRole: "interceptor", label: "藍隊攔截手 (B3)", spawn: [1.1, -1.25, 1.5], yaw: Math.PI },
];

export class F9ABRulesEngine {
  constructor(arena, options = {}) {
    this.arena = arena;
    this.practiceMode = Boolean(options.practiceMode ?? true);
    this.setDuration = Number(options.setDuration ?? arena.setDuration);
    this.totalSets = Number(options.totalSets ?? arena.totalSets);
    this.resetMatch();
  }

  resetMatch() {
    this.phase = "playing"; // 'playing' | 'finished'
    this.score = { red: 0, blue: 0 };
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
  }

  resetSetPositions(drones) {
    this.needsRetreat.red = false;
    this.needsRetreat.blue = false;
    this.retreatStartTime.red = null;
    this.retreatStartTime.blue = null;
    this.goalCooldown = 0.5;
    this.prevX.clear();
    for (const d of drones) {
      if (d.mode === "off") {
        d.enabled = false;
        continue;
      }
      d.enabled = true;
      d.disabled = false;
      d.invertedTimer = 0;
      const def = SLOT_DEFS.find((s) => s.id === d.id);
      const pos = def ? [...def.spawn] : [0, 0, 1.5];
      const yaw = def ? def.yaw : 0;
      d.quad.reset(pos, eulerToQuat(0, 0, yaw));
      d.controller.reset();
      d.controller.targetAlt = pos[2];
      d.cmdQueue = [];
      const hover = (d.quad.m * d.quad.g) / 4.0;
      for (let i = 0; i < d.delaySteps; i++) {
        d.cmdQueue.push([hover, hover, hover, hover]);
      }
      this.prevX.set(d.id, pos[0]);
    }
  }

  step(drones, dt, telemetry) {
    if (this.phase !== "playing") return;

    this.matchTime += dt;
    if (this.goalCooldown > 0) this.goalCooldown = Math.max(0, this.goalCooldown - dt);

    // 1. 比賽計時與換局
    if (!this.practiceMode) {
      this.setTimeRemaining -= dt;
      if (this.setTimeRemaining <= 0) {
        this.setScores.push({ set: this.setNumber, red: this.score.red, blue: this.score.blue });
        if (this.setNumber >= this.totalSets) {
          this.setTimeRemaining = 0;
          this.phase = "finished";
          this.lastEvent = { type: "match_end", time: this.matchTime, text: "三局比賽結束！" };
          return;
        }
        this.setNumber += 1;
        this.setTimeRemaining = this.setDuration;
        this.resetSetPositions(drones);
        this.lastEvent = { type: "set_start", time: this.matchTime, text: `第 ${this.setNumber} 局開始` };
        return;
      }
    }

    // 2. 翻覆失能 / 練習模式 3 秒自動復位
    for (const d of drones) {
      if (!d.enabled || d.disabled) continue;
      const rzz = d.quad.R[2][2];
      const isInverted = rzz < -0.25 || (rzz < 0.25 && d.quad.pos[2] < 0.28);
      if (isInverted) {
        d.invertedTimer += dt;
        const limit = this.practiceMode ? 3.0 : 1.5;
        if (d.invertedTimer >= limit) {
          if (telemetry) telemetry.recordFlip(d.id);
          if (this.practiceMode) {
            const def = SLOT_DEFS.find((s) => s.id === d.id);
            const yaw = def ? def.yaw : 0;
            d.quad.reset([d.quad.pos[0], d.quad.pos[1], 1.5], eulerToQuat(0, 0, yaw));
            d.controller.reset();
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

    // 3. 進球與進球後退回中線（越位重置）判定
    for (const d of drones) {
      if (!d.enabled || d.disabled) continue;
      const xCurr = d.quad.pos[0];
      const xPrev = this.prevX.has(d.id) ? this.prevX.get(d.id) : xCurr;
      this.prevX.set(d.id, xCurr);

      if (d.role !== "striker") continue;

      const sc = (this.shotCooldown.get(d.id) || 0) - dt;
      this.shotCooldown.set(d.id, Math.max(0, sc));

      const distInRing = Math.hypot(d.quad.pos[1], d.quad.pos[2] - this.arena.goalHeight);
      const innerGoalR = this.arena.goalRadius - 0.015;

      // 射門嘗試統計：進入對方門前 0.9m 內且朝球門前進
      const targetGoalX = d.team === "red" ? this.arena.goalXOffset : -this.arena.goalXOffset;
      if (Math.abs(xCurr - targetGoalX) < 0.65 && Math.hypot(d.quad.pos[1], d.quad.pos[2] - this.arena.goalHeight) < 0.55) {
        if ((this.shotCooldown.get(d.id) || 0) <= 0) {
          if (telemetry) telemetry.recordShot(d.id);
          this.shotCooldown.set(d.id, 2.5);
        }
      }

      if (d.team === "red" && xPrev < this.arena.goalXOffset && xCurr >= this.arena.goalXOffset && distInRing < innerGoalR) {
        if (!this.needsRetreat.red && this.goalCooldown <= 0) {
          this.score.red += 1;
          this.needsRetreat.red = true;
          this.retreatStartTime.red = this.matchTime;
          this.goalCooldown = 1.2;
          if (telemetry) telemetry.recordGoal(d.id, "red", this.matchTime);
          this.lastEvent = { type: "goal", team: "red", scorer: d.id, time: this.matchTime, text: `🔴 紅隊 ${d.id} 進球！紅隊請退回中線` };
        }
      } else if (d.team === "blue" && xPrev > -this.arena.goalXOffset && xCurr <= -this.arena.goalXOffset && distInRing < innerGoalR) {
        if (!this.needsRetreat.blue && this.goalCooldown <= 0) {
          this.score.blue += 1;
          this.needsRetreat.blue = true;
          this.retreatStartTime.blue = this.matchTime;
          this.goalCooldown = 1.2;
          if (telemetry) telemetry.recordGoal(d.id, "blue", this.matchTime);
          this.lastEvent = { type: "goal", team: "blue", scorer: d.id, time: this.matchTime, text: `🔵 藍隊 ${d.id} 進球！藍隊請退回中線` };
        }
      }
    }

    // 4. 檢查越位隊伍是否已全隊退回自己半場（x = 0 後方）
    if (this.needsRetreat.red) {
      const redActive = drones.filter((d) => d.team === "red" && d.enabled && !d.disabled);
      if (redActive.length > 0 && redActive.every((d) => d.quad.pos[0] < -0.05)) {
        this.needsRetreat.red = false;
        const dur = this.matchTime - (this.retreatStartTime.red ?? this.matchTime);
        if (telemetry) telemetry.recordRetreat("red", dur);
        this.lastEvent = { type: "retreat_done", team: "red", time: this.matchTime, text: `🔴 紅隊完成退回中線 (${dur.toFixed(1)}s)` };
      }
    }
    if (this.needsRetreat.blue) {
      const blueActive = drones.filter((d) => d.team === "blue" && d.enabled && !d.disabled);
      if (blueActive.length > 0 && blueActive.every((d) => d.quad.pos[0] > 0.05)) {
        this.needsRetreat.blue = false;
        const dur = this.matchTime - (this.retreatStartTime.blue ?? this.matchTime);
        if (telemetry) telemetry.recordRetreat("blue", dur);
        this.lastEvent = { type: "retreat_done", team: "blue", time: this.matchTime, text: `🔵 藍隊完成退回中線 (${dur.toFixed(1)}s)` };
      }
    }
  }
}

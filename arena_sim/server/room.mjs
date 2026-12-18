/**
 * room.mjs — 多人連線房間狀態機（明確區分 lobby 準備室 vs playing 賽場）
 * 加入/離開/切觀戰不再重置進行中的比賽比分；支援場地、場館、編制與機種同步。
 */

import { ArenaMatchEngine } from "../shared/engine.mjs";
import { buildSlotDefs } from "../shared/rules.mjs";
import {
  ARENA_CATALOG,
  VENUE_THEMES,
  getAllowedPidPresetsForArena,
  resolveArenaConfig,
  resolveDroneSpec,
  resolvePidConfig,
  sanitizeDroneForArena,
} from "../shared/presets.mjs";

export class GameRoom {
  constructor(code, hostClient, onEmpty = null) {
    this.code = code;
    this.hostId = hostClient.id;
    this.onEmpty = typeof onEmpty === "function" ? onEmpty : () => {};
    this.clients = new Map();
    this.state = "lobby"; // 'lobby' | 'playing'
    this.settings = {
      arenaId: "fai_f9ab",
      venueTheme: "gymnasium",
      teamSize: 3,
      ruleMode: "match3x3", // 'practice' | 'match3x3' | 'match1x1'
      aiAggression: "medium",
    };
    this.slots = this._buildSlots([]);
    this.engine = null;
  }

  _buildSlots(prevSlots = []) {
    const arena = resolveArenaConfig(this.settings.arenaId);
    const defs = buildSlotDefs(this.settings.teamSize, arena);
    const prevById = new Map(prevSlots.map((s) => [s.id, s]));
    const allowedPids = getAllowedPidPresetsForArena(this.settings.arenaId);

    return defs.map((def) => {
      const prev = prevById.get(def.id);
      if (prev) {
        const cleanSpec = sanitizeDroneForArena(prev.droneType, this.settings.arenaId);
        const cleanPid = allowedPids.includes(prev.pidPreset)
          ? prev.pidPreset
          : cleanSpec.defaultPidPreset;
        return {
          ...prev,
          droneType: cleanSpec.id,
          pidPreset: cleanPid,
          pidOverrides: cleanPid === prev.pidPreset ? prev.pidOverrides : null,
          team: def.team,
          role: def.role,
          subRole: def.subRole,
          label: def.label,
        };
      }
      const recSpec = sanitizeDroneForArena(arena.recommendedDrone, this.settings.arenaId);
      const defaultRed = allowedPids.includes("C_手動調參+抗積分飽和")
        ? "C_手動調參+抗積分飽和"
        : recSpec.defaultPidPreset;
      const defaultBlue = allowedPids.includes("B_手動調參")
        ? "B_手動調參"
        : recSpec.defaultPidPreset;
      return {
        id: def.id,
        team: def.team,
        role: def.role,
        subRole: def.subRole,
        label: def.label,
        mode: "ai", // 'human' | 'ai' | 'off'
        clientId: null,
        playerName: null,
        droneType: recSpec.id,
        pidPreset: def.team === "red" ? defaultRed : defaultBlue,
        pidOverrides: null,
      };
    });
  }

  _createEngine() {
    const rule = this.settings.ruleMode || "match3x3";
    const practiceMode = rule === "practice";
    const setDuration = rule === "match1x1" ? 60 : 180;
    const totalSets = rule === "match1x1" ? 1 : 3;

    this.engine = new ArenaMatchEngine({
      arenaId: this.settings.arenaId,
      venueTheme: this.settings.venueTheme,
      teamSize: this.settings.teamSize,
      practiceMode,
      skipCountdown: practiceMode,
      setDuration,
      totalSets,
      aiAggression: this.settings.aiAggression || "medium",
      seed: Date.now() & 0xfffffff,
      slots: this.slots.map((s) => ({
        id: s.id,
        mode: s.clientId ? "human" : s.mode,
        playerName: s.playerName || (s.mode === "ai" ? `AI-${s.id}` : s.id),
        droneType: s.droneType,
        pidPreset: s.pidPreset,
        pidOverrides: s.pidOverrides,
      })),
    });
  }

  addClient(client) {
    this.clients.set(client.id, client);
    client.roomCode = this.code;

    if (this.state === "lobby") {
      // 準備室階段自動補入第一個空位
      const free = this.slots.find((s) => !s.clientId && s.mode !== "off");
      if (free) {
        free.clientId = client.id;
        free.playerName = client.nickname;
        free.mode = "human";
      }
    }
    // playing 階段新加入者以觀戰 (SPEC) 身分進入，不洗掉進行中比賽
    this.broadcastRoomState();
    if (this.state === "playing" && this.engine && client.ws?.readyState === 1) {
      client.ws.send(JSON.stringify({ type: "snapshot", snapshot: this.engine.getSnapshot() }));
    }
  }

  removeClient(clientId) {
    this.clients.delete(clientId);
    for (const s of this.slots) {
      if (s.clientId === clientId) {
        s.clientId = null;
        s.playerName = null;
        s.mode = "ai";
        if (this.state === "playing" && this.engine) {
          const d = this.engine.drones.find((x) => x.id === s.id);
          if (d) {
            d.mode = "ai";
            d.playerName = `AI-${d.id}`;
          }
        }
      }
    }

    if (this.clients.size === 0) {
      this.engine = null;
      this.onEmpty(this.code);
      return;
    }

    if (this.hostId === clientId) {
      this.hostId = this.clients.keys().next().value;
    }
    this.broadcastRoomState();
  }

  claimSlot(client, slotId) {
    if (slotId !== "SPEC") {
      const target = this.slots.find((s) => s.id === slotId);
      if (!target || target.clientId) return;
      if (this.state === "playing" && target.mode === "off") return;
    }

    for (const s of this.slots) {
      if (s.clientId === client.id) {
        s.clientId = null;
        s.playerName = null;
        s.mode = "ai";
        if (this.state === "playing" && this.engine) {
          const d = this.engine.drones.find((x) => x.id === s.id);
          if (d) {
            d.mode = "ai";
            d.playerName = `AI-${d.id}`;
          }
        }
      }
    }

    if (slotId !== "SPEC") {
      const target = this.slots.find((s) => s.id === slotId);
      target.clientId = client.id;
      target.playerName = client.nickname;
      target.mode = "human";
      if (this.state === "playing" && this.engine) {
        const d = this.engine.drones.find((x) => x.id === target.id);
        if (d) {
          d.mode = "human";
          d.playerName = client.nickname;
        }
      }
    }
    this.broadcastRoomState();
  }

  setSlotConfig(client, msg) {
    const target = this.slots.find((s) => s.id === msg.slotId);
    if (!target) return;
    if (target.clientId && target.clientId !== client.id && this.hostId !== client.id) return;

    if (msg.droneType && this.state === "lobby") {
      const spec = sanitizeDroneForArena(msg.droneType, this.settings.arenaId);
      target.droneType = spec.id;
      if (!msg.pidPreset) {
        target.pidPreset = spec.defaultPidPreset;
        target.pidOverrides = null;
      }
    }
    if (msg.pidPreset) {
      const allowedPids = getAllowedPidPresetsForArena(this.settings.arenaId);
      if (allowedPids.includes(msg.pidPreset)) {
        target.pidPreset = msg.pidPreset;
        target.pidOverrides = null;
      }
    }
    if (!target.clientId && (msg.mode === "ai" || msg.mode === "off") && this.hostId === client.id && this.state === "lobby") {
      target.mode = msg.mode;
    }

    if (this.state === "playing" && this.engine) {
      const d = this.engine.drones.find((x) => x.id === target.id);
      if (d) {
        const merged = resolvePidConfig(target.pidPreset, target.pidOverrides);
        merged.quadKey = d.pid.quadKey;
        d.pid = merged;
        d.controller.pid = merged;
      }
    }
    this.broadcastRoomState();
  }

  updateSettings(client, patch = {}) {
    if (client.id !== this.hostId || this.state !== "lobby") return;

    const prevArena = this.settings.arenaId;
    const prevSize = this.settings.teamSize;

    if (patch.arenaId && ARENA_CATALOG[patch.arenaId]) {
      this.settings.arenaId = patch.arenaId;
    }
    if (patch.venueTheme && VENUE_THEMES[patch.venueTheme]) {
      this.settings.venueTheme = patch.venueTheme;
    }
    if ([1, 2, 3, 5].includes(Number(patch.teamSize))) {
      this.settings.teamSize = Number(patch.teamSize);
    }
    if (["practice", "match3x3", "match1x1"].includes(patch.ruleMode)) {
      this.settings.ruleMode = patch.ruleMode;
    }
    if (["low", "medium", "high"].includes(patch.aiAggression)) {
      this.settings.aiAggression = patch.aiAggression;
    }

    if (this.settings.arenaId !== prevArena || this.settings.teamSize !== prevSize) {
      this.slots = this._buildSlots(this.slots);
    }
    this.broadcastRoomState();
  }

  updatePlayerPid(client, msg) {
    const target = this.slots.find((s) => s.clientId === client.id);
    if (!target) return;
    target.pidPreset = msg.pidPreset || target.pidPreset;
    target.pidOverrides = msg.pidOverrides || null;
    if (this.engine) {
      const d = this.engine.drones.find((x) => x.id === target.id);
      if (d) {
        const merged = resolvePidConfig(target.pidPreset, target.pidOverrides);
        merged.quadKey = d.pid.quadKey;
        d.pid = merged;
        d.controller.pid = merged;
      }
    }
  }

  startMatch(client) {
    if (client.id !== this.hostId) return;
    this._createEngine();
    this.state = "playing";
    this.broadcastRoomState();
    this.broadcast({ type: "snapshot", snapshot: this.engine.getSnapshot() });
  }

  returnToLobby(client) {
    if (client.id !== this.hostId) return;
    this.state = "lobby";
    this.engine = null;
    this.broadcastRoomState();
  }

  getRoomStatePayload() {
    return {
      type: "room_state",
      roomCode: this.code,
      hostId: this.hostId,
      state: this.state,
      settings: { ...this.settings },
      players: Array.from(this.clients.values()).map((c) => ({ id: c.id, nickname: c.nickname })),
      slots: this.slots,
    };
  }

  broadcast(obj) {
    const payload = JSON.stringify(obj);
    for (const c of this.clients.values()) {
      if (c.ws?.readyState === 1) c.ws.send(payload);
    }
  }

  broadcastRoomState() {
    this.broadcast(this.getRoomStatePayload());
  }

  stepAndBroadcast(dtSec) {
    if (this.state !== "playing" || !this.engine || this.clients.size === 0) return;
    this.engine.advance(dtSec);
    this.broadcast({ type: "snapshot", snapshot: this.engine.getSnapshot() });
  }
}

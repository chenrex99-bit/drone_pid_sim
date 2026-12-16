/**
 * index.mjs — Node.js WebSocket 權威多人房間伺服器與靜態網頁服務
 * 共用 ../shared/engine.mjs 進行 1000 Hz 物理演算與 60 Hz 狀態廣播。
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

import { ArenaMatchEngine } from "../shared/engine.mjs";
import { SLOT_DEFS } from "../shared/rules.mjs";
import { resolvePidConfig } from "../shared/presets.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "../web");
const SHARED_ROOT = path.resolve(__dirname, "../shared");
const PORT = Number(process.env.PORT || 3000);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

// ---------------- HTTP 靜態服務（支援獨立啟動或 Nginx 反代） ----------------
const server = http.createServer((req, res) => {
  const urlPath = (req.url || "/").split("?")[0];

  if (urlPath === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
    return;
  }

  let targetFile = null;
  if (urlPath.startsWith("/shared/")) {
    const rel = path.normalize(urlPath.slice("/shared/".length)).replace(/^(\.\.(\/|\\|$))+/, "");
    targetFile = path.join(SHARED_ROOT, rel);
  } else {
    const clean = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
    const rel = path.normalize(clean).replace(/^(\.\.(\/|\\|$))+/, "");
    targetFile = path.join(WEB_ROOT, rel);
  }

  if (!targetFile || (!targetFile.startsWith(WEB_ROOT) && !targetFile.startsWith(SHARED_ROOT))) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.readFile(targetFile, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    const ext = path.extname(targetFile);
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    res.end(data);
  });
});

// ---------------- 多人房間管理 ----------------
const rooms = new Map();

function makeRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? makeRoomCode() : code;
}

class GameRoom {
  constructor(code, hostClient) {
    this.code = code;
    this.hostId = hostClient.id;
    this.clients = new Map();
    this.slots = SLOT_DEFS.map((def) => ({
      id: def.id,
      team: def.team,
      role: def.role,
      mode: "ai", // 'human' | 'ai' | 'off'
      clientId: null,
      playerName: null,
      pidPreset: def.team === "red" ? "C_手動調參+抗積分飽和" : "B_手動調參",
      pidOverrides: null,
    }));
    this.engine = null;
    this.rebuildEngine();
  }

  rebuildEngine() {
    this.engine = new ArenaMatchEngine({
      slots: this.slots.map((s) => ({
        id: s.id,
        mode: s.clientId ? "human" : s.mode,
        playerName: s.playerName || (s.mode === "ai" ? `AI-${s.id}` : s.id),
        pidPreset: s.pidPreset,
        pidOverrides: s.pidOverrides,
      })),
      practiceMode: false,
      setDuration: 180,
      totalSets: 3,
      aiAggression: "medium",
      seed: Date.now() & 0xfffffff,
    });
  }

  addClient(client) {
    this.clients.set(client.id, client);
    client.roomCode = this.code;
    // 自動分配第一個沒人坐的席位
    const free = this.slots.find((s) => !s.clientId && s.mode !== "off");
    if (free) {
      free.clientId = client.id;
      free.playerName = client.nickname;
      free.mode = "human";
    }
    this.rebuildEngine();
    this.broadcastRoomState();
  }

  removeClient(clientId) {
    this.clients.delete(clientId);
    for (const s of this.slots) {
      if (s.clientId === clientId) {
        s.clientId = null;
        s.playerName = null;
        s.mode = "ai";
      }
    }
    if (this.clients.size === 0) {
      rooms.delete(this.code);
      return;
    }
    if (this.hostId === clientId) {
      this.hostId = this.clients.keys().next().value;
    }
    this.rebuildEngine();
    this.broadcastRoomState();
  }

  claimSlot(client, slotId) {
    for (const s of this.slots) {
      if (s.clientId === client.id) {
        s.clientId = null;
        s.playerName = null;
        s.mode = "ai";
      }
    }
    if (slotId !== "SPEC") {
      const target = this.slots.find((s) => s.id === slotId);
      if (!target || target.clientId) return;
      target.clientId = client.id;
      target.playerName = client.nickname;
      target.mode = "human";
    }
    this.rebuildEngine();
    this.broadcastRoomState();
  }

  setSlotConfig(client, msg) {
    const target = this.slots.find((s) => s.id === msg.slotId);
    if (!target) return;
    if (target.clientId && target.clientId !== client.id && this.hostId !== client.id) return;

    if (msg.pidPreset) {
      target.pidPreset = msg.pidPreset;
      target.pidOverrides = null;
    }
    if (!target.clientId && (msg.mode === "ai" || msg.mode === "off") && this.hostId === client.id) {
      target.mode = msg.mode;
    }
    this.rebuildEngine();
    this.broadcastRoomState();
  }

  updatePlayerPid(client, msg) {
    const target = this.slots.find((s) => s.clientId === client.id);
    if (!target) return;
    target.pidPreset = msg.pidPreset || target.pidPreset;
    target.pidOverrides = msg.pidOverrides || null;
    const d = this.engine.drones.find((x) => x.id === target.id);
    if (d) {
      const merged = resolvePidConfig(target.pidPreset, target.pidOverrides);
      d.pid = merged;
      d.controller.pid = merged;
    }
  }

  broadcast(obj) {
    const payload = JSON.stringify(obj);
    for (const c of this.clients.values()) {
      if (c.ws.readyState === 1) c.ws.send(payload);
    }
  }

  broadcastRoomState() {
    this.broadcast({
      type: "room_state",
      roomCode: this.code,
      hostId: this.hostId,
      players: Array.from(this.clients.values()).map((c) => ({ id: c.id, nickname: c.nickname })),
      slots: this.slots,
    });
  }

  stepAndBroadcast(dtSec) {
    if (!this.engine || this.clients.size === 0) return;
    this.engine.advance(dtSec);
    this.broadcast({ type: "snapshot", snapshot: this.engine.getSnapshot() });
  }
}

// ---------------- WebSocket 處理 ----------------
const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const urlPath = (req.url || "").split("?")[0];
  if (urlPath === "/ws" || urlPath === "/arena/ws") {
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  } else {
    socket.destroy();
  }
});

wss.on("connection", (ws) => {
  const client = {
    id: crypto.randomUUID().slice(0, 8),
    nickname: "飛手",
    roomCode: null,
    ws,
  };
  ws.send(JSON.stringify({ type: "welcome", clientId: client.id }));

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === "create_room") {
      if (client.roomCode && rooms.has(client.roomCode)) {
        rooms.get(client.roomCode).removeClient(client.id);
      }
      client.nickname = String(msg.nickname || "飛手").slice(0, 16);
      const code = makeRoomCode();
      const room = new GameRoom(code, client);
      rooms.set(code, room);
      room.addClient(client);
    } else if (msg.type === "join_room") {
      const code = String(msg.roomCode || "").toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        ws.send(JSON.stringify({ type: "error", message: `找不到房間代碼 ${code}` }));
        return;
      }
      if (client.roomCode && rooms.has(client.roomCode)) {
        rooms.get(client.roomCode).removeClient(client.id);
      }
      client.nickname = String(msg.nickname || "飛手").slice(0, 16);
      room.addClient(client);
    } else if (msg.type === "leave_room") {
      if (client.roomCode && rooms.has(client.roomCode)) {
        rooms.get(client.roomCode).removeClient(client.id);
        client.roomCode = null;
      }
    } else if (client.roomCode && rooms.has(client.roomCode)) {
      const room = rooms.get(client.roomCode);
      if (msg.type === "claim_slot") {
        room.claimSlot(client, msg.slotId);
      } else if (msg.type === "set_slot_config") {
        room.setSlotConfig(client, msg);
      } else if (msg.type === "update_pid") {
        room.updatePlayerPid(client, msg);
      } else if (msg.type === "restart_match" && room.hostId === client.id) {
        room.rebuildEngine();
        room.broadcastRoomState();
      } else if (msg.type === "input" && msg.stick) {
        const slot = room.slots.find((s) => s.clientId === client.id);
        if (slot) room.engine.setHumanInput(slot.id, msg.stick);
      } else if (msg.type === "test_impact" && msg.droneId) {
        room.engine.injectImpact(msg.droneId, [12.0, 4.0, 3.0], [-1.5, 0.5, 0.0]);
      } else if (msg.type === "request_telemetry") {
        const t = room.engine.telemetry;
        ws.send(
          JSON.stringify({
            type: "telemetry_report",
            summary: t.getSummaryRows(),
            collisionEvents: t.collisionEvents,
            csv: t.toCSV(),
            json: t.toJSON({ roomCode: room.code }),
          })
        );
      }
    }
  });

  ws.on("close", () => {
    if (client.roomCode && rooms.has(client.roomCode)) {
      rooms.get(client.roomCode).removeClient(client.id);
    }
  });
});

// 60 Hz 伺服器權威物理推進與狀態廣播
let lastTick = performance.now();
setInterval(() => {
  const now = performance.now();
  const dt = Math.min(0.03, (now - lastTick) / 1000);
  lastTick = now;
  for (const room of rooms.values()) {
    room.stepAndBroadcast(dt);
  }
}, 16);

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[arena_sim] Authoritative WebSocket & HTTP server listening on :${PORT}`);
});

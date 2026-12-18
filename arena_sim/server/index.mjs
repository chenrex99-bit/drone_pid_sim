/**
 * index.mjs — Node.js WebSocket 權威多人房間伺服器與靜態網頁服務
 * 共用 ./room.mjs 與 ../shared/engine.mjs 進行 1000 Hz 物理演算與 60 Hz 狀態廣播。
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

import { GameRoom } from "./room.mjs";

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
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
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

const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const urlPath = (req.url || "").split("?")[0];
  if (urlPath === "/ws" || urlPath === "/arena/ws" || urlPath === "/arena_sim/web/ws") {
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
      const room = new GameRoom(code, client, (emptyCode) => rooms.delete(emptyCode));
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
      } else if (msg.type === "update_room_settings") {
        room.updateSettings(client, msg.settings || {});
      } else if (msg.type === "update_pid") {
        room.updatePlayerPid(client, msg);
      } else if (msg.type === "start_match" || msg.type === "restart_match") {
        room.startMatch(client);
      } else if (msg.type === "return_to_lobby") {
        room.returnToLobby(client);
      } else if (msg.type === "input" && msg.stick && room.engine) {
        const slot = room.slots.find((s) => s.clientId === client.id);
        if (slot) room.engine.setHumanInput(slot.id, msg.stick);
      } else if (msg.type === "test_impact" && msg.droneId && room.engine) {
        room.engine.injectImpact(msg.droneId, [12.0, 4.0, 3.0], [-1.5, 0.5, 0.0]);
      } else if (msg.type === "request_telemetry" && room.engine) {
        const t = room.engine.telemetry;
        ws.send(
          JSON.stringify({
            type: "telemetry_report",
            summary: t.getSummaryRows(),
            collisionEvents: t.collisionEvents,
            csv: t.toCSV(),
            json: t.toJSON({ roomCode: room.code, settings: room.settings }),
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

/**
 * app.mjs — 前端總控：單人練習 / 標準化 AI Benchmark / 多人 WebSocket 房間
 */

import { ARENA, PID_SETS, resolvePidConfig } from "../shared/presets.mjs";
import { SLOT_DEFS } from "../shared/rules.mjs";
import { ArenaMatchEngine, runBenchmarkSuite } from "../shared/engine.mjs";
import { ArenaRenderer } from "./renderer.mjs";
import { PilotInput } from "./input.mjs";
import { drawBlackboxWaveform, renderCollisionList, renderMetricsTable, triggerDownload } from "./blackbox_ui.mjs";

const $ = (id) => document.getElementById(id);

// ---------------- 狀態管理 ----------------
let activeTab = "practice"; // 'practice' | 'benchmark' | 'multiplayer'
let paused = false;
let localEngine = null;
let lastTelemetryObj = null;
let lastSummaryRows = [];
let lastCollisions = [];

// 席位預設組態
const slotConfigs = SLOT_DEFS.map((def) => ({
  id: def.id,
  mode: def.id === "R1" ? "human" : "ai",
  pidPreset: def.team === "red" ? "C_手動調參+抗積分飽和" : "B_手動調參",
  pidOverrides: null,
}));

// 多人 WebSocket 狀態
let ws = null;
let mpRoomCode = null;
let mpHostId = null;
let mpClientId = null;
let mpMySlot = "SPEC";
let mpLatestSnap = null;
let mpRoomState = null;

// ---------------- 元件初始化 ----------------
const renderer = new ArenaRenderer($("viewport3d"), ARENA);
const pilotInput = new PilotInput();

function fillPidSelect(selectEl, selectedKey) {
  selectEl.innerHTML = Object.keys(PID_SETS)
    .map((k) => `<option value="${k}" ${k === selectedKey ? "selected" : ""}>${k}</option>`)
    .join("");
}

fillPidSelect($("benchRedPid"), "C_手動調參+抗積分飽和");
fillPidSelect($("benchBluePid"), "E_天穹有刷機");

function buildLocalSlotsUI() {
  const container = $("slotsContainer");
  container.innerHTML = "";
  const playerSlot = $("selPlayerSlot").value;

  for (const sc of slotConfigs) {
    const def = SLOT_DEFS.find((s) => s.id === sc.id);
    if (sc.id === playerSlot) sc.mode = "human";
    else if (sc.mode === "human") sc.mode = "ai";

    const row = document.createElement("div");
    row.className = "slot-row";

    const label = document.createElement("span");
    label.innerHTML = `${def.team === "red" ? "🔴" : "🔵"} <strong>${def.id}</strong> ${def.role === "striker" ? "攻" : "守"}`;

    const modeSel = document.createElement("select");
    modeSel.innerHTML = `
      <option value="human" ${sc.mode === "human" ? "selected" : ""}>真人</option>
      <option value="ai" ${sc.mode === "ai" ? "selected" : ""}>AI</option>
      <option value="off" ${sc.mode === "off" ? "selected" : ""}>關閉</option>
    `;
    modeSel.disabled = sc.id === playerSlot;
    modeSel.addEventListener("change", () => {
      sc.mode = modeSel.value;
    });

    const pidSel = document.createElement("select");
    fillPidSelect(pidSel, sc.pidPreset);
    pidSel.addEventListener("change", () => {
      sc.pidPreset = pidSel.value;
      sc.pidOverrides = null;
      if (sc.id === playerSlot) syncTunerFromSlot(sc);
    });

    row.append(label, modeSel, pidSel);
    container.appendChild(row);
  }
}

function getTargetSlotConfig() {
  const id = activeTab === "multiplayer" ? mpMySlot : $("selPlayerSlot").value;
  if (!id || id === "SPEC") return null;
  return slotConfigs.find((s) => s.id === id) || null;
}

function syncTunerFromSlot(sc) {
  if (!sc) return;
  const resolved = resolvePidConfig(sc.pidPreset, sc.pidOverrides);
  $("tunerTargetLabel").textContent = `${sc.id} (${resolved.label})`;
  $("tunAngleP").value = resolved.angle_kp;
  $("tunRateP").value = resolved.rate_kp[0];
  $("tunRateI").value = resolved.rate_ki[0];
  $("tunRateD").value = resolved.rate_kd[0];
  $("tunFreeze").checked = resolved.impact_iterm_freeze;
  updateTunerLabels();
}

function updateTunerLabels() {
  $("lblTunAngleP").textContent = Number($("tunAngleP").value).toFixed(1);
  $("lblTunRateP").textContent = Number($("tunRateP").value).toFixed(3);
  $("lblTunRateI").textContent = Number($("tunRateI").value).toFixed(2);
  $("lblTunRateD").textContent = Number($("tunRateD").value).toFixed(5);
}

function applyTunerChange() {
  updateTunerLabels();
  const sc = getTargetSlotConfig();
  if (!sc) return;
  const base = resolvePidConfig(sc.pidPreset, null);
  const freeze = $("tunFreeze").checked;
  const isBrushed = base.quadKey === "QUAD_BRUSHED_1020";
  const overrides = {
    angle_kp: Number($("tunAngleP").value),
    rate_kp: [Number($("tunRateP").value), Number($("tunRateP").value), base.rate_kp[2]],
    rate_ki: [Number($("tunRateI").value), Number($("tunRateI").value), base.rate_ki[2]],
    rate_kd: [Number($("tunRateD").value), Number($("tunRateD").value), base.rate_kd[2]],
    i_limit: isBrushed ? (freeze ? 0.05 : 0.08) : (freeze ? 0.12 : 0.25),
    impact_iterm_freeze: freeze,
  };
  sc.pidOverrides = overrides;

  if (activeTab === "multiplayer" && ws && ws.readyState === WebSocket.OPEN && mpRoomCode) {
    ws.send(JSON.stringify({ type: "update_pid", pidPreset: sc.pidPreset, pidOverrides: overrides }));
  } else if (localEngine) {
    const d = localEngine.drones.find((x) => x.id === sc.id);
    if (d) {
      const merged = resolvePidConfig(sc.pidPreset, overrides);
      d.pid = merged;
      d.controller.pid = merged;
    }
  }
}

["tunAngleP", "tunRateP", "tunRateI", "tunRateD", "tunFreeze"].forEach((id) => {
  $(id).addEventListener("input", applyTunerChange);
});

// ---------------- 本地模擬啟動與切換 ----------------
function startLocalMatch() {
  const ruleMode = $("selRuleMode").value;
  const practiceMode = ruleMode === "practice";
  const setDuration = ruleMode === "match1x1" ? 60 : 180;
  const totalSets = ruleMode === "match1x1" ? 1 : 3;
  const playerSlot = $("selPlayerSlot").value;

  renderer.setTargetDrone(playerSlot);
  localEngine = new ArenaMatchEngine({
    slots: slotConfigs,
    practiceMode,
    setDuration,
    totalSets,
    aiAggression: $("selAiAggression").value,
    seed: 20261216,
  });
  paused = false;
  $("btnPausePlay").textContent = "⏸ 暫停";
  syncTunerFromSlot(getTargetSlotConfig());
}

$("selPlayerSlot").addEventListener("change", () => {
  buildLocalSlotsUI();
  startLocalMatch();
});

$("btnStartRestart").addEventListener("click", () => {
  if (activeTab === "multiplayer") {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "restart_match" }));
    }
  } else {
    startLocalMatch();
  }
});

$("btnPausePlay").addEventListener("click", () => {
  paused = !paused;
  $("btnPausePlay").textContent = paused ? "▶ 繼續" : "⏸ 暫停";
});

$("btnTestImpact").addEventListener("click", () => {
  const targetId = activeTab === "multiplayer" ? mpMySlot : $("selPlayerSlot").value;
  if (activeTab === "multiplayer") {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "test_impact", droneId: targetId === "SPEC" ? "R1" : targetId }));
    }
  } else if (localEngine) {
    localEngine.injectImpact(targetId === "SPEC" ? "R1" : targetId, [12.0, 4.0, 3.0], [-1.5, 0.5, 0.0]);
  }
});

function showTelemetryResults(telemetryObj, summaryRows, collisionEvents, subtitleText) {
  lastTelemetryObj = telemetryObj;
  lastSummaryRows = summaryRows;
  lastCollisions = collisionEvents;
  $("telemetrySubtitle").textContent = subtitleText;
  renderMetricsTable($("metricsTbody"), summaryRows);
  renderCollisionList($("collisionList"), collisionEvents, (ev) => {
    drawBlackboxWaveform($("blackboxCanvas"), $("blackboxTitle"), ev);
  });
}

$("btnEndMatch").addEventListener("click", () => {
  if (activeTab === "multiplayer") {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "request_telemetry" }));
    }
    return;
  }
  if (!localEngine) return;
  showTelemetryResults(
    localEngine.telemetry,
    localEngine.telemetry.getSummaryRows(),
    localEngine.telemetry.collisionEvents,
    `（即時結算 t=${localEngine.rules.matchTime.toFixed(1)}s）`
  );
});

$("btnExportCsv").addEventListener("click", () => {
  if (!lastTelemetryObj && localEngine) lastTelemetryObj = localEngine.telemetry;
  if (!lastTelemetryObj) return;
  const csv = typeof lastTelemetryObj.toCSV === "function" ? lastTelemetryObj.toCSV() : lastTelemetryObj.csv;
  if (csv) triggerDownload("f9ab_match_metrics.csv", csv, "text/csv;charset=utf-8");
});

$("btnExportJson").addEventListener("click", () => {
  if (!lastTelemetryObj && localEngine) lastTelemetryObj = localEngine.telemetry;
  if (!lastTelemetryObj) return;
  const json = typeof lastTelemetryObj.toJSON === "function" ? lastTelemetryObj.toJSON() : JSON.stringify(lastTelemetryObj, null, 2);
  triggerDownload("f9ab_blackbox_full.json", json, "application/json;charset=utf-8");
});

// ---------------- Tab 切換 ----------------
function switchTab(tab) {
  activeTab = tab;
  $("panelPractice").classList.toggle("hidden", tab !== "practice");
  $("panelBenchmark").classList.toggle("hidden", tab !== "benchmark");
  $("panelMultiplayer").classList.toggle("hidden", tab !== "multiplayer");

  $("tabPractice").classList.toggle("active", tab === "practice");
  $("tabBenchmark").classList.toggle("active", tab === "benchmark");
  $("tabMultiplayer").classList.toggle("active", tab === "multiplayer");

  if (tab === "multiplayer") connectWebSocket();
}

$("tabPractice").addEventListener("click", () => switchTab("practice"));
$("tabBenchmark").addEventListener("click", () => switchTab("benchmark"));
$("tabMultiplayer").addEventListener("click", () => switchTab("multiplayer"));

// ---------------- 標準化 PID Benchmark ----------------
$("btnRunBenchmark").addEventListener("click", async () => {
  const redPreset = $("benchRedPid").value;
  const bluePreset = $("benchBluePid").value;
  const durationSec = Math.max(15, Math.min(180, Number($("benchDuration").value) || 45));
  const seed = Number($("benchSeed").value) || 20261216;

  $("btnRunBenchmark").disabled = true;
  $("benchProgressBar").style.width = "0%";
  $("benchStatusText").textContent = "壓測運算中（1000 Hz 物理模擬）...";

  const res = await runBenchmarkSuite({
    redPreset,
    bluePreset,
    durationSec,
    aiAggression: "high",
    seed,
    onProgress: (p) => {
      $("benchProgressBar").style.width = `${Math.round(p * 100)}%`;
    },
  });

  $("btnRunBenchmark").disabled = false;
  $("benchStatusText").textContent = `壓測完成！紅 (${redPreset}) ${res.score.red} : ${res.score.blue} 藍 (${bluePreset})`;
  showTelemetryResults(
    res.telemetry,
    res.summary,
    res.collisionEvents,
    `（Benchmark：紅 ${redPreset} vs 藍 ${bluePreset}，${durationSec}s，Seed=${seed}）`
  );
});

// ---------------- 多人連線 WebSocket ----------------
function getWsUrl() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const basePath = location.pathname.startsWith("/arena") ? "/arena/ws" : "/ws";
  return `${proto}//${location.host}${basePath}`;
}

function connectWebSocket() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  const url = getWsUrl();
  $("wsStatusText").textContent = "連線中...";
  ws = new WebSocket(url);

  ws.addEventListener("open", () => {
    $("wsStatusText").textContent = "已連線";
  });

  ws.addEventListener("close", () => {
    $("wsStatusText").textContent = "已斷線（單人模式仍可離線使用）";
  });

  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === "welcome") {
      mpClientId = msg.clientId;
    } else if (msg.type === "room_state") {
      mpRoomCode = msg.roomCode;
      mpHostId = msg.hostId;
      mpRoomState = msg;
      renderMpRoom(msg);
    } else if (msg.type === "snapshot") {
      mpLatestSnap = msg.snapshot;
    } else if (msg.type === "telemetry_report") {
      showTelemetryResults(
        { csv: msg.csv, json: msg.json },
        msg.summary,
        msg.collisionEvents,
        `（多人房間 ${mpRoomCode} 結算）`
      );
    } else if (msg.type === "error") {
      $("mpRoomInfo").textContent = `⚠ ${msg.message}`;
    }
  });
}

function renderMpRoom(room) {
  $("mpRoomControls").classList.remove("hidden");
  $("mpRoomInfo").textContent = `房間代碼：${room.roomCode}（${room.players.length} 人在線${room.hostId === mpClientId ? " · 你是房主" : ""}）`;

  mpMySlot = "SPEC";
  const container = $("mpSlotsContainer");
  container.innerHTML = "";

  for (const sc of room.slots) {
    if (sc.clientId === mpClientId) mpMySlot = sc.id;
    const row = document.createElement("div");
    row.className = "slot-row";

    const label = document.createElement("span");
    const occupant = sc.clientId ? sc.playerName : sc.mode === "ai" ? "AI" : "關閉";
    label.innerHTML = `${sc.team === "red" ? "🔴" : "🔵"} <strong>${sc.id}</strong> (${occupant})`;

    const actionBtn = document.createElement("button");
    actionBtn.className = "btn";
    if (sc.clientId === mpClientId) {
      actionBtn.textContent = "目前席位";
      actionBtn.disabled = true;
    } else if (!sc.clientId) {
      actionBtn.textContent = sc.mode === "off" ? "啟用並坐下" : "坐這格";
      actionBtn.addEventListener("click", () => {
        ws.send(JSON.stringify({ type: "claim_slot", slotId: sc.id }));
      });
    } else {
      actionBtn.textContent = "已被佔用";
      actionBtn.disabled = true;
    }

    const rightBox = document.createElement("div");
    rightBox.className = "row-flex";
    const pidSel = document.createElement("select");
    fillPidSelect(pidSel, sc.pidPreset);
    pidSel.disabled = sc.clientId && sc.clientId !== mpClientId && mpHostId !== mpClientId;
    pidSel.addEventListener("change", () => {
      ws.send(JSON.stringify({ type: "set_slot_config", slotId: sc.id, pidPreset: pidSel.value }));
    });
    rightBox.appendChild(pidSel);

    if (!sc.clientId && mpHostId === mpClientId) {
      const toggleAiBtn = document.createElement("button");
      toggleAiBtn.className = "btn";
      toggleAiBtn.textContent = sc.mode === "ai" ? "改關閉" : "補AI";
      toggleAiBtn.addEventListener("click", () => {
        ws.send(
          JSON.stringify({
            type: "set_slot_config",
            slotId: sc.id,
            mode: sc.mode === "ai" ? "off" : "ai",
          })
        );
      });
      rightBox.appendChild(toggleAiBtn);
    }

    row.append(label, actionBtn, rightBox);
    container.appendChild(row);
  }
  renderer.setTargetDrone(mpMySlot);
}

$("btnCreateRoom").addEventListener("click", () => {
  connectWebSocket();
  const send = () =>
    ws.send(JSON.stringify({ type: "create_room", nickname: $("mpNickname").value.trim() || "飛手" }));
  if (ws.readyState === WebSocket.OPEN) send();
  else ws.addEventListener("open", send, { once: true });
});

$("btnJoinRoom").addEventListener("click", () => {
  const code = $("mpRoomCodeInput").value.trim().toUpperCase();
  if (!code) return;
  connectWebSocket();
  const send = () =>
    ws.send(JSON.stringify({ type: "join_room", roomCode: code, nickname: $("mpNickname").value.trim() || "飛手" }));
  if (ws.readyState === WebSocket.OPEN) send();
  else ws.addEventListener("open", send, { once: true });
});

$("btnMpSpectate").addEventListener("click", () => {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "claim_slot", slotId: "SPEC" }));
});

$("btnMpStartMatch").addEventListener("click", () => {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "restart_match" }));
});

$("btnMpLeave").addEventListener("click", () => {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "leave_room" }));
  mpRoomCode = null;
  mpLatestSnap = null;
  $("mpRoomControls").classList.add("hidden");
  $("mpRoomInfo").textContent = "已離開房間。";
});

// ---------------- 視角、飛控模式與遙控器校準 ----------------
const CAM_ORDER = ["endline", "los", "chase", "orbit"];
const CAM_NAMES = {
  endline: "球網正後方 (C)",
  los: "場邊側面 LOS (C)",
  chase: "後方追尾 (C)",
  orbit: "全場觀戰 (C)",
};
let camIdx = 0;

function cycleCamera() {
  camIdx = (camIdx + 1) % CAM_ORDER.length;
  const mode = CAM_ORDER[camIdx];
  renderer.setCameraMode(mode);
  $("btnCamera").textContent = `視角：${CAM_NAMES[mode]}`;
}

function toggleFlightMode() {
  const m = pilotInput.toggleFlightMode();
  $("btnFlightMode").textContent = m === "angle" ? "模式：Angle 自穩 (M)" : "模式：Acro 手動 (M)";
}

let orientAssistOn = true;
function toggleOrientAssist() {
  orientAssistOn = !orientAssistOn;
  renderer.setOrientationAssist(orientAssistOn);
  $("btnOrientAssist").textContent = orientAssistOn ? "🧭 方向輔助：開 (H)" : "🧭 方向輔助：關 (H)";
  $("btnOrientAssist").classList.toggle("active", orientAssistOn);
}

$("btnCamera").addEventListener("click", cycleCamera);
$("btnFlightMode").addEventListener("click", toggleFlightMode);
$("btnOrientAssist").addEventListener("click", toggleOrientAssist);

window.addEventListener("keydown", (e) => {
  if (["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName)) return;
  if (e.code === "KeyC") cycleCamera();
  if (e.code === "KeyV") renderer.resetCurrentCamera();
  if (e.code === "KeyM") toggleFlightMode();
  if (e.code === "KeyH") toggleOrientAssist();
  if (e.code === "KeyR" && activeTab !== "multiplayer" && localEngine) {
    const target = $("selPlayerSlot").value;
    if (target !== "SPEC") localEngine.resetDrone(target);
  }
});

// Gamepad Modal
function openGamepadModal() {
  $("gamepadModal").classList.remove("hidden");
  renderGamepadAxisRows();
}

function renderGamepadAxisRows() {
  const box = $("gpAxisRows");
  const axisNames = { throttle: "油門 Throttle", yaw: "偏航 Yaw", pitch: "俯仰 Pitch", roll: "滾轉 Roll" };
  box.innerHTML = "";
  for (const [key, title] of Object.entries(axisNames)) {
    const cfg = pilotInput.cal.axes[key];
    const row = document.createElement("div");
    row.className = "row-between";
    row.innerHTML = `
      <span style="width:120px">${title}</span>
      <select data-axis="${key}" style="width:90px">
        ${[0, 1, 2, 3, 4, 5].map((i) => `<option value="${i}" ${cfg.index === i ? "selected" : ""}>Axis ${i}</option>`).join("")}
      </select>
      <label class="row-flex"><input type="checkbox" data-inv="${key}" ${cfg.invert ? "checked" : ""}/> 反轉</label>
      <span class="mono muted" id="gpLive_${key}" style="width:52px; text-align:right">0.00</span>
    `;
    box.appendChild(row);
  }
  $("gpDeadzone").value = pilotInput.cal.deadzone;
  $("lblDeadzone").textContent = pilotInput.cal.deadzone.toFixed(2);
}

$("btnGamepadModal").addEventListener("click", openGamepadModal);
$("btnCloseGamepad").addEventListener("click", () => $("gamepadModal").classList.add("hidden"));
$("gpDeadzone").addEventListener("input", (e) => {
  pilotInput.cal.deadzone = Number(e.target.value);
  $("lblDeadzone").textContent = pilotInput.cal.deadzone.toFixed(2);
});
$("btnResetGamepad").addEventListener("click", () => {
  pilotInput.resetCalibration();
  renderGamepadAxisRows();
});
$("btnSaveGamepad").addEventListener("click", () => {
  $("gpAxisRows")
    .querySelectorAll("select[data-axis]")
    .forEach((sel) => {
      pilotInput.cal.axes[sel.dataset.axis].index = Number(sel.value);
    });
  $("gpAxisRows")
    .querySelectorAll("input[data-inv]")
    .forEach((chk) => {
      pilotInput.cal.axes[chk.dataset.inv].invert = chk.checked;
    });
  pilotInput.saveCalibration();
  $("gamepadModal").classList.add("hidden");
});

// ---------------- 主迴圈 ----------------
buildLocalSlotsUI();
startLocalMatch();

let lastTime = performance.now();
let mpInputAccum = 0;

function updateHud(snap, stick) {
  $("hudScoreRed").textContent = snap.score.red;
  $("hudScoreBlue").textContent = snap.score.blue;

  if (snap.practiceMode) {
    $("hudClock").textContent = `練習模式 · ${snap.time.toFixed(1)}s`;
  } else {
    const rem = Math.max(0, Math.ceil(snap.setTimeRemaining));
    const mm = String(Math.floor(rem / 60)).padStart(2, "0");
    const ss = String(rem % 60).padStart(2, "0");
    $("hudClock").textContent = `第 ${snap.setNumber}/${snap.totalSets} 局 · ${mm}:${ss}`;
  }

  const retreatMsg = [];
  if (snap.needsRetreat.red) retreatMsg.push("🔴 紅隊退回中線中");
  if (snap.needsRetreat.blue) retreatMsg.push("🔵 藍隊退回中線中");
  $("hudRetreat").textContent = `⚠ ${retreatMsg.join(" | ")}`;
  $("hudRetreat").classList.toggle("hidden", retreatMsg.length === 0);

  if (snap.lastEvent && snap.lastEvent.text) {
    $("hudEventBanner").textContent = snap.lastEvent.text;
  }

  const targetId = activeTab === "multiplayer" ? mpMySlot : $("selPlayerSlot").value;
  const mine = snap.drones.find((d) => d.id === targetId);
  if (mine) {
    $("hudPilotTelemetry").textContent =
      `本機 (${mine.id}): 傾角 ${mine.tiltDeg}° | I項 ${mine.itermMn} mN·m | P/R (${stick.pitch.toFixed(2)}, ${stick.roll.toFixed(2)})`;
  } else {
    $("hudPilotTelemetry").textContent = "觀戰模式中";
  }

  const gp = pilotInput.getConnectedGamepad();
  $("gamepadStatusBadge").textContent = gp ? `🎮 ${gp.id.slice(0, 18)}` : "⌨ 鍵盤模式";

  if (!$("gamepadModal").classList.contains("hidden")) {
    $("gpDetectName").textContent = gp ? `已偵測：${gp.id}` : "未偵測到實體搖桿，請接上 USB ELRS/EdgeTX 遙控器並撥動搖桿。";
    $("gpLive_throttle").textContent = stick.throttle.toFixed(2);
    $("gpLive_yaw").textContent = stick.yaw.toFixed(2);
    $("gpLive_pitch").textContent = stick.pitch.toFixed(2);
    $("gpLive_roll").textContent = stick.roll.toFixed(2);
  }
}

function tick(now) {
  const dt = Math.min(0.04, (now - lastTime) / 1000);
  lastTime = now;

  const stick = pilotInput.readStick();

  if (activeTab === "multiplayer" && mpRoomCode && mpLatestSnap) {
    mpInputAccum += dt;
    if (mpInputAccum >= 0.033 && ws && ws.readyState === WebSocket.OPEN && mpMySlot !== "SPEC") {
      mpInputAccum = 0;
      ws.send(JSON.stringify({ type: "input", stick }));
    }
    renderer.updateFromSnapshot(mpLatestSnap, dt);
    updateHud(mpLatestSnap, stick);
  } else if (localEngine) {
    const playerSlot = $("selPlayerSlot").value;
    if (playerSlot !== "SPEC") {
      localEngine.setHumanInput(playerSlot, stick);
    }
    if (!paused) {
      localEngine.advance(dt);
    }
    const snap = localEngine.getSnapshot();
    renderer.updateFromSnapshot(snap, dt);
    updateHud(snap, stick);
  }

  requestAnimationFrame(tick);
}

requestAnimationFrame(tick);

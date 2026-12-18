/**
 * app.mjs — Drone Soccer 2.0 前端總控：多層大廳 / 4 步精靈 / 新手指南與校準 / 3 關教學 / 專題實驗室 / 多人 WebSocket
 */

import {
  ARENA,
  ARENA_CATALOG,
  DRONE_CATALOG,
  PID_SETS,
  VENUE_THEMES,
  getAllowedDronesForArena,
  getAllowedPidPresetsForArena,
  resolveArenaConfig,
  resolveDroneSpec,
  resolvePidConfig,
  sanitizeDroneForArena,
} from "../shared/presets.mjs";
import { buildSlotDefs } from "../shared/rules.mjs";
import { ArenaMatchEngine, runBenchmarkSuite } from "../shared/engine.mjs";
import { ArenaRenderer } from "./renderer.mjs";
import { PilotInput } from "./input.mjs";
import { GameAudio } from "./audio.mjs";
import { drawBlackboxWaveform, renderCollisionList, renderMetricsTable, triggerDownload } from "./blackbox_ui.mjs";
import {
  TUTORIAL_STAGES,
  renderDroneRadarSvg,
  renderRulesDiagramSvg,
  updateVirtualSticksDom,
} from "./wizard_ui.mjs";

const $ = (id) => document.getElementById(id);
const LAST_CONFIG_KEY = "arena_sim_v2_last_config";
const SKIP_GUIDE_KEY = "arena_sim_v2_skip_guide";
const COLOR_MODE_KEY = "arena_sim_v2_color_mode";
const TOUCH_LAYOUT_KEY = "arena_sim_v2_touch_layout";

// ---------------- 畫面路由狀態 ----------------
const SCREENS = {
  home: "screenHome",
  wizard: "screenWizard",
  multiplayer: "screenMultiplayer",
  lab: "screenLab",
  arena: "screenArena",
};

let currentScreen = "home";
let activePlayContext = "local"; // 'local' | 'multiplayer' | 'tutorial'
let paused = false;
let localEngine = null;
let lastTelemetryObj = null;

// 多人 WebSocket 狀態
let ws = null;
let mpRoomCode = null;
let mpHostId = null;
let mpClientId = null;
let mpMySlot = "SPEC";
let mpLatestSnap = null;
let mpRoomState = null;

// ---------------- 精靈組態 ----------------
const wizardConfig = {
  step: 1,
  playCategory: "single", // 'single' | 'team'
  drillMode: "free", // 'free' | 'ring_challenge' | 'penalty_fai' | 'penalty_fida' | 'survival'
  teamSize: 3,
  aiAggression: "medium",
  arenaId: "fai_f9ab",
  venueTheme: "gymnasium",
  droneType: "brushless_f9ab",
  pidPreset: "C_手動調參+抗積分飽和",
  throttleMode: "alt_hold",
  flightMode: "angle",
  stickLayout: "mode2",
  feelPreset: "standard",
  controlRef: "nose",
  ruleMode: "practice", // 'practice' | 'match3x3' | 'match1x1'
  playerSlot: "R1",
  slots: [],
};

// ---------------- 元件初始化 ----------------
const renderer = new ArenaRenderer($("viewport3d"), ARENA);
const pilotInput = new PilotInput();
const audio = new GameAudio();
wizardConfig.stickLayout = pilotInput.stickLayout;
wizardConfig.feelPreset = pilotInput.feelPreset;
wizardConfig.controlRef = pilotInput.controlRef;

// 首次互動解鎖音效並為所有按鈕提供現代遊戲清脆點擊音
window.addEventListener("pointerdown", () => audio.unlock(), { once: true });
window.addEventListener("touchstart", () => audio.unlock(), { once: true, passive: true });
window.addEventListener("keydown", () => audio.unlock(), { once: true });
document.addEventListener("click", (e) => {
  if (e.target.closest(".btn, .choice-card, .wiz-step-pill")) {
    audio.playClick();
  }
});

// 深淺色模式管理（淺色 / 深色 / 跟隨系統）
const colorModeMedia = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
let currentColorMode = "system";
try {
  currentColorMode = localStorage.getItem(COLOR_MODE_KEY) || "system";
} catch {
  currentColorMode = "system";
}

function applyColorMode(mode) {
  currentColorMode = mode === "dark" || mode === "light" ? mode : "system";
  try {
    localStorage.setItem(COLOR_MODE_KEY, currentColorMode);
  } catch {
    // ignore
  }
  const resolved =
    currentColorMode === "dark"
      ? "dark"
      : currentColorMode === "light"
      ? "light"
      : colorModeMedia && colorModeMedia.matches
      ? "dark"
      : "light";
  document.documentElement.dataset.theme = resolved;
  if ($("homeColorMode")) $("homeColorMode").value = currentColorMode;
  if ($("setColorMode")) $("setColorMode").value = currentColorMode;
}

applyColorMode(currentColorMode);
if (colorModeMedia && colorModeMedia.addEventListener) {
  colorModeMedia.addEventListener("change", () => {
    if (currentColorMode === "system") applyColorMode("system");
  });
}
$("homeColorMode").addEventListener("change", (e) => applyColorMode(e.target.value));

// 手機／觸控雙搖桿佈局管理（auto / mobile / desktop）
const isTouchCapable = () =>
  Boolean(
    (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) ||
      (navigator.maxTouchPoints || 0) > 0
  );

let currentTouchLayout = "auto";
try {
  currentTouchLayout = localStorage.getItem(TOUCH_LAYOUT_KEY) || "auto";
} catch {
  currentTouchLayout = "auto";
}

function isSplitTouchActive() {
  if (currentTouchLayout === "mobile") return true;
  if (currentTouchLayout === "desktop") return false;
  return isTouchCapable();
}

function applyTouchLayout(mode) {
  currentTouchLayout = mode === "mobile" || mode === "desktop" ? mode : "auto";
  try {
    localStorage.setItem(TOUCH_LAYOUT_KEY, currentTouchLayout);
  } catch {
    // ignore
  }
  const split = isSplitTouchActive();
  document.body.classList.toggle("touch-split-sticks", split);
  if ($("setTouchLayout")) $("setTouchLayout").value = currentTouchLayout;
  if ($("hudEventBanner") && currentScreen !== "arena") {
    $("hudEventBanner").textContent = split
      ? "就緒：左／右拇指拖曳雙搖桿飛行 · 單指拖曳空白處旋轉視角"
      : "就緒：🟢綠燈＝機頭、🟣粉紫燈棒＝機尾、🎗️尾端小緞帶＝進攻球 | 滑鼠拖曳視角 (V 歸位)";
  }
}

applyTouchLayout(currentTouchLayout);

// 依據實際網址路徑修正 2D 展示與 CSV 下載連結（相容 /arena/ 與 /arena_sim/web/）
if (location.pathname.startsWith("/arena/") || location.pathname === "/arena") {
  $("labDemoLink").href = "/demo.html";
  $("labCsvLink").href = "/results/metrics.csv";
}

function getEffectiveTeamSize() {
  if (wizardConfig.playCategory === "team") return wizardConfig.teamSize;
  if (wizardConfig.drillMode === "penalty_fai" || wizardConfig.drillMode === "penalty_fida") return 2;
  return 1;
}

function rebuildWizardSlots() {
  const arena = resolveArenaConfig(wizardConfig.arenaId);
  const effSize = getEffectiveTeamSize();
  const defs = buildSlotDefs(effSize, arena);
  const prevMap = new Map(wizardConfig.slots.map((s) => [s.id, s]));

  // 強制清洗主控機型與 PID，確保 100% 符合所選場地量級（絕不混入異尺寸球機）
  const cleanMainSpec = sanitizeDroneForArena(wizardConfig.droneType, wizardConfig.arenaId);
  wizardConfig.droneType = cleanMainSpec.id;
  const allowedPids = getAllowedPidPresetsForArena(wizardConfig.arenaId);
  if (!allowedPids.includes(wizardConfig.pidPreset)) {
    wizardConfig.pidPreset = cleanMainSpec.defaultPidPreset;
  }

  if (!defs.some((d) => d.id === wizardConfig.playerSlot) && wizardConfig.playerSlot !== "SPEC") {
    wizardConfig.playerSlot = "R1";
  }

  const allowedDroneIds = new Set(getAllowedDronesForArena(wizardConfig.arenaId).map((d) => d.id));

  wizardConfig.slots = defs.map((def) => {
    const prev = prevMap.get(def.id);
    let mode = "ai";
    if (wizardConfig.playCategory === "single") {
      if (wizardConfig.drillMode === "penalty_fai" || wizardConfig.drillMode === "penalty_fida") {
        if (def.id === "R1") mode = "human";
        else if (def.id === "B2") mode = "ai";
        else mode = "off";
      } else {
        mode = def.id === "R1" ? "human" : "off";
      }
    } else {
      if (def.id === wizardConfig.playerSlot) mode = "human";
      else mode = prev && prev.mode === "off" ? "off" : "ai";
    }

    const isHuman = mode === "human";
    const rawDroneType = isHuman
      ? wizardConfig.droneType
      : prev && allowedDroneIds.has(prev.droneType)
      ? prev.droneType
      : wizardConfig.droneType;
    const dSpec = sanitizeDroneForArena(rawDroneType, wizardConfig.arenaId);
    const pidCandidate = isHuman ? wizardConfig.pidPreset : prev?.pidPreset;
    const pidPreset = allowedPids.includes(pidCandidate) ? pidCandidate : dSpec.defaultPidPreset;

    return {
      id: def.id,
      team: def.team,
      role: def.role,
      subRole: def.subRole,
      label: def.label,
      mode,
      droneType: dSpec.id,
      pidPreset,
      pidOverrides: isHuman && pidPreset === wizardConfig.pidPreset ? prev?.pidOverrides || null : null,
      throttleMode: wizardConfig.throttleMode,
    };
  });
}

rebuildWizardSlots();

// ---------------- 下拉選單填充工具 ----------------
function fillPidSelect(selectEl, selectedKey, arenaId = null) {
  const keys = arenaId ? getAllowedPidPresetsForArena(arenaId) : Object.keys(PID_SETS);
  const chosen = keys.includes(selectedKey) ? selectedKey : keys[0];
  selectEl.innerHTML = keys
    .map((k) => `<option value="${k}" ${k === chosen ? "selected" : ""}>${k}</option>`)
    .join("");
}

function fillArenaSelect(selectEl, selectedId) {
  selectEl.innerHTML = Object.values(ARENA_CATALOG)
    .map((a) => `<option value="${a.id}" ${a.id === selectedId ? "selected" : ""}>${a.shortName} · ${a.name}</option>`)
    .join("");
}

function syncBenchPidOptions() {
  const arenaId = $("benchArenaId").value || "fai_f9ab";
  const allowed = getAllowedPidPresetsForArena(arenaId);
  const curRed = allowed.includes($("benchRedPid").value) ? $("benchRedPid").value : allowed[0];
  const curBlue = allowed.includes($("benchBluePid").value) ? $("benchBluePid").value : (allowed[1] || allowed[0]);
  fillPidSelect($("benchRedPid"), curRed, arenaId);
  fillPidSelect($("benchBluePid"), curBlue, arenaId);
}

fillArenaSelect($("benchArenaId"), "fai_f9ab");
fillPidSelect($("wizPidPreset"), wizardConfig.pidPreset, wizardConfig.arenaId);
fillPidSelect($("benchRedPid"), "C_手動調參+抗積分飽和", "fai_f9ab");
fillPidSelect($("benchBluePid"), "E_天穹有刷機", "fai_f9ab");
$("benchArenaId").addEventListener("change", syncBenchPidOptions);
fillArenaSelect($("mpArenaId"), "fai_f9ab");

// ---------------- 多畫面導覽 ----------------
function navigateTo(screen, opts = {}) {
  currentScreen = screen;
  for (const [key, domId] of Object.entries(SCREENS)) {
    $(domId).classList.toggle("hidden", key !== screen);
  }
  if (!opts.skipHash) {
    const targetHash = `#${screen}`;
    if (location.hash !== targetHash) {
      history.replaceState(null, "", targetHash);
    }
  }
  if (screen === "arena") {
    $("stageScrim").classList.add("hidden");
    renderer.setShowcaseMode(false);
    requestAnimationFrame(() => renderer.resize());
  } else {
    pilotInput.clearTouchSticks();
    $("stageScrim").classList.remove("hidden");
    renderer.setShowcaseMode(true);
    audio.updateMotorHum(0, false, false);
  }
  updateRotateOverlay();
  if (screen === "multiplayer") {
    connectWebSocket();
  }
  if (screen === "wizard") {
    setWizardStep(opts.step || wizardConfig.step);
  }
  if (screen === "home") {
    refreshHomeQuickBar();
  }
}

function refreshHomeQuickBar() {
  try {
    const raw = localStorage.getItem(LAST_CONFIG_KEY);
    if (!raw) {
      $("homeQuickBar").classList.add("hidden");
      return;
    }
    const parsed = JSON.parse(raw);
    if (parsed && parsed.summaryLabel) {
      $("homeQuickSummary").textContent = parsed.summaryLabel;
      $("homeQuickBar").classList.remove("hidden");
    }
  } catch {
    $("homeQuickBar").classList.add("hidden");
  }
}

function saveLastConfig() {
  const arena = resolveArenaConfig(wizardConfig.arenaId);
  const drone = resolveDroneSpec(wizardConfig.droneType);
  const modeTxt =
    wizardConfig.playCategory === "team"
      ? `${wizardConfig.teamSize}v${wizardConfig.teamSize} 團體賽`
      : `單人 ${wizardConfig.drillMode}`;
  const summaryLabel = `${arena.shortName} · ${drone.name} · ${modeTxt}`;
  try {
    localStorage.setItem(
      LAST_CONFIG_KEY,
      JSON.stringify({
        ...wizardConfig,
        summaryLabel,
      })
    );
  } catch {
    // ignore
  }
}

function loadSavedConfig() {
  try {
    const raw = localStorage.getItem(LAST_CONFIG_KEY);
    if (!raw) return false;
    const saved = JSON.parse(raw);
    if (saved && saved.arenaId) {
      Object.assign(wizardConfig, saved);
      pilotInput.setStickLayout(wizardConfig.stickLayout);
      pilotInput.setThrottleMode(wizardConfig.throttleMode);
      pilotInput.setFlightMode(wizardConfig.flightMode);
      if (wizardConfig.feelPreset) pilotInput.setFeelPreset(wizardConfig.feelPreset);
      if (wizardConfig.controlRef) pilotInput.setControlRef(wizardConfig.controlRef);
      rebuildWizardSlots();
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

// 首頁按鈕
$("btnHomeStartWizard").addEventListener("click", () => navigateTo("wizard", { step: 1 }));
$("btnHomeQuickPlay").addEventListener("click", () => {
  loadSavedConfig();
  launchArenaFromWizard();
});
$("btnHomeMultiplayer").addEventListener("click", () => navigateTo("multiplayer"));
$("btnHomeLab").addEventListener("click", () => navigateTo("lab"));

$("btnWizBackHome").addEventListener("click", () => navigateTo("home"));
$("btnMpBackHome").addEventListener("click", () => navigateTo("home"));
$("btnLabBackHome").addEventListener("click", () => navigateTo("home"));

// ---------------- 4 步驟精靈介面 ----------------
function setWizardStep(step) {
  wizardConfig.step = Math.max(1, Math.min(4, step));
  for (let i = 1; i <= 4; i++) {
    $(`wizStep${i}`).classList.toggle("hidden", i !== wizardConfig.step);
  }
  $("wizProgressSteps")
    .querySelectorAll(".wiz-step-pill")
    .forEach((pill) => {
      const s = Number(pill.dataset.step);
      pill.classList.toggle("active", s === wizardConfig.step);
      pill.classList.toggle("done", s < wizardConfig.step);
    });

  $("btnWizPrev").disabled = wizardConfig.step === 1;
  $("btnWizNext").classList.toggle("hidden", wizardConfig.step === 4);
  $("btnWizLaunch").classList.toggle("hidden", wizardConfig.step !== 4);

  if (wizardConfig.step === 1) syncStep1UI();
  if (wizardConfig.step === 2) renderStep2Catalogs();
  if (wizardConfig.step === 3) renderStep3DronesAndControls();
  if (wizardConfig.step === 4) renderStep4SummaryAndSlots();
}

$("wizProgressSteps").addEventListener("click", (e) => {
  const pill = e.target.closest(".wiz-step-pill");
  if (!pill) return;
  setWizardStep(Number(pill.dataset.step));
});

$("btnWizPrev").addEventListener("click", () => setWizardStep(wizardConfig.step - 1));
$("btnWizNext").addEventListener("click", () => setWizardStep(wizardConfig.step + 1));
$("btnWizLaunch").addEventListener("click", launchArenaFromWizard);

// 步驟 1 事件
function syncStep1UI() {
  const isSingle = wizardConfig.playCategory === "single";
  $("wizCatSingle").classList.toggle("selected", isSingle);
  $("wizCatTeam").classList.toggle("selected", !isSingle);
  $("wizDrillSection").classList.toggle("hidden", !isSingle);
  $("wizTeamSection").classList.toggle("hidden", isSingle);

  $("wizDrillGrid")
    .querySelectorAll(".choice-card[data-drill]")
    .forEach((card) => card.classList.toggle("selected", card.dataset.drill === wizardConfig.drillMode));

  $("wizTeamSizeGrid")
    .querySelectorAll(".choice-card[data-teamsize]")
    .forEach((card) => card.classList.toggle("selected", Number(card.dataset.teamsize) === wizardConfig.teamSize));
}

$("wizCatSingle").addEventListener("click", () => {
  wizardConfig.playCategory = "single";
  wizardConfig.ruleMode = "practice";
  syncStep1UI();
  rebuildWizardSlots();
});
$("wizCatTeam").addEventListener("click", () => {
  wizardConfig.playCategory = "team";
  syncStep1UI();
  rebuildWizardSlots();
});
$("wizDrillGrid").addEventListener("click", (e) => {
  const card = e.target.closest(".choice-card[data-drill]");
  if (!card) return;
  wizardConfig.drillMode = card.dataset.drill;
  syncStep1UI();
  rebuildWizardSlots();
});
$("wizTeamSizeGrid").addEventListener("click", (e) => {
  const card = e.target.closest(".choice-card[data-teamsize]");
  if (!card) return;
  wizardConfig.teamSize = Number(card.dataset.teamsize);
  syncStep1UI();
  rebuildWizardSlots();
});
$("wizAiAggression").addEventListener("change", (e) => {
  wizardConfig.aiAggression = e.target.value;
});

// 步驟 2 動態場地與場館風格卡片
function renderStep2Catalogs() {
  const arenaGrid = $("wizArenaGrid");
  arenaGrid.innerHTML = Object.values(ARENA_CATALOG)
    .map((a) => {
      const sel = a.id === wizardConfig.arenaId ? "selected" : "";
      const innerCm = Math.round(a.goalInnerRadius * 200);
      const outerCm = Math.round(a.goalOuterRadius * 200);
      return `
        <button class="choice-card ${sel}" data-arena="${a.id}">
          <div class="choice-title">
            <span>${a.shortName}</span>
            <span class="tag-pill">內${innerCm}/外${outerCm} cm</span>
          </div>
          <strong>${a.name}</strong>
          <p class="muted">${a.description}</p>
        </button>`;
    })
    .join("");

  const themeGrid = $("wizThemeGrid");
  themeGrid.innerHTML = Object.values(VENUE_THEMES)
    .map((t) => {
      const sel = t.id === wizardConfig.venueTheme ? "selected" : "";
      return `
        <button class="choice-card ${sel}" data-theme="${t.id}">
          <div class="choice-title"><span>${t.name}</span><span class="tag-pill">${t.floorStyle}</span></div>
          <p class="muted">${t.description}</p>
        </button>`;
    })
    .join("");
}

$("wizArenaGrid").addEventListener("click", (e) => {
  const card = e.target.closest(".choice-card[data-arena]");
  if (!card) return;
  wizardConfig.arenaId = card.dataset.arena;
  const cleanSpec = sanitizeDroneForArena(wizardConfig.droneType, wizardConfig.arenaId);
  wizardConfig.droneType = cleanSpec.id;
  wizardConfig.pidPreset = cleanSpec.defaultPidPreset;
  renderStep2Catalogs();
  rebuildWizardSlots();
});
$("wizThemeGrid").addEventListener("click", (e) => {
  const card = e.target.closest(".choice-card[data-theme]");
  if (!card) return;
  wizardConfig.venueTheme = card.dataset.theme;
  renderStep2Catalogs();
});

// 步驟 3 機種雷達圖與操控設定（依所選場地嚴格限制同量級球機）
function renderStep3DronesAndControls() {
  const colors = { brushed_1020: "#f59e0b", brushless_f9ab: "#3b82f6", heavy_c40: "#10b981" };
  const arena = resolveArenaConfig(wizardConfig.arenaId);
  const allowedSet = new Set(getAllowedDronesForArena(wizardConfig.arenaId).map((d) => d.id));
  const cleanMain = sanitizeDroneForArena(wizardConfig.droneType, wizardConfig.arenaId);
  wizardConfig.droneType = cleanMain.id;

  $("wizDroneGrid").innerHTML = Object.values(DRONE_CATALOG)
    .map((d) => {
      const allowed = allowedSet.has(d.id);
      const sel = allowed && d.id === wizardConfig.droneType ? "selected" : "";
      const lockCls = allowed ? "" : "locked";
      const badge = allowed
        ? `<span class="tag-pill">${d.diameterCm}cm · ${d.weightGrams}g</span>`
        : `<span class="tag-pill amber">🔒 僅限 ${d.diameterCm}cm 場地</span>`;
      return `
        <div class="choice-card ${sel} ${lockCls}" data-drone="${d.id}" data-allowed="${allowed ? "1" : "0"}" role="button" tabindex="0">
          <div class="choice-title">
            <span>${d.name}</span>
            ${badge}
          </div>
          <div class="muted">${allowed ? d.subtitle : `目前場地為 ${arena.ballDiameterCm}cm 量級，不可混用 ${d.diameterCm}cm 機種`}</div>
          <div class="radar-host">${renderDroneRadarSvg(d.stats, colors[d.id] || "#3b82f6")}</div>
        </div>`;
    })
    .join("");

  fillPidSelect($("wizPidPreset"), wizardConfig.pidPreset, wizardConfig.arenaId);
  wizardConfig.pidPreset = $("wizPidPreset").value;
  $("wizThrottleGrid")
    .querySelectorAll("button[data-throttle]")
    .forEach((b) => b.classList.toggle("active", b.dataset.throttle === wizardConfig.throttleMode));
  $("wizAttitudeGrid")
    .querySelectorAll("button[data-att]")
    .forEach((b) => b.classList.toggle("active", b.dataset.att === wizardConfig.flightMode));
  $("wizLayoutGrid")
    .querySelectorAll("button[data-layout]")
    .forEach((b) => b.classList.toggle("active", b.dataset.layout === wizardConfig.stickLayout));
  if ($("wizFeelPreset")) $("wizFeelPreset").value = wizardConfig.feelPreset || "standard";
  if ($("wizControlRef")) $("wizControlRef").value = wizardConfig.controlRef || "nose";
}

$("wizDroneGrid").addEventListener("click", (e) => {
  const card = e.target.closest(".choice-card[data-drone]");
  if (!card || card.dataset.allowed !== "1") return;
  const spec = sanitizeDroneForArena(card.dataset.drone, wizardConfig.arenaId);
  wizardConfig.droneType = spec.id;
  wizardConfig.pidPreset = spec.defaultPidPreset;
  rebuildWizardSlots();
  renderStep3DronesAndControls();
});

$("wizPidPreset").addEventListener("change", (e) => {
  wizardConfig.pidPreset = e.target.value;
  rebuildWizardSlots();
});
$("wizThrottleGrid").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-throttle]");
  if (!btn) return;
  wizardConfig.throttleMode = btn.dataset.throttle;
  renderStep3DronesAndControls();
  rebuildWizardSlots();
});
$("wizAttitudeGrid").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-att]");
  if (!btn) return;
  wizardConfig.flightMode = btn.dataset.att;
  renderStep3DronesAndControls();
});
$("wizLayoutGrid").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-layout]");
  if (!btn) return;
  wizardConfig.stickLayout = btn.dataset.layout;
  pilotInput.setStickLayout(wizardConfig.stickLayout);
  renderStep3DronesAndControls();
});
$("wizFeelPreset").addEventListener("change", (e) => {
  wizardConfig.feelPreset = pilotInput.setFeelPreset(e.target.value);
});
$("wizControlRef").addEventListener("change", (e) => {
  wizardConfig.controlRef = pilotInput.setControlRef(e.target.value);
});

// 步驟 4 確認規則與各機編制
function renderStep4SummaryAndSlots() {
  rebuildWizardSlots();
  const arena = resolveArenaConfig(wizardConfig.arenaId);
  const theme = VENUE_THEMES[wizardConfig.venueTheme] || VENUE_THEMES.lab;
  const drone = resolveDroneSpec(wizardConfig.droneType);
  const modeTxt =
    wizardConfig.playCategory === "team" ? `團體賽 ${wizardConfig.teamSize}v${wizardConfig.teamSize}` : `單人 (${wizardConfig.drillMode})`;

  $("wizSummaryBox").innerHTML = `
    <div><span class="muted">模式編制</span><br/><strong>${modeTxt}</strong></div>
    <div><span class="muted">比賽場地</span><br/><strong>${arena.shortName}</strong></div>
    <div><span class="muted">場館風格</span><br/><strong>${theme.name}</strong></div>
    <div><span class="muted">主控球機</span><br/><strong>${drone.name} (${drone.diameterCm}cm)</strong></div>
    <div><span class="muted">操控輔助</span><br/><strong>${wizardConfig.throttleMode === "manual" ? "手動油門+內八解鎖" : "自動定高"} / ${wizardConfig.stickLayout === "mode1" ? "日本手" : "美國手"}</strong></div>
  `;

  $("wizRuleGrid")
    .querySelectorAll(".choice-card[data-rule]")
    .forEach((c) => c.classList.toggle("selected", c.dataset.rule === wizardConfig.ruleMode));

  const defs = buildSlotDefs(getEffectiveTeamSize(), arena);
  const slotSel = $("wizPlayerSlot");
  slotSel.innerHTML =
    defs.map((d) => `<option value="${d.id}" ${d.id === wizardConfig.playerSlot ? "selected" : ""}>${d.label}</option>`).join("") +
    `<option value="SPEC" ${wizardConfig.playerSlot === "SPEC" ? "selected" : ""}>純觀戰（全場 AI）</option>`;

  const box = $("wizSlotsContainer");
  box.innerHTML = "";
  for (const sc of wizardConfig.slots) {
    const row = document.createElement("div");
    row.className = "slot-row";

    const lbl = document.createElement("span");
    lbl.innerHTML = `${sc.team === "red" ? "🔴" : "🔵"} <strong>${sc.id}</strong> ${sc.role === "striker" ? "攻" : "守"}`;

    const modeSel = document.createElement("select");
    modeSel.innerHTML = `
      <option value="human" ${sc.mode === "human" ? "selected" : ""}>真人</option>
      <option value="ai" ${sc.mode === "ai" ? "selected" : ""}>AI</option>
      <option value="off" ${sc.mode === "off" ? "selected" : ""}>關閉</option>
    `;
    modeSel.disabled = sc.id === wizardConfig.playerSlot;
    modeSel.addEventListener("change", () => {
      sc.mode = modeSel.value;
    });

    const rightWrap = document.createElement("div");
    rightWrap.className = "row-flex";

    const allowedDrones = getAllowedDronesForArena(wizardConfig.arenaId);
    const droneSel = document.createElement("select");
    droneSel.style.width = "145px";
    droneSel.innerHTML = allowedDrones
      .map((d) => `<option value="${d.id}" ${d.id === sc.droneType ? "selected" : ""}>${d.name}</option>`)
      .join("");
    droneSel.addEventListener("change", () => {
      sc.droneType = droneSel.value;
      const spec = sanitizeDroneForArena(sc.droneType, wizardConfig.arenaId);
      sc.pidPreset = spec.defaultPidPreset;
      if (sc.id === wizardConfig.playerSlot) {
        wizardConfig.droneType = spec.id;
        wizardConfig.pidPreset = spec.defaultPidPreset;
      }
      renderStep4SummaryAndSlots();
    });

    const pidSel = document.createElement("select");
    pidSel.style.flex = "1";
    fillPidSelect(pidSel, sc.pidPreset, wizardConfig.arenaId);
    pidSel.addEventListener("change", () => {
      sc.pidPreset = pidSel.value;
      sc.pidOverrides = null;
      if (sc.id === wizardConfig.playerSlot) wizardConfig.pidPreset = pidSel.value;
    });

    rightWrap.append(droneSel, pidSel);
    row.append(lbl, modeSel, rightWrap);
    box.appendChild(row);
  }
}

$("wizRuleGrid").addEventListener("click", (e) => {
  const card = e.target.closest(".choice-card[data-rule]");
  if (!card) return;
  wizardConfig.ruleMode = card.dataset.rule;
  renderStep4SummaryAndSlots();
});
$("wizPlayerSlot").addEventListener("change", (e) => {
  wizardConfig.playerSlot = e.target.value;
  renderStep4SummaryAndSlots();
});

// ---------------- 進入 3D 賽場 ----------------
let activeTutorial = null;

function launchArenaFromWizard() {
  activeTutorial = null;
  activePlayContext = "local";
  saveLastConfig();

  pilotInput.setStickLayout(wizardConfig.stickLayout);
  pilotInput.setThrottleMode(wizardConfig.throttleMode);
  pilotInput.setFlightMode(wizardConfig.flightMode);
  pilotInput.setFeelPreset(wizardConfig.feelPreset);
  pilotInput.setControlRef(wizardConfig.controlRef);
  $("btnFlightMode").textContent =
    pilotInput.flightMode === "angle" ? "Angle 自穩 (M)" : "Acro 手動 (M)";

  // 同步抽屜快速控制項
  $("selRuleMode").value = wizardConfig.ruleMode;
  $("selAiAggression").value = wizardConfig.aiAggression;
  syncArenaSlotSelector();

  startLocalMatch();
  audio.playConfirm();
  navigateTo("arena");

  if (localStorage.getItem(SKIP_GUIDE_KEY) !== "1") {
    startOnboarding();
  } else {
    $("arenaOnboardingCard").classList.add("hidden");
  }
}

function syncArenaSlotSelector() {
  const arena = resolveArenaConfig(wizardConfig.arenaId);
  const defs = buildSlotDefs(getEffectiveTeamSize(), arena);
  $("selPlayerSlot").innerHTML =
    defs.map((d) => `<option value="${d.id}" ${d.id === wizardConfig.playerSlot ? "selected" : ""}>${d.label}</option>`).join("") +
    `<option value="SPEC" ${wizardConfig.playerSlot === "SPEC" ? "selected" : ""}>純觀戰</option>`;
}

function startLocalMatch() {
  const arena = resolveArenaConfig(wizardConfig.arenaId);
  const ruleMode = $("selRuleMode").value || wizardConfig.ruleMode;
  wizardConfig.ruleMode = ruleMode;
  const practiceMode = ruleMode === "practice" || wizardConfig.playCategory === "single";
  const setDuration = ruleMode === "match1x1" ? 60 : 180;
  const totalSets = ruleMode === "match1x1" ? 1 : 3;
  const playerSlot = $("selPlayerSlot").value || wizardConfig.playerSlot;
  wizardConfig.playerSlot = playerSlot;

  rebuildWizardSlots();
  renderer.setArenaConfig(arena);
  renderer.setVenueTheme(wizardConfig.venueTheme);
  renderer.setTargetDrone(playerSlot);
  resetFxTracker();

  const requireArming = wizardConfig.throttleMode === "manual" && wizardConfig.playCategory === "single";
  localEngine = new ArenaMatchEngine({
    arenaId: wizardConfig.arenaId,
    venueTheme: wizardConfig.venueTheme,
    teamSize: getEffectiveTeamSize(),
    drillMode: wizardConfig.playCategory === "single" ? wizardConfig.drillMode : "free",
    throttleMode: wizardConfig.throttleMode,
    requireArming,
    skipCountdown: practiceMode,
    slots: wizardConfig.slots,
    practiceMode,
    setDuration,
    totalSets,
    aiAggression: $("selAiAggression").value || wizardConfig.aiAggression,
    seed: 20261216,
  });

  paused = false;
  $("btnPausePlay").textContent = "⏸ 暫停";
  $("arenaModeBadge").textContent = `${arena.shortName} · ${wizardConfig.playCategory === "single" ? wizardConfig.drillMode : `${wizardConfig.teamSize}v${wizardConfig.teamSize}`}`;
  $("arenaDrillHud").classList.toggle(
    "hidden",
    !(wizardConfig.playCategory === "single" && wizardConfig.drillMode !== "free") && !activeTutorial
  );
  syncTunerFromSlot(getTargetSlotConfig());
}

// ---------------- PID 即時調參抽屜 ----------------
function getTargetSlotConfig() {
  const id = activePlayContext === "multiplayer" ? mpMySlot : wizardConfig.playerSlot;
  if (!id || id === "SPEC") return null;
  return wizardConfig.slots.find((s) => s.id === id) || null;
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
  const isHeavy = base.quadKey === "QUAD_HEAVY_C40";
  const overrides = {
    angle_kp: Number($("tunAngleP").value),
    rate_kp: [Number($("tunRateP").value), Number($("tunRateP").value), base.rate_kp[2]],
    rate_ki: [Number($("tunRateI").value), Number($("tunRateI").value), base.rate_ki[2]],
    rate_kd: [Number($("tunRateD").value), Number($("tunRateD").value), base.rate_kd[2]],
    i_limit: isHeavy ? (freeze ? 0.9 : 1.5) : isBrushed ? (freeze ? 0.05 : 0.08) : freeze ? 0.12 : 0.25,
    impact_iterm_freeze: freeze,
  };
  sc.pidOverrides = overrides;

  if (activePlayContext === "multiplayer" && ws && ws.readyState === WebSocket.OPEN && mpRoomCode) {
    ws.send(JSON.stringify({ type: "update_pid", pidPreset: sc.pidPreset, pidOverrides: overrides }));
  } else if (localEngine) {
    const d = localEngine.drones.find((x) => x.id === sc.id);
    if (d) {
      const merged = resolvePidConfig(sc.pidPreset, overrides);
      merged.quadKey = d.pid.quadKey;
      d.pid = merged;
      d.controller.pid = merged;
    }
  }
}

["tunAngleP", "tunRateP", "tunRateI", "tunRateD", "tunFreeze"].forEach((id) => {
  $(id).addEventListener("input", applyTunerChange);
});

$("selPlayerSlot").addEventListener("change", () => {
  wizardConfig.playerSlot = $("selPlayerSlot").value;
  if (activePlayContext === "local") startLocalMatch();
});
$("selRuleMode").addEventListener("change", () => {
  if (activePlayContext === "local") startLocalMatch();
});
$("selAiAggression").addEventListener("change", () => {
  wizardConfig.aiAggression = $("selAiAggression").value;
  if (localEngine) localEngine.ai.setAggression(wizardConfig.aiAggression);
});

// ---------------- 場內一步步新手導覽 + Setting 設定中心 ----------------
$("rulesDiagramHost").innerHTML = renderRulesDiagramSvg();

let onboardingIdx = 0;

function getOnboardingSteps() {
  const arena = resolveArenaConfig(wizardConfig.arenaId);
  const innerCm = Math.round(arena.goalInnerRadius * 200);
  const isMode1 = pilotInput.stickLayout === "mode1";
  const isManual = pilotInput.throttleMode === "manual";
  const keyHint = isSplitTouchActive()
    ? isMode1
      ? "手機觸控雙桿（日本手）：<strong>左拇指</strong>前後俯仰／左右偏航、<strong>右拇指</strong>油門升降／左右側移；單指滑動畫面空白處可旋轉視角（橫向握持最佳）。"
      : "手機觸控雙桿（美國手）：<strong>左拇指</strong>油門升降／左右偏航、<strong>右拇指</strong>前後俯仰／左右側移；單指滑動畫面空白處可旋轉視角（橫向握持最佳）。"
    : isMode1
    ? "左手 <strong>W/S</strong> 前後俯仰、<strong>A/D</strong> 左右轉向；右手 <strong>↑/↓</strong> 油門升降、<strong>←/→</strong> 左右側移。"
    : "左手 <strong>W/S</strong> 油門升降、<strong>A/D</strong> 左右轉向；右手 <strong>↑/↓</strong> 前後俯仰、<strong>←/→</strong> 左右側移。";
  const armHint = isManual
    ? "<br/>⚠️ 目前為<strong>手動油門＋鎖定模式</strong>：請先按 <strong>U</strong>（或地面左內八）解鎖馬達再推油門！"
    : "<br/>💡 目前為<strong>自動定高模式</strong>：鬆開油門就會穩穩懸停在空中。";

  return [
    {
      title: `1. 認識球場（${arena.shortName}）與球頭／小緞帶方向`,
      body: `你現在進入的是 <strong>${arena.name}</strong>（尺寸 ${arena.length}×${arena.width}×${arena.height} m，球門淨空內徑 ${innerCm} cm）。<br/>🟢 <strong>綠燈＋尖錐＝機頭前進方向</strong>、🟣 <strong>粉紫燈棒＝機尾</strong>、🎗️ <strong>攻擊球尾端綁有飄動小緞帶</strong>，一眼區分進攻球與頭尾方向！可用滑鼠拖曳轉動視角（按 <strong>V</strong> 歸位）。`,
    },
    {
      title: "2. 試著操控與起飛看看",
      body: `現在就可以直接動手飛！鍵盤操作：${keyHint}${armHint}`,
    },
    {
      title: "3. 進球計分與退回中線規則",
      body: "只有佩戴<strong>金黃色頂環的攻擊手 (R1/B1)</strong> 由正面<strong>整顆球完全穿出</strong>對方球門才算得分；進球後進球方需全員飛回自己半場（中線後方）才算重置完成。",
    },
    {
      title: "4. 隨時點擊右上角「⚙ Setting」",
      body: "想看完整規則圖解、一鍵自動偵測 PS5 / ELRS 遙控器、切換美國手／日本手，或挑戰 3 關實戰入門教學，隨時點擊畫面右上角的 <strong>⚙ Setting</strong> 即可開啟！",
    },
  ];
}

function renderOnboardingStep() {
  const steps = getOnboardingSteps();
  onboardingIdx = Math.max(0, Math.min(steps.length - 1, onboardingIdx));
  const cur = steps[onboardingIdx];
  $("onboardStepBadge").textContent = `導覽 ${onboardingIdx + 1} / ${steps.length}`;
  $("onboardTitle").textContent = cur.title;
  $("onboardBody").innerHTML = cur.body;
  $("btnOnboardPrev").disabled = onboardingIdx === 0;
  $("btnOnboardNext").classList.toggle("hidden", onboardingIdx === steps.length - 1);
  $("btnOnboardFinish").classList.toggle("hidden", onboardingIdx !== steps.length - 1);
  $("chkOnboardDontShow").checked = localStorage.getItem(SKIP_GUIDE_KEY) === "1";
}

function startOnboarding() {
  onboardingIdx = 0;
  renderOnboardingStep();
  $("arenaOnboardingCard").classList.remove("hidden");
}

function closeOnboarding() {
  try {
    if ($("chkOnboardDontShow").checked) {
      localStorage.setItem(SKIP_GUIDE_KEY, "1");
    } else {
      localStorage.removeItem(SKIP_GUIDE_KEY);
    }
  } catch {
    // ignore
  }
  $("arenaOnboardingCard").classList.add("hidden");
  syncSettingsControlsUI();
}

$("btnOnboardPrev").addEventListener("click", () => {
  onboardingIdx -= 1;
  renderOnboardingStep();
});
$("btnOnboardNext").addEventListener("click", () => {
  onboardingIdx += 1;
  renderOnboardingStep();
});
$("btnOnboardFinish").addEventListener("click", closeOnboarding);
$("btnOnboardSkip").addEventListener("click", closeOnboarding);
$("chkOnboardDontShow").addEventListener("change", () => {
  try {
    if ($("chkOnboardDontShow").checked) localStorage.setItem(SKIP_GUIDE_KEY, "1");
    else localStorage.removeItem(SKIP_GUIDE_KEY);
  } catch {
    // ignore
  }
});

let pausedBeforeModal = false;

function switchSettingsTab(tab) {
  $("setPanelGuide").classList.toggle("hidden", tab !== "guide");
  $("setPanelGamepad").classList.toggle("hidden", tab !== "gamepad");
  $("setPanelControls").classList.toggle("hidden", tab !== "controls");

  $("setTabGuide").classList.toggle("active", tab === "guide");
  $("setTabGamepad").classList.toggle("active", tab === "gamepad");
  $("setTabControls").classList.toggle("active", tab === "controls");
}

function syncSettingsControlsUI() {
  $("setColorMode").value = currentColorMode;
  $("setVenueTheme").value = wizardConfig.venueTheme;
  $("setThrottleMode").value = pilotInput.throttleMode;
  $("setFlightMode").value = pilotInput.flightMode;
  $("setStickLayout").value = pilotInput.stickLayout;
  if ($("setFeelPreset")) $("setFeelPreset").value = pilotInput.feelPreset;
  if ($("setControlRef")) $("setControlRef").value = pilotInput.controlRef;
  if ($("setTouchLayout")) $("setTouchLayout").value = currentTouchLayout;
  $("chkOrientAssist").checked = orientAssistOn;
  $("chkShowVirtualSticks").checked = !$("virtualSticksHud").classList.contains("hidden");
  $("chkAutoOnboarding").checked = localStorage.getItem(SKIP_GUIDE_KEY) !== "1";
  $("chkAudioMute").checked = audio.muted;
  $("rngAudioVolume").value = audio.volume;
  $("lblAudioVolume").textContent = `${Math.round(audio.volume * 100)}%`;
  $("chkMotorHum").checked = audio.motorAudioEnabled;
  $("chkLowPowerMode").checked = renderer.lowPowerMode;
}

function openSettingsModal(tab = "guide") {
  pausedBeforeModal = paused;
  paused = true;
  $("btnPausePlay").textContent = "▶ 繼續";
  switchSettingsTab(tab);
  renderGamepadWizardRows();
  syncSettingsControlsUI();
  $("settingsModal").classList.remove("hidden");
}

function closeSettingsModal() {
  $("settingsModal").classList.add("hidden");
  paused = pausedBeforeModal;
  $("btnPausePlay").textContent = paused ? "▶ 繼續" : "⏸ 暫停";
}

$("btnArenaSettings").addEventListener("click", () => openSettingsModal("guide"));
$("btnCloseSettings").addEventListener("click", closeSettingsModal);
$("setTabGuide").addEventListener("click", () => switchSettingsTab("guide"));
$("setTabGamepad").addEventListener("click", () => switchSettingsTab("gamepad"));
$("setTabControls").addEventListener("click", () => switchSettingsTab("controls"));

$("btnRestartOnboarding").addEventListener("click", () => {
  closeSettingsModal();
  startOnboarding();
});

$("setThrottleMode").addEventListener("change", (e) => {
  const mode = e.target.value;
  wizardConfig.throttleMode = mode;
  pilotInput.setThrottleMode(mode);
  if (localEngine) {
    const targetId = activePlayContext === "multiplayer" ? mpMySlot : wizardConfig.playerSlot;
    const d = localEngine.drones.find((x) => x.id === targetId);
    if (d) d.controller.throttleMode = mode;
  }
});

$("setFlightMode").addEventListener("change", (e) => {
  const m = pilotInput.setFlightMode(e.target.value);
  wizardConfig.flightMode = m;
  $("btnFlightMode").textContent = m === "angle" ? "Angle 自穩 (M)" : "Acro 手動 (M)";
});

$("setStickLayout").addEventListener("change", (e) => {
  const layout = pilotInput.setStickLayout(e.target.value);
  wizardConfig.stickLayout = layout;
  renderGamepadWizardRows();
});

$("setTouchLayout").addEventListener("change", (e) => {
  applyTouchLayout(e.target.value);
});

$("setFeelPreset").addEventListener("change", (e) => {
  wizardConfig.feelPreset = pilotInput.setFeelPreset(e.target.value);
});

$("setControlRef").addEventListener("change", (e) => {
  wizardConfig.controlRef = pilotInput.setControlRef(e.target.value);
});

$("chkOrientAssist").addEventListener("change", (e) => {
  orientAssistOn = e.target.checked;
  renderer.setOrientationAssist(orientAssistOn);
});

$("chkShowVirtualSticks").addEventListener("change", (e) => {
  $("virtualSticksHud").classList.toggle("hidden", !e.target.checked);
});

$("chkAutoOnboarding").addEventListener("change", (e) => {
  try {
    if (e.target.checked) localStorage.removeItem(SKIP_GUIDE_KEY);
    else localStorage.setItem(SKIP_GUIDE_KEY, "1");
  } catch {
    // ignore
  }
});

$("setColorMode").addEventListener("change", (e) => {
  applyColorMode(e.target.value);
});

$("setVenueTheme").addEventListener("change", (e) => {
  wizardConfig.venueTheme = e.target.value;
  renderer.setVenueTheme(wizardConfig.venueTheme);
  if (localEngine) localEngine.venueTheme = wizardConfig.venueTheme;
});

$("chkAudioMute").addEventListener("change", (e) => {
  audio.setMuted(e.target.checked);
});

$("rngAudioVolume").addEventListener("input", (e) => {
  const v = Number(e.target.value);
  audio.setVolume(v);
  $("lblAudioVolume").textContent = `${Math.round(v * 100)}%`;
});

$("chkMotorHum").addEventListener("change", (e) => {
  audio.setMotorAudioEnabled(e.target.checked);
});

$("chkLowPowerMode").addEventListener("change", (e) => {
  renderer.setLowPowerMode(e.target.checked);
});

const DETECT_ORDER = [
  { key: "throttle", prompt: "第 1/4 步：請將【油門桿】往上推到底（若已停在中位，向上推高），放開回中！" },
  { key: "yaw", prompt: "第 2/4 步：請將【偏航桿 (Yaw)】向左打到底！" },
  { key: "pitch", prompt: "第 3/4 步：請將【俯仰桿 (Pitch)】往前推到底！" },
  { key: "roll", prompt: "第 4/4 步：請將【滾轉桿 (Roll)】向右打到底！" },
];
let autoDetectState = null;

function renderGamepadWizardRows() {
  const box = $("gpWizardAxisRows");
  const axisNames = { throttle: "油門 Throttle", yaw: "偏航 Yaw", pitch: "俯仰 Pitch", roll: "滾轉 Roll" };
  box.innerHTML = "";
  for (const [key, title] of Object.entries(axisNames)) {
    const cfg = pilotInput.cal.axes[key];
    const row = document.createElement("div");
    row.className = "row-between";
    row.innerHTML = `
      <span style="width:120px">${title}</span>
      <select data-wizaxis="${key}" style="width:105px">
        ${[0, 1, 2, 3, 4, 5].map((i) => `<option value="${i}" ${cfg.index === i ? "selected" : ""}>Axis ${i}</option>`).join("")}
      </select>
      <label class="row-flex"><input type="checkbox" data-wizinv="${key}" ${cfg.invert ? "checked" : ""}/> 反轉</label>
    `;
    box.appendChild(row);
  }
  $("gpWizDeadzone").value = pilotInput.cal.deadzone;
  $("lblGpWizDeadzone").textContent = pilotInput.cal.deadzone.toFixed(2);
  $("btnGpWizLayoutM2").classList.toggle("active", pilotInput.stickLayout === "mode2");
  $("btnGpWizLayoutM1").classList.toggle("active", pilotInput.stickLayout === "mode1");
}

$("gpWizardAxisRows").addEventListener("change", (e) => {
  const sel = e.target.closest("select[data-wizaxis]");
  if (sel) {
    pilotInput.cal.axes[sel.dataset.wizaxis].index = Number(sel.value);
    pilotInput.saveCalibration();
  }
  const chk = e.target.closest("input[data-wizinv]");
  if (chk) {
    pilotInput.cal.axes[chk.dataset.wizinv].invert = chk.checked;
    pilotInput.saveCalibration();
  }
});

$("gpWizDeadzone").addEventListener("input", (e) => {
  pilotInput.cal.deadzone = Number(e.target.value);
  $("lblGpWizDeadzone").textContent = pilotInput.cal.deadzone.toFixed(2);
  pilotInput.saveCalibration();
});
$("btnGpWizLayoutM2").addEventListener("click", () => {
  pilotInput.setStickLayout("mode2");
  wizardConfig.stickLayout = "mode2";
  renderGamepadWizardRows();
});
$("btnGpWizLayoutM1").addEventListener("click", () => {
  pilotInput.setStickLayout("mode1");
  wizardConfig.stickLayout = "mode1";
  renderGamepadWizardRows();
});
$("btnGpWizReset").addEventListener("click", () => {
  pilotInput.resetCalibration();
  renderGamepadWizardRows();
});

$("btnGpAutoDetect").addEventListener("click", () => {
  const base = pilotInput.snapshotRawAxes();
  if (!base) {
    $("gpAutoPrompt").textContent = "⚠️ 尚未偵測到實體手把或 USB 遙控器！請先插上裝置並任意撥動搖桿喚醒瀏覽器偵測。";
    return;
  }
  autoDetectState = { stepIdx: 0, baseline: base, cooldownUntil: 0 };
  $("gpAutoPrompt").textContent = DETECT_ORDER[0].prompt;
});

function tickGamepadAutoDetect() {
  if (!autoDetectState) return;
  const now = performance.now();
  if (now < autoDetectState.cooldownUntil) return;

  if (!autoDetectState.baseline) {
    autoDetectState.baseline = pilotInput.snapshotRawAxes();
    return;
  }

  const move = pilotInput.detectAxisMove(autoDetectState.baseline, 0.45);
  if (!move) return;

  const target = DETECT_ORDER[autoDetectState.stepIdx];
  pilotInput.cal.axes[target.key] = { index: move.index, invert: move.invert };
  pilotInput.saveCalibration();
  renderGamepadWizardRows();

  autoDetectState.stepIdx += 1;
  if (autoDetectState.stepIdx >= DETECT_ORDER.length) {
    autoDetectState = null;
    $("gpAutoPrompt").textContent = "✅ 四軸自動偵測完成！請撥動右側「即時雙搖桿測試」確認四方向是否正確。";
  } else {
    autoDetectState.baseline = null;
    autoDetectState.cooldownUntil = now + 700;
    $("gpAutoPrompt").textContent = `✅ 已綁定 ${target.key} → Axis ${move.index}。${DETECT_ORDER[autoDetectState.stepIdx].prompt}`;
  }
}

// 渲染 3 關教學卡片
function renderTutorialCards() {
  $("tutorialStageGrid").innerHTML = TUTORIAL_STAGES.map(
    (st) => `
    <div class="choice-card">
      <div class="choice-title"><span>${st.title}</span><span class="tag-pill green">關卡 ${st.index}/3</span></div>
      <p class="muted">${st.goal}</p>
      <div class="muted" style="color:#93c5fd">💡 ${st.hint}</div>
      <button class="btn primary" data-start-tut="${st.index}">開始第 ${st.index} 關挑戰 →</button>
    </div>`
  ).join("");
}

renderTutorialCards();

function startTutorialStage(stageIndex) {
  const st = TUTORIAL_STAGES.find((s) => s.index === stageIndex) || TUTORIAL_STAGES[0];
  activePlayContext = "tutorial";
  activeTutorial = {
    stage: st,
    holdSec: 0,
    impacted: false,
    impactTimer: 0,
    recoverHoldSec: 0,
    passed: false,
  };

  wizardConfig.playCategory = "single";
  wizardConfig.drillMode = st.drillMode;
  wizardConfig.arenaId = st.arenaId;
  wizardConfig.droneType = st.droneType;
  wizardConfig.throttleMode = st.throttleMode;
  wizardConfig.playerSlot = "R1";
  pilotInput.setThrottleMode(st.throttleMode);

  const arena = resolveArenaConfig(st.arenaId);
  const spec = resolveDroneSpec(st.droneType);
  renderer.setArenaConfig(arena);
  renderer.setTargetDrone("R1");

  localEngine = new ArenaMatchEngine({
    arenaId: st.arenaId,
    venueTheme: "lab",
    teamSize: 1,
    drillMode: "free",
    throttleMode: st.throttleMode,
    requireArming: st.requireArming,
    skipCountdown: true,
    practiceMode: true,
    slots: [
      { id: "R1", mode: "human", droneType: spec.id, pidPreset: spec.defaultPidPreset },
      { id: "B1", mode: "off" },
    ],
  });

  if (st.index === 1) {
    // 第 1 關從地面未解鎖狀態開始
    localEngine.drones[0].quad.reset([-1.5, 0, spec.ballRadius], [1, 0, 0, 0]);
  } else if (st.index === 2) {
    // 第 2 關從中場對準藍方球門出發
    localEngine.drones[0].quad.reset([-0.6, 0, 1.85], [1, 0, 0, 0]);
    localEngine.drones[0].controller.targetAlt = 1.85;
  }

  paused = false;
  $("btnArenaDrillNext").classList.add("hidden");
  $("arenaDrillHud").classList.remove("hidden");
  $("arenaDrillTitle").textContent = st.title;
  $("arenaDrillStatus").textContent = st.goal;
  $("arenaModeBadge").textContent = `教學第 ${st.index} 關`;
  $("arenaOnboardingCard").classList.add("hidden");
  $("settingsModal").classList.add("hidden");
  navigateTo("arena");
}

$("tutorialStageGrid").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-start-tut]");
  if (!btn) return;
  startTutorialStage(Number(btn.dataset.startTut));
});

$("btnArenaDrillNext").addEventListener("click", () => {
  if (!activeTutorial) return;
  const nextIdx = activeTutorial.stage.index + 1;
  if (nextIdx <= TUTORIAL_STAGES.length) {
    startTutorialStage(nextIdx);
  } else {
    navigateTo("wizard", { step: 1 });
  }
});

function updateTutorialProgress(snap, dt) {
  if (!activeTutorial) return;
  const st = activeTutorial.stage;
  const mine = snap.drones.find((d) => d.id === "R1");
  if (!mine) return;

  if (activeTutorial.passed) return;

  if (st.index === 1) {
    const inBand = mine.armed && mine.pos[2] >= 1.1 && mine.pos[2] <= 2.0 && mine.tiltDeg < 12.0;
    activeTutorial.holdSec = inBand ? activeTutorial.holdSec + dt : Math.max(0, activeTutorial.holdSec - dt * 0.5);
    $("arenaDrillStatus").textContent = `進度：${activeTutorial.holdSec.toFixed(1)} / ${st.requireSec.toFixed(1)} 秒（目前高度 ${mine.pos[2].toFixed(2)}m，傾角 ${mine.tiltDeg}°）`;
    if (activeTutorial.holdSec >= st.requireSec) {
      activeTutorial.passed = true;
      audio.playSuccess();
      $("arenaDrillStatus").textContent = "✅ 第 1 關完成！你已掌握解鎖起飛與穩定懸停！";
      $("btnArenaDrillNext").textContent = "前往第 2 關：穿框射門 →";
      $("btnArenaDrillNext").classList.remove("hidden");
    }
  } else if (st.index === 2) {
    $("arenaDrillStatus").textContent = `請正面完整穿過藍方球門（目前得分 ${snap.score.red} / 1）`;
    if (snap.score.red >= 1) {
      activeTutorial.passed = true;
      audio.playSuccess();
      $("arenaDrillStatus").textContent = "✅ 第 2 關完成！整球穿框破門成功！";
      $("btnArenaDrillNext").textContent = "前往第 3 關：撞擊救機 →";
      $("btnArenaDrillNext").classList.remove("hidden");
    }
  } else if (st.index === 3) {
    if (!activeTutorial.impacted && snap.time >= 1.2 && localEngine) {
      activeTutorial.impacted = true;
      localEngine.injectImpact("R1", [10.0, 4.0, 2.0], [-1.4, 0.8, 0.2]);
    }
    if (!activeTutorial.impacted) {
      $("arenaDrillStatus").textContent = `準備承受空中側向撞擊... (${Math.max(0, 1.2 - snap.time).toFixed(1)}s)`;
    } else {
      activeTutorial.impactTimer += dt;
      if (mine.tiltDeg < 10.0) activeTutorial.recoverHoldSec += dt;
      else activeTutorial.recoverHoldSec = 0;
      $("arenaDrillStatus").textContent = `撞擊後穩回進度：${activeTutorial.recoverHoldSec.toFixed(2)} / 0.80 秒（目前傾角 ${mine.tiltDeg}°）`;
      if (activeTutorial.recoverHoldSec >= 0.8) {
        activeTutorial.passed = true;
        audio.playSuccess();
        $("arenaDrillStatus").textContent = `✅ 第 3 關完成！${activeTutorial.impactTimer.toFixed(2)}s 內成功穩定救機！`;
        $("btnArenaDrillNext").textContent = "完成全部教學 → 開始自由比賽";
        $("btnArenaDrillNext").classList.remove("hidden");
      }
    }
  }
}

// ---------------- 遙測報表同步渲染 ----------------
function showTelemetryResults(telemetryObj, summaryRows, collisionEvents, subtitleText) {
  lastTelemetryObj = telemetryObj;

  $("telemetrySubtitle").textContent = subtitleText;
  renderMetricsTable($("metricsTbody"), summaryRows);
  renderCollisionList($("collisionList"), collisionEvents, (ev) => {
    drawBlackboxWaveform($("blackboxCanvas"), $("blackboxTitle"), ev);
  });

  $("labTelemetrySubtitle").textContent = subtitleText;
  renderMetricsTable($("labMetricsTbody"), summaryRows);
  renderCollisionList($("labCollisionList"), collisionEvents, (ev) => {
    drawBlackboxWaveform($("labBlackboxCanvas"), $("labBlackboxTitle"), ev);
  });
}

function exportMetricsCsv() {
  if (!lastTelemetryObj && localEngine) lastTelemetryObj = localEngine.telemetry;
  if (!lastTelemetryObj) return;
  const csv = typeof lastTelemetryObj.toCSV === "function" ? lastTelemetryObj.toCSV() : lastTelemetryObj.csv;
  if (csv) triggerDownload("drone_soccer_metrics.csv", csv, "text/csv;charset=utf-8");
}

function exportMetricsJson() {
  if (!lastTelemetryObj && localEngine) lastTelemetryObj = localEngine.telemetry;
  if (!lastTelemetryObj) return;
  const json = typeof lastTelemetryObj.toJSON === "function" ? lastTelemetryObj.toJSON() : JSON.stringify(lastTelemetryObj, null, 2);
  triggerDownload("drone_soccer_blackbox.json", json, "application/json;charset=utf-8");
}

$("btnExportCsv").addEventListener("click", exportMetricsCsv);
$("btnExportJson").addEventListener("click", exportMetricsJson);
$("btnLabExportCsv").addEventListener("click", exportMetricsCsv);
$("btnLabExportJson").addEventListener("click", exportMetricsJson);

// ---------------- 專題實驗室 AI Benchmark ----------------
$("btnRunBenchmark").addEventListener("click", async () => {
  const arenaId = $("benchArenaId").value || "fai_f9ab";
  const teamSize = Number($("benchTeamSize").value) || 3;
  const redPreset = $("benchRedPid").value;
  const bluePreset = $("benchBluePid").value;
  const durationSec = Math.max(15, Math.min(180, Number($("benchDuration").value) || 45));
  const seed = Number($("benchSeed").value) || 20261216;

  $("btnRunBenchmark").disabled = true;
  $("benchProgressBar").style.width = "0%";
  $("benchStatusText").textContent = "壓測運算中（1000 Hz 物理模擬）...";

  const res = await runBenchmarkSuite({
    arenaId,
    teamSize,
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
    `（Benchmark：${arenaId} ${teamSize}v${teamSize} · 紅 ${redPreset} vs 藍 ${bluePreset}，${durationSec}s，Seed=${seed}）`
  );
});

// ---------------- 多人連線 WebSocket ----------------
let prevMpRoomState = null;

function getWsUrl() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  let basePath = "/ws";
  if (location.pathname.startsWith("/arena_sim/web")) basePath = "/arena_sim/web/ws";
  else if (location.pathname.startsWith("/arena")) basePath = "/arena/ws";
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
    $("wsStatusText").textContent = "已斷線（單機與實驗室仍可離線使用）";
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
  const isHost = room.hostId === mpClientId;
  const isPlaying = room.state === "playing";

  $("mpRoomControls").classList.remove("hidden");
  $("mpRoomInfo").textContent = `房間代碼：${room.roomCode}（${room.players.length} 人在線${isHost ? " · 你是房主" : ""}）`;
  $("mpRoomStateBadge").textContent = isPlaying ? "🔥 比賽進行中" : "🛋 準備室 Lobby";
  $("mpRoomStateBadge").className = isPlaying ? "tag-pill amber" : "tag-pill green";

  if (room.settings) {
    $("mpArenaId").value = room.settings.arenaId;
    $("mpVenueTheme").value = room.settings.venueTheme;
    $("mpTeamSize").value = String(room.settings.teamSize);
    $("mpRuleMode").value = room.settings.ruleMode;

    wizardConfig.arenaId = room.settings.arenaId;
    wizardConfig.venueTheme = room.settings.venueTheme;
  }

  for (const id of ["mpArenaId", "mpVenueTheme", "mpTeamSize", "mpRuleMode"]) {
    $(id).disabled = !isHost || isPlaying;
  }

  $("btnMpStartMatch").classList.toggle("hidden", !isHost);
  $("btnMpStartMatch").textContent = isPlaying ? "↺ 房主重新開賽" : "▶ 房主開賽進入 3D 賽場";
  $("btnMpEnterArena").classList.toggle("hidden", !isPlaying);
  $("btnMpBackLobby").classList.toggle("hidden", !(isHost && isPlaying));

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
    actionBtn.className = "btn sm";
    if (sc.clientId === mpClientId) {
      actionBtn.textContent = "目前席位";
      actionBtn.disabled = true;
    } else if (!sc.clientId && !(isPlaying && sc.mode === "off")) {
      actionBtn.textContent = sc.mode === "off" ? "啟用並坐下" : "坐這格";
      actionBtn.addEventListener("click", () => {
        ws.send(JSON.stringify({ type: "claim_slot", slotId: sc.id }));
      });
    } else {
      actionBtn.textContent = sc.clientId ? "已被佔用" : "未開放";
      actionBtn.disabled = true;
    }

    const rightBox = document.createElement("div");
    rightBox.className = "row-flex";

    const roomArenaId = room.settings?.arenaId || "fai_f9ab";
    const allowedMpDrones = getAllowedDronesForArena(roomArenaId);
    const droneSel = document.createElement("select");
    droneSel.style.width = "140px";
    droneSel.innerHTML = allowedMpDrones
      .map((d) => `<option value="${d.id}" ${d.id === (sc.droneType || allowedMpDrones[0]?.id) ? "selected" : ""}>${d.name}</option>`)
      .join("");
    droneSel.disabled = isPlaying || (sc.clientId && sc.clientId !== mpClientId && !isHost);
    droneSel.addEventListener("change", () => {
      ws.send(JSON.stringify({ type: "set_slot_config", slotId: sc.id, droneType: droneSel.value }));
    });

    const pidSel = document.createElement("select");
    pidSel.style.width = "175px";
    fillPidSelect(pidSel, sc.pidPreset, roomArenaId);
    pidSel.disabled = sc.clientId && sc.clientId !== mpClientId && !isHost;
    pidSel.addEventListener("change", () => {
      ws.send(JSON.stringify({ type: "set_slot_config", slotId: sc.id, pidPreset: pidSel.value }));
    });
    rightBox.append(droneSel, pidSel);

    if (!sc.clientId && isHost && !isPlaying) {
      const toggleAiBtn = document.createElement("button");
      toggleAiBtn.className = "btn sm";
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

  if (prevMpRoomState !== "playing" && isPlaying) {
    activePlayContext = "multiplayer";
    resetFxTracker();
    const arenaShort = resolveArenaConfig(room.settings?.arenaId).shortName;
    $("arenaModeBadge").textContent = `多人 · ${arenaShort} · 房間 ${room.roomCode}`;
    $("arenaOnboardingCard").classList.add("hidden");
    navigateTo("arena");
  } else if (prevMpRoomState === "playing" && !isPlaying && currentScreen === "arena" && activePlayContext === "multiplayer") {
    navigateTo("multiplayer");
  }
  prevMpRoomState = room.state;
}

["mpArenaId", "mpVenueTheme", "mpTeamSize", "mpRuleMode"].forEach((id) => {
  $(id).addEventListener("change", () => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: "update_room_settings",
        settings: {
          arenaId: $("mpArenaId").value,
          venueTheme: $("mpVenueTheme").value,
          teamSize: Number($("mpTeamSize").value),
          ruleMode: $("mpRuleMode").value,
        },
      })
    );
  });
});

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
  activePlayContext = "multiplayer";
  resetFxTracker();
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "start_match" }));
});

$("btnMpEnterArena").addEventListener("click", () => {
  activePlayContext = "multiplayer";
  resetFxTracker();
  $("arenaModeBadge").textContent = `多人 · 房間 ${mpRoomCode || ""}`;
  navigateTo("arena");
});

$("btnMpBackLobby").addEventListener("click", () => {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "return_to_lobby" }));
});

$("btnMpLeave").addEventListener("click", () => {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "leave_room" }));
  mpRoomCode = null;
  mpLatestSnap = null;
  prevMpRoomState = null;
  $("mpRoomControls").classList.add("hidden");
  $("mpRoomStateBadge").textContent = "未進房";
  $("mpRoomInfo").textContent = "已離開房間。";
});

// ---------------- 賽場控制、抽屜與暫停選單 ----------------
$("btnToggleDrawer").addEventListener("click", () => {
  $("arenaDrawer").classList.toggle("hidden");
});

function togglePauseModal(forceOpen = null) {
  const modal = $("pauseModal");
  const open = forceOpen !== null ? forceOpen : modal.classList.contains("hidden");
  modal.classList.toggle("hidden", !open);
  paused = open;
  if (open) pilotInput.clearTouchSticks();
  $("btnPausePlay").textContent = paused ? "▶ 繼續" : "⏸ 暫停";
}

$("btnArenaPause").addEventListener("click", () => togglePauseModal(true));
$("btnPauseResume").addEventListener("click", () => togglePauseModal(false));
$("btnPauseRestart").addEventListener("click", () => {
  togglePauseModal(false);
  if (activePlayContext === "tutorial" && activeTutorial) {
    startTutorialStage(activeTutorial.stage.index);
  } else if (activePlayContext === "multiplayer" && ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "restart_match" }));
  } else {
    startLocalMatch();
  }
});
$("btnPauseGamepad").addEventListener("click", () => {
  togglePauseModal(false);
  openSettingsModal("gamepad");
});
$("btnPauseBackWizard").addEventListener("click", () => {
  togglePauseModal(false);
  navigateTo("wizard", { step: 2 });
});
$("btnPauseBackHome").addEventListener("click", () => {
  togglePauseModal(false);
  navigateTo("home");
});

$("btnStartRestart").addEventListener("click", () => {
  if (activePlayContext === "multiplayer") {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "restart_match" }));
  } else if (activePlayContext === "tutorial" && activeTutorial) {
    startTutorialStage(activeTutorial.stage.index);
  } else {
    startLocalMatch();
  }
});

$("btnPausePlay").addEventListener("click", () => {
  paused = !paused;
  $("btnPausePlay").textContent = paused ? "▶ 繼續" : "⏸ 暫停";
});

$("btnTestImpact").addEventListener("click", () => {
  const targetId = activePlayContext === "multiplayer" ? mpMySlot : wizardConfig.playerSlot;
  if (activePlayContext === "multiplayer") {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "test_impact", droneId: targetId === "SPEC" ? "R1" : targetId }));
    }
  } else if (localEngine) {
    localEngine.injectImpact(targetId === "SPEC" ? "R1" : targetId, [12.0, 4.0, 3.0], [-1.5, 0.5, 0.0]);
  }
});

$("btnEndMatch").addEventListener("click", () => {
  if (activePlayContext === "multiplayer") {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "request_telemetry" }));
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

$("btnVStickArm").addEventListener("click", () => pilotInput.triggerArm(700));

// ---------------- 手機雙拇指多點觸控搖桿、橫向全螢幕與轉向提示 ----------------
function bindTouchJoystick(padEl, side) {
  if (!padEl) return;
  let activePointerId = null;

  const updateFromEvent = (e) => {
    const rect = padEl.getBoundingClientRect();
    const radius = Math.max(24, rect.width * 0.5 - 8);
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    let dx = e.clientX - cx;
    let dy = -(e.clientY - cy); // 上推為正
    const dist = Math.hypot(dx, dy);
    if (dist > radius && dist > 0) {
      dx = (dx / dist) * radius;
      dy = (dy / dist) * radius;
    }
    pilotInput.setTouchStick(side, dx / radius, dy / radius, true);
  };

  const releasePointer = (e) => {
    if (activePointerId === null || (e && e.pointerId !== undefined && e.pointerId !== activePointerId)) return;
    const pid = activePointerId;
    activePointerId = null;
    padEl.classList.remove("active");
    try {
      if (padEl.hasPointerCapture?.(pid)) padEl.releasePointerCapture(pid);
    } catch {
      // ignore
    }
    pilotInput.setTouchStick(side, 0, 0, false);
  };

  padEl.addEventListener("pointerdown", (e) => {
    if (activePointerId !== null) return;
    e.preventDefault();
    e.stopPropagation();
    audio.unlock();
    activePointerId = e.pointerId;
    padEl.classList.add("active");
    try {
      padEl.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
    updateFromEvent(e);
  });

  padEl.addEventListener("pointermove", (e) => {
    if (e.pointerId !== activePointerId) return;
    e.preventDefault();
    e.stopPropagation();
    updateFromEvent(e);
  });

  padEl.addEventListener("pointerup", releasePointer);
  padEl.addEventListener("pointercancel", releasePointer);
  padEl.addEventListener("lostpointercapture", releasePointer);
}

bindTouchJoystick($("vStickLeftPad"), "left");
bindTouchJoystick($("vStickRightPad"), "right");

window.addEventListener("blur", () => pilotInput.clearTouchSticks());
document.addEventListener("visibilitychange", () => {
  if (document.hidden) pilotInput.clearTouchSticks();
});

let rotateDismissed = false;
function updateRotateOverlay() {
  const ov = $("mobileRotateOverlay");
  if (!ov) return;
  const isPortraitPhone =
    currentScreen === "arena" &&
    !rotateDismissed &&
    isTouchCapable() &&
    window.innerHeight > window.innerWidth &&
    window.innerWidth <= 920;
  ov.classList.toggle("hidden", !isPortraitPhone);
}

async function requestLandscapeFullscreen(toggleExit = false) {
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
  try {
    if (fsEl && toggleExit) {
      if (document.exitFullscreen) await document.exitFullscreen();
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    } else if (!fsEl) {
      const target = document.documentElement;
      if (target.requestFullscreen) await target.requestFullscreen();
      else if (target.webkitRequestFullscreen) target.webkitRequestFullscreen();
    }
  } catch {
    // ignore browsers without Fullscreen API
  }
  try {
    if (screen.orientation && screen.orientation.lock) {
      await screen.orientation.lock("landscape");
    }
  } catch {
    // iOS Safari 與多數桌面瀏覽器不支援強制鎖定方向，靜默略過
  }
  setTimeout(() => {
    renderer.resize();
    updateRotateOverlay();
  }, 150);
}

$("btnResetCam").addEventListener("click", () => renderer.resetCurrentCamera());
$("btnArenaFullscreen").addEventListener("click", () => requestLandscapeFullscreen(true));
$("btnRotateFullscreen").addEventListener("click", () => {
  rotateDismissed = true;
  updateRotateOverlay();
  requestLandscapeFullscreen(false);
});
$("btnRotateDismiss").addEventListener("click", () => {
  rotateDismissed = true;
  updateRotateOverlay();
});
window.addEventListener("resize", updateRotateOverlay);
window.addEventListener("orientationchange", () => setTimeout(updateRotateOverlay, 150));

// ---------------- 視角與快捷鍵 ----------------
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
  wizardConfig.flightMode = m;
  $("btnFlightMode").textContent = m === "angle" ? "Angle 自穩 (M)" : "Acro 手動 (M)";
}

let orientAssistOn = true;

$("btnCamera").addEventListener("click", cycleCamera);
$("btnFlightMode").addEventListener("click", toggleFlightMode);

window.addEventListener("keydown", (e) => {
  if (["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName)) return;
  if (currentScreen !== "arena") return;
  if (e.code === "Escape") {
    if (!$("settingsModal").classList.contains("hidden")) {
      closeSettingsModal();
    } else {
      togglePauseModal();
    }
  }
  if (e.code === "KeyC") cycleCamera();
  if (e.code === "KeyV") renderer.resetCurrentCamera();
  if (e.code === "KeyM") toggleFlightMode();
  if (e.code === "KeyH") {
    orientAssistOn = !orientAssistOn;
    renderer.setOrientationAssist(orientAssistOn);
    if ($("chkOrientAssist")) $("chkOrientAssist").checked = orientAssistOn;
  }
  if (e.code === "KeyU") pilotInput.triggerArm(700);
  if (e.code === "KeyR" && activePlayContext === "local" && localEngine) {
    const target = wizardConfig.playerSlot;
    if (target !== "SPEC") localEngine.resetDrone(target);
  }
});

// ---------------- HUD 與主迴圈 ----------------
const vStickEls = {
  leftKnob: $("vStickLeftKnob"),
  rightKnob: $("vStickRightKnob"),
  leftLabel: $("vStickLeftLabel"),
  rightLabel: $("vStickRightLabel"),
  armBadge: $("vStickArmBadge"),
};

const gpPreviewEls = {
  leftKnob: $("gpPreviewLeftKnob"),
  rightKnob: $("gpPreviewRightKnob"),
  leftLabel: $("gpPreviewLeftLabel"),
  rightLabel: $("gpPreviewRightLabel"),
};

function updateHud(snap, stick) {
  $("hudScoreRed").textContent = snap.score.red;
  $("hudScoreBlue").textContent = snap.score.blue;
  if (snap.setWins) {
    $("hudSetWins").textContent = `局分 ${snap.setWins.red}:${snap.setWins.blue}`;
  }

  // 倒數起飛或局間休息覆蓋層
  const phase = snap.matchPhase || snap.phase;
  const cdOv = $("arenaCountdownOverlay");
  if (phase === "countdown") {
    cdOv.classList.remove("hidden");
    $("arenaCountdownText").textContent = String(Math.max(1, Math.ceil(snap.countdown || 1)));
    $("arenaCountdownSub").textContent = `第 ${snap.setNumber} 局 · 地面起始區倒數起飛`;
  } else if (phase === "intermission") {
    cdOv.classList.remove("hidden");
    $("arenaCountdownText").textContent = `${Math.ceil(snap.intermissionRemaining || 1)}s`;
    $("arenaCountdownSub").textContent = `局間休息換電 · 即將進入第 ${snap.setNumber + 1} 局`;
  } else {
    cdOv.classList.add("hidden");
  }

  if (snap.practiceMode) {
    $("hudClock").textContent = `練習 · ${snap.time.toFixed(1)}s`;
  } else {
    const rem = Math.max(0, Math.ceil(snap.setTimeRemaining));
    const mm = String(Math.floor(rem / 60)).padStart(2, "0");
    const ss = String(rem % 60).padStart(2, "0");
    $("hudClock").textContent = `第 ${snap.setNumber}/${snap.totalSets} 局 · ${mm}:${ss}`;
  }

  // 單人練習關卡 HUD 更新
  if (!activeTutorial && snap.drillState && snap.drillState.mode !== "free") {
    const ds = snap.drillState;
    $("arenaDrillHud").classList.remove("hidden");
    if (ds.mode === "ring_challenge") {
      $("arenaDrillTitle").textContent = "⭕ 懸停與連續穿環挑戰";
      $("arenaDrillStatus").textContent = ds.completed
        ? `🏆 全部完成！用時 ${ds.elapsedSec.toFixed(2)}s（最佳 ${ds.bestTimeSec?.toFixed(2) || "-"}s）`
        : `進度 ${ds.ringsPassed}/${ds.totalRings} 環 · 計時 ${ds.elapsedSec.toFixed(1)}s`;
    } else if (ds.mode === "penalty_fai" || ds.mode === "penalty_fida") {
      $("arenaDrillTitle").textContent = ds.mode === "penalty_fida" ? "⚡ FIDA 5s 罰球特訓" : "🥅 FAI 10s 罰球特訓";
      $("arenaDrillStatus").textContent = `第 ${ds.attempt} 次 · 進球 ${ds.goals} / 失手 ${ds.misses} · 剩餘 ${Math.max(0, ds.shotTimer).toFixed(1)}s`;
    } else if (ds.mode === "survival") {
      $("arenaDrillTitle").textContent = "🌪️ 側風與連續撞擊生存測試";
      $("arenaDrillStatus").textContent = `生存 ${ds.survivedSec.toFixed(1)}s · 扛住 ${ds.impactsSurvived} 次撞擊 · 最佳 ${ds.bestSurvivedSec.toFixed(1)}s`;
    }
  }

  const retreatMsg = [];
  if (snap.needsRetreat.red) retreatMsg.push("🔴 紅隊退回中線中");
  if (snap.needsRetreat.blue) retreatMsg.push("🔵 藍隊退回中線中");
  $("hudRetreat").textContent = `⚠ ${retreatMsg.join(" | ")}`;
  $("hudRetreat").classList.toggle("hidden", retreatMsg.length === 0);

  if (snap.lastEvent && snap.lastEvent.text) {
    $("hudEventBanner").textContent = snap.lastEvent.text;
  }

  const targetId = activePlayContext === "multiplayer" ? mpMySlot : wizardConfig.playerSlot;
  const mine = snap.drones.find((d) => d.id === targetId);
  if (mine) {
    $("hudPilotTelemetry").textContent =
      `本機 (${mine.id}): 傾角 ${mine.tiltDeg}° | I項 ${mine.itermMn} mN·m | P/R (${stick.pitch.toFixed(2)}, ${stick.roll.toFixed(2)})`;
  } else {
    $("hudPilotTelemetry").textContent = "觀戰模式中";
  }

  updateVirtualSticksDom(vStickEls, stick, pilotInput.stickLayout, mine);
  $("btnVStickArm").classList.toggle("hidden", !(mine && !mine.armed));

  const gp = pilotInput.getConnectedGamepad();
  $("gamepadStatusBadge").textContent = gp ? `🎮 ${gp.id.slice(0, 18)}` : isTouchCapable() ? "📱 觸控雙搖桿" : "⌨ 鍵盤模式";
}

const fxTracker = {
  setNum: 1,
  redScore: 0,
  blueScore: 0,
  countdownStep: null,
  lastPhase: null,
  lastRingCount: 0,
  seenColls: new Set(),
  goalBannerUntil: 0,
};

function resetFxTracker() {
  fxTracker.setNum = 1;
  fxTracker.redScore = 0;
  fxTracker.blueScore = 0;
  fxTracker.countdownStep = null;
  fxTracker.lastPhase = null;
  fxTracker.lastRingCount = 0;
  fxTracker.seenColls.clear();
  fxTracker.goalBannerUntil = 0;
  $("arenaGoalBanner").classList.add("hidden");
}

function handleArenaAudioAndFx(snap, targetDrone) {
  const phase = snap.matchPhase || snap.phase;
  if (snap.setNumber !== fxTracker.setNum || snap.time < 0.05) {
    fxTracker.setNum = snap.setNumber || 1;
    fxTracker.redScore = snap.score.red;
    fxTracker.blueScore = snap.score.blue;
    fxTracker.seenColls.clear();
  }

  // 1. 倒數與哨音
  if (phase === "countdown") {
    const cdStep = Math.max(1, Math.ceil(snap.countdown || 1));
    if (cdStep !== fxTracker.countdownStep) {
      fxTracker.countdownStep = cdStep;
      audio.playCountdownBeep(false);
    }
  } else if (fxTracker.lastPhase === "countdown" && phase === "playing") {
    fxTracker.countdownStep = null;
    audio.playCountdownBeep(true);
  }
  fxTracker.lastPhase = phase;

  // 2. 進球彩帶粒子、音效與大螢幕彈跳橫幅
  if (snap.score.red > fxTracker.redScore) {
    fxTracker.redScore = snap.score.red;
    audio.playGoalHorn();
    renderer.spawnGoalCelebration("red");
    const banner = $("arenaGoalBanner");
    banner.className = "goal-banner red";
    $("goalBannerTitle").textContent = "GOAL!! 紅隊得分！";
    $("goalBannerSub").textContent = snap.lastEvent?.text || "全隊請迅速退回中線重置！";
    fxTracker.goalBannerUntil = performance.now() + 1500;
  } else if (snap.score.blue > fxTracker.blueScore) {
    fxTracker.blueScore = snap.score.blue;
    audio.playGoalHorn();
    renderer.spawnGoalCelebration("blue");
    const banner = $("arenaGoalBanner");
    banner.className = "goal-banner blue";
    $("goalBannerTitle").textContent = "GOAL!! 藍隊得分！";
    $("goalBannerSub").textContent = snap.lastEvent?.text || "全隊請迅速退回中線重置！";
    fxTracker.goalBannerUntil = performance.now() + 1500;
  }

  if (fxTracker.goalBannerUntil > 0 && performance.now() > fxTracker.goalBannerUntil) {
    fxTracker.goalBannerUntil = 0;
    $("arenaGoalBanner").classList.add("hidden");
  }

  // 3. 穿環成功音效
  const ringsPassed = snap.drillState?.ringsPassed || 0;
  if (ringsPassed > fxTracker.lastRingCount) {
    audio.playSuccess();
  }
  fxTracker.lastRingCount = ringsPassed;

  // 4. 碰撞波紋、球門晃動與音效（去重）
  if (snap.collisions && snap.collisions.length > 0) {
    for (const c of snap.collisions) {
      const key = `${c.t.toFixed(3)}|${c.droneId}|${c.type}`;
      if (fxTracker.seenColls.has(key)) continue;
      fxTracker.seenColls.add(key);
      if (fxTracker.seenColls.size > 80) {
        const first = fxTracker.seenColls.values().next().value;
        fxTracker.seenColls.delete(first);
      }

      if (snap.time - c.t < 0.08) {
        audio.playCollision(c.type, c.relSpeed);
        renderer.spawnShockwave(c.pos, c.type === "goal_rim" ? 0x38bdf8 : 0xf59e0b);
        if (c.type === "net") {
          renderer.spawnNetRipple(c.pos, snap.arena || renderer.arena);
        } else if (c.type === "goal_rim" || c.type === "goal_post") {
          renderer.triggerGoalWobble(c.otherId, c.relSpeed);
        }
      }
    }
  }

  // 5. 可選馬達變頻嗡鳴聲（預設關閉）
  if (targetDrone && targetDrone.enabled && targetDrone.motorNorm) {
    const avg = targetDrone.motorNorm.reduce((a, b) => a + b, 0) / 4;
    const active = !paused && phase === "playing" && targetDrone.armed !== false;
    audio.updateMotorHum(avg, targetDrone.quadKey === "QUAD_BRUSHED_1020", active);
  } else {
    audio.updateMotorHum(0, false, false);
  }
}

let lastTime = performance.now();
let mpInputAccum = 0;

function tick(now) {
  const dt = Math.min(0.04, (now - lastTime) / 1000);
  lastTime = now;

  const stick = pilotInput.readStick();
  const gp = pilotInput.getConnectedGamepad();
  $("homeGamepadBadge").textContent = gp
    ? `🎮 ${gp.id.slice(0, 22)}`
    : isTouchCapable()
    ? "📱 觸控雙桿就緒"
    : "⌨ 鍵盤就緒";

  if (!$("settingsModal").classList.contains("hidden")) {
    $("gpWizStatus").textContent = gp ? `已連線：${gp.id.slice(0, 24)}` : "等待實體手把...";
    updateVirtualSticksDom(gpPreviewEls, stick, pilotInput.stickLayout, null);
    tickGamepadAutoDetect();
  }

  if (currentScreen === "arena") {
    if (activePlayContext === "multiplayer" && mpRoomCode && mpLatestSnap) {
      mpInputAccum += dt;
      if (mpInputAccum >= 0.033 && ws && ws.readyState === WebSocket.OPEN && mpMySlot !== "SPEC") {
        mpInputAccum = 0;
        ws.send(JSON.stringify({ type: "input", stick }));
      }
      renderer.updateFromSnapshot(mpLatestSnap, dt);
      updateHud(mpLatestSnap, stick);
      const mine = mpLatestSnap.drones.find((d) => d.id === mpMySlot);
      handleArenaAudioAndFx(mpLatestSnap, mine);
    } else if (localEngine) {
      const playerSlot = wizardConfig.playerSlot;
      if (playerSlot !== "SPEC") {
        localEngine.setHumanInput(playerSlot, stick);
      }
      if (!paused) {
        localEngine.advance(dt);
      }
      const snap = localEngine.getSnapshot();
      renderer.updateFromSnapshot(snap, dt);
      updateHud(snap, stick);
      const mine = snap.drones.find((d) => d.id === playerSlot);
      handleArenaAudioAndFx(snap, mine);
      if (!paused && activeTutorial) {
        updateTutorialProgress(snap, dt);
      }
    }
  } else {
    audio.updateMotorHum(0, false, false);
    renderer.updateShowcase(dt, wizardConfig.droneType, wizardConfig.arenaId, wizardConfig.venueTheme);
  }

  requestAnimationFrame(tick);
}

// ---------------- 啟動與 Hash 深連結分流 ----------------
function bootFromHash() {
  const h = (location.hash || "").toLowerCase();
  if (h === "#quick" && loadSavedConfig()) {
    launchArenaFromWizard();
  } else if (h === "#wizard" || h === "#guide") {
    navigateTo("wizard", { step: 1, skipHash: true });
  } else if (h === "#multiplayer") {
    navigateTo("multiplayer", { skipHash: true });
  } else if (h === "#lab") {
    navigateTo("lab", { skipHash: true });
  } else {
    navigateTo("home", { skipHash: true });
  }
}

bootFromHash();
requestAnimationFrame(tick);

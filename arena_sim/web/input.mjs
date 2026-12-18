/**
 * input.mjs — 瀏覽器 Gamepad API（USB ELRS / EdgeTX / PS5 / Xbox Mode 1/2 + 自動偵測）與鍵盤操作
 */

const STORAGE_KEY_V2 = "arena_sim_gamepad_cal_v2";
const STORAGE_KEY_V1 = "arena_sim_gamepad_cal_v1";

const DEFAULT_CAL = {
  deadzone: 0.05,
  stickLayout: "mode2", // 'mode2' | 'mode1'
  axes: {
    throttle: { index: 1, invert: true },
    yaw: { index: 0, invert: false },
    pitch: { index: 3, invert: true },
    roll: { index: 2, invert: false },
  },
};

export class PilotInput {
  constructor() {
    this.keys = new Set();
    this.flightMode = "angle"; // 'angle' | 'acro'
    this.throttleMode = "alt_hold"; // 'alt_hold' | 'manual'
    this.cal = this._loadCalibration();
    this.stickLayout = this.cal.stickLayout || "mode2";
    this.activeGamepadId = null;
    this._armPulseUntil = 0;
    this.touchStick = { leftX: 0, leftY: 0, rightX: 0, rightY: 0 };
    this.touchActive = { left: false, right: false };
    this._touchDeadzone = 0.04;

    this._onKeyDown = (e) => {
      if (["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName)) return;
      const code = e.code;
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(code)) {
        e.preventDefault();
      }
      this.keys.add(code);
    };
    this._onKeyUp = (e) => {
      this.keys.delete(e.code);
    };
    window.addEventListener("keydown", this._onKeyDown);
    window.addEventListener("keyup", this._onKeyUp);
  }

  _loadCalibration() {
    try {
      const rawV2 = localStorage.getItem(STORAGE_KEY_V2);
      if (rawV2) {
        const parsed = JSON.parse(rawV2);
        if (parsed && parsed.axes) {
          return {
            deadzone: Number(parsed.deadzone ?? 0.05),
            stickLayout: parsed.stickLayout === "mode1" ? "mode1" : "mode2",
            axes: { ...DEFAULT_CAL.axes, ...parsed.axes },
          };
        }
      }
      const rawV1 = localStorage.getItem(STORAGE_KEY_V1);
      if (rawV1) {
        const parsed = JSON.parse(rawV1);
        if (parsed && parsed.axes) {
          return {
            deadzone: Number(parsed.deadzone ?? 0.05),
            stickLayout: "mode2",
            axes: { ...DEFAULT_CAL.axes, ...parsed.axes },
          };
        }
      }
    } catch {
      // ignore storage errors
    }
    return JSON.parse(JSON.stringify(DEFAULT_CAL));
  }

  saveCalibration() {
    this.cal.stickLayout = this.stickLayout;
    try {
      localStorage.setItem(STORAGE_KEY_V2, JSON.stringify(this.cal));
    } catch {
      // ignore storage errors
    }
  }

  resetCalibration() {
    const keepLayout = this.stickLayout;
    this.cal = JSON.parse(JSON.stringify(DEFAULT_CAL));
    this.cal.stickLayout = keepLayout;
    this.saveCalibration();
  }

  setStickLayout(layout) {
    this.stickLayout = layout === "mode1" ? "mode1" : "mode2";
    this.cal.stickLayout = this.stickLayout;
    this.saveCalibration();
    return this.stickLayout;
  }

  setThrottleMode(mode) {
    this.throttleMode = mode === "manual" ? "manual" : "alt_hold";
    return this.throttleMode;
  }

  setFlightMode(mode) {
    this.flightMode = mode === "acro" ? "acro" : "angle";
    return this.flightMode;
  }

  toggleFlightMode() {
    this.flightMode = this.flightMode === "angle" ? "acro" : "angle";
    return this.flightMode;
  }

  triggerArm(durationMs = 600) {
    this._armPulseUntil = performance.now() + durationMs;
  }

  _applyTouchDeadzone(v) {
    const dz = this._touchDeadzone;
    if (Math.abs(v) < dz) return 0;
    const sign = Math.sign(v);
    return (sign * (Math.abs(v) - dz)) / (1.0 - dz);
  }

  setTouchStick(side, x, y, active = true) {
    const cx = this._applyTouchDeadzone(Math.max(-1, Math.min(1, Number(x) || 0)));
    const cy = this._applyTouchDeadzone(Math.max(-1, Math.min(1, Number(y) || 0)));
    if (side === "left") {
      this.touchStick.leftX = cx;
      this.touchStick.leftY = cy;
      this.touchActive.left = Boolean(active);
    } else if (side === "right") {
      this.touchStick.rightX = cx;
      this.touchStick.rightY = cy;
      this.touchActive.right = Boolean(active);
    }
  }

  clearTouchSticks() {
    this.touchStick.leftX = 0;
    this.touchStick.leftY = 0;
    this.touchStick.rightX = 0;
    this.touchStick.rightY = 0;
    this.touchActive.left = false;
    this.touchActive.right = false;
  }

  isTouchActive() {
    return Boolean(this.touchActive.left || this.touchActive.right);
  }

  _applyDeadzone(v) {
    const dz = this.cal.deadzone ?? 0.05;
    if (Math.abs(v) < dz) return 0;
    const sign = Math.sign(v);
    return (sign * (Math.abs(v) - dz)) / (1.0 - dz);
  }

  getConnectedGamepad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const gp of pads) {
      if (gp && gp.connected) {
        this.activeGamepadId = gp.id;
        return gp;
      }
    }
    this.activeGamepadId = null;
    return null;
  }

  snapshotRawAxes() {
    const gp = this.getConnectedGamepad();
    if (!gp) return null;
    return [...gp.axes];
  }

  detectAxisMove(baseline, threshold = 0.45) {
    const gp = this.getConnectedGamepad();
    if (!gp || !baseline) return null;
    let bestIdx = -1;
    let bestAbs = 0;
    let bestDelta = 0;
    const count = Math.min(gp.axes.length, baseline.length);
    for (let i = 0; i < count; i++) {
      const delta = gp.axes[i] - baseline[i];
      const absD = Math.abs(delta);
      if (absD > threshold && absD > bestAbs) {
        bestAbs = absD;
        bestIdx = i;
        bestDelta = delta;
      }
    }
    if (bestIdx < 0) return null;
    // 使用者依指示將搖桿「推高 / 推前 / 推右」時，若原始軸變負，則需反轉
    return {
      index: bestIdx,
      invert: bestDelta < 0,
      delta: bestDelta,
    };
  }

  readStick() {
    let throttle = 0;
    let yaw = 0;
    let pitch = 0;
    let roll = 0;

    // 1. 鍵盤操作（依美國手 Mode 2 / 日本手 Mode 1 自動切換升降與前後）
    if (this.stickLayout === "mode1") {
      // Mode 1 日本手：左手 W/S=Pitch，A/D=Yaw；右手 上下/IK=Throttle，左右/JL=Roll
      if (this.keys.has("KeyW")) pitch += 1;
      if (this.keys.has("KeyS")) pitch -= 1;
      if (this.keys.has("KeyA")) yaw += 1;
      if (this.keys.has("KeyD")) yaw -= 1;

      if (this.keys.has("ArrowUp") || this.keys.has("KeyI") || this.keys.has("Space")) throttle += 1;
      if (this.keys.has("ArrowDown") || this.keys.has("KeyK") || this.keys.has("ShiftLeft")) throttle -= 1;
      if (this.keys.has("ArrowRight") || this.keys.has("KeyL")) roll += 1;
      if (this.keys.has("ArrowLeft") || this.keys.has("KeyJ")) roll -= 1;
    } else {
      // Mode 2 美國手：左手 W/S=Throttle，A/D=Yaw；右手 上下/IK=Pitch，左右/JL=Roll
      if (this.keys.has("KeyW") || this.keys.has("Space")) throttle += 1;
      if (this.keys.has("KeyS") || this.keys.has("ShiftLeft")) throttle -= 1;
      if (this.keys.has("KeyA")) yaw += 1;
      if (this.keys.has("KeyD")) yaw -= 1;

      if (this.keys.has("ArrowUp") || this.keys.has("KeyI")) pitch += 1;
      if (this.keys.has("ArrowDown") || this.keys.has("KeyK")) pitch -= 1;
      if (this.keys.has("ArrowRight") || this.keys.has("KeyL")) roll += 1;
      if (this.keys.has("ArrowLeft") || this.keys.has("KeyJ")) roll -= 1;
    }

    // 2. Gamepad API 疊加
    const gp = this.getConnectedGamepad();
    if (gp) {
      const readAxis = (cfg) => {
        if (!cfg) return 0;
        const raw = gp.axes[cfg.index] ?? 0;
        const val = cfg.invert ? -raw : raw;
        return this._applyDeadzone(Math.max(-1, Math.min(1, val)));
      };
      const gThr = readAxis(this.cal.axes.throttle);
      const gYaw = readAxis(this.cal.axes.yaw);
      const gPit = readAxis(this.cal.axes.pitch);
      const gRol = readAxis(this.cal.axes.roll);

      if (Math.abs(gThr) > Math.abs(throttle)) throttle = gThr;
      if (Math.abs(gYaw) > Math.abs(yaw)) yaw = gYaw;
      if (Math.abs(gPit) > Math.abs(pitch)) pitch = gPit;
      if (Math.abs(gRol) > Math.abs(roll)) roll = gRol;
    }

    // 3. 手機觸控虛擬雙搖桿疊加（支援美國手 Mode 2 / 日本手 Mode 1）
    const tYaw = -this.touchStick.leftX;
    const tRol = this.touchStick.rightX;
    const tThr = this.stickLayout === "mode1" ? this.touchStick.rightY : this.touchStick.leftY;
    const tPit = this.stickLayout === "mode1" ? this.touchStick.leftY : this.touchStick.rightY;

    if (Math.abs(tThr) > Math.abs(throttle)) throttle = tThr;
    if (Math.abs(tYaw) > Math.abs(yaw)) yaw = tYaw;
    if (Math.abs(tPit) > Math.abs(pitch)) pitch = tPit;
    if (Math.abs(tRol) > Math.abs(roll)) roll = tRol;

    throttle = Math.max(-1, Math.min(1, throttle));
    yaw = Math.max(-1, Math.min(1, yaw));
    pitch = Math.max(-1, Math.min(1, pitch));
    roll = Math.max(-1, Math.min(1, roll));

    const armCmd = this.keys.has("KeyU") || performance.now() < this._armPulseUntil;

    // 虛擬雙搖桿對應螢幕座標：leftX (-yaw 朝右), leftY (上為正), rightX (roll), rightY (上為正)
    const leftX = -yaw;
    const leftY = this.stickLayout === "mode1" ? pitch : throttle;
    const rightX = roll;
    const rightY = this.stickLayout === "mode1" ? throttle : pitch;

    return {
      throttle,
      yaw,
      pitch,
      roll,
      mode: this.flightMode,
      throttleMode: this.throttleMode,
      armCmd,
      leftX,
      leftY,
      rightX,
      rightY,
    };
  }
}

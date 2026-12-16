/**
 * input.mjs — 瀏覽器 Gamepad API（USB ELRS / EdgeTX 美國手 Mode 2 + 校準）與鍵盤操作
 */

const STORAGE_KEY = "arena_sim_gamepad_cal_v1";

const DEFAULT_CAL = {
  deadzone: 0.05,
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
    this.cal = this._loadCalibration();
    this.activeGamepadId = null;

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
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.axes) return parsed;
      }
    } catch {
      // ignore
    }
    return JSON.parse(JSON.stringify(DEFAULT_CAL));
  }

  saveCalibration() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.cal));
    } catch {
      // ignore
    }
  }

  resetCalibration() {
    this.cal = JSON.parse(JSON.stringify(DEFAULT_CAL));
    this.saveCalibration();
  }

  toggleFlightMode() {
    this.flightMode = this.flightMode === "angle" ? "acro" : "angle";
    return this.flightMode;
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

  readStick() {
    let throttle = 0;
    let yaw = 0;
    let pitch = 0;
    let roll = 0;

    // 1. 鍵盤操作（W/S 油門升降、A/D 偏航、方向鍵或 I/J/K/L 俯仰滾轉）
    if (this.keys.has("KeyW") || this.keys.has("Space")) throttle += 1;
    if (this.keys.has("KeyS") || this.keys.has("ShiftLeft")) throttle -= 1;
    if (this.keys.has("KeyA")) yaw += 1;
    if (this.keys.has("KeyD")) yaw -= 1;

    if (this.keys.has("ArrowUp") || this.keys.has("KeyI")) pitch += 1;
    if (this.keys.has("ArrowDown") || this.keys.has("KeyK")) pitch -= 1;
    if (this.keys.has("ArrowRight") || this.keys.has("KeyL")) roll += 1;
    if (this.keys.has("ArrowLeft") || this.keys.has("KeyJ")) roll -= 1;

    // 2. Gamepad API 疊加（若有接 USB 遙控器）
    const gp = this.getConnectedGamepad();
    if (gp) {
      const readAxis = (cfg) => {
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

    return {
      throttle: Math.max(-1, Math.min(1, throttle)),
      yaw: Math.max(-1, Math.min(1, yaw)),
      pitch: Math.max(-1, Math.min(1, pitch)),
      roll: Math.max(-1, Math.min(1, roll)),
      mode: this.flightMode,
    };
  }
}

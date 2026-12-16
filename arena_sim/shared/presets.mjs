/**
 * presets.mjs — 與 config.py / presets.json 同步的物理與 PID 參數設定
 * 跨瀏覽器與 Node.js ES Module 零相依匯出。
 */

const DEG2RAD = Math.PI / 180.0;

export const QUAD = {
  mass: 0.28,
  arm_length: 0.07,
  inertia: [0.0006, 0.0006, 0.0011],
  motor_max_thrust: 4.0,
  motor_min_thrust: 0.05,
  motor_tau: 0.02,
  yaw_coeff: 0.012,
  drag_coeff: 0.08,
  gravity: 9.81,
};

export const QUAD_BRUSHED_1020 = {
  mass: 0.1,
  arm_length: 0.059,
  inertia: [0.00022, 0.00022, 0.0004],
  motor_max_thrust: 0.6,
  motor_min_thrust: 0.02,
  motor_tau: 0.04,
  yaw_coeff: 0.008,
  drag_coeff: 0.06,
  gravity: 9.81,
};

export const QUAD_CATALOG = {
  QUAD,
  QUAD_BRUSHED_1020,
};

export const SENSOR = {
  gyro_noise_std: 0.02,
  gyro_limit: 2000.0 * DEG2RAD,
  gyro_lpf_hz: 90.0,
  control_delay: 0.002,
  dterm_lpf_hz: 100.0,
  cog_offset_torque: [0.004, -0.003, 0.0],
};

export const IMPACT_DETECT = {
  gyro_jump_threshold: 3000.0,
  freeze_time: 0.15,
};

export const ALT_PID = {
  kp: 6.0,
  ki: 2.0,
  kd: 4.0,
};

export const ARENA = {
  length: 10.0,
  width: 5.0,
  height: 3.0,
  goalXOffset: 3.2,
  goalHeight: 1.85,
  goalRadius: 0.3,
  goalTubeRadius: 0.035,
  ballRadius: 0.1,
  setDuration: 180.0,
  totalSets: 3,
  dt: 0.001,
};

export const PID_SETS = {
  "A_預設": {
    key: "A",
    label: "A_預設",
    description: "出廠保守值（無抗飽和）",
    quadKey: "QUAD",
    angle_kp: 8.0,
    max_rate: 600.0 * DEG2RAD,
    rate_kp: [0.02, 0.02, 0.03],
    rate_ki: [0.28, 0.28, 0.3],
    rate_kd: [0.0005, 0.0005, 0.0],
    i_limit: 0.25,
    impact_iterm_freeze: false,
  },
  "B_手動調參": {
    key: "B",
    label: "B_手動調參",
    description: "競技高增益調參（無抗飽和）",
    quadKey: "QUAD",
    angle_kp: 12.0,
    max_rate: 800.0 * DEG2RAD,
    rate_kp: [0.045, 0.045, 0.035],
    rate_ki: [0.6, 0.6, 0.4],
    rate_kd: [0.0005, 0.0005, 0.0],
    i_limit: 0.25,
    impact_iterm_freeze: false,
  },
  "C_手動調參+抗積分飽和": {
    key: "C",
    label: "C_手動調參+抗積分飽和",
    description: "競技調參 + 撞後 I 項清除凍結 0.15 s",
    quadKey: "QUAD",
    angle_kp: 12.0,
    max_rate: 800.0 * DEG2RAD,
    rate_kp: [0.045, 0.045, 0.035],
    rate_ki: [0.6, 0.6, 0.4],
    rate_kd: [0.0005, 0.0005, 0.0],
    i_limit: 0.12,
    impact_iterm_freeze: true,
  },
  "D_P過低D過高": {
    key: "D",
    label: "D_P過低D過高",
    description: "不良調參對照組（P 低 D 高震盪）",
    quadKey: "QUAD",
    angle_kp: 12.0,
    max_rate: 800.0 * DEG2RAD,
    rate_kp: [0.02, 0.02, 0.035],
    rate_ki: [0.28, 0.28, 0.3],
    rate_kd: [0.001, 0.001, 0.0],
    i_limit: 0.25,
    impact_iterm_freeze: false,
  },
  "E_天穹有刷機": {
    key: "E",
    label: "E_天穹有刷機",
    description: "100g / 118mm 軸距 / 1020 有刷 / 2S 7.4V",
    quadKey: "QUAD_BRUSHED_1020",
    angle_kp: 6.0,
    max_rate: 500.0 * DEG2RAD,
    rate_kp: [0.008, 0.008, 0.012],
    rate_ki: [0.1, 0.1, 0.12],
    rate_kd: [0.00018, 0.00018, 0.0],
    i_limit: 0.08,
    impact_iterm_freeze: false,
  },
};

export function resolvePidConfig(presetNameOrObj, overrides = null) {
  const base =
    typeof presetNameOrObj === "string"
      ? PID_SETS[presetNameOrObj] || PID_SETS["C_手動調參+抗積分飽和"]
      : presetNameOrObj || PID_SETS["C_手動調參+抗積分飽和"];

  const merged = {
    key: base.key || "Custom",
    label: base.label || "Custom",
    description: base.description || "",
    quadKey: (overrides && overrides.quadKey) || base.quadKey || "QUAD",
    angle_kp: Number((overrides && overrides.angle_kp) ?? base.angle_kp),
    max_rate: Number((overrides && overrides.max_rate) ?? base.max_rate),
    rate_kp: [...((overrides && overrides.rate_kp) || base.rate_kp)],
    rate_ki: [...((overrides && overrides.rate_ki) || base.rate_ki)],
    rate_kd: [...((overrides && overrides.rate_kd) || base.rate_kd)],
    i_limit: Number((overrides && overrides.i_limit) ?? base.i_limit),
    impact_iterm_freeze: Boolean(
      overrides && overrides.impact_iterm_freeze !== undefined
        ? overrides.impact_iterm_freeze
        : base.impact_iterm_freeze
    ),
  };
  return merged;
}

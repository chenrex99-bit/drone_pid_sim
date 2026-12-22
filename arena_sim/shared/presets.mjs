/**
 * presets.mjs — 與 config.py / presets.json 同步的物理、場地、機種、主題與 PID 參數設定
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
  ballRadius: 0.1,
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
  ballRadius: 0.1,
};

export const QUAD_HEAVY_C40 = {
  mass: 1.15,
  arm_length: 0.135,
  inertia: [0.0085, 0.0085, 0.0155],
  motor_max_thrust: 12.5,
  motor_min_thrust: 0.15,
  motor_tau: 0.025,
  yaw_coeff: 0.018,
  drag_coeff: 0.16,
  gravity: 9.81,
  ballRadius: 0.2,
};

export const QUAD_CATALOG = {
  QUAD,
  QUAD_BRUSHED_1020,
  QUAD_HEAVY_C40,
};

export const DRONE_CATALOG = {
  brushed_1020: {
    id: "brushed_1020",
    name: "天穹 2S 有刷入門機",
    subtitle: "100g / 118mm 軸距 / 1020 有刷 / 2S 7.4V",
    quadKey: "QUAD_BRUSHED_1020",
    ballRadius: 0.1,
    diameterCm: 20,
    weightGrams: 100,
    battery: "2S 7.4V 450mAh",
    defaultPidPreset: "E_天穹有刷機",
    stats: {
      twr: 52,
      agility: 68,
      crashResist: 42,
      endurance: 88,
      stability: 84,
    },
  },
  brushless_f9ab: {
    id: "brushless_f9ab",
    name: "F9A-B 4S 無刷競技機",
    subtitle: "280g / 140mm 軸距 / 無刷 / 4S LiPo（專題主角機）",
    quadKey: "QUAD",
    ballRadius: 0.1,
    diameterCm: 20,
    weightGrams: 280,
    battery: "4S 14.8V 850mAh",
    defaultPidPreset: "C_手動調參+抗積分飽和",
    stats: {
      twr: 95,
      agility: 94,
      crashResist: 85,
      endurance: 64,
      stability: 90,
    },
  },
  heavy_c40: {
    id: "heavy_c40",
    name: "Class 40 6S 大型重型球機",
    subtitle: "1.15kg / 40cm 球徑 / 270mm 軸距 / 6S 重裝衝突型",
    quadKey: "QUAD_HEAVY_C40",
    ballRadius: 0.2,
    diameterCm: 40,
    weightGrams: 1150,
    battery: "6S 22.2V 2600mAh",
    defaultPidPreset: "F_Class40重型機",
    stats: {
      twr: 82,
      agility: 58,
      crashResist: 96,
      endurance: 74,
      stability: 86,
    },
  },
};

export function resolveDroneSpec(droneTypeOrQuadKey) {
  if (DRONE_CATALOG[droneTypeOrQuadKey]) {
    return DRONE_CATALOG[droneTypeOrQuadKey];
  }
  const byQuad = Object.values(DRONE_CATALOG).find((d) => d.quadKey === droneTypeOrQuadKey);
  return byQuad || DRONE_CATALOG.brushless_f9ab;
}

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

function makeArenaSpec(spec) {
  const goalRadius = Number(((spec.goalInnerRadius + spec.goalOuterRadius) * 0.5).toFixed(4));
  const goalTubeRadius = Number(((spec.goalOuterRadius - spec.goalInnerRadius) * 0.5).toFixed(4));
  const ballDiameterCm = spec.ballDiameterCm || 20;
  return {
    ...spec,
    goalRadius,
    goalTubeRadius,
    ballDiameterCm,
    ballRadius: ballDiameterCm / 200,
    setDuration: 180.0,
    totalSets: 3,
    dt: 0.001,
  };
}

export const ARENA_CATALOG = {
  fai_f9ab: makeArenaSpec({
    id: "fai_f9ab",
    name: "FAI F9A-B / 台灣天穹盃標準場",
    shortName: "F9A-B (6×3×3m)",
    description: "台灣校園與 F9A-B 3v3 主流賽事規格，40 cm 淨空球門內徑（限 20cm 球機）",
    length: 6.0,
    width: 3.0,
    height: 3.0,
    goalXOffset: 2.0,
    goalHeight: 1.85,
    goalInnerRadius: 0.2,
    goalOuterRadius: 0.35,
    goalDepth: 0.1,
    ballDiameterCm: 20,
    allowedDrones: ["brushed_1020", "brushless_f9ab"],
    recommendedDrone: "brushless_f9ab",
    recommendedTeamSize: 3,
  }),
  fida_c20: makeArenaSpec({
    id: "fida_c20",
    name: "FIDA Class 20 國際標準場",
    shortName: "FIDA C20 (8×4×3m)",
    description: "30 cm 緊湊球門內徑，20 cm 球機僅餘 10 cm 淨空餘裕（限 20cm 球機）",
    length: 8.0,
    width: 4.0,
    height: 3.0,
    goalXOffset: 2.8,
    goalHeight: 1.85,
    goalInnerRadius: 0.15,
    goalOuterRadius: 0.25,
    goalDepth: 0.1,
    ballDiameterCm: 20,
    allowedDrones: ["brushed_1020", "brushless_f9ab"],
    recommendedDrone: "brushless_f9ab",
    recommendedTeamSize: 3,
  }),
  fai_f9aa: makeArenaSpec({
    id: "fai_f9aa",
    name: "FAI F9A-A / Class 40 大型職業場",
    shortName: "F9A-A (14×7×5m)",
    description: "國際 5v5 與 40 cm 重型球機專用大場館，60 cm 淨空大球門（限 40cm 球機）",
    length: 14.0,
    width: 7.0,
    height: 5.0,
    goalXOffset: 5.0,
    goalHeight: 2.5,
    goalInnerRadius: 0.3,
    goalOuterRadius: 0.5,
    goalDepth: 0.12,
    ballDiameterCm: 40,
    allowedDrones: ["heavy_c40"],
    recommendedDrone: "heavy_c40",
    recommendedTeamSize: 5,
  }),
};

export function resolveArenaConfig(arenaId = "fai_f9ab") {
  const base = ARENA_CATALOG[arenaId] || ARENA_CATALOG.fai_f9ab;
  return { ...base };
}

export function getAllowedDronesForArena(arenaId = "fai_f9ab") {
  const arena = resolveArenaConfig(arenaId);
  const allowed = arena.allowedDrones || ["brushed_1020", "brushless_f9ab"];
  return allowed.map((id) => DRONE_CATALOG[id]).filter(Boolean);
}

export function sanitizeDroneForArena(droneTypeOrQuadKey, arenaId = "fai_f9ab") {
  const arena = resolveArenaConfig(arenaId);
  const allowed = arena.allowedDrones || ["brushed_1020", "brushless_f9ab"];
  const spec = resolveDroneSpec(droneTypeOrQuadKey);
  if (allowed.includes(spec.id)) {
    return spec;
  }
  return resolveDroneSpec(arena.recommendedDrone || allowed[0]);
}

export function getAllowedPidPresetsForArena(arenaId = "fai_f9ab") {
  const allowedQuadKeys = new Set(getAllowedDronesForArena(arenaId).map((d) => d.quadKey));
  return Object.keys(PID_SETS).filter((key) => allowedQuadKeys.has(PID_SETS[key].quadKey));
}

export const ARENA = ARENA_CATALOG.fai_f9ab;

export const VENUE_THEMES = {
  gymnasium: {
    id: "gymnasium",
    name: "大學室內體育館",
    description: "楓木地板、場邊觀眾看台與明亮校園比賽照明",
    skyHex: "#0f172a",
    floorStyle: "wood",
  },
  esports: {
    id: "esports",
    name: "電競舞台館",
    description: "深邃暗夜舞台、紅藍聚光燈與高懸即時記分大螢幕",
    skyHex: "#050711",
    floorStyle: "esports",
  },
  lab: {
    id: "lab",
    name: "科技飛控實驗室",
    description: "校準座標網格地板、防撞護牆與高對比測試空間",
    skyHex: "#060b16",
    floorStyle: "grid",
  },
};

export const CONTROL_PROFILES = {
  throttleModes: {
    alt_hold: {
      id: "alt_hold",
      name: "新手自動定高 (Alt-Hold)",
      description: "鬆開油門桿自動穩定懸停，適合初次體驗與專注走位射門",
    },
    manual: {
      id: "manual",
      name: "比賽真實手動油門 + 內八解鎖",
      description: "油門直控四馬達總推力；起飛前須於地面執行左內八解鎖",
    },
  },
  stickLayouts: {
    mode2: {
      id: "mode2",
      name: "Mode 2（美國手）",
      leftStick: "油門 (Z) / 偏航 (Yaw)",
      rightStick: "俯仰 (Pitch) / 橫滾 (Roll)",
    },
    mode1: {
      id: "mode1",
      name: "Mode 1（日本手）",
      leftStick: "俯仰 (Pitch) / 偏航 (Yaw)",
      rightStick: "油門 (Z) / 橫滾 (Roll)",
    },
  },
  attitudeModes: {
    angle: {
      id: "angle",
      name: "Angle 自穩模式",
      description: "雙環串級控制，鬆桿自動回平（最大傾角 42°）",
    },
    acro: {
      id: "acro",
      name: "Acro 競技手動模式",
      description: "單純角速度追蹤，適合高階自由翻滾與高速閃避",
    },
  },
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
  "F_DGX_GPU最佳化": {
    key: "F_DGX",
    label: "F_DGX_GPU最佳化",
    description: "DGX GPU 最佳化調參 + 抗積分飽和 (1866 rad/s² / 0.219s)",
    quadKey: "QUAD",
    angle_kp: 17.6938,
    max_rate: 512.94 * DEG2RAD,
    rate_kp: [0.03158, 0.03158, 0.01],
    rate_ki: [0.196611, 0.196611, 0.102304],
    rate_kd: [0.000204, 0.000204, 0.0],
    i_limit: 0.0812,
    impact_iterm_freeze: true,
    impact_detect: {
      gyro_jump_threshold: 1866.3,
      freeze_time: 0.2186,
    },
  },
  "F_Class40重型機": {
    key: "F",
    label: "F_Class40重型機",
    description: "Class 40 6S 40cm 重型球機（含抗積分飽和）",
    quadKey: "QUAD_HEAVY_C40",
    angle_kp: 9.5,
    max_rate: 540.0 * DEG2RAD,
    rate_kp: [0.32, 0.32, 0.28],
    rate_ki: [2.4, 2.4, 1.8],
    rate_kd: [0.006, 0.006, 0.0],
    i_limit: 1.2,
    impact_iterm_freeze: true,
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
    impact_detect:
      overrides && overrides.impact_detect
        ? { ...overrides.impact_detect }
        : base.impact_detect
        ? { ...base.impact_detect }
        : null,
  };
  return merged;
}

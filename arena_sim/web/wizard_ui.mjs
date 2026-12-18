/**
 * wizard_ui.mjs — 明亮運動風：機種五維能力雷達圖、無人機足球規則圖解、虛擬雙搖桿與 3 關教學規格
 */

const RADAR_AXES = [
  { key: "twr", label: "推重比" },
  { key: "agility", label: "靈敏度" },
  { key: "crashResist", label: "抗撞性" },
  { key: "endurance", label: "續航力" },
  { key: "stability", label: "穩定度" },
];

export function renderDroneRadarSvg(stats = {}, accentColor = "#2563eb") {
  const cx = 110;
  const cy = 98;
  const maxR = 62;
  const angleOffset = -Math.PI / 2;

  const ptAt = (idx, ratio) => {
    const a = angleOffset + (idx * 2 * Math.PI) / RADAR_AXES.length;
    return [cx + Math.cos(a) * maxR * ratio, cy + Math.sin(a) * maxR * ratio];
  };

  const rings = [0.25, 0.5, 0.75, 1.0].map((r) => {
    const pts = RADAR_AXES.map((_, i) => ptAt(i, r).map((v) => v.toFixed(1)).join(",")).join(" ");
    return `<polygon points="${pts}" fill="${r === 1.0 ? "var(--radar-bg, #f8fafc)" : "none"}" fill-opacity="0.8" stroke="var(--radar-grid, #cbd5e1)" stroke-width="1.3" />`;
  });

  const spokes = RADAR_AXES.map((_, i) => {
    const [x, y] = ptAt(i, 1.0);
    return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="var(--radar-grid, #cbd5e1)" stroke-width="1.2" />`;
  });

  const dataCoords = RADAR_AXES.map((ax, i) => {
    const val = Math.max(0, Math.min(100, Number(stats[ax.key] ?? 50)));
    return { val, pt: ptAt(i, val / 100) };
  });

  const dataPoly = dataCoords.map((d) => d.pt.map((v) => v.toFixed(1)).join(",")).join(" ");
  const dots = dataCoords
    .map(
      (d) =>
        `<circle cx="${d.pt[0].toFixed(1)}" cy="${d.pt[1].toFixed(1)}" r="4" fill="${accentColor}" stroke="#ffffff" stroke-width="1.6" />`
    )
    .join("");

  const labels = RADAR_AXES.map((ax, i) => {
    const [lx, ly] = ptAt(i, 1.28);
    const val = Math.round(Number(stats[ax.key] ?? 50));
    const anchor = Math.abs(lx - cx) < 10 ? "middle" : lx > cx ? "start" : "end";
    return `<text x="${lx.toFixed(1)}" y="${(ly + 3).toFixed(1)}" text-anchor="${anchor}" fill="var(--fg, #0f172a)" font-size="10.8" font-weight="800">${ax.label} ${val}</text>`;
  });

  return `<svg viewBox="0 0 220 198" width="220" height="198" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="無人機能力五維雷達圖">
    ${rings.join("")}
    ${spokes.join("")}
    <polygon points="${dataPoly}" fill="${accentColor}" fill-opacity="0.3" stroke="${accentColor}" stroke-width="2.5" stroke-linejoin="round" />
    ${dots}
    ${labels.join("")}
  </svg>`;
}

export function renderRulesDiagramSvg() {
  return `<svg viewBox="0 0 760 325" width="100%" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="無人機足球場地與規則圖解">
    <defs>
      <marker id="arrowGreen" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
        <path d="M0,0 L7,3 L0,6 Z" fill="#059669" />
      </marker>
      <marker id="arrowAmber" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
        <path d="M0,0 L7,3 L0,6 Z" fill="#d97706" />
      </marker>
    </defs>

    <!-- 明亮運動場外框 -->
    <rect x="28" y="34" width="704" height="236" rx="18" fill="#ffffff" stroke="#0f172a" stroke-width="3" />
    <!-- 紅藍半場底色 -->
    <rect x="31" y="37" width="349" height="230" rx="14" fill="rgba(239,68,68,0.09)" />
    <rect x="380" y="37" width="349" height="230" rx="14" fill="rgba(59,130,246,0.09)" />

    <!-- 中線 -->
    <line x1="380" y1="34" x2="380" y2="270" stroke="#f59e0b" stroke-width="4" stroke-dasharray="9 6" />
    <rect x="308" y="10" width="144" height="24" rx="12" fill="#fef3c7" stroke="#d97706" stroke-width="2" />
    <text x="380" y="26" text-anchor="middle" fill="#92400e" font-size="11.5" font-weight="800">中線（進球全員退回）</text>

    <!-- 地面起始區 -->
    <rect x="44" y="62" width="54" height="180" rx="10" fill="rgba(239,68,68,0.16)" stroke="#dc2626" stroke-width="2" stroke-dasharray="5 3" />
    <text x="71" y="258" text-anchor="middle" fill="#b91c1c" font-size="10.5" font-weight="700">紅方起始區</text>
    <rect x="662" y="62" width="54" height="180" rx="10" fill="rgba(59,130,246,0.16)" stroke="#2563eb" stroke-width="2" stroke-dasharray="5 3" />
    <text x="689" y="258" text-anchor="middle" fill="#1d4ed8" font-size="10.5" font-weight="700">藍方起始區</text>

    <!-- 紅藍懸吊球門 -->
    <ellipse cx="145" cy="152" rx="16" ry="38" fill="#fee2e2" stroke="#dc2626" stroke-width="6" />
    <text x="145" y="210" text-anchor="middle" fill="#b91c1c" font-size="11.5" font-weight="800">紅方球門</text>

    <ellipse cx="615" cy="152" rx="16" ry="38" fill="#d1fae5" stroke="#2563eb" stroke-width="6" />
    <text x="615" y="210" text-anchor="middle" fill="#1d4ed8" font-size="11.5" font-weight="800">藍方球門 (40/30/60cm)</text>

    <!-- 紅方攻擊手 + 機尾小緞帶 + 整球穿框 -->
    <path d="M 468 164 Q 446 176 436 168 Q 448 184 468 172 Z" fill="#facc15" stroke="#dc2626" stroke-width="1.5" />
    <text x="444" y="190" text-anchor="middle" fill="#b45309" font-size="9.5" font-weight="800">進攻球尾端小緞帶</text>
    <circle cx="485" cy="152" r="16" fill="#ef4444" stroke="#facc15" stroke-width="3.5" />
    <text x="485" y="156" text-anchor="middle" fill="#ffffff" font-size="11" font-weight="800">R1 攻</text>
    <path d="M 508 152 L 645 152" stroke="#059669" stroke-width="4" marker-end="url(#arrowGreen)" />
    <text x="565" y="108" text-anchor="middle" fill="#047857" font-size="12" font-weight="800">正面整球完全穿出才得分！</text>

    <!-- 藍方防守員 -->
    <circle cx="565" cy="188" r="14" fill="#3b82f6" stroke="#ffffff" stroke-width="2" />
    <text x="565" y="192" text-anchor="middle" fill="#ffffff" font-size="10.5" font-weight="700">B2 守</text>
    <circle cx="425" cy="108" r="14" fill="#3b82f6" stroke="#ffffff" stroke-width="2" />
    <text x="425" y="112" text-anchor="middle" fill="#ffffff" font-size="10.5" font-weight="700">B3 攔</text>

    <!-- 退回中線路徑 -->
    <path d="M 465 174 Q 415 218 335 192" fill="none" stroke="#d97706" stroke-width="2.6" stroke-dasharray="5 4" marker-end="url(#arrowAmber)" />
    <text x="405" y="236" text-anchor="middle" fill="#b45309" font-size="11" font-weight="700">得分後全員撤回自己半場重置</text>

    <text x="380" y="302" text-anchor="middle" fill="#334155" font-size="11.5" font-weight="700">
      進攻球 (R1/B1) 配有金頂環與尾端小緞帶 · 翻覆超過 1.5s 失能（練習 3s 復位）· 三戰兩勝每局歸零
    </text>
  </svg>`;
}

export function updateVirtualSticksDom(els, stick, layout = "mode2", droneSnap = null) {
  if (!els) return;
  const calcMax = (knob) => {
    const pad = knob?.parentElement;
    if (!pad || !pad.clientWidth) return 28;
    return Math.max(22, (pad.clientWidth - (knob.clientWidth || 20)) * 0.5 - 4);
  };
  const maxLeft = calcMax(els.leftKnob);
  const maxRight = calcMax(els.rightKnob);
  const lx = Math.max(-1, Math.min(1, stick.leftX || 0)) * maxLeft;
  const ly = Math.max(-1, Math.min(1, stick.leftY || 0)) * -maxLeft;
  const rx = Math.max(-1, Math.min(1, stick.rightX || 0)) * maxRight;
  const ry = Math.max(-1, Math.min(1, stick.rightY || 0)) * -maxRight;

  if (els.leftKnob) {
    els.leftKnob.style.transform = `translate(${lx.toFixed(1)}px, ${ly.toFixed(1)}px)`;
  }
  if (els.rightKnob) {
    els.rightKnob.style.transform = `translate(${rx.toFixed(1)}px, ${ry.toFixed(1)}px)`;
  }
  if (els.leftLabel) {
    els.leftLabel.textContent = layout === "mode1" ? "左桿：俯仰 / 偏航" : "左桿：油門 / 偏航";
  }
  if (els.rightLabel) {
    els.rightLabel.textContent = layout === "mode1" ? "右桿：油門 / 滾轉" : "右桿：俯仰 / 滾轉";
  }
  if (els.armBadge) {
    if (!droneSnap) {
      els.armBadge.textContent = "觀戰中";
      els.armBadge.className = "arm-pill muted";
    } else if (!droneSnap.armed) {
      els.armBadge.textContent = "🔒 未解鎖（地面內八或按 U 解鎖）";
      els.armBadge.className = "arm-pill warn";
    } else if (droneSnap.freezeActive) {
      els.armBadge.textContent = "🛡 觸發撞擊抗飽和保護";
      els.armBadge.className = "arm-pill ok";
    } else {
      const altTxt = droneSnap.pos ? `${droneSnap.pos[2].toFixed(2)}m` : "0.00m";
      els.armBadge.textContent = `🔓 已解鎖 · 高度 ${altTxt} · ${droneSnap.throttleMode === "manual" ? "手動油門" : "自動定高"}`;
      els.armBadge.className = "arm-pill ok";
    }
  }
}

export const TUTORIAL_STAGES = [
  {
    id: "stage1",
    index: 1,
    title: "第 1 關：解鎖起飛與穩定懸停",
    goal: "將球機解鎖後推升至 1.1m～2.0m 高度，保持機身傾角小於 12° 累積 2.0 秒。",
    hint: "美國手按 W / Space 上升；若開啟手動油門與鎖定，請先按 U（或搖桿左內八）解鎖。",
    arenaId: "fai_f9ab",
    teamSize: 1,
    drillMode: "free",
    droneType: "brushed_1020",
    throttleMode: "manual",
    requireArming: true,
    requireSec: 2.0,
  },
  {
    id: "stage2",
    index: 2,
    title: "第 2 關：對準球門整球穿框射門",
    goal: "操控紅隊攻擊手 (R1)，由正面方向對準藍方球門並整顆球完整穿過去！",
    hint: "先確認綠燈朝前（機頭）與尾端小緞帶在後（機尾），前進（↑/I）對準藍門中心高度 1.85m。",
    arenaId: "fai_f9ab",
    teamSize: 1,
    drillMode: "free",
    droneType: "brushless_f9ab",
    throttleMode: "alt_hold",
    requireArming: false,
  },
  {
    id: "stage3",
    index: 3,
    title: "第 3 關：撞擊干擾下穩定救機",
    goal: "承受一次空中側向撞擊後，在 2.5 秒內修正姿態回傾角 < 10° 並撐過 0.8 秒不翻覆。",
    hint: "進場後約 1.2 秒系統會自動施予撞擊（也可手動按「撞擊測試」），觀察抗積分飽和與回正！",
    arenaId: "fai_f9ab",
    teamSize: 1,
    drillMode: "free",
    droneType: "brushless_f9ab",
    throttleMode: "alt_hold",
    requireArming: false,
  },
];

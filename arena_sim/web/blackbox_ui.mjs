/**
 * blackbox_ui.mjs — 賽後對照表、碰撞事件 Blackbox 波形繪圖與 CSV/JSON 匯出
 */

export function renderMetricsTable(tbodyEl, summaryRows) {
  if (!summaryRows || summaryRows.length === 0) {
    tbodyEl.innerHTML = '<tr><td colspan="14" class="muted" style="text-align:center">尚無結算資料。</td></tr>';
    return;
  }

  const fmtSec = (v) => (v === null || v === undefined ? "—" : `${v.toFixed(3)}s`);
  const fmtPct = (v) => `${v.toFixed(1)}%`;

  tbodyEl.innerHTML = summaryRows
    .map((r) => {
      const teamBadge = r.team === "red" ? "🔴" : "🔵";
      return `
        <tr>
          <td>${teamBadge} <strong>${r.id}</strong></td>
          <td>${r.pidLabel}</td>
          <td>${r.goals} / ${r.shots}</td>
          <td>${r.blocks}</td>
          <td>${fmtSec(r.avgRetreatSec)}</td>
          <td>${r.flips}</td>
          <td>${r.droneCollisions} / ${r.frameCollisions}</td>
          <td><strong>${fmtSec(r.avgRecoverySec)}</strong></td>
          <td>${r.maxTiltDeg.toFixed(1)}°</td>
          <td>${r.secondaryBounces}</td>
          <td>${r.freezeTriggers}</td>
          <td>${fmtPct(r.iSatPct)}</td>
          <td>${fmtPct(r.motorSatPct)}</td>
          <td>${r.attRmsDeg.toFixed(2)}°</td>
        </tr>
      `;
    })
    .join("");
}

export function renderCollisionList(listEl, events, onSelect) {
  if (!events || events.length === 0) {
    listEl.innerHTML = '<div class="muted">目前尚未紀錄碰撞事件。</div>';
    return;
  }

  listEl.innerHTML = "";
  events.slice(0, 60).forEach((ev, idx) => {
    const btn = document.createElement("button");
    btn.className = "collision-item" + (idx === 0 ? " selected" : "");
    const typeText =
      ev.type === "drone" ? `撞機 (${ev.otherId || ""})` : ev.type === "goal_rim" ? "撞球門框" : ev.type === "net" ? "撞護網" : "觸地";
    const recText = ev.recoveryTimeSec !== null ? `恢復 ${ev.recoveryTimeSec.toFixed(3)}s` : "未回正";
    btn.innerHTML = `
      <div><strong>#${ev.eventId} ${ev.droneId}</strong> · ${typeText} · t=${ev.startTime.toFixed(2)}s</div>
      <div class="muted">${ev.pidLabel} | 最大傾角 ${ev.maxTiltDeg.toFixed(1)}° | ${recText}${ev.bounced ? " | ⚠二次反彈" : ""}</div>
    `;
    btn.addEventListener("click", () => {
      listEl.querySelectorAll(".collision-item").forEach((b) => b.classList.remove("selected"));
      btn.classList.add("selected");
      onSelect(ev);
    });
    listEl.appendChild(btn);
  });

  onSelect(events[0]);
}

export function drawBlackboxWaveform(canvas, titleEl, ev) {
  if (!ev || !ev.samples || ev.samples.length < 2) {
    titleEl.textContent = "Blackbox 波形：此碰撞尚無足夠取樣點";
    return;
  }

  titleEl.textContent = `Blackbox #${ev.eventId}：${ev.droneId} (${ev.pidLabel}) @ t=${ev.startTime.toFixed(2)}s`;

  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(320, rect.width || 600);
  const h = Math.max(180, rect.height || 240);
  canvas.width = Math.floor(w * dpr);
  canvas.height = Math.floor(h * dpr);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.fillStyle = "#080d1a";
  ctx.fillRect(0, 0, w, h);

  const padL = 44;
  const padR = 14;
  const padT = 18;
  const padB = 22;
  const pw = w - padL - padR;
  const ph = h - padT - padB;

  const tMin = ev.samples[0].t;
  const tMax = Math.max(tMin + 0.1, ev.samples[ev.samples.length - 1].t);
  const yMin = -60;
  const yMax = 90;

  const xOf = (t) => padL + ((t - tMin) / (tMax - tMin)) * pw;
  const yOf = (v) => padT + ph * (1 - (Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin));

  // 零線與 ±5° 門檻線
  ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, yOf(0));
  ctx.lineTo(w - padR, yOf(0));
  ctx.stroke();

  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = "rgba(148, 163, 184, 0.45)";
  ctx.beginPath();
  ctx.moveTo(padL, yOf(5));
  ctx.lineTo(w - padR, yOf(5));
  ctx.stroke();
  ctx.restore();

  // 碰撞瞬間垂直紅虛線
  const xHit = xOf(ev.startTime);
  ctx.save();
  ctx.setLineDash([4, 3]);
  ctx.strokeStyle = "#ef4444";
  ctx.beginPath();
  ctx.moveTo(xHit, padT);
  ctx.lineTo(xHit, padT + ph);
  ctx.stroke();
  ctx.restore();

  // Y 軸刻度
  ctx.fillStyle = "#94a3b8";
  ctx.font = "11px monospace";
  ctx.textAlign = "right";
  for (const val of [90, 45, 5, 0, -45]) {
    ctx.fillText(String(val), padL - 5, yOf(val) + 3);
  }

  const plot = (getter, color) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ev.samples.forEach((pt, idx) => {
      const x = xOf(pt.t);
      const y = yOf(getter(pt));
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  };

  plot((p) => p.tiltDeg, "#f97316");        // 橘：傾斜角 [deg]
  plot((p) => p.rollRateDeg / 10, "#3b82f6"); // 藍：Roll 角速度 [deg/s ÷ 10]
  plot((p) => p.itermMn / 5, "#10b981");      // 綠：Roll I 項 [mN·m ÷ 5]
}

export function triggerDownload(filename, content, mime = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

"""
run_experiments.py — 一鍵執行全部實驗並輸出圖表
=================================================
執行：  python run_experiments.py
輸出：  results/ 資料夾
  1_step_response.png     Roll 20° 步階響應比較
  2_impact_response.png   碰撞後姿態、角速度、高度、I 項變化
  3_impact_sweep.png      不同撞擊強度下的恢復時間 / 最大傾角
  metrics.csv             所有指標（可用 Excel 開啟）
"""

import copy
import csv
import os

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

import config as C
from simulate import simulate, impact_metrics, step_metrics

# 中文字型（Windows 與 Linux / Docker Noto Sans CJK）
plt.rcParams["font.sans-serif"] = [
    "Microsoft JhengHei",
    "Noto Sans CJK TC",
    "Noto Sans CJK JP",
    "Noto Sans CJK SC",
    "WenQuanYi Zen Hei",
    "Microsoft YaHei",
    "SimHei",
    "DejaVu Sans",
]
plt.rcParams["axes.unicode_minus"] = False

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "results")
os.makedirs(OUT, exist_ok=True)

CFG = dict(QUAD=C.QUAD, SENSOR=C.SENSOR, SIM=C.SIM, ALT_PID=C.ALT_PID, IMPACT_DETECT=C.IMPACT_DETECT)
STEP_DEG, STEP_T = 20.0, 0.5
SWEEP_STRENGTH = [5, 10, 15, 20, 25, 30, 35]  # 撞擊角速度大小 [rad/s]


def fmt(v):
    if isinstance(v, bool):
        return "是" if v else "否"
    return "—" if (isinstance(v, float) and np.isnan(v)) else f"{v:.3f}"


def cfg_for(name, base_cfg):
    """依組別回傳對應的模擬設定（若組別有指定 quad / impact_detect 則覆寫對應參數）。"""
    c = copy.deepcopy(base_cfg)
    if "quad" in C.PID_SETS[name]:
        c["QUAD"] = C.PID_SETS[name]["quad"]
    if "impact_detect" in C.PID_SETS[name]:
        c["IMPACT_DETECT"] = {**c["IMPACT_DETECT"], **C.PID_SETS[name]["impact_detect"]}
    return c


def main():
    names = list(C.PID_SETS.keys())
    colors = plt.cm.tab10(np.arange(len(names)))
    rows = []

    # ---------------- 實驗 1：步階響應 ----------------
    print("[1/3] 步階響應測試 ...")
    step_cfg = copy.deepcopy(CFG)
    step_cfg["SIM"]["t_end"] = 1.5
    fig, ax = plt.subplots(figsize=(8, 4.5))
    step_res = {}
    for name, col in zip(names, colors):
        log = simulate(C.PID_SETS[name], cfg_for(name, step_cfg), roll_step_deg=STEP_DEG, step_time=STEP_T)
        step_res[name] = step_metrics(log, STEP_T, STEP_DEG)
        ax.plot(log["t"], log["euler"][:, 0], color=col, label=name)
    ax.plot(log["t"], log["roll_sp"], "k--", lw=1, label="設定值")
    ax.set(xlabel="時間 [s]", ylabel="Roll 角 [deg]", title=f"Roll {STEP_DEG:.0f}° 步階響應")
    ax.grid(alpha=0.3)
    ax.legend()
    fig.tight_layout()
    fig.savefig(os.path.join(OUT, "1_step_response.png"), dpi=150)
    plt.close(fig)

    # ---------------- 實驗 2：單次碰撞 ----------------
    print("[2/3] 碰撞恢復測試 ...")
    ti = C.IMPACT["t_impact"]
    fig, axs = plt.subplots(2, 2, figsize=(12, 7.5), sharex=True)
    imp_res = {}
    for name, col in zip(names, colors):
        log = simulate(C.PID_SETS[name], cfg_for(name, CFG), impact=C.IMPACT)
        imp_res[name] = impact_metrics(log, ti, C.SIM["z0"])
        axs[0, 0].plot(log["t"], log["tilt"], color=col, label=name)
        axs[0, 1].plot(log["t"], log["omega"][:, 0], color=col, label=name)
        axs[1, 0].plot(log["t"], log["pos"][:, 2], color=col, label=name)
        axs[1, 1].plot(log["t"], log["iterm"][:, 0] * 1000, color=col, label=name)
    axs[0, 0].axhline(5, color="gray", ls=":", lw=1)
    axs[0, 0].set(ylabel="傾斜角 [deg]", title="傾斜角（虛線 = 5° 恢復門檻）")
    axs[0, 1].set(ylabel="Roll 角速度 [deg/s]", title="Roll 角速度")
    axs[1, 0].set(ylabel="高度 [m]", title="高度", xlabel="時間 [s]")
    axs[1, 1].set(ylabel="Roll I 項 [mN·m]", title="Roll I 項（觀察積分飽和）", xlabel="時間 [s]")
    for a in axs.flat:
        a.axvline(ti, color="r", ls="--", lw=1)
        a.grid(alpha=0.3)
        a.set_xlim(ti - 0.3, ti + 1.5)
    axs[0, 0].legend(fontsize=9)
    fig.suptitle(f"碰撞恢復比較（紅線 = 碰撞瞬間，Δω = {np.round(C.IMPACT['delta_omega'], 1)} rad/s）")
    fig.tight_layout()
    fig.savefig(os.path.join(OUT, "2_impact_response.png"), dpi=150)
    plt.close(fig)

    # ---------------- 實驗 3：撞擊強度掃描 ----------------
    print("[3/3] 撞擊強度掃描（約需 1 分鐘）...")
    sweep_cfg = copy.deepcopy(CFG)
    sweep_cfg["SIM"]["t_end"] = 3.0
    direction = C.IMPACT["delta_omega"] / np.linalg.norm(C.IMPACT["delta_omega"])
    sweep = {n: {"rec": [], "tilt": [], "crash": []} for n in names}
    for s in SWEEP_STRENGTH:
        imp = dict(t_impact=1.0, delta_omega=direction * s, delta_vel=C.IMPACT["delta_vel"])
        for name in names:
            m = impact_metrics(simulate(C.PID_SETS[name], cfg_for(name, sweep_cfg), impact=imp), 1.0, C.SIM["z0"])
            sweep[name]["rec"].append(m["恢復時間_s"])
            sweep[name]["tilt"].append(m["最大傾角_deg"])
            sweep[name]["crash"].append(m["墜機"])
            rows.append({"實驗": "強度掃描", "組別": name, "撞擊強度_rad/s": s, **m})
        print(f"   強度 {s} rad/s 完成")

    fig, axs = plt.subplots(1, 2, figsize=(12, 4.5))
    for name, col in zip(names, colors):
        axs[0].plot(SWEEP_STRENGTH, sweep[name]["rec"], "o-", color=col, label=name)
        axs[1].plot(SWEEP_STRENGTH, sweep[name]["tilt"], "o-", color=col, label=name)
        for s, r, cr in zip(SWEEP_STRENGTH, sweep[name]["tilt"], sweep[name]["crash"]):
            if cr:
                axs[1].plot(s, r, "x", color="k", ms=10)
    axs[0].set(xlabel="撞擊角速度 [rad/s]", ylabel="恢復時間 [s]", title="恢復時間 vs 撞擊強度（缺點 = 未恢復）")
    axs[1].set(xlabel="撞擊角速度 [rad/s]", ylabel="最大傾斜角 [deg]", title="最大傾斜角 vs 撞擊強度（× = 墜機）")
    for a in axs:
        a.grid(alpha=0.3)
        a.legend(fontsize=9)
    fig.tight_layout()
    fig.savefig(os.path.join(OUT, "3_impact_sweep.png"), dpi=150)
    plt.close(fig)

    # ---------------- 輸出表格 ----------------
    summary_rows = (
        [{"實驗": "步階響應", "組別": name, **step_res[name]} for name in names]
        + [{"實驗": "單次碰撞", "組別": name, **imp_res[name]} for name in names]
        + rows
    )
    keys = []
    for r in summary_rows:
        keys += [k for k in r if k not in keys]
    with open(os.path.join(OUT, "metrics.csv"), "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=keys)
        w.writeheader()
        w.writerows(summary_rows)

    print("\n=== 步階響應（Roll 20°）===")
    print(f"{'組別':<22}{'上升時間s':>10}{'超調量%':>10}{'安定時間s':>10}{'ITAE':>10}")
    for n in names:
        r = step_res[n]
        print(f"{n:<22}{fmt(r['上升時間_s']):>10}{fmt(r['超調量_%']):>10}{fmt(r['安定時間_s']):>10}{fmt(r['ITAE']):>10}")
    print("\n=== 單次碰撞恢復 ===")
    print(f"{'組別':<22}{'最大傾角':>10}{'恢復時間s':>10}{'高度損失m':>10}{'飽和時間s':>10}{'墜機':>6}")
    for n in names:
        r = imp_res[n]
        print(f"{n:<22}{fmt(r['最大傾角_deg']):>10}{fmt(r['恢復時間_s']):>10}{fmt(r['高度損失_m']):>10}"
              f"{fmt(r['馬達飽和時間_s']):>10}{fmt(r['墜機']):>6}")
    print(f"\n圖表與 metrics.csv 已輸出到：{OUT}")


if __name__ == "__main__":
    main()

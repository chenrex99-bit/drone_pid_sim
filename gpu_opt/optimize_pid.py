"""
optimize_pid.py — GPU 並行 PID 參數尋優與蒙特卡洛抗撞擊魯棒性評估
================================================================
在 NVIDIA DGX（CUDA）上使用 Cross-Entropy Method（CEM）+ 帕累托前緣（Pareto Front）
自動搜尋最佳的無人機足球機 PID 與 `impact_iterm_freeze` 抗積分飽和參數，
並將最佳解與 config.py 中的既有基準組（A/B/C/D）進行大規模蒙特卡洛公平比較。

執行範例：
  # DGX GPU 完整搜尋（預設 20 代 × 256 組候選 × 64 情境，最後 1024 情境驗證）
  python gpu_opt/optimize_pid.py --device cuda

  # 本機 CPU 快速煙霧測試
  python gpu_opt/optimize_pid.py --device cpu --generations 2 --pop-size 16 --scenarios 8 --val-scenarios 16
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import os
import sys
import time
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
import torch

# 允許從專案根目錄或 gpu_opt/ 直接執行
ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from config import IMPACT_DETECT, PID_SETS  # noqa: E402
from gpu_opt.batched_sim import DomainRandConfig, SimConfig, sample_scenarios, simulate_batch  # noqa: E402


# 搜尋空間：[名稱, 最小值, 最大值, 是否使用對數尺度]
SEARCH_SPACE = [
    ("angle_kp", 4.0, 24.0, False),
    ("max_rate_deg", 400.0, 1400.0, False),
    ("rate_kp_rp", 0.010, 0.120, True),
    ("rate_ki_rp", 0.05, 1.80, True),
    ("rate_kd_rp", 0.00005, 0.00200, True),
    ("rate_kp_yaw", 0.010, 0.080, True),
    ("rate_ki_yaw", 0.05, 1.00, True),
    ("i_limit", 0.03, 0.35, True),
    ("gyro_jump_threshold", 800.0, 6000.0, True),
    ("freeze_time", 0.03, 0.35, False),
]


def _to_internal_bounds() -> Tuple[np.ndarray, np.ndarray, List[bool]]:
    lo, hi, is_log = [], [], []
    for _, a, b, lg in SEARCH_SPACE:
        if lg:
            lo.append(math.log(a))
            hi.append(math.log(b))
        else:
            lo.append(a)
            hi.append(b)
        is_log.append(lg)
    return np.array(lo, dtype=np.float64), np.array(hi, dtype=np.float64), is_log


def decode_candidates(
    z: np.ndarray,
    use_freeze: bool,
    device: torch.device,
) -> Dict[str, torch.Tensor]:
    """把 (P, D) 內部搜尋向量轉成 simulate_batch 所需的張量 dict"""
    P = z.shape[0]
    vals = np.empty_like(z, dtype=np.float32)
    for j, (_, _, _, lg) in enumerate(SEARCH_SPACE):
        vals[:, j] = np.exp(z[:, j]) if lg else z[:, j]

    def col(idx: int) -> torch.Tensor:
        return torch.tensor(vals[:, idx], dtype=torch.float32, device=device)

    angle_kp = col(0)
    max_rate = torch.deg2rad(col(1))
    kp_rp = col(2)
    ki_rp = col(3)
    kd_rp = col(4)
    kp_yaw = col(5)
    ki_yaw = col(6)
    i_limit = col(7)
    gyro_jump = col(8)
    freeze_t = col(9)

    zeros = torch.zeros(P, dtype=torch.float32, device=device)
    return {
        "angle_kp": angle_kp,
        "max_rate": max_rate,
        "rate_kp": torch.stack([kp_rp, kp_rp, kp_yaw], dim=-1),
        "rate_ki": torch.stack([ki_rp, ki_rp, ki_yaw], dim=-1),
        "rate_kd": torch.stack([kd_rp, kd_rp, zeros], dim=-1),
        "i_limit": i_limit,
        "impact_iterm_freeze": torch.full((P,), 1.0 if use_freeze else 0.0, dtype=torch.float32, device=device),
        "gyro_jump_threshold": gyro_jump,
        "freeze_time": freeze_t,
    }


def pid_tensor_row_to_json(pid_tensors: Dict[str, torch.Tensor], idx: int) -> Dict:
    return {
        "angle_kp": round(float(pid_tensors["angle_kp"][idx].item()), 4),
        "max_rate_deg": round(float(torch.rad2deg(pid_tensors["max_rate"][idx]).item()), 2),
        "rate_kp": [round(float(x), 6) for x in pid_tensors["rate_kp"][idx].tolist()],
        "rate_ki": [round(float(x), 6) for x in pid_tensors["rate_ki"][idx].tolist()],
        "rate_kd": [round(float(x), 6) for x in pid_tensors["rate_kd"][idx].tolist()],
        "i_limit": round(float(pid_tensors["i_limit"][idx].item()), 4),
        "impact_iterm_freeze": bool(pid_tensors["impact_iterm_freeze"][idx].item() > 0.5),
        "gyro_jump_threshold": round(float(pid_tensors["gyro_jump_threshold"][idx].item()), 1),
        "freeze_time": round(float(pid_tensors["freeze_time"][idx].item()), 4),
    }


def build_baseline_tensors(device: torch.device) -> Tuple[List[str], Dict[str, torch.Tensor]]:
    """載入 config.py 中同機種（QUAD）的基準 PID 組別（排除有刷機 E）"""
    names = []
    rows = {k: [] for k in ["angle_kp", "max_rate", "rate_kp", "rate_ki", "rate_kd", "i_limit", "impact_iterm_freeze", "gyro_jump_threshold", "freeze_time"]}
    for name, cfg in PID_SETS.items():
        if "quad" in cfg:
            continue
        names.append(name)
        rows["angle_kp"].append(float(cfg["angle_kp"]))
        rows["max_rate"].append(float(cfg["max_rate"]))
        rows["rate_kp"].append([float(x) for x in cfg["rate_kp"]])
        rows["rate_ki"].append([float(x) for x in cfg["rate_ki"]])
        rows["rate_kd"].append([float(x) for x in cfg["rate_kd"]])
        rows["i_limit"].append(float(cfg["i_limit"]))
        rows["impact_iterm_freeze"].append(1.0 if cfg["impact_iterm_freeze"] else 0.0)
        rows["gyro_jump_threshold"].append(float(IMPACT_DETECT["gyro_jump_threshold"]))
        rows["freeze_time"].append(float(IMPACT_DETECT["freeze_time"]))
    tensors = {k: torch.tensor(v, dtype=torch.float32, device=device) for k, v in rows.items()}
    return names, tensors


def compute_scores(metrics: Dict[str, torch.Tensor]) -> Dict[str, np.ndarray]:
    """彙總每組 PID 在所有蒙特卡洛情境下的統計指標與綜合適應度（越低越好）"""
    rec = metrics["recovery_s"].cpu().numpy()
    tilt = metrics["max_tilt_deg"].cpu().numpy()
    alt = metrics["alt_loss_m"].cpu().numpy()
    drift = metrics["drift_m"].cpu().numpy()
    sat = metrics["sat_time_s"].cpu().numpy()
    energy = metrics["energy"].cpu().numpy()
    tq = metrics["torque_cost"].cpu().numpy()
    crashed = metrics["crashed"].cpu().numpy().astype(np.float64)
    unrec = metrics["unrecovered"].cpu().numpy().astype(np.float64)

    mean_rec = rec.mean(axis=1)
    p95_rec = np.percentile(rec, 95, axis=1)
    mean_tilt = tilt.mean(axis=1)
    p95_tilt = np.percentile(tilt, 95, axis=1)
    mean_alt = alt.mean(axis=1)
    mean_drift = drift.mean(axis=1)
    mean_sat = sat.mean(axis=1)
    mean_energy = energy.mean(axis=1)
    mean_tq = tq.mean(axis=1)
    crash_rate = crashed.mean(axis=1)
    unrec_rate = unrec.mean(axis=1)

    # 綜合目標分數（越低越好）：強烈懲罰墜機與未恢復，兼顧恢復速度、最大傾角、高度損失與控制能耗
    score = (
        10.0 * crash_rate
        + 4.0 * unrec_rate
        + 2.5 * mean_rec
        + 1.5 * p95_rec
        + 0.015 * mean_tilt
        + 0.8 * mean_alt
        + 0.15 * mean_drift
        + 0.5 * mean_sat
        + 0.02 * mean_energy
        + 2.0 * mean_tq
    )

    return {
        "score": score,
        "crash_rate": crash_rate,
        "unrec_rate": unrec_rate,
        "mean_rec_s": mean_rec,
        "p95_rec_s": p95_rec,
        "mean_tilt_deg": mean_tilt,
        "p95_tilt_deg": p95_tilt,
        "mean_alt_loss_m": mean_alt,
        "mean_drift_m": mean_drift,
        "mean_sat_s": mean_sat,
        "mean_energy": mean_energy,
        "mean_torque_cost": mean_tq,
    }


def evaluate_in_chunks(
    pid_tensors: Dict[str, torch.Tensor],
    scenarios: Dict[str, torch.Tensor],
    sim_cfg: SimConfig,
    max_batch_drones: int,
    noise_seed: int,
) -> Dict[str, torch.Tensor]:
    """依 GPU 記憶體上限自動切分 PID 批次執行，避免 OOM"""
    P = pid_tensors["angle_kp"].shape[0]
    S = scenarios["mass"].shape[0]
    chunk_p = max(1, max_batch_drones // max(1, S))
    if chunk_p >= P:
        return simulate_batch(pid_tensors, scenarios, sim_cfg, noise_seed=noise_seed)

    outs: Dict[str, List[torch.Tensor]] = {}
    for start in range(0, P, chunk_p):
        end = min(P, start + chunk_p)
        sub_pid = {k: v[start:end] for k, v in pid_tensors.items()}
        res = simulate_batch(sub_pid, scenarios, sim_cfg, noise_seed=noise_seed)
        for k, v in res.items():
            outs.setdefault(k, []).append(v)
    return {k: torch.cat(v, dim=0) for k, v in outs.items()}


def pareto_front_indices(obj1: np.ndarray, obj2: np.ndarray) -> np.ndarray:
    """回傳雙目標最小化的非支配解（Pareto Front）索引"""
    n = len(obj1)
    is_pareto = np.ones(n, dtype=bool)
    for i in range(n):
        if not is_pareto[i]:
            continue
        dominated = (obj1 <= obj1[i]) & (obj2 <= obj2[i]) & ((obj1 < obj1[i]) | (obj2 < obj2[i]))
        if dominated.any():
            is_pareto[i] = False
    idx = np.where(is_pareto)[0]
    order = np.argsort(obj1[idx])
    return idx[order]


def try_save_plots(
    out_dir: Path,
    history: List[Dict],
    pareto_rows: List[Dict],
    baseline_rows: List[Dict],
) -> None:
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
    except ImportError:
        print("[Warn] matplotlib 未安裝，跳過圖表輸出。")
        return

    # 1. 收斂曲線
    gens = [h["gen"] for h in history]
    plt.figure(figsize=(8, 4.5))
    plt.plot(gens, [h["best_score"] for h in history], marker="o", label="Best Score")
    plt.plot(gens, [h["elite_mean_score"] for h in history], marker="s", linestyle="--", label="Elite Mean Score")
    plt.xlabel("Generation")
    plt.ylabel("Objective Score (lower is better)")
    plt.title("PID Optimization Convergence (GPU CEM)")
    plt.grid(True, alpha=0.3)
    plt.legend()
    plt.tight_layout()
    plt.savefig(out_dir / "convergence.png", dpi=160)
    plt.close()

    # 2. 帕累托前緣（恢復時間 vs 功耗）
    plt.figure(figsize=(8, 5))
    px = [r["mean_rec_s"] for r in pareto_rows]
    py = [r["mean_energy"] for r in pareto_rows]
    plt.scatter(px, py, s=45, label="Pareto Front (Optimized)", zorder=3)
    plt.plot(px, py, linestyle="-", alpha=0.5)
    for b in baseline_rows:
        plt.scatter([b["mean_rec_s"]], [b["mean_energy"]], s=80, marker="D", zorder=4)
        plt.annotate(b["name"], (b["mean_rec_s"], b["mean_energy"]), xytext=(5, 5), textcoords="offset points", fontsize=8)
    plt.xlabel("Mean Recovery Time [s] (lower is better)")
    plt.ylabel("Mean Energy Integral [N^2·s] (lower is better)")
    plt.title("Pareto Front: Recovery Time vs Energy")
    plt.grid(True, alpha=0.3)
    plt.legend()
    plt.tight_layout()
    plt.savefig(out_dir / "pareto_front.png", dpi=160)
    plt.close()

    # 3. 基準 vs 最佳解關鍵指標長條圖
    names = [r["name"] for r in baseline_rows]
    x = np.arange(len(names))
    fig, axes = plt.subplots(1, 3, figsize=(13, 4.2))
    metrics_cfg = [
        ("mean_rec_s", "Mean Recovery Time [s]"),
        ("mean_tilt_deg", "Mean Max Tilt [deg]"),
        ("crash_rate", "Crash Rate"),
    ]
    for ax, (key, title) in zip(axes, metrics_cfg):
        vals = [r[key] for r in baseline_rows]
        ax.bar(x, vals)
        ax.set_xticks(x)
        ax.set_xticklabels(names, rotation=25, ha="right", fontsize=8)
        ax.set_title(title)
        ax.grid(True, axis="y", alpha=0.3)
    plt.tight_layout()
    plt.savefig(out_dir / "robustness_compare.png", dpi=160)
    plt.close()


def save_csv(path: Path, rows: List[Dict]) -> None:
    if not rows:
        return
    with path.open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)


def main() -> None:
    parser = argparse.ArgumentParser(description="DGX GPU 大規模 PID 參數尋優與抗撞擊魯棒性評估")
    parser.add_argument("--device", type=str, default="cuda" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--generations", type=int, default=20, help="CEM 迭代代數")
    parser.add_argument("--pop-size", type=int, default=256, help="每代候選 PID 組數")
    parser.add_argument("--elite-frac", type=float, default=0.15, help="每代菁英保留比例")
    parser.add_argument("--scenarios", type=int, default=64, help="搜尋階段每組 PID 的蒙特卡洛情境數")
    parser.add_argument("--val-scenarios", type=int, default=1024, help="最終驗證階段的蒙特卡洛情境數")
    parser.add_argument("--max-batch-drones", type=int, default=16384, help="單次 GPU 並行模擬無人機上限")
    parser.add_argument("--no-freeze-search", action="store_true", help="同時搜尋關閉 impact_iterm_freeze 的對照組")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--out-dir", type=str, default=str(ROOT_DIR / "results" / "gpu_opt"))
    args = parser.parse_args()

    device = torch.device(args.device if (args.device != "cuda" or torch.cuda.is_available()) else "cpu")
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    print(f"=== drone_pid_sim GPU Optimizer ===")
    print(f"Device       : {device}" + (f" ({torch.cuda.get_device_name(0)})" if device.type == "cuda" else ""))
    print(f"Search       : {args.generations} gens x {args.pop_size} candidates x {args.scenarios} scenarios")
    print(f"Validation   : {args.val_scenarios} Monte Carlo scenarios per PID")
    print(f"Output Dir   : {out_dir}")

    sim_cfg = SimConfig()
    dr_cfg = DomainRandConfig(enabled=True)
    rng = np.random.default_rng(args.seed)

    lo, hi, _ = _to_internal_bounds()
    dim = len(SEARCH_SPACE)
    mu = 0.5 * (lo + hi)
    sigma = 0.35 * (hi - lo)

    train_scenarios = sample_scenarios(args.scenarios, sim_cfg, dr_cfg, device, seed=args.seed)
    val_scenarios = sample_scenarios(args.val_scenarios, sim_cfg, dr_cfg, device, seed=args.seed + 9999)

    archive_z: List[np.ndarray] = []
    archive_stats: Dict[str, List[np.ndarray]] = {}
    history: List[Dict] = []

    use_freeze = not args.no_freeze_search
    n_elite = max(2, int(round(args.pop_size * args.elite_frac)))

    t0_all = time.perf_counter()
    for gen in range(1, args.generations + 1):
        t0 = time.perf_counter()
        z = rng.normal(loc=mu, scale=sigma, size=(args.pop_size, dim))
        z = np.clip(z, lo, hi)
        pid_tensors = decode_candidates(z, use_freeze=use_freeze, device=device)

        metrics = evaluate_in_chunks(
            pid_tensors,
            train_scenarios,
            sim_cfg,
            max_batch_drones=args.max_batch_drones,
            noise_seed=args.seed + gen,
        )
        stats = compute_scores(metrics)
        scores = stats["score"]

        elite_idx = np.argsort(scores)[:n_elite]
        mu_new = z[elite_idx].mean(axis=0)
        sigma_new = z[elite_idx].std(axis=0) + 1e-4 * (hi - lo)
        # 平滑更新避免過早收斂
        mu = 0.7 * mu_new + 0.3 * mu
        sigma = np.clip(0.7 * sigma_new + 0.3 * sigma, 0.02 * (hi - lo), 0.5 * (hi - lo))

        best_i = int(elite_idx[0])
        dt_gen = time.perf_counter() - t0
        sims_per_s = (args.pop_size * args.scenarios) / max(dt_gen, 1e-6)
        history.append(
            {
                "gen": gen,
                "best_score": round(float(scores[best_i]), 4),
                "elite_mean_score": round(float(scores[elite_idx].mean()), 4),
                "best_rec_s": round(float(stats["mean_rec_s"][best_i]), 4),
                "best_crash_rate": round(float(stats["crash_rate"][best_i]), 4),
                "sims_per_s": round(float(sims_per_s), 1),
            }
        )
        print(
            f"[Gen {gen:02d}/{args.generations}] "
            f"best={scores[best_i]:.4f}  elite={scores[elite_idx].mean():.4f}  "
            f"rec={stats['mean_rec_s'][best_i]:.3f}s  crash={stats['crash_rate'][best_i]:.3%}  "
            f"({dt_gen:.2f}s, {sims_per_s:.0f} sims/s)"
        )

        # 保留每代菁英進檔案庫做帕累托分析
        archive_z.append(z[elite_idx])
        for k, v in stats.items():
            archive_stats.setdefault(k, []).append(v[elite_idx])

    total_opt_s = time.perf_counter() - t0_all
    all_z = np.vstack(archive_z)
    all_stats = {k: np.concatenate(v, axis=0) for k, v in archive_stats.items()}

    # 篩出綜合分數最佳 + 帕累托前緣（恢復時間 vs 功耗）
    p_idx = pareto_front_indices(all_stats["mean_rec_s"], all_stats["mean_energy"])
    best_overall_idx = int(np.argmin(all_stats["score"]))
    selected_idx = list(dict.fromkeys([best_overall_idx] + p_idx.tolist()))

    # 限制驗證數量以免時間過長
    if len(selected_idx) > 25:
        keep_p = p_idx[np.linspace(0, len(p_idx) - 1, 24, dtype=int)].tolist()
        selected_idx = list(dict.fromkeys([best_overall_idx] + keep_p))

    sel_z = all_z[selected_idx]
    sel_pid_tensors = decode_candidates(sel_z, use_freeze=use_freeze, device=device)

    print(f"\n=== 最終蒙特卡洛驗證（{args.val_scenarios} 情境）===")
    val_sel_metrics = evaluate_in_chunks(
        sel_pid_tensors, val_scenarios, sim_cfg, args.max_batch_drones, noise_seed=args.seed + 5555
    )
    val_sel_stats = compute_scores(val_sel_metrics)

    base_names, base_tensors = build_baseline_tensors(device)
    val_base_metrics = evaluate_in_chunks(
        base_tensors, val_scenarios, sim_cfg, args.max_batch_drones, noise_seed=args.seed + 5555
    )
    val_base_stats = compute_scores(val_base_metrics)

    # 整理基準組 + 最佳解比較表
    compare_rows: List[Dict] = []
    for i, name in enumerate(base_names):
        compare_rows.append(
            {
                "name": name,
                **{k: round(float(val_base_stats[k][i]), 5) for k in val_base_stats},
            }
        )

    best_val_i = int(np.argmin(val_sel_stats["score"]))
    compare_rows.append(
        {
            "name": "OPT_BEST",
            **{k: round(float(val_sel_stats[k][best_val_i]), 5) for k in val_sel_stats},
        }
    )

    pareto_rows: List[Dict] = []
    for i in range(len(selected_idx)):
        row = {
            "id": f"P{i:02d}",
            **{k: round(float(val_sel_stats[k][i]), 5) for k in val_sel_stats},
            **pid_tensor_row_to_json(sel_pid_tensors, i),
        }
        pareto_rows.append(row)
    pareto_rows.sort(key=lambda r: r["mean_rec_s"])

    best_pid_json = {
        "meta": {
            "device": str(device),
            "gpu_name": torch.cuda.get_device_name(0) if device.type == "cuda" else "CPU",
            "total_opt_time_s": round(total_opt_s, 2),
            "generations": args.generations,
            "pop_size": args.pop_size,
            "train_scenarios": args.scenarios,
            "val_scenarios": args.val_scenarios,
            "total_train_sims": args.generations * args.pop_size * args.scenarios,
        },
        "OPT_BEST": pid_tensor_row_to_json(sel_pid_tensors, best_val_i),
        "OPT_BEST_METRICS": {k: round(float(val_sel_stats[k][best_val_i]), 5) for k in val_sel_stats},
    }

    save_csv(out_dir / "baseline_vs_opt.csv", compare_rows)
    save_csv(out_dir / "pareto_front.csv", pareto_rows)
    save_csv(out_dir / "convergence.csv", history)
    with (out_dir / "best_pid_sets.json").open("w", encoding="utf-8") as f:
        json.dump(best_pid_json, f, indent=2, ensure_ascii=False)

    try_save_plots(out_dir, history, pareto_rows, compare_rows)

    # 輸出精簡 Markdown 報告
    lines = [
        "# GPU 大規模 PID 尋優與抗撞擊魯棒性報告",
        "",
        f"- **運算裝置**：`{best_pid_json['meta']['gpu_name']}`（耗時 `{total_opt_s:.1f}s`，訓練總模擬次數 `{best_pid_json['meta']['total_train_sims']:,}`）",
        f"- **最終驗證情境數**：`{args.val_scenarios}` 組隨機碰撞與參數擾動",
        "",
        "## 基準組 vs GPU 最佳解（OPT_BEST）",
        "",
        "| 組別 | 綜合分數 | 墜機率 | 平均恢復時間 (s) | P95 恢復時間 (s) | 平均最大傾角 (°) | 平均高度損失 (m) |",
        "|---|---:|---:|---:|---:|---:|---:|",
    ]
    for r in compare_rows:
        lines.append(
            f"| {r['name']} | {r['score']:.3f} | {r['crash_rate']:.2%} | {r['mean_rec_s']:.3f} | "
            f"{r['p95_rec_s']:.3f} | {r['mean_tilt_deg']:.1f} | {r['mean_alt_loss_m']:.3f} |"
        )
    lines += [
        "",
        "## OPT_BEST 參數",
        "",
        "```json",
        json.dumps(best_pid_json["OPT_BEST"], indent=2, ensure_ascii=False),
        "```",
    ]
    (out_dir / "summary.md").write_text("\n".join(lines), encoding="utf-8")

    print("\n=== 完成！輸出檔案：===")
    for p in sorted(out_dir.iterdir()):
        print(f"  - {p}")
    print("\n最佳組 OPT_BEST 驗證指標：")
    print(json.dumps(best_pid_json["OPT_BEST_METRICS"], indent=2))


if __name__ == "__main__":
    main()

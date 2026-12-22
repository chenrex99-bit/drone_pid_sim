#!/usr/bin/env bash
set -euo pipefail

# 在 NVIDIA DGX 上執行大規模 GPU 並行 PID 參數尋優與蒙特卡洛驗證
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${ROOT_DIR}"

echo "=== GPU 狀態檢查 ==="
if command -v nvidia-smi >/dev/null 2>&1; then
  nvidia-smi --query-gpu=name,memory.total,utilization.gpu --format=csv
else
  echo "[Warn] 找不到 nvidia-smi，將自動回退或由 PyTorch 決定裝置。"
fi

PYTHON_BIN="${PYTHON_BIN:-python3}"
"${PYTHON_BIN}" -c "import torch; print('PyTorch:', torch.__version__, 'CUDA available:', torch.cuda.is_available())"

# 可透過環境變數覆寫搜尋規模
GENERATIONS="${GENERATIONS:-25}"
POP_SIZE="${POP_SIZE:-512}"
SCENARIOS="${SCENARIOS:-64}"
VAL_SCENARIOS="${VAL_SCENARIOS:-2048}"
MAX_BATCH_DRONES="${MAX_BATCH_DRONES:-32768}"

echo "=== 開始 DGX GPU PID 尋優 ==="
"${PYTHON_BIN}" gpu_opt/optimize_pid.py \
  --device cuda \
  --generations "${GENERATIONS}" \
  --pop-size "${POP_SIZE}" \
  --scenarios "${SCENARIOS}" \
  --val-scenarios "${VAL_SCENARIOS}" \
  --max-batch-drones "${MAX_BATCH_DRONES}" \
  --out-dir results/gpu_opt

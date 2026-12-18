#!/bin/bash
# Baseline: Aiden vs the built-in `pi` agent on the same small task set, same model (Haiku), through Harbor.
# First run 19 Dec 2026: see docs/v2/report/log/2026-12-19-m1-m2.md.
# Usage: bench/baseline/run.sh <dataset> [n-tasks]     e.g.  bench/baseline/run.sh NovitaAI/tb21-file-recovery 5
# Unset ANTHROPIC_BASE_URL first (a stray one breaks the pi run). Haiku only, 5 tasks by default.
set -euo pipefail
cd "$(dirname "$0")/../.."
DATASET="${1:?dataset, e.g. NovitaAI/tb21-file-recovery}"; N="${2:-5}"
set -a; . ./.env; set +a; unset ANTHROPIC_BASE_URL                      # ANTHROPIC_API_KEY; never echoed
[ -x bench/.venv/bin/harbor ] || bench/setup.sh
pnpm bundle
export PYTHONPATH="$PWD"
H=bench/.venv/bin/harbor
MODEL=anthropic/claude-haiku-5-5
OUT="${AIDEN_BENCH_OUT:-$HOME/.aiden-bench}/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT"
echo "results in $OUT"
$H run -d "$DATASET" --n-tasks "$N" -a bench.adapter.aiden_agent:Aiden -m "$MODEL" --ae ANTHROPIC_API_KEY="$ANTHROPIC_API_KEY" -o "$OUT/aiden"
$H run -d "$DATASET" --n-tasks "$N" -a pi              -m "$MODEL" --ae ANTHROPIC_API_KEY="$ANTHROPIC_API_KEY" -o "$OUT/pi"
echo "compare: $OUT/aiden vs $OUT/pi (pass rate, cost, tokens per task)"

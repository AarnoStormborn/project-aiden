#!/bin/bash
# Baseline: Aiden vs the built-in `pi` agent on the same small task set, same model (Haiku), through Harbor.
# NOT RUN YET: needs Anthropic API credit (the account returned "credit balance is too low" on 2026-12-19).
# Usage: bench/baseline/run.sh <dataset> [n-tasks]     e.g.  bench/baseline/run.sh terminal-bench@2.0 5
# Cost guard: Haiku only, 5 tasks by default, Aiden's own --max-cost 5 per task is lowered to 0.5 here.
set -euo pipefail
cd "$(dirname "$0")/../.."
DATASET="${1:?dataset, e.g. terminal-bench@2.0}"; N="${2:-5}"
set -a; . ./.env; set +a                      # ANTHROPIC_API_KEY; never echoed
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

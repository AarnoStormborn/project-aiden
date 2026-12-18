#!/bin/bash
# One-time setup for benchmark runs: a Python venv with Harbor (the only Python in this repo is the adapter).
set -euo pipefail
cd "$(dirname "$0")"
uv venv .venv --python 3.12 -q
uv pip install --python .venv/bin/python "harbor==0.28.0"
.venv/bin/python -c "import harbor; print('harbor ok:', harbor.__file__)"

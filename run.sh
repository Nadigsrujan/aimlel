#!/usr/bin/env sh
# One command for Neural Cartographer on macOS/Linux: sets up what is missing, then starts the app.
set -e
cd "$(dirname "$0")"
if [ ! -x .venv/bin/python ]; then
  command -v uv >/dev/null 2>&1 || { echo "Install uv (https://docs.astral.sh/uv/) or create .venv with Python 3.10-3.12."; exit 1; }
  uv venv --python 3.12 .venv
fi
exec .venv/bin/python scripts/run_all.py "$@"

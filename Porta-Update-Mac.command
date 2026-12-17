#!/bin/bash
set -eu
cd "$(dirname "$0")"
python=python3
if [[ -x .venv/bin/python ]]; then python=.venv/bin/python; fi
exec "$python" -X utf8 -B tests/acceptance/run.py --native --update --open-on-success

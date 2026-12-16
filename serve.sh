#!/usr/bin/env bash
set -euo pipefail
PORT="${1:-8080}"
echo "Serving SRA Web at http://localhost:${PORT}"
python3 -m http.server "${PORT}"

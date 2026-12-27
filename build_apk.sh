#!/usr/bin/env bash
# 统一入口：所有 APK 构建都走 tools/build_apk.py（签名口令读环境变量或 ~/.xxmu/build-secret.json）。
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
exec python3 "$SCRIPT_DIR/tools/build_apk.py" "$@"

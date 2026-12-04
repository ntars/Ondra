#!/usr/bin/env bash
# 体积回退告警：不阻断门禁，只报 warning。
# 手册 §6.16.5 验收线：runtime/macos-arm64 ≤ 175 MB。
# 超过时输出 GitHub Actions warning（CI 里可见，不标红）。

set -euo pipefail

THRESHOLD_MB=175
RUNTIME_DIR="runtime/macos-arm64"

if [ ! -d "$RUNTIME_DIR" ]; then
  echo "::warning file=tool/check_volume.sh::$RUNTIME_DIR 不存在，跳过体积检查"
  exit 0
fi

# 计算目录大小（MB）
SIZE_MB=$(du -sm "$RUNTIME_DIR" | cut -f1)

if [ "$SIZE_MB" -gt "$THRESHOLD_MB" ]; then
  echo "::warning file=tool/check_volume.sh::$RUNTIME_DIR 体积 ${SIZE_MB} MB 超过验收线 ${THRESHOLD_MB} MB"
else
  echo "体积检查通过：$RUNTIME_DIR = ${SIZE_MB} MB ≤ ${THRESHOLD_MB} MB"
fi

exit 0

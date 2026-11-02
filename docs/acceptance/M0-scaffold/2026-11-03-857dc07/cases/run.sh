#!/usr/bin/env bash
# 验收反例执行脚本（只写隔离工作树的 .accept/ 临时目录，不改 apps/**、packages/**）
# 用法：bash run.sh [/tmp/m0-accept]
set -euo pipefail

REPO="${1:-/tmp/m0-accept}"
HERE="$(cd "$(dirname "$0")" && pwd)"

mkdir -p "$REPO/.accept/cases"
cp "$HERE"/*.test.ts "$REPO/.accept/cases/"
cp "$HERE/vitest.accept.config.ts" "$REPO/.accept/"

cd "$REPO"
# E2E 反例依赖构建产物；缺失时先构建
if [ ! -f "apps/desktop/dist/main/index.js" ]; then
  node apps/desktop/scripts/build.mjs
fi

corepack pnpm exec vitest run --config .accept/vitest.accept.config.ts

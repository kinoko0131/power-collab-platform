#!/usr/bin/env bash
# 验收用例执行器：把 cases/*.test.ts 复制到隔离工作树的临时目录后运行，
# 运行结束立即删除临时目录；不写 apps/**、packages/**，不改实现方证据。
#
# 用法：bash run.sh /tmp/m0-accept-r2
# 作者：验收代理（Sam @sam）
set -u

WORKTREE="${1:?用法: bash run.sh <隔离工作树路径>}"
CASES_DIR="$(cd "$(dirname "$0")" && pwd)"

if [ ! -d "$WORKTREE/node_modules" ]; then
  echo "隔离工作树缺少 node_modules，请先执行 install" >&2
  exit 2
fi

rm -rf "$WORKTREE/.accept"
mkdir -p "$WORKTREE/.accept/cases"
cp "$CASES_DIR"/*.test.ts "$WORKTREE/.accept/cases/"
cp "$CASES_DIR/electron-stub.ts" "$WORKTREE/.accept/"
cp "$CASES_DIR/vitest.accept.config.ts" "$WORKTREE/.accept/"

export PATH="/tmp/node-dl/node-v22.15.1-darwin-arm64/bin:/tmp/m0-shim:$PATH"
cd "$WORKTREE" || exit 2
node_modules/.bin/vitest run --config .accept/vitest.accept.config.ts --root . --reporter=verbose
CODE=$?
rm -rf "$WORKTREE/.accept"
exit $CODE

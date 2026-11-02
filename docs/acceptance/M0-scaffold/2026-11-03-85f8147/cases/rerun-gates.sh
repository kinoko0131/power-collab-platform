#!/usr/bin/env bash
# 门禁复跑脚本（验收代理自建）：逐条记录退出码与耗时，输出 TSV 与各自日志。
#
# 用法：bash rerun-gates.sh <隔离工作树路径> <日志输出目录>
# 作者：验收代理（Sam @sam）
set -u

WORKTREE="${1:?用法: bash rerun-gates.sh <工作树> <日志目录>}"
LOGS="${2:?用法: bash rerun-gates.sh <工作树> <日志目录>}"
mkdir -p "$LOGS"
export PATH="/tmp/node-dl/node-v22.15.1-darwin-arm64/bin:/tmp/m0-shim:$PATH"

cd "$WORKTREE" || exit 2
printf 'cmd\texit\tms\n' > "$LOGS/00-timings.tsv"

run() {
  local name="$1"; shift
  local start end code
  start=$(python3 -c 'import time;print(int(time.time()*1000))')
  "$@" > "$LOGS/$name.log" 2>&1
  code=$?
  end=$(python3 -c 'import time;print(int(time.time()*1000))')
  printf '%s\t%s\t%s\n' "$*" "$code" "$((end - start))" >> "$LOGS/00-timings.tsv"
  echo "$* -> exit=$code ms=$((end - start))"
}

run 01-install pnpm install --frozen-lockfile
run 02-g0 pnpm g0
run 03-g1 pnpm g1
run 04-coverage pnpm test:coverage
run 05-e2e pnpm test:e2e
run 06-build pnpm build

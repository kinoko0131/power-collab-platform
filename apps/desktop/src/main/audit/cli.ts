/**
 * 桌面端审计导出 CLI（无 IPC、无渲染层入口）。
 *
 * 用法：
 *   pnpm --filter @aster/desktop audit:export -- \
 *     --source market=/path/to/market.jsonl \
 *     --source settings=/path/to/settings-audit.jsonl \
 *     --out /path/to/export
 *   pnpm --filter @aster/desktop audit:export -- --verify /path/to/export/audit-*.jsonl
 *
 * 校验失败时 stderr 输出首个断裂行号并以非 0 退出；成功时 stdout 输出 JSON 结果。
 * 作者：Sam（@sam）
 */
import { existsSync } from 'node:fs';
import {
  AuditChainError,
  exportAuditBundle,
  verifyAuditFile,
  type AuditSource,
} from './local-audit.js';

interface Args {
  readonly sources: AuditSource[];
  readonly outDir: string | null;
  readonly verifyFile: string | null;
  readonly appVersion: string | null;
}

function parseArgs(argv: readonly string[]): Args {
  const sources: AuditSource[] = [];
  let outDir: string | null = null;
  let verifyFile: string | null = null;
  let appVersion: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];
    if (arg === '--source' && next) {
      const separator = next.indexOf('=');
      if (separator <= 0) {
        throw new Error(`--source 需要 label=path 形式：${next}`);
      }
      sources.push({ label: next.slice(0, separator), path: next.slice(separator + 1) });
      index += 1;
    } else if (arg === '--out' && next) {
      outDir = next;
      index += 1;
    } else if (arg === '--verify' && next) {
      verifyFile = next;
      index += 1;
    } else if (arg === '--app-version' && next) {
      appVersion = next;
      index += 1;
    }
  }
  return { sources, outDir, verifyFile, appVersion };
}

function main(): number {
  const args = parseArgs(process.argv.slice(2));
  if (args.verifyFile) {
    if (!existsSync(args.verifyFile)) {
      process.stderr.write(`校验失败：文件不存在 ${args.verifyFile}\n`);
      return 1;
    }
    const result = verifyAuditFile(args.verifyFile);
    if (!result.valid && result.error) {
      process.stderr.write(
        `校验失败：第 ${result.error.line} 行（${result.error.code}）${result.error.message}\n`,
      );
      return 1;
    }
    process.stdout.write(
      `${JSON.stringify({ ok: true, file: args.verifyFile, records: result.total, lastHash: result.lastHash })}\n`,
    );
    return 0;
  }

  if (args.sources.length === 0 || !args.outDir) {
    process.stderr.write('用法：--source label=path（可多次） --out <目录>\n');
    return 2;
  }

  try {
    const result = exportAuditBundle({
      sources: args.sources,
      outDir: args.outDir,
      ...(args.appVersion ? { appVersion: args.appVersion } : {}),
    });
    process.stdout.write(`${JSON.stringify({ ok: true, ...result })}\n`);
    return 0;
  } catch (error) {
    if (error instanceof AuditChainError) {
      process.stderr.write(`${error.message}\n`);
      return 1;
    }
    process.stderr.write(`导出失败：${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

process.exitCode = main();

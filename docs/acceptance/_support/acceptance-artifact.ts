/**
 * 验收用例的产物落盘与能力探针（dev-only：只服务 `pnpm test:acceptance`）。
 *
 * 为什么单独成文件：spec/51 §6.1 要求每条归档用例转写为「一个可执行断言 + 一条产物路径」。
 * 产物必须真实写盘才具备证据力，但一律写到仓库外（系统临时目录或 ASTER_ACCEPTANCE_ARTIFACT_DIR），
 * 避免每次门禁运行都把工作树弄脏——工作树污染会让并行的其他代理误提交运行垃圾。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** 产物根目录：门禁可通过环境变量重定向；默认落在临时目录，绝不落在仓库内 */
export function artifactRoot(): string {
  const configured = process.env['ASTER_ACCEPTANCE_ARTIFACT_DIR'];
  const resolved =
    configured !== undefined && configured.length > 0
      ? path.resolve(configured)
      : path.join(tmpdir(), 'powercollab-acceptance');
  // 兜底防线：解析结果若落回仓库，直接拒绝，防止用例把运行垃圾写进版本库
  const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..');
  if (resolved.startsWith(`${repoRoot}${path.sep}`)) {
    throw new Error(`验收产物目录不得位于仓库内：${resolved}`);
  }
  return resolved;
}

/**
 * 写入一条产物并返回其绝对路径与内容哈希。
 * 断言必须校验返回值，否则"产物路径"只是注释里的装饰。
 */
export function writeArtifact(caseId: string, payload: unknown): { file: string; sha256: string } {
  const dir = path.join(artifactRoot(), caseId);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${caseId}.artifact.json`);
  const text = `${JSON.stringify({ caseId, payload }, null, 2)}\n`;
  writeFileSync(file, text, 'utf8');
  return { file, sha256: createHash('sha256').update(text, 'utf8').digest('hex') };
}

/** 读回产物（用于断言"产物确实存在且内容可复核"） */
export function readArtifact(file: string): string {
  return readFileSync(file, 'utf8');
}

/**
 * 能力探针：按包入口尝试加载模块，缺失时返回 undefined。
 *
 * 为什么需要它：spec/34 的多数强制用例对应"未实现"的能力（packages/telemetry、
 * package-format、ui-kit 当前为空目录）。直接 import 会让用例变成"模块找不到"这种
 * 无信息量红；探针把缺失显式登记为一条可判定的欠账，能力落地后断言自动继续生效。
 * 判定方向始终是"缺失即失败"，不存在恒真断言。
 */
export async function probeModule(
  specifier: string,
): Promise<{ readonly specifier: string; readonly present: boolean; readonly api: unknown }> {
  try {
    const api = (await import(specifier)) as unknown;
    return { specifier, present: true, api };
  } catch {
    return { specifier, present: false, api: undefined };
  }
}

/** 取模块导出（探针结果为 unknown，这里做唯一的窄化点，避免用例里到处 as any） */
export function pick(api: unknown, name: string): unknown {
  if (typeof api !== 'object' || api === null) return undefined;
  return (api as Record<string, unknown>)[name];
}

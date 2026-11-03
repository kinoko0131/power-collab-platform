/**
 * 契约对齐用例（spec/14 §4.4、§7.5，spec/30 §2.4，ADR-026）。
 *
 * 错误码闭集与「可重试性」的规范来源是 `@aster/contracts` 的 `ERROR_REGISTRY`。
 * 本用例不再使用手写常量，而是**从源码派生**实际出现的 `ASTER-*` 码字面量
 * （剥离注释、剔除登记表自身的键），再与本地登记表做双向严格对账：
 * - 模型域：`packages/model-provider/src` + `apps/desktop/src/main/services/model-gateway`
 *   派生集合 === `MODEL_ERRORS` 键集合；
 * - 身份域：`services/identity/src` 派生集合 === `M3_DEP_CODES`。
 *
 * 因此下列变异都会让用例失败：
 * 删登记码 / 改 `retryableHint` / 源码把某码改写成另一个码 / 源码删掉一处抛出点。
 *
 * 作者：Sam（@sam）
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ERROR_CODES, ERROR_REGISTRY, ErrorCodeSchema } from '@aster/contracts';
import {
  MODEL_ERRORS,
  classifyHttpStatus,
  classifyThrown,
  createGatewayError,
} from '../src/index.js';

/** 仓库根（本文件位于 packages/model-provider/test/） */
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** 模型域源码根：网关主进程目录也会直抛 ENDPOINT/EGRESS/CREDENTIAL 类码 */
const MODEL_SRC_ROOTS = [
  'packages/model-provider/src',
  'apps/desktop/src/main/services/model-gateway',
];
/** 身份域源码根 */
const IDENTITY_SRC_ROOT = 'services/identity/src';
/** 身份域依赖码（不经模型分类表，单列对账） */
const M3_DEP_CODES = ['ASTER-DEP-PROFILE-NOT-FOUND'] as const;

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) acc.push(full);
  }
  return acc;
}

/**
 * 剥离行注释与块注释，但保留字符串字面量内容。
 * 目的：注释里提到的码不算抛出点，而字符串里的码才算。
 */
function stripComments(source: string): string {
  let out = '';
  let i = 0;
  let state: 'code' | 'line' | 'block' | 'string' = 'code';
  let quote = '';
  while (i < source.length) {
    const ch = source[i] ?? '';
    if (state === 'code') {
      if (ch === '/' && source[i + 1] === '/') {
        state = 'line';
        i += 2;
        continue;
      }
      if (ch === '/' && source[i + 1] === '*') {
        state = 'block';
        i += 2;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        state = 'string';
        quote = ch;
      }
      out += ch;
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (ch === '\n') {
        state = 'code';
        out += ch;
      }
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (ch === '*' && source[i + 1] === '/') {
        state = 'code';
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    // 字符串状态：保留内容，处理转义与结束引号
    out += ch;
    if (ch === '\\') {
      out += source[i + 1] ?? '';
      i += 2;
      continue;
    }
    if (ch === quote) state = 'code';
    i += 1;
  }
  return out;
}

/** 剔除 `MODEL_ERRORS` 登记表块，避免「登记表自己证明自己」 */
function withoutRegistryBlock(source: string): string {
  const start = source.indexOf('export const MODEL_ERRORS');
  if (start < 0) return source;
  const end = source.indexOf('} as const satisfies', start);
  if (end < 0) return source;
  const close = source.indexOf(';', end);
  return source.slice(0, start) + source.slice(close + 1);
}

/**
 * 从源码派生错误码集合。
 * - 跳过测试与测试支撑文件（它们不是运行时抛出点）；
 * - 剥离注释；
 * - 对 `model-provider/src/errors.ts` 剔除登记表块，只保留分类函数里的抛出码。
 */
function collectCodes(roots: string[]): string[] {
  return [...countCodes(roots).keys()].filter((code) => code !== '').sort();
}

/**
 * 统计每个码在源码中出现的次数（抛出点计数）。
 * 仅靠集合相等无法发现「同一码有多处抛出点，删掉其中一处」的退化，
 * 因此用计数快照兜底：任一处抛出点增删都会让快照失配。
 */
function countCodes(roots: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const root of roots) {
    for (const file of walk(join(REPO_ROOT, root))) {
      if (file.includes('.test.') || file.endsWith('test-support.ts')) continue;
      let text = stripComments(readFileSync(file, 'utf8'));
      if (file.endsWith(join('model-provider', 'src', 'errors.ts'))) {
        text = withoutRegistryBlock(text);
      }
      for (const match of text.matchAll(/['"](ASTER-[A-Z0-9-]+)['"]/g)) {
        const code = match[1] ?? '';
        if (code !== '') counts.set(code, (counts.get(code) ?? 0) + 1);
      }
    }
  }
  return counts;
}

const modelledInSource = collectCodes(MODEL_SRC_ROOTS);
const identityInSource = collectCodes([IDENTITY_SRC_ROOT]);

describe('M3 错误码与 contracts 注册表对齐', () => {
  // 96 = 既有 80 + K3 登记的 AUTH-2001…2012 / ORG-3001…3004（16 码，集成方范围）
  it('契约闭集为 96 码，5 个 ASTER-DEP-* 全部登记', () => {
    expect(ERROR_CODES).toHaveLength(96);
    const depCodes = ERROR_CODES.filter((code) => code.startsWith('ASTER-DEP-'));
    expect(depCodes).toHaveLength(5);
    expect(depCodes).toEqual(
      expect.arrayContaining([
        'ASTER-DEP-CREDENTIAL-MISSING',
        'ASTER-DEP-CONTRACT-MISMATCH',
        'ASTER-DEP-MODE-ILLEGAL',
        'ASTER-DEP-PROFILE-NOT-FOUND',
        'ASTER-DEP-ZEROCHANGE-VIOLATION',
      ]),
    );
  });

  it('本地分类表每个码都在契约闭集内，且 retryableHint 与注册表逐项一致', () => {
    const drifted: string[] = [];
    for (const [code, local] of Object.entries(MODEL_ERRORS)) {
      const parsed = ErrorCodeSchema.safeParse(code);
      expect(parsed.success, `未登记的错误码：${code}`).toBe(true);
      const expected = ERROR_REGISTRY[code as keyof typeof ERROR_REGISTRY].retryable;
      if (local.retryableHint !== expected) {
        drifted.push(`${code}：实现 ${local.retryableHint}，契约 ${expected}`);
      }
    }
    expect(drifted, '重试性漂移清单').toEqual([]);
  });

  it('模型域双向对账：源码派生集合 === MODEL_ERRORS 键集合', () => {
    // 反向：源码抛出的码必须全部登记（删登记码 → 此处失败）
    for (const code of modelledInSource) {
      expect(MODEL_ERRORS, `本地分类表漏登记源码抛出的码：${code}`).toHaveProperty(code);
    }
    // 正向：登记表不得有源码未出现的僵尸码（源码删抛出点 → 此处失败）
    expect(
      Object.keys(MODEL_ERRORS).sort(),
      'MODEL_ERRORS 与源码派生集合不一致（登记表有源码未抛出的码）',
    ).toEqual(modelledInSource);
  });

  it('身份域双向对账：源码派生集合 === M3_DEP_CODES', () => {
    expect(identityInSource, '身份域源码派生的码集合').toEqual([...M3_DEP_CODES].sort());
  });

  it('源码派生的码数量与归域口径一致（模型域 17 个 MODEL + 1 个 DEP）', () => {
    // STREAM-STALLED 已由网关计时器与断流判定产生抛出点，重新纳入登记
    expect(modelledInSource.filter((code) => code.startsWith('ASTER-MODEL-'))).toHaveLength(17);
    expect(modelledInSource.filter((code) => code.startsWith('ASTER-DEP-'))).toEqual([
      'ASTER-DEP-CREDENTIAL-MISSING',
    ]);
    expect(identityInSource).toHaveLength(1);
  });

  it('源码抛出点计数快照：任一抛出点增删都必须复核', () => {
    // 仅集合相等无法发现「同码多处抛出点，删掉其中一处」的退化，故用计数快照兜底
    const counts = Object.fromEntries([...countCodes(MODEL_SRC_ROOTS)].sort());
    expect(counts).toMatchSnapshot();
  });

  it('M3 实际抛出的码全部可在契约注册表中查到', () => {
    for (const code of [...modelledInSource, ...identityInSource]) {
      expect(ERROR_CODES, `契约缺少 M3 抛出的码：${code}`).toContain(code);
      expect(ERROR_REGISTRY[code]).toBeDefined();
    }
  });

  it('STREAM-MALFORMED 一律不可重试（partial 与否一致），retry 仅用户显式触发', () => {
    const code = 'ASTER-MODEL-STREAM-MALFORMED';
    // 契约：retryable=false，但保留 recoverActions.retry 供用户显式重试
    expect(ERROR_REGISTRY[code].retryable, '契约应判不可重试').toBe(false);
    expect(ERROR_REGISTRY[code].recoverActions).toContain('retry');
    // 实现：partial=true/false 两条路径都不得给出重试建议
    const fresh = createGatewayError({ code, message: '上游未返回可解析的流式响应体' });
    const partial = createGatewayError({
      code,
      message: '上游流式响应结构损坏',
      partial: true,
      receivedDeltas: 3,
    });
    expect(fresh.retryableHint).toBe(false);
    expect(partial.retryableHint).toBe(false);
    expect(partial.partial).toBe(true);
  });

  it('STREAM-STALLED 已恢复登记：lookup 命中 timeout/可重试，与契约一致', () => {
    const code = 'ASTER-MODEL-STREAM-STALLED';
    // 契约侧：timeout 类可重试，但 partial=true 时由运行时按「更保守」原则禁止自动重试
    expect(ERROR_REGISTRY[code].retryable, '契约应判可重试').toBe(true);
    expect(ERROR_REGISTRY[code].recoverActions).toContain('retry');
    // 实现侧：lookup() 必须命中登记表，不得回落 unknown/false
    expect(MODEL_ERRORS[code]).toEqual({ errorClass: 'timeout', retryableHint: true });
    const fresh = createGatewayError({ code, message: '上游流在 [DONE] 前意外结束' });
    expect(fresh.errorClass).toBe('timeout');
    expect(fresh.retryableHint).toBe(true);
    const partial = createGatewayError({
      code,
      message: '上游流在 [DONE] 前意外结束',
      partial: true,
      receivedDeltas: 2,
    });
    expect(partial.partial).toBe(true);
    expect(partial.receivedDeltas).toBe(2);
    // hint 恒与契约一致；能否重试由运行时刻的 partial 决定（partial=true 一律不自动重试）
    expect(partial.retryableHint).toBe(true);
  });

  it('四项修正码：契约与 M3 实现均判不可重试', () => {
    // 契约侧
    for (const code of [
      'ASTER-MODEL-CONTEXT',
      'ASTER-MODEL-UNKNOWN',
      'ASTER-FS-CHANGED',
      'ASTER-APPROVAL-EXPIRED',
    ] as const) {
      expect(ERROR_REGISTRY[code].retryable, `${code} 契约应判不可重试`).toBe(false);
    }
    // 实现侧：上下文超限与未知错误都不得被建议重试
    const overflow = classifyHttpStatus(422, {
      error: { message: 'maximum context length exceeded' },
    });
    expect(overflow.code).toBe('ASTER-MODEL-CONTEXT');
    expect(overflow.retryableHint).toBe(false);
    const unknown = classifyThrown(new Error('boom'));
    expect(unknown.code).toBe('ASTER-MODEL-UNKNOWN');
    expect(unknown.retryableHint).toBe(false);
  });
});

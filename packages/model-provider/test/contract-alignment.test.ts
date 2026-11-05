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
/** 身份域源码根：K3 主进程 auth 服务 + services/identity 网关 */
const IDENTITY_SRC_ROOTS = ['apps/desktop/src/main/services/auth', 'services/identity/src'];
/** 契约包：登记表本身，不能作为「源码抛出点」自证 */
const CONTRACTS_SRC_ROOT = join('packages', 'contracts', 'src');
/** 本地分类表：只声明元数据、不产生抛出点，派生时排除 */
const AUTH_ERROR_TABLE = join('auth', 'auth-errors.ts');

/**
 * 域前缀枚举：AUTH/ORG 不以 `ASTER-` 开头，只匹配 `ASTER-` 会漏掉 K3 的 16 码。
 * 收紧到「末段必须为字母数字」，避免把模板串前缀（如 `ASTER-CKPT-${id}`）误判为码。
 */
const CONTRACT_CODE = /^(ASTER|AUTH|ORG|UPD|SETTINGS)-[A-Z0-9]+(?:-[A-Z0-9]+)*$/;
const CODE_LITERAL = /['"]((?:ASTER|AUTH|ORG|UPD|SETTINGS)-[A-Z0-9]+(?:-[A-Z0-9]+)*)['"]/g;

/** 明确不进 ErrorCode 闭集的细粒度码：
 * - `SETTINGS-*`：表单内联提示码，spec/14 已声明不进契约闭集；
 * - `ASTER-DEP-ENV-IGNORED` / `ASTER-DEP-PACKAGED-UNKNOWN`：仅审计 warn，不面向用户。
 */
const NON_CONTRACT_CODES = new Set([
  'SETTINGS-API-KEY-INVALID',
  'SETTINGS-BASE-URL-CREDENTIAL',
  'SETTINGS-BASE-URL-INSECURE',
  'SETTINGS-BASE-URL-INVALID',
  'SETTINGS-CONTEXT-LIMIT-INVALID',
  'SETTINGS-ENDPOINT-ID-INVALID',
  'SETTINGS-ENDPOINT-NOT-FOUND',
  'SETTINGS-KEYCHAIN-FAILED',
  'SETTINGS-LABEL-INVALID',
  'SETTINGS-MAX-OUTPUT-INVALID',
  'SETTINGS-MODEL-INVALID',
  'SETTINGS-PROVIDER-INVALID',
  'SETTINGS-SECRET-CORRUPTED',
  // F-SET-06 企业策略锁的细码（spec/34）：与其余 SETTINGS-* 同属"设置页内联提示码"，
  // 由装配适配层归一化到 ASTER-SETTINGS-INVALID 的 details.reason，不进契约闭集。
  'SETTINGS-POLICY-CUSTOM-DISABLED',
  'SETTINGS-POLICY-HOST-NOT-ALLOWED',
  'SETTINGS-POLICY-INVALID',
  'SETTINGS-POLICY-LOCKED',
  'SETTINGS-POLICY-SIGNATURE-INVALID',
  'SETTINGS-POLICY-UNCOMPARABLE',
  'SETTINGS-POLICY-UNSATISFIABLE',
  'SETTINGS-POLICY-UNSIGNED',
  'SETTINGS-POLICY-UNVERIFIED',
  'SETTINGS-POLICY-VERSION-REGRESSION',
  'ASTER-DEP-ENV-IGNORED',
  'ASTER-DEP-PACKAGED-UNKNOWN',
]);

/**
 * 显式预留：当前运行时源码零抛出点、但已在 `ERROR_CODES` 登记的码。
 *
 * 这不是「豁免清单」：每项都必须写清「为什么派生不到 / 归属谁 / 到期条件」。
 * 到期未处理时，应由对应域在契约冻结前二选一：补抛出点（移入派生集合）
 * 或删除登记（同时从本清单移除）。本清单只允许缩短，不允许无条件新增。
 */
const RESERVED_REGISTERED_CODES = [
  // 已弃用别名：实现侧（agent-runtime/workspace-fs）统一抛 `ASTER-FS-NOT-A-DIRECTORY`，
  // 旧码只被 `DEPRECATED_ERROR_CODES` 与 host.ts 通道声明引用；contracts/src 被派生排除，
  // 因此源码派生不到。归属：INT-01 契约收口。到期：删除旧码登记与弃用映射时同步移除
  // （最迟下一次契约冻结）。
  'ASTER-FS-NOT-DIRECTORY',
  // spec/12 要求「不合法事件在主进程丢弃并记该码」，但事件信封校验的抛出/记账点尚未落地，
  // 当前仅存在于契约声明。归属：M0/M2 agent-runtime 事件总线。到期：事件 schema 校验接入
  // 主进程时补抛出点（或改用该码记日志），否则删除登记。
  'ASTER-INTERNAL-EVENT-SCHEMA',
  // 设置通道兜底码，仅被 `SETTINGS_ERRORS` 声明；现行设置服务返回字段级 `SETTINGS-*`
  // （NON_CONTRACT，表单内联提示），不抛该码。归属：M3 settings。到期：M3 设置模块下一次
  // 契约对齐评审——要么在通道边界补抛出点，要么删除登记。
  'ASTER-SETTINGS-INVALID',
  // K1 权威契约（settings.set 超集）新增的宿主兜底码：设置存储端口未注入时抛出，
  // 抛出点在 K1 的 `apps/desktop/src/main/host/settings-host.ts`，不在本分支。
  // 本分支 settings 适配器恒由组合根注入，故运行时无抛出点。归属：K1 host-assembly。
  // 到期：合体树合并 K1 后由 settings-host.ts 派生，届时移出本清单。
  'ASTER-SETTINGS-UNAVAILABLE',
  // `workspace.create` 声明的冲突码；workspace-fs 本包错误表尚无此码，创建路径未把
  // 「已存在」映射成码。归属：M1 workspace-fs。到期：create 冲突分支落抛出点后移出预留。
  'ASTER-WORKSPACE-EXISTS',
  // 最近列表损坏按设计「返回空数组并降级、不阻塞启动」（见 M1-WKS contract-requests），
  // 因此按现状永不抛出。归属：M1 workspace-fs。到期：要么在损坏时上报并抛码，
  // 要么在契约收口时删除该登记（最迟下一次契约冻结）。
  'ASTER-WORKSPACE-STORE-CORRUPT',
  // 信任门禁当前复用 `ASTER-FS-READ-ONLY` + `details.reason='trust_required'`
  // （workspace.ts resolveWorkspacePath），未映射成独立码。归属：M1 workspace-fs / M2 审批门。
  // 到期：UI 需要按码引导「信任工作区」时补抛出点，否则删除登记。
  'ASTER-WORKSPACE-UNTRUSTED',
  // 安装目录只读：K8 仅在契约中声明，UpdateService 的安装路径尚未把 EACCES/EROFS 映射成该码。
  // 归属：M4 updater（K8）。到期：install 失败分类接入后补抛出点，否则删除登记。
  'ASTER-UPD-INSTALL-READONLY',
  // 版本被撤回：K8 仅在契约中声明，清单/发布台账尚无撤回流（rollout.revoked 未消费）。
  // 归属：M4 updater（K8）。到期：撤回策略落地后补抛出点，否则删除登记。
  'ASTER-UPD-REVOKED',
] as const;

const ALL_SRC_ROOTS = ['packages', 'apps', 'services'];

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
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
      for (const match of text.matchAll(CODE_LITERAL)) {
        const code = match[1] ?? '';
        if (code !== '') counts.set(code, (counts.get(code) ?? 0) + 1);
      }
    }
  }
  return counts;
}

/**
 * 契约闭集派生：全仓运行时源码派生集合 ∪ 显式预留清单。
 * 排除 `packages/contracts/src`（登记表自证）与 auth 本地分类表（只有元数据、无抛出点）。
 */
function deriveContractClosure(): Set<string> {
  const codes = new Set<string>();
  for (const root of ALL_SRC_ROOTS) {
    for (const file of walk(join(REPO_ROOT, root))) {
      if (file.includes('.test.') || file.endsWith('test-support.ts')) continue;
      if (file.startsWith(join(REPO_ROOT, CONTRACTS_SRC_ROOT))) continue;
      if (file.endsWith(AUTH_ERROR_TABLE)) continue;
      let text = stripComments(readFileSync(file, 'utf8'));
      if (file.endsWith(join('model-provider', 'src', 'errors.ts'))) {
        text = withoutRegistryBlock(text);
      }
      for (const match of text.matchAll(CODE_LITERAL)) {
        const code = match[1] ?? '';
        if (code !== '' && CONTRACT_CODE.test(code) && !NON_CONTRACT_CODES.has(code)) {
          codes.add(code);
        }
      }
    }
  }
  for (const code of RESERVED_REGISTERED_CODES) codes.add(code);
  return codes;
}

const modelledInSource = collectCodes(MODEL_SRC_ROOTS);
const identityInSource = collectCodes(IDENTITY_SRC_ROOTS);
/** 身份域（AUTH/ORG）源码派生集合 */
const identityDomainInSource = identityInSource.filter((code) => /^(AUTH|ORG)-/.test(code));
/** 依赖域（ASTER-DEP-*）源码派生集合：模型网关与身份链路都会抛出 */
const depDomainInSource = collectCodes([...MODEL_SRC_ROOTS, ...IDENTITY_SRC_ROOTS]).filter(
  (code) => code.startsWith('ASTER-DEP-') && !NON_CONTRACT_CODES.has(code),
);
const registeredIdentity = ERROR_CODES.filter((code) => /^(AUTH|ORG)-/.test(code)).sort();
const registeredDep = ERROR_CODES.filter((code) => code.startsWith('ASTER-DEP-')).sort();
/** 契约闭集：全仓源码派生 ∪ 显式预留（不写死绝对值） */
const derivedClosure = deriveContractClosure();
const registeredCodes = new Set<string>(ERROR_CODES as readonly string[]);

describe('M3 错误码与 contracts 注册表对齐', () => {
  it('契约闭集从源码派生（不写死绝对值）：派生集合 === ERROR_CODES', () => {
    expect(ERROR_CODES).toHaveLength(derivedClosure.size);
    // 双向：派生/预留的每个码都必须登记，登记的每个码都必须在派生闭集内
    const missing = [...derivedClosure].filter((code) => !registeredCodes.has(code));
    expect(missing, '契约缺少源码派生或显式预留的码').toEqual([]);
    expect(
      ERROR_CODES.filter((code) => !derivedClosure.has(code)),
      '登记表存在源码零抛出且未列入预留的僵尸码',
    ).toEqual([]);
  });

  it('依赖域双向对账：ASTER-DEP-* 源码派生集合 === 登记集合', () => {
    expect([...depDomainInSource].sort()).toEqual(registeredDep);
    // K1 合入的 5 个 ASTER-DEP-* 必须全部登记（数量由登记集合派生，不写死）
    const depCodes = ERROR_CODES.filter((code) => code.startsWith('ASTER-DEP-'));
    expect(depCodes).toHaveLength(registeredDep.length);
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

  it('身份域双向对账：AUTH/ORG 源码派生集合 === 登记集合（扫描 auth 与 identity 两个根）', () => {
    expect(identityDomainInSource, '身份域源码派生的码集合').toEqual(registeredIdentity);
    for (const code of registeredIdentity) {
      expect(identityDomainInSource, `登记码缺少抛出点：${code}`).toContain(code);
    }
  });

  it('源码派生的码数量与归域口径一致（模型域数量由登记集合派生）', () => {
    // STREAM-STALLED 已由网关计时器与断流判定产生抛出点，重新纳入登记
    // 这两个码由 desktop 宿主抛出（无密钥/端点未知、用量漂移），不属于 provider 内建分类表
    const HOST_OWNED = new Set([
      'ASTER-MODEL-TOKEN-DRIFT',
      'ASTER-MODEL-UNAVAILABLE',
      'ASTER-MODEL-PRIVATE-ENDPOINT-REQUIRED',
    ]);
    const providerOwned = ERROR_CODES.filter(
      (code) => code.startsWith('ASTER-MODEL-') && !HOST_OWNED.has(code),
    ).sort();
    expect(modelledInSource.filter((code) => code.startsWith('ASTER-MODEL-'))).toEqual(
      providerOwned,
    );
    expect(modelledInSource.filter((code) => code.startsWith('ASTER-DEP-'))).toEqual([
      'ASTER-DEP-CREDENTIAL-MISSING',
    ]);
    expect(identityDomainInSource).toHaveLength(registeredIdentity.length);
  });

  it('源码抛出点计数快照：任一抛出点增删都必须复核', () => {
    // 仅集合相等无法发现「同码多处抛出点，删掉其中一处」的退化，故用计数快照兜底
    const counts = Object.fromEntries([...countCodes(MODEL_SRC_ROOTS)].sort());
    expect(counts).toMatchSnapshot();
  });

  it('M3 实际抛出的码全部可在契约注册表中查到', () => {
    const thrown = [...modelledInSource, ...identityInSource].filter(
      (code) => !NON_CONTRACT_CODES.has(code),
    );
    for (const code of thrown) {
      expect(registeredCodes.has(code), `契约缺少 M3 抛出的码：${code}`).toBe(true);
      expect(ERROR_REGISTRY[code as keyof typeof ERROR_REGISTRY]).toBeDefined();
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

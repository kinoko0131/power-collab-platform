/* eslint-disable no-restricted-imports, no-console -- 验收证据脚本，允许跨仓相对路径与 stdout 输出 */
/**
 * 错误码派生证据（合体验收用，不是产品代码）
 *
 * 跑法：npx vitest run --config reports/merge/evidence/vitest.evidence.config.ts
 *
 * 口径：
 * - 登记侧 = `ERROR_CODES` / `ERROR_META` / `ERROR_REGISTRY` 三个视图；
 * - 源码侧 = 全仓运行时 .ts（排除 contracts/src 自证、排除测试）字符串字面量派生 ∪ 显式预留；
 * - 双向比对 = 派生有而登记无（missing）、登记有而派生无（zombie），任一非空即失败。
 *
 * 作者：Sam（@sam）
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ERROR_CODES, ERROR_REGISTRY } from '../../../packages/contracts/src/errors.ts';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const CODE_LITERAL = /['"]((?:ASTER|AUTH|ORG|UPD|SETTINGS)-[A-Z0-9]+(?:-[A-Z0-9]+)*)['"]/g;
const CONTRACT_CODE = /^(ASTER|AUTH|ORG|UPD|SETTINGS)-[A-Z0-9]+(?:-[A-Z0-9]+)*$/;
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
  'ASTER-DEP-ENV-IGNORED',
  'ASTER-DEP-PACKAGED-UNKNOWN',
]);

/** 与 contract-alignment.test.ts 保持同一份预留清单（源码零抛出但已登记） */
const RESERVED = [
  'ASTER-FS-NOT-DIRECTORY',
  'ASTER-INTERNAL-EVENT-SCHEMA',
  'ASTER-SETTINGS-INVALID',
  'ASTER-WORKSPACE-EXISTS',
  'ASTER-WORKSPACE-STORE-CORRUPT',
  'ASTER-WORKSPACE-UNTRUSTED',
  'ASTER-UPD-INSTALL-READONLY',
  'ASTER-UPD-REVOKED',
];

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) acc.push(full);
  }
  return acc;
}

/** 剥离注释但保留字符串字面量：注释里的码不算抛出点 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

function withoutRegistryBlock(source: string): string {
  const start = source.indexOf('export const MODEL_ERRORS');
  if (start < 0) return source;
  const end = source.indexOf('} as const satisfies', start);
  if (end < 0) return source;
  const close = source.indexOf(';', end);
  return source.slice(0, start) + source.slice(close + 1);
}

/** 全仓源码派生闭集（含预留），排除 contracts/src 与 auth 本地分类表 */
function deriveClosure(): Set<string> {
  const codes = new Set<string>();
  for (const root of ['packages', 'apps', 'services']) {
    for (const file of walk(join(REPO_ROOT, root))) {
      if (file.includes('.test.') || file.endsWith('test-support.ts')) continue;
      if (file.includes(join('packages', 'contracts', 'src'))) continue;
      if (file.endsWith(join('auth', 'auth-errors.ts'))) continue;
      let text = stripComments(readFileSync(file, 'utf8'));
      if (file.endsWith(join('model-provider', 'src', 'errors.ts'))) text = withoutRegistryBlock(text);
      for (const match of text.matchAll(CODE_LITERAL)) {
        const code = match[1] ?? '';
        if (code !== '' && CONTRACT_CODE.test(code) && !NON_CONTRACT_CODES.has(code)) codes.add(code);
      }
    }
  }
  for (const code of RESERVED) codes.add(code);
  return codes;
}

function duplicates(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const dup: string[] = [];
  for (const value of values) {
    if (seen.has(value)) dup.push(value);
    seen.add(value);
  }
  return dup;
}

/** 归域口径：平台码以 ASTER- 开头的子域按二级词拆出（UPD / SETTINGS 均无独立前缀） */
function domain(code: string): string {
  if (code.startsWith('AUTH-')) return 'AUTH-*';
  if (code.startsWith('ORG-')) return 'ORG-*';
  if (code.startsWith('ASTER-UPD-')) return 'UPD-*';
  if (code.startsWith('ASTER-SETTINGS-') || code.startsWith('ASTER-SECRET-')) return 'SETTINGS-*';
  return 'ASTER-*';
}

const registered = [...(ERROR_CODES as readonly string[])].sort();
/** ERROR_META 未导出：统计所有 *_ERROR_META 子块的行首码字面量，等价于登记行数 */
const errorsSource = readFileSync(join(REPO_ROOT, 'packages', 'contracts', 'src', 'errors.ts'), 'utf8');
const metaBlockStart = errorsSource.indexOf('const CORE_ERROR_META = [');
const metaBlockEnd = errorsSource.indexOf('const ERROR_META = [', metaBlockStart);
const metaBlock = errorsSource.slice(metaBlockStart, metaBlockEnd);
const metaCodes = [...metaBlock.matchAll(/\[\s*'((?:ASTER|AUTH|ORG|UPD|SETTINGS)-[A-Z0-9]+(?:-[A-Z0-9]+)*)'/g)]
  .map((match) => match[1] ?? '')
  .sort();
const registryKeys = Object.keys(ERROR_REGISTRY).sort();
const derived = [...deriveClosure()].sort();

const report = {
  registered: {
    errorCodes: { count: registered.length, duplicates: duplicates(registered) },
    errorMeta: { count: metaCodes.length, duplicates: duplicates(metaCodes) },
    errorRegistry: { count: registryKeys.length },
  },
  derived: {
    count: derived.length,
    byDomain: Object.fromEntries(
      [...new Set(derived.map(domain))].sort().map((name) => [name, derived.filter((code) => domain(code) === name).length]),
    ),
  },
  upperBound: Math.max(registered.length, metaCodes.length, registryKeys.length, derived.length),
  bidirectional: {
    missingInRegistry: derived.filter((code) => !registered.includes(code)),
    zombieRegistered: registered.filter((code) => !derived.includes(code)),
    setsEqual: derived.length === registered.length && derived.every((code) => registered.includes(code)),
  },
  domains: Object.fromEntries(
    ['ASTER-*', 'AUTH-*', 'ORG-*', 'UPD-*', 'SETTINGS-*'].map((name) => [
      name,
      {
        registered: registered.filter((code) => domain(code) === name).sort(),
        derived: derived.filter((code) => domain(code) === name).sort(),
        equal:
          JSON.stringify(registered.filter((code) => domain(code) === name).sort()) ===
          JSON.stringify(derived.filter((code) => domain(code) === name).sort()),
      },
    ]),
  ),
};

describe('错误码派生与登记双向对账', () => {
  it('输出派生/登记集合与差集', () => {
    console.log(JSON.stringify(report, null, 2));
    expect(report.registered.errorCodes.count, 'ERROR_CODES 与 ERROR_META 条数必须相等').toBe(
      report.registered.errorMeta.count,
    );
    expect(report.registered.errorCodes.count, 'ERROR_CODES 与 ERROR_REGISTRY 条数必须相等').toBe(
      report.registered.errorRegistry.count,
    );
    expect(report.registered.errorCodes.duplicates, 'ERROR_CODES 重名').toEqual([]);
    expect(report.registered.errorMeta.duplicates, 'ERROR_META 重名').toEqual([]);
    expect(report.bidirectional.missingInRegistry, '派生有、登记无').toEqual([]);
    expect(report.bidirectional.zombieRegistered, '登记有、派生无').toEqual([]);
    for (const value of Object.values(report.domains)) expect(value.equal, '逐域集合不相等').toBe(true);
  });
});

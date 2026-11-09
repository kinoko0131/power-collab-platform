/**
 * 本地审计哈希链：写入、校验、导出与篡改检测。
 * 作者：Sam（@sam）
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AuditChainError,
  appendChainedJsonl,
  createChainedJsonlAuditSink,
  exportAuditBundle,
  verifyAuditFile,
} from './local-audit.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'aster-audit-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function lineAt(lines: readonly string[], index: number): string {
  const line = lines[index];
  if (line === undefined) throw new Error(`缺少第 ${index + 1} 行`);
  return line;
}

function seed(filePath: string): void {
  appendChainedJsonl(filePath, {
    eventId: 'evt-1',
    action: 'package.install',
    at: '2026-11-04T10:00:00.000Z',
  });
  appendChainedJsonl(filePath, {
    eventId: 'evt-2',
    action: 'package.invoke',
    at: '2026-11-04T10:01:00.000Z',
  });
  appendChainedJsonl(filePath, {
    eventId: 'evt-3',
    action: 'package.remove',
    at: '2026-11-04T10:02:00.000Z',
  });
}

describe('local audit hash chain', () => {
  it('写入后逐行校验通过，导出 JSONL 与校验说明', () => {
    const file = join(tempDir(), 'market.jsonl');
    const sink = createChainedJsonlAuditSink(file);
    sink({ eventId: 'evt-1', action: 'package.install' });
    sink({ eventId: 'evt-2', action: 'package.invoke' });

    const result = verifyAuditFile(file);
    expect(result.valid).toBe(true);
    expect(result.total).toBe(2);
    expect(result.lastHash).toMatch(/^[0-9a-f]{64}$/);

    const outDir = join(tempDir(), 'export');
    const exported = exportAuditBundle({
      sources: [{ label: 'market', path: file }],
      outDir,
      exportedAt: new Date('2026-11-04T10:05:00.000Z'),
      appVersion: '0.0.1-test',
    });
    expect(exported.recordCount).toBe(2);
    expect(exported.files).toHaveLength(2);
    expect(readdirSync(outDir).sort()).toEqual([
      'audit-20261104-100500-market.jsonl',
      'audit-20261104-100500-verify.md',
    ]);
    const notePath = exported.files.find((file) => file.endsWith('.md'));
    if (!notePath) throw new Error('未生成校验说明');
    const note = readFileSync(notePath, 'utf8');
    expect(note).toContain('哈希链算法');
    expect(note).toContain('market：2 条');
    expect(note).not.toContain('apiKey');
  });

  it('篡改任意一行的内容 → 校验失败并拒绝导出', () => {
    const file = join(tempDir(), 'market.jsonl');
    seed(file);
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    const tampered = JSON.parse(lineAt(lines, 1)) as Record<string, unknown>;
    tampered['action'] = 'package.blocked';
    lines[1] = JSON.stringify(tampered);
    writeFileSync(file, `${lines.join('\n')}\n`);

    const result = verifyAuditFile(file);
    expect(result.valid).toBe(false);
    expect(result.error?.line).toBe(2);
    expect(result.error?.code).toBe('HASH_MISMATCH');
    expect(result.error?.eventId).toBe('evt-2');

    const outDir = join(tempDir(), 'export');
    expect(() => exportAuditBundle({ sources: [{ label: 'market', path: file }], outDir })).toThrow(
      AuditChainError,
    );
    expect(existsSync(outDir)).toBe(false);
  });

  it('删除中间一行 → seq 断链', () => {
    const file = join(tempDir(), 'market.jsonl');
    seed(file);
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    writeFileSync(file, `${lineAt(lines, 0)}\n${lineAt(lines, 2)}\n`);
    const result = verifyAuditFile(file);
    expect(result.valid).toBe(false);
    expect(result.error?.code).toBe('SEQ_MISMATCH');
    expect(result.error?.line).toBe(2);
  });

  it('记录中出现疑似密钥字段 → 拒绝导出且不落任何文件', () => {
    const file = join(tempDir(), 'market.jsonl');
    appendChainedJsonl(file, {
      eventId: 'evt-secret',
      action: 'model.settings.update',
      apiKey: 'sk-live-should-never-export',
    });
    const outDir = join(tempDir(), 'export');
    expect(() => exportAuditBundle({ sources: [{ label: 'market', path: file }], outDir })).toThrow(
      /疑似密钥字段/,
    );
    expect(existsSync(outDir)).toBe(false);
  });

  it('旧格式（无链字段）不会被当成有效链', () => {
    const file = join(tempDir(), 'market.jsonl');
    writeFileSync(file, `${JSON.stringify({ eventId: 'evt-1', action: 'package.install' })}\n`);
    const result = verifyAuditFile(file);
    expect(result.valid).toBe(false);
    expect(result.error?.code).toBe('MISSING_CHAIN_FIELDS');
  });
});

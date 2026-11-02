/**
 * 文件读取测试：编码探测、GBK 降级、二进制拦截、大文件预览与越界防护。
 *
 * 作者：Sam（@sam）
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detectEncoding, hashBytes, isLikelyBinary, readTextFile } from './file-read.js';
import type { WorkspaceRoot } from './path-guard.js';

let root = '';
let workspaceRoot: WorkspaceRoot;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'pc-wks-read-'));
  await mkdir(path.join(root, 'src'));
  workspaceRoot = { rootPath: root, realRootPath: await realpath(root) };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('detectEncoding', () => {
  it('识别 BOM 与严格 UTF-8', () => {
    expect(detectEncoding(Buffer.from([0xef, 0xbb, 0xbf, 0x61]))).toEqual({
      encoding: 'utf-8',
      bom: true,
      confident: true,
    });
    expect(detectEncoding(Buffer.from('中文', 'utf8')).encoding).toBe('utf-8');
  });

  it('识别 GBK 中文', () => {
    const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]);
    expect(detectEncoding(gbk)).toEqual({ encoding: 'gbk', bom: false, confident: true });
  });

  it('无法识别时标记不自信', () => {
    const broken = Buffer.from([0xc3, 0x28]);
    expect(detectEncoding(broken)).toEqual({ encoding: 'unknown', bom: false, confident: false });
  });

  it('二进制启发式拦截 NUL 与高比例控制字符', () => {
    expect(isLikelyBinary(Buffer.from([0x00, 0x01]))).toBe(true);
    expect(isLikelyBinary(Buffer.from('plain text\n'))).toBe(false);
  });
});

describe('readTextFile', () => {
  it('普通 UTF-8 文件可编辑并返回哈希', async () => {
    const content = 'const a = 1;\n';
    await writeFile(path.join(root, 'src', 'a.ts'), content);
    const result = await readTextFile({ root: workspaceRoot, relativePath: 'src/a.ts' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.encoding).toBe('utf-8');
      expect(result.value.readOnly).toBe(false);
      expect(result.value.content).toBe(content);
      expect(result.value.sha256).toBe(hashBytes(Buffer.from(content, 'utf8')));
      expect(result.value.path).toBe('src/a.ts');
    }
  });

  it('剥离 UTF-8 BOM 后再展示', async () => {
    await writeFile(path.join(root, 'bom.txt'), Buffer.from([0xef, 0xbb, 0xbf, 0x68, 0x69]));
    const result = await readTextFile({ root: workspaceRoot, relativePath: 'bom.txt' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.content).toBe('hi');
      expect(result.value.encoding).toBe('utf-8');
    }
  });

  it('GBK 文件以只读打开并提示', async () => {
    await writeFile(path.join(root, 'gbk.txt'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]));
    const result = await readTextFile({ root: workspaceRoot, relativePath: 'gbk.txt' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.encoding).toBe('gbk');
      expect(result.value.content).toBe('中文');
      expect(result.value.readOnly).toBe(true);
      expect(result.value.readOnlyReasons).toContain('save-unsupported-encoding');
      expect(result.value.warnings).toContain('encoding-detected-gbk');
    }
  });

  it('编码探测失败时降级为只读并提示', async () => {
    await writeFile(path.join(root, 'broken.txt'), Buffer.from([0xc3, 0x28]));
    const result = await readTextFile({ root: workspaceRoot, relativePath: 'broken.txt' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.readOnly).toBe(true);
      expect(result.value.readOnlyReasons).toContain('encoding-unknown');
      expect(result.value.warnings).toContain('encoding-detection-failed');
    }
  });

  it('二进制文件不返回正文', async () => {
    await writeFile(path.join(root, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02, 0x03]));
    const result = await readTextFile({ root: workspaceRoot, relativePath: 'bin.dat' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.readOnly).toBe(true);
      expect(result.value.readOnlyReasons).toEqual(['binary']);
      expect(result.value.content).toBe('');
    }
  });

  it('超大文件只给预览并标记截断', async () => {
    const content = 'x'.repeat(40);
    await writeFile(path.join(root, 'big.txt'), content);
    const result = await readTextFile({
      root: workspaceRoot,
      relativePath: 'big.txt',
      maxEditableBytes: 20,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.readOnly).toBe(true);
      expect(result.value.truncated).toBe(true);
      expect(result.value.readOnlyReasons).toContain('too-large');
      expect(result.value.warnings).toContain('file-too-large');
      expect(result.value.sizeBytes).toBe(40);
    }
  });

  it('目录与越界路径返回可判定错误', async () => {
    const dir = await readTextFile({ root: workspaceRoot, relativePath: 'src' });
    expect(dir.ok).toBe(false);
    const escape = await readTextFile({
      root: workspaceRoot,
      relativePath: '../outside-read/x.txt',
    });
    expect(escape.ok).toBe(false);
    if (!escape.ok) {
      expect(escape.error.code).toBe('ASTER-FS-OUTSIDE-WORKSPACE');
    }
  });
});

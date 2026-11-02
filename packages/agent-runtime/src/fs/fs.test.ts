/**
 * 文件 IO 与路径护栏用例：原子写、错误码映射、symlink 逃逸与参数读取。
 *
 * 作者：Sam（@sam）
 */
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AgentRuntimeError } from '../errors.js';
import {
  atomicWriteFile,
  hashFileOrNull,
  looksBinary,
  MAX_WRITE_BYTES,
  readTextFile,
  removeIfExists,
  sha256Bytes,
  sha256Text,
} from './io.js';
import {
  assertDirectory,
  assertRealPathInside,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
  readString,
  toWorkspaceRelative,
} from './paths.js';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'aster-fs-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('io', () => {
  it('原子写创建父目录并落盘，超限拒绝', async () => {
    const target = join(root, 'deep', 'nested', 'a.txt');
    await atomicWriteFile(target, Buffer.from('hello', 'utf8'));
    expect(await readFile(target, 'utf8')).toBe('hello');
    await atomicWriteFile(target, Buffer.from('next', 'utf8'));
    expect(await readFile(target, 'utf8')).toBe('next');
    await expect(
      atomicWriteFile(join(root, 'huge.bin'), Buffer.alloc(MAX_WRITE_BYTES + 1)),
    ).rejects.toThrow(/文件过大/);
  });

  it('读取：缺失、目录、二进制与截断映射到规范错误码', async () => {
    await expect(readTextFile(join(root, 'missing.txt'))).rejects.toThrow(/文件或目录不存在/);
    await expect(readTextFile(root)).rejects.toThrow(/目标是目录/);
    await writeFile(join(root, 'bin.dat'), Buffer.from([0x00, 0x01]));
    await expect(readTextFile(join(root, 'bin.dat'))).rejects.toThrow(/二进制/);
    await writeFile(join(root, 'big.txt'), 'abcdefgh', 'utf8');
    const result = await readTextFile(join(root, 'big.txt'), 4);
    expect(result.text).toBe('abcd');
    expect(result.truncated).toBe(true);
  });

  it('二进制判定、哈希与删除幂等', async () => {
    expect(looksBinary(Buffer.from([0x00]))).toBe(true);
    expect(looksBinary(Buffer.from('plain'))).toBe(false);
    expect(sha256Text('x')).toBe(sha256Bytes(Buffer.from('x', 'utf8')));
    expect(await hashFileOrNull(join(root, 'missing'))).toBeNull();
    await writeFile(join(root, 'a.txt'), 'a', 'utf8');
    expect(await hashFileOrNull(join(root, 'a.txt'))).toMatch(/^[0-9a-f]{64}$/);
    await expect(hashFileOrNull(root)).rejects.toThrow(/没有访问该路径的权限|ASTER-FS-PERMISSION/);
    await removeIfExists(join(root, 'missing'));
    await removeIfExists(join(root, 'a.txt'));
    expect(await hashFileOrNull(join(root, 'a.txt'))).toBeNull();
  });
});

describe('paths', () => {
  it('词法护栏：绝对路径、空路径、越界与根目录', () => {
    expect(toWorkspaceRelative(root, '.').relPath).toBe('.');
    expect(toWorkspaceRelative(root, 'src/a.ts').relPath).toBe('src/a.ts');
    expect(() => toWorkspaceRelative(root, '')).toThrow(/超出工作区范围/);
    expect(() => toWorkspaceRelative(root, '/etc/passwd')).toThrow(/超出工作区范围/);
    expect(() => toWorkspaceRelative(root, '../x')).toThrow(/超出工作区范围/);
    expect(() => toWorkspaceRelative(root, 'a\u0000b')).toThrow(/超出工作区范围/);
  });

  it('realpath 护栏拦截 symlink 逃逸，允许不存在的叶子', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'aster-out-'));
    await mkdir(join(root, 'src'));
    await symlink(outside, join(root, 'src', 'link'));
    await expect(assertRealPathInside(root, join(root, 'src', 'link', 'x'))).rejects.toThrow(
      /超出工作区范围/,
    );
    await expect(
      assertRealPathInside(root, join(root, 'src', 'missing.ts')),
    ).resolves.toBeUndefined();
    await rm(outside, { recursive: true, force: true });
  });

  it('目录校验与参数读取', async () => {
    await mkdir(join(root, 'dir'));
    await expect(assertDirectory(join(root, 'dir'))).resolves.toBeUndefined();
    await expect(assertDirectory(join(root, 'missing'))).rejects.toThrow(/文件或目录不存在/);
    await writeFile(join(root, 'file.txt'), 'f', 'utf8');
    await expect(assertDirectory(join(root, 'file.txt'))).rejects.toThrow(/不是目录/);
    expect(readString({ a: 'x' }, 'a')).toBe('x');
    expect(() => readString({ a: '' }, 'a')).toThrow(AgentRuntimeError);
    expect(readOptionalString({ a: 'x' }, 'a')).toBe('x');
    expect(readOptionalString({ a: 1 }, 'a')).toBeUndefined();
    expect(readOptionalNumber({ a: 1 }, 'a')).toBe(1);
    expect(readOptionalNumber({ a: Infinity }, 'a')).toBeUndefined();
    expect(readOptionalBoolean({ a: true }, 'a')).toBe(true);
    expect(readOptionalBoolean({ a: 'true' }, 'a')).toBeUndefined();
  });
});

describe('目录 stat', () => {
  it('根目录存在', async () => {
    expect((await stat(root)).isDirectory()).toBe(true);
  });
});

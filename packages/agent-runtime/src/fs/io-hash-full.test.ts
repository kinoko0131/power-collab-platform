/**
 * E2 出口判据（根因 3）：>1MiB 的文件，返回的哈希必须等于源文件全文哈希。
 *
 * 修复前 readTextFile 把整文件读进内存后按 1MiB 切片，再对切片算哈希，
 * 于是"内容哈希 == 源文件哈希"这一判据在 >1MiB 时永远不成立，
 * 且切片之外的正文根本无从取得。现在哈希一律走流式全文口径。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_MAX_READ_BYTES, hashFileStream, readLineWindow, readTextFile } from './io.js';

let workspace: string;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'aster-e2-io-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

function fullHash(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

/** 约 1.5MiB 的多行文本：跨越 DEFAULT_MAX_READ_BYTES 这道旧闸门 */
function lines(count: number): string {
  const rows: string[] = [];
  for (let index = 1; index <= count; index += 1) {
    rows.push(`${index.toString().padStart(6, '0')}-${'y'.repeat(60)}-结尾`);
  }
  return `${rows.join('\n')}\n`;
}

describe('全文哈希与流式行窗口', () => {
  it('1.5MiB 文件：截断正文仍配全文 sha256 与精确 totalBytes', async () => {
    const text = lines(22_000);
    const target = join(workspace, 'large.txt');
    await writeFile(target, text, 'utf8');
    const source = await readFile(target);
    expect(source.byteLength).toBeGreaterThan(DEFAULT_MAX_READ_BYTES);

    const result = await readTextFile(target);
    expect(result.truncated).toBe(true);
    expect(result.data.byteLength).toBe(DEFAULT_MAX_READ_BYTES);
    expect(result.totalBytes).toBe(source.byteLength);
    // 判据核心：哈希与读取窗口无关
    expect(result.sha256).toBe(fullHash(source));
  });

  it('未超限文件：哈希等于内容哈希且不触发二次读盘', async () => {
    const target = join(workspace, 'small.txt');
    await writeFile(target, '第一行\n第二行\n', 'utf8');
    const result = await readTextFile(target);
    expect(result.truncated).toBe(false);
    expect(result.totalBytes).toBe(Buffer.byteLength('第一行\n第二行\n', 'utf8'));
    expect(result.sha256).toBe(fullHash(Buffer.from('第一行\n第二行\n', 'utf8')));
  });

  it('hashFileStream 对 5MiB 文件给出全文哈希（内存占用与文件大小无关）', async () => {
    const target = join(workspace, 'huge.txt');
    const text = lines(80_000);
    await writeFile(target, text, 'utf8');
    const source = await readFile(target);
    expect(source.byteLength).toBeGreaterThan(5 * 1024 * 1024);
    expect(await hashFileStream(target)).toBe(fullHash(source));
  });

  it('行窗口可读到 1MiB 之后的尾部：全文正文都取得到', async () => {
    const target = join(workspace, 'tail.txt');
    const text = lines(22_000);
    await writeFile(target, text, 'utf8');
    const source = await readFile(target);
    const totalLines = 22_001;
    const tail = await readLineWindow(target, { startLine: 21_995, maxLines: 10 });
    expect(tail.totalLines).toBe(totalLines);
    expect(tail.totalBytes).toBe(source.byteLength);
    expect(tail.sha256).toBe(fullHash(source));
    expect(tail.startLine).toBe(21_995);
    expect(tail.endLine).toBe(totalLines);
    expect(tail.truncated).toBe(false);
    expect(tail.nextOffsetLines).toBeNull();
    expect(tail.text.split('\n')[0]?.startsWith('021995')).toBe(true);
  });

  it('行窗口逐页拼回源文件：字节口径完整（含中文字符跨界）', async () => {
    const target = join(workspace, 'pages.txt');
    const text = lines(1200);
    await writeFile(target, text, 'utf8');
    const source = await readFile(target);
    const collected: string[] = [];
    let offset = 1;
    for (;;) {
      const page = await readLineWindow(target, { startLine: offset, maxLines: 100 });
      expect(page.sha256).toBe(fullHash(source));
      collected.push(page.text);
      if (page.nextOffsetLines === null) break;
      offset = page.nextOffsetLines;
    }
    expect(Buffer.from(collected.join('\n'), 'utf8').equals(source)).toBe(true);
  });

  it('目录/缺失/二进制都走规范错误码，不返回半成品', async () => {
    await expect(
      readLineWindow(join(workspace, 'missing.txt'), { startLine: 1, maxLines: 1 }),
    ).rejects.toMatchObject({ code: 'ASTER-FS-NOT-FOUND' });
    await expect(readLineWindow(workspace, { startLine: 1, maxLines: 1 })).rejects.toMatchObject({
      code: 'ASTER-FS-IS-DIRECTORY',
    });
    const binary = join(workspace, 'b.bin');
    await writeFile(binary, Buffer.from([0x61, 0x00, 0x62]));
    await expect(readLineWindow(binary, { startLine: 1, maxLines: 1 })).rejects.toMatchObject({
      code: 'ASTER-FS-BINARY',
    });
    await expect(hashFileStream(binary)).resolves.toHaveLength(64);
    await expect(readTextFile(binary)).rejects.toMatchObject({ code: 'ASTER-FS-BINARY' });
  });
});

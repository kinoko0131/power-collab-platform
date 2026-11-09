/**
 * E2 出口判据（根因 1）：>512KB 的本地文件必须能被 Agent「读全」，
 * 且每一次读取给出的 sha256 都等于源文件哈希。
 *
 * 口径说明：上下文预算要求单次正文有界，因此"读全"的实现方式是
 * 按 offsetLines 分页覆盖全文 + 每页都带全文哈希与总量元数据；
 * 本用例把分页正文按字节复原成源文件，证明「分页」不丢任何字节。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CheckpointStore } from '../checkpoint/store.js';
import type { ToolInvocation } from '../types.js';
import { type CommandOutput, type ToolContext } from './context.js';
import { readFileTool } from './read-file.js';
import { InMemoryTodoStore } from './todo-store.js';

let workspace: string;
let checkpointRoot: string;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'aster-e2-read-ws-'));
  checkpointRoot = await mkdtemp(join(tmpdir(), 'aster-e2-read-ckpt-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
  await rm(checkpointRoot, { recursive: true, force: true });
});

function context(): ToolContext {
  return {
    taskId: 'task_e2',
    stepId: 'step_01',
    workspaceRoot: workspace,
    checkpoints: new CheckpointStore({
      workspaceRoot: workspace,
      checkpointRoot,
      now: () => 1000,
    }),
    commands: async (): Promise<CommandOutput> => ({
      exitCode: 0,
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      durationMs: 0,
      truncated: false,
    }),
    todos: new InMemoryTodoStore(),
    // read_file 不涉及人机交互端口，但 ToolContext 形状必须完整，禁止放宽类型
    askUser: undefined,
    now: () => 1000,
  };
}

function invocation(): ToolInvocation {
  return {
    callId: 'call_e2',
    taskId: 'task_e2',
    stepId: 'step_01',
    tool: 'fs.read_file',
    args: {},
    argsHash: 'hash',
    deadlineMs: 30_000,
    traceId: 'trace_e2',
  };
}

async function read(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const execution = await readFileTool.execute(context(), args, invocation());
  return execution.result as Record<string, unknown>;
}

/** 每行约 200 字节、含中文与 emoji 的文本；行数刻意超过 400 行硬上限 */
function bigFileText(lineCount: number): string {
  const lines: string[] = [];
  for (let index = 1; index <= lineCount; index += 1) {
    lines.push(`${index.toString().padStart(5, '0')} | 中文与 emoji 🚀 | ${'x'.repeat(150)}`);
  }
  return `${lines.join('\n')}\n`;
}

describe('fs.read_file：>512KB 文件的全量读取', () => {
  const LINE_COUNT = 3200;

  it('分页续读可把 600KB 文件按字节复原，且每页哈希都等于源文件哈希', async () => {
    const source = bigFileText(LINE_COUNT);
    await writeFile(join(workspace, 'big.txt'), source, 'utf8');
    const sourceBuffer = await readFile(join(workspace, 'big.txt'));
    const sourceSha256 = createHash('sha256').update(sourceBuffer).digest('hex');
    expect(sourceBuffer.byteLength).toBeGreaterThan(512 * 1024);

    const pages: string[] = [];
    let offset = 1;
    let final: Record<string, unknown> | null = null;
    for (let guard = 0; guard < 100; guard += 1) {
      const page = await read({ path: 'big.txt', offsetLines: offset, maxLines: 400 });
      final = page;
      expect(page['sha256']).toBe(sourceSha256);
      expect(page['totalBytes']).toBe(sourceBuffer.byteLength);
      expect(page['totalLines']).toBe(LINE_COUNT + 1);
      expect(page['startLine']).toBe(offset);
      expect(page['limitReason']).toBeUndefined();
      pages.push(page['content'] as string);
      const next = page['nextOffsetLines'];
      if (next === null) break;
      offset = next as number;
      expect(guard).toBeLessThan(99);
    }

    expect(final).not.toBeNull();
    const last = final as Record<string, unknown>;
    expect(last['coverage']).toBe('complete');
    expect(last['truncated']).toBe(false);
    expect(last['endLine']).toBe(LINE_COUNT + 1);
    // 分页正文按 \n 复接后与源文件逐字节相同：证明"读全"成立，而非只读到前 200/400 行
    expect(Buffer.from(pages.join('\n'), 'utf8').equals(sourceBuffer)).toBe(true);
  });

  it('未读完时显式标注 partial，且仍给出全文哈希与续读起点', async () => {
    await writeFile(join(workspace, 'part.txt'), bigFileText(LINE_COUNT), 'utf8');
    const page = await read({ path: 'part.txt', offsetLines: 1, maxLines: 200 });
    expect(page['coverage']).toBe('partial');
    expect(page['truncated']).toBe(true);
    expect(page['nextOffsetLines']).toBe(201);
    expect(typeof page['sha256']).toBe('string');
    expect((page['sha256'] as string).length).toBe(64);
  });

  it('600KB 单行文件：正文按 UTF-8 边界裁剪，完整性元数据仍然齐全且承认未读全', async () => {
    const oneLine = `${'中文字符abc'.repeat(100_000)}tail`;
    await writeFile(join(workspace, 'huge-line.txt'), oneLine, 'utf8');
    const sourceBuffer = await readFile(join(workspace, 'huge-line.txt'));
    const page = await read({ path: 'huge-line.txt', offsetLines: 1, maxLines: 400 });
    expect(page['sha256']).toBe(createHash('sha256').update(sourceBuffer).digest('hex'));
    expect(page['totalBytes']).toBe(sourceBuffer.byteLength);
    expect(page['windowTruncated']).toBe(true);
    expect(page['coverage']).toBe('partial');
    expect(page['limitReason']).toBe('line_exceeds_window_budget');
    const content = page['content'] as string;
    expect(content.length).toBeGreaterThan(0);
    // 裁剪点退让到 UTF-8 起始字节：绝不允许出现 \uFFFD，否则正文不可复原
    expect(content.includes('\uFFFD')).toBe(false);
    expect(sourceBuffer.subarray(0, Buffer.byteLength(content, 'utf8')).toString('utf8')).toBe(
      content,
    );
  });

  it('窗口字节预算严格受限：单页正文不超过 128KB', async () => {
    await writeFile(join(workspace, 'budget.txt'), bigFileText(LINE_COUNT), 'utf8');
    const page = await read({ path: 'budget.txt', offsetLines: 1, maxLines: 400 });
    const contentBytes = Buffer.byteLength(page['content'] as string, 'utf8');
    expect(contentBytes).toBeLessThanOrEqual(128_000);
    expect(page['windowBytes']).toBe(contentBytes);
  });
});

/**
 * 首批工具用例（一）：路径护栏、读写、检索、补丁与 checkpoint 写路径。
 *
 * 作者：Sam（@sam）
 */
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CheckpointStore } from '../checkpoint/store.js';
import { AgentRuntimeError } from '../errors.js';
import type { ToolInvocation } from '../types.js';
import { applyPatchTool } from './apply-patch.js';
import type { CommandOutput, ToolContext } from './context.js';
import { grepTool } from './grep-search.js';
import { listDirTool } from './list-dir.js';
import { proposePatchTool } from './propose-patch.js';
import { readFileTool } from './read-file.js';
import { InMemoryTodoStore } from './todo-store.js';

let workspace: string;
let checkpointRoot: string;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'aster-tools-ws-'));
  checkpointRoot = await mkdtemp(join(tmpdir(), 'aster-tools-ckpt-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
  await rm(checkpointRoot, { recursive: true, force: true });
});

function invocation(overrides: Partial<ToolInvocation> = {}): ToolInvocation {
  return {
    callId: 'call_1',
    taskId: 'task_1',
    stepId: 'step_01',
    tool: 'fs.read_file',
    args: {},
    argsHash: 'hash',
    deadlineMs: 30_000,
    traceId: 'trace',
    ...overrides,
  };
}

function context(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    taskId: 'task_1',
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
      stdout: 'ok',
      stderr: '',
      timedOut: false,
      durationMs: 5,
      truncated: false,
    }),
    todos: new InMemoryTodoStore(),
    askUser: undefined,
    now: () => 1000,
    ...overrides,
  };
}

describe('fs.read_file / fs.list_dir', () => {
  it('读取片段、行号与截断标记', async () => {
    await writeFile(join(workspace, 'a.ts'), 'l1\nl2\nl3\nl4\n', 'utf8');
    const result = (
      await readFileTool.execute(
        context(),
        { path: 'a.ts', offsetLines: 2, maxLines: 2 },
        invocation(),
      )
    ).result as Record<string, unknown>;
    expect(result['content']).toBe('l2\nl3');
    expect(result['startLine']).toBe(2);
    expect(result['truncated']).toBe(true);
    expect(result['sha256']).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileTool.descriptor.risk).toBe('R0');
  });

  it('拒绝越界路径、二进制与缺失文件', async () => {
    await expect(
      readFileTool.execute(context(), { path: '../escape.txt' }, invocation()),
    ).rejects.toThrow(/超出工作区范围/);
    await writeFile(join(workspace, 'bin.dat'), Buffer.from([0x00, 0x01]));
    await expect(
      readFileTool.execute(context(), { path: 'bin.dat' }, invocation()),
    ).rejects.toThrow(/二进制/);
    await expect(
      readFileTool.execute(context(), { path: 'missing.ts' }, invocation()),
    ).rejects.toThrow(/文件或目录不存在/);
    await expect(
      readFileTool.execute(context(), { path: 'a-dir' }, invocation()),
    ).rejects.toThrow();
  });

  it('符号链接逃逸必须被 realpath 检查拦截', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'aster-outside-'));
    await writeFile(join(outside, 'secret.txt'), 'secret', 'utf8');
    await symlink(join(outside, 'secret.txt'), join(workspace, 'link.txt'));
    await expect(
      readFileTool.execute(context(), { path: 'link.txt' }, invocation()),
    ).rejects.toThrow(/超出工作区范围/);
    await rm(outside, { recursive: true, force: true });
  });

  it('目录枚举支持深度、隐藏过滤与条目上限', async () => {
    await mkdir(join(workspace, 'src', 'nested'), { recursive: true });
    await writeFile(join(workspace, 'src', 'a.ts'), 'a', 'utf8');
    await writeFile(join(workspace, 'src', 'nested', 'b.ts'), 'b', 'utf8');
    await writeFile(join(workspace, '.hidden'), 'h', 'utf8');
    const result = (await listDirTool.execute(context(), { path: 'src', depth: 2 }, invocation()))
      .result as {
      entries: { path: string; type: string }[];
    };
    expect(result.entries.map((entry) => `${entry.type}:${entry.path}`)).toEqual([
      'file:src/a.ts',
      'directory:src/nested',
      'file:src/nested/b.ts',
    ]);
    const top = (await listDirTool.execute(context(), { path: '.' }, invocation())).result as {
      entries: { path: string }[];
    };
    expect(top.entries.some((entry) => entry.path.includes('.hidden'))).toBe(false);
    await expect(listDirTool.execute(context(), { path: 'nope' }, invocation())).rejects.toThrow();
    await expect(
      listDirTool.execute(context(), { path: 'package.json' }, invocation()),
    ).rejects.toThrow();
  });
});

describe('search.text', () => {
  it('正则/字面量检索、glob 过滤与非法正则', async () => {
    await writeFile(join(workspace, 'a.ts'), 'const foo = 1;\nconst bar = 2;\n', 'utf8');
    await writeFile(join(workspace, 'b.md'), 'foo\n', 'utf8');
    const regex = (
      await grepTool.execute(context(), { pattern: 'foo', glob: '*.ts' }, invocation())
    ).result as { matches: { path: string; line: number }[]; engine: string };
    expect(regex.matches).toEqual([{ path: 'a.ts', line: 1, column: 7, text: 'const foo = 1;' }]);
    expect(regex.engine).toBe('fallback');
    const literal = (
      await grepTool.execute(
        context(),
        { pattern: 'BAR', regex: false, ignoreCase: true },
        invocation(),
      )
    ).result as { matches: { path: string }[] };
    expect(literal.matches[0]?.path).toBe('a.ts');
    await expect(grepTool.execute(context(), { pattern: '[' }, invocation())).rejects.toThrow(
      /检索正则表达式不合法/,
    );
  });
});

describe('fs.propose_patch / fs.apply_patch', () => {
  it('propose 只预览；apply 默认 dry-run，显式 dryRun=false 才写盘', async () => {
    await writeFile(join(workspace, 'a.ts'), 'const a = 1;\n', 'utf8');
    const ctx = context();
    const proposed = (
      await proposePatchTool.execute(
        ctx,
        { path: 'a.ts', edits: [{ find: '1', replace: '2' }] },
        invocation(),
      )
    ).result as Record<string, unknown>;
    expect(proposed['applied']).toBe(false);
    expect(proposed['afterSha256']).not.toBe(proposed['baselineSha256']);
    expect(await readFile(join(workspace, 'a.ts'), 'utf8')).toBe('const a = 1;\n');

    const store = new CheckpointStore({
      workspaceRoot: workspace,
      checkpointRoot,
      now: () => 1000,
    });
    const manifest = await store.create({
      taskId: 'task_1',
      trigger: 'propose_patch',
      message: 'before apply',
      paths: ['a.ts'],
    });
    const covered = await store.verify(manifest.checkpointId, 'task_1', [
      { path: 'a.ts', baselineSha256: proposed['baselineSha256'] as string },
    ]);
    expect(covered).toBe(true);

    const dry = (
      await applyPatchTool.execute(
        context(),
        { path: 'a.ts', checkpointId: manifest.checkpointId, edits: [{ find: '1', replace: '2' }] },
        invocation(),
      )
    ).result as Record<string, unknown>;
    expect(dry['preview']).toBe(true);
    expect(dry['applied']).toBe(false);

    const applied = (
      await applyPatchTool.execute(
        context(),
        {
          path: 'a.ts',
          checkpointId: manifest.checkpointId,
          dryRun: false,
          edits: [{ find: '1', replace: '2' }],
        },
        invocation(),
      )
    ).result as Record<string, unknown>;
    expect(applied['applied']).toBe(true);
    expect(await readFile(join(workspace, 'a.ts'), 'utf8')).toBe('const a = 2;\n');
    await store.restore(manifest.checkpointId);
    expect(await readFile(join(workspace, 'a.ts'), 'utf8')).toBe('const a = 1;\n');
  });

  it('多文件 propose：单 checkpoint 覆盖全部路径，任一文件失败则整批不产出', async () => {
    await writeFile(join(workspace, 'a.ts'), 'const a = 1;\n', 'utf8');
    await writeFile(join(workspace, 'b.ts'), 'const b = 1;\n', 'utf8');
    const proposed = (
      await proposePatchTool.execute(
        context(),
        {
          files: [
            { path: 'a.ts', edits: [{ find: '1', replace: '2' }] },
            { path: 'b.ts', edits: [{ find: '1', replace: '3' }] },
          ],
        },
        invocation(),
      )
    ).result as Record<string, unknown>;
    const files = proposed['files'] as readonly Record<string, unknown>[];
    expect(files.map((file) => file['path'])).toEqual(['a.ts', 'b.ts']);
    expect(files.every((file) => file['baselineSha256'] !== file['afterSha256'])).toBe(true);
    expect(proposed['applied']).toBe(false);
    // 提议阶段两个文件都不落盘
    expect(await readFile(join(workspace, 'a.ts'), 'utf8')).toBe('const a = 1;\n');
    expect(await readFile(join(workspace, 'b.ts'), 'utf8')).toBe('const b = 1;\n');
    // 一个 checkpoint 必须同时覆盖两个路径，后续逐文件落盘才能通过校验
    const store = new CheckpointStore({
      workspaceRoot: workspace,
      checkpointRoot,
      now: () => 1000,
    });
    const manifest = await store.get(proposed['checkpointId'] as string);
    expect(manifest?.files.map((file) => file.path).sort()).toEqual(['a.ts', 'b.ts']);

    // 反例：第二个文件找不到锚点 → 整批失败，不产生半个提案、也不写盘
    await expect(
      proposePatchTool.execute(
        context(),
        {
          files: [
            { path: 'a.ts', edits: [{ find: '1', replace: '2' }] },
            { path: 'b.ts', edits: [{ find: 'missing', replace: '3' }] },
          ],
        },
        invocation(),
      ),
    ).rejects.toThrow(AgentRuntimeError);
    expect(await readFile(join(workspace, 'a.ts'), 'utf8')).toBe('const a = 1;\n');
    expect(await readFile(join(workspace, 'b.ts'), 'utf8')).toBe('const b = 1;\n');
  });

  it('无效 checkpoint、基线漂移、find 多处命中均失败', async () => {
    await writeFile(join(workspace, 'a.ts'), 'x x\n', 'utf8');
    // 反例：完全不携带 checkpointId，工具层必须直接拒绝写盘
    await expect(
      applyPatchTool.execute(
        context(),
        { path: 'a.ts', dryRun: false, edits: [{ find: 'x', replace: 'y' }] },
        invocation(),
      ),
    ).rejects.toThrow(/Checkpoint 不存在/);
    await expect(
      applyPatchTool.execute(
        context(),
        {
          path: 'a.ts',
          checkpointId: 'ckpt_missing',
          dryRun: false,
          edits: [{ find: 'x', replace: 'y' }],
        },
        invocation(),
      ),
    ).rejects.toThrow(/Checkpoint 不存在/);
    await expect(
      proposePatchTool.execute(
        context(),
        { path: 'a.ts', expectedSha256: 'deadbeef', edits: [{ find: 'x', replace: 'y' }] },
        invocation(),
      ),
    ).rejects.toThrow(/文件已被外部修改/);
    await expect(
      proposePatchTool.execute(
        context(),
        { path: 'a.ts', edits: [{ find: 'x', replace: 'y' }] },
        invocation(),
      ),
    ).rejects.toThrow(/补丁应用冲突/);
    await expect(
      proposePatchTool.execute(
        context(),
        { path: 'a.ts', edits: [{ find: 'nope', replace: 'y' }] },
        invocation(),
      ),
    ).rejects.toThrow(/补丁应用冲突/);
    await expect(
      proposePatchTool.execute(context(), { path: 'a.ts', edits: [] }, invocation()),
    ).rejects.toThrow(AgentRuntimeError);
  });
});

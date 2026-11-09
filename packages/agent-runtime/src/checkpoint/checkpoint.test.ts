/**
 * Checkpoint 用例：清单完整性、基线校验、回滚、崩溃对账、kill -9 半写注入。
 *
 * 作者：Sam（@sam）
 */
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AgentRuntimeError } from '../errors.js';
import { atomicWriteFile, sha256Bytes } from '../fs/io.js';
import { CheckpointStore } from './store.js';

let workspace: string;
let checkpointRoot: string;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'aster-ckpt-ws-'));
  checkpointRoot = await mkdtemp(join(tmpdir(), 'aster-ckpt-store-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
  await rm(checkpointRoot, { recursive: true, force: true });
});

function store(now = () => 1000): CheckpointStore {
  return new CheckpointStore({ workspaceRoot: workspace, checkpointRoot, now });
}

describe('Checkpoint 存储', () => {
  it('创建快照后可按任务与基线校验，清单被篡改则拒绝', async () => {
    await writeFile(join(workspace, 'a.ts'), 'const a = 1;\n', 'utf8');
    const checkpoints = store();
    const manifest = await checkpoints.create({
      taskId: 'task_1',
      trigger: 'propose_patch',
      message: 'before apply',
      paths: ['a.ts'],
    });
    expect(manifest.files[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(
      await checkpoints.verify(manifest.checkpointId, 'task_1', [
        { path: 'a.ts', baselineSha256: manifest.files[0]?.sha256 ?? null },
      ]),
    ).toBe(true);
    expect(
      await checkpoints.verify(manifest.checkpointId, 'task_2', [
        { path: 'a.ts', baselineSha256: manifest.files[0]?.sha256 ?? null },
      ]),
    ).toBe(false);
    expect(
      await checkpoints.verify(manifest.checkpointId, 'task_1', [
        { path: 'b.ts', baselineSha256: null },
      ]),
    ).toBe(false);
    expect(() => new AgentRuntimeError('ASTER-CKPT-CORRUPT', {})).not.toThrow();

    const path = join(checkpointRoot, 'manifests', `${manifest.checkpointId}.json`);
    const raw = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    raw['message'] = 'tampered';
    await writeFile(path, JSON.stringify(raw), 'utf8');
    await expect(checkpoints.get(manifest.checkpointId)).rejects.toThrow(/Checkpoint 内容校验失败/);
  });

  it('回滚恢复基线内容，并保留 pre_restore 快照', async () => {
    await writeFile(join(workspace, 'a.ts'), 'v1\n', 'utf8');
    await writeFile(join(workspace, 'keep.ts'), 'stable\n', 'utf8');
    const checkpoints = store();
    const manifest = await checkpoints.create({
      taskId: 'task_1',
      trigger: 'manual',
      message: 'v1',
      paths: ['a.ts'],
    });
    await writeFile(join(workspace, 'a.ts'), 'v2\n', 'utf8');
    const outcome = await checkpoints.restore(manifest.checkpointId);
    expect(await readFile(join(workspace, 'a.ts'), 'utf8')).toBe('v1\n');
    expect(await readFile(join(workspace, 'keep.ts'), 'utf8')).toBe('stable\n');
    expect(outcome.restoredFiles).toEqual(['a.ts']);
    const pre = await checkpoints.get(outcome.preRestoreCheckpointId);
    expect(pre?.trigger).toBe('pre_restore');
  });

  it('崩溃对账：started 无终态时用 pre_restore 快照回滚', async () => {
    await writeFile(join(workspace, 'a.ts'), 'crash-baseline\n', 'utf8');
    const checkpoints = store();
    const target = await checkpoints.create({
      taskId: 'task_1',
      trigger: 'manual',
      message: 'target',
      paths: ['a.ts'],
    });
    // 模拟恢复流程：已拍 pre 快照、已写 started 日志，但进程随后被 kill
    const pre = await checkpoints.create({
      taskId: 'task_1',
      trigger: 'pre_restore',
      message: `restore:${target.checkpointId}`,
      paths: ['a.ts'],
    });
    await writeFile(join(workspace, 'a.ts'), 'half-restored\n', 'utf8');
    await atomicWriteFile(
      join(checkpointRoot, 'restores', `${target.checkpointId}.json`),
      Buffer.from(
        JSON.stringify({
          checkpointId: target.checkpointId,
          taskId: 'task_1',
          preRestoreCheckpointId: pre.checkpointId,
          status: 'started',
          startedAt: 1,
        }),
        'utf8',
      ),
    );
    const outcomes = await checkpoints.reconcilePendingRestores();
    expect(outcomes).toEqual([
      {
        checkpointId: target.checkpointId,
        action: 'rolled_back',
        preRestoreCheckpointId: pre.checkpointId,
      },
    ]);
    expect(await readFile(join(workspace, 'a.ts'), 'utf8')).toBe('crash-baseline\n');
  });

  it('找不到 checkpoint 与损坏日志分别报规范错误/待处理', async () => {
    const checkpoints = store();
    await expect(checkpoints.restore('ckpt_missing')).rejects.toThrow(/Checkpoint 不存在/);

    await atomicWriteFile(
      join(checkpointRoot, 'restores', 'broken.json'),
      Buffer.from('not-json', 'utf8'),
    );
    const outcomes = await checkpoints.reconcilePendingRestores();
    expect(outcomes[0]?.action).toBe('needs_attention');
  });

  it('双文件恢复全有或全无：缺 blob 时预校验失败，两个文件都不动（BI-01）', async () => {
    await writeFile(join(workspace, 'a.txt'), 'a1\n', 'utf8');
    await writeFile(join(workspace, 'b.txt'), 'b1\n', 'utf8');
    const checkpoints = store();
    const manifest = await checkpoints.create({
      taskId: 'task_1',
      trigger: 'manual',
      message: 'v1',
      paths: ['a.txt', 'b.txt'],
    });
    await writeFile(join(workspace, 'a.txt'), 'a2\n', 'utf8');
    await writeFile(join(workspace, 'b.txt'), 'b2\n', 'utf8');
    // 删掉第二个 blob：必须在校验阶段就失败，绝不能先回滚 a.txt
    const secondSha = manifest.files[1]?.sha256;
    expect(secondSha).toMatch(/^[0-9a-f]{64}$/);
    await rm(join(checkpointRoot, 'blobs', secondSha as string));
    try {
      await checkpoints.restore(manifest.checkpointId);
      throw new Error('应当拒绝恢复');
    } catch (error) {
      expect(error).toBeInstanceOf(AgentRuntimeError);
      expect((error as AgentRuntimeError).code).toBe('ASTER-CKPT-CORRUPT');
      expect((error as AgentRuntimeError).details['reason']).toBe('blob_missing');
    }
    expect(await readFile(join(workspace, 'a.txt'), 'utf8')).toBe('a2\n');
    expect(await readFile(join(workspace, 'b.txt'), 'utf8')).toBe('b2\n');
  });

  it('双文件写到一半失败时用 pre_restore 回滚已完成部分（BI-01）', async () => {
    await mkdir(join(workspace, 'locked'), { recursive: true });
    await writeFile(join(workspace, 'a.txt'), 'a1\n', 'utf8');
    await writeFile(join(workspace, 'locked', 'b.txt'), 'b1\n', 'utf8');
    const checkpoints = store();
    const manifest = await checkpoints.create({
      taskId: 'task_1',
      trigger: 'manual',
      message: 'v1',
      paths: ['a.txt', 'locked/b.txt'],
    });
    await writeFile(join(workspace, 'a.txt'), 'a2\n', 'utf8');
    await writeFile(join(workspace, 'locked', 'b.txt'), 'b2\n', 'utf8');
    // 锁住目录：a.txt 能写，locked/b.txt 写失败（rename/temp 均无权限）
    await chmod(join(workspace, 'locked'), 0o555);
    try {
      await expect(checkpoints.restore(manifest.checkpointId)).rejects.toThrow(/恢复失败/);
    } finally {
      await chmod(join(workspace, 'locked'), 0o755);
    }
    // 已完成部分（a.txt 的中间态 a1）必须被 pre_restore 回滚回 a2
    expect(await readFile(join(workspace, 'a.txt'), 'utf8')).toBe('a2\n');
    expect(await readFile(join(workspace, 'locked', 'b.txt'), 'utf8')).toBe('b2\n');
    const journal = JSON.parse(
      await readFile(join(checkpointRoot, 'restores', `${manifest.checkpointId}.json`), 'utf8'),
    ) as { status: string };
    expect(journal.status).toBe('rolled_back');
  });

  it('回滚无法开始（pre 快照丢失）时标记 unavailable 并阻止后续恢复（BI-01）', async () => {
    await mkdir(join(workspace, 'locked'), { recursive: true });
    await writeFile(join(workspace, 'a.txt'), 'a1\n', 'utf8');
    await writeFile(join(workspace, 'locked', 'b.txt'), 'b1\n', 'utf8');
    const checkpoints = store();
    const manifest = await checkpoints.create({
      taskId: 'task_1',
      trigger: 'manual',
      message: 'v1',
      paths: ['a.txt', 'locked/b.txt'],
    });
    await writeFile(join(workspace, 'a.txt'), 'a2\n', 'utf8');
    await writeFile(join(workspace, 'locked', 'b.txt'), 'b2\n', 'utf8');
    // 模拟 pre_restore 清单在失败后丢失：后续 get 一律返回 null，回滚无从开始
    const realGet = checkpoints.get.bind(checkpoints);
    let lookups = 0;
    checkpoints.get = async (checkpointId) => {
      lookups += 1;
      return lookups === 1 ? realGet(checkpointId) : null;
    };
    await chmod(join(workspace, 'locked'), 0o555);
    try {
      await expect(checkpoints.restore(manifest.checkpointId)).rejects.toThrow(/恢复失败/);
    } finally {
      await chmod(join(workspace, 'locked'), 0o755);
    }
    // a.txt 已被部分回滚、b.txt 未回滚：现场不可信，必须标记 unavailable
    expect(await readFile(join(workspace, 'a.txt'), 'utf8')).toBe('a1\n');
    const journal = JSON.parse(
      await readFile(join(checkpointRoot, 'restores', `${manifest.checkpointId}.json`), 'utf8'),
    ) as { status: string; unavailable?: boolean };
    expect(journal.status).toBe('failed');
    expect(journal.unavailable).toBe(true);
    // 不可信状态下拒绝任何新的恢复
    try {
      await checkpoints.restore(manifest.checkpointId);
      throw new Error('应当阻止恢复');
    } catch (error) {
      expect((error as AgentRuntimeError).details['reason']).toBe('restore_blocked');
    }
    // failed 必须进入对账；pre 缺失则待人工
    const outcomes = await checkpoints.reconcilePendingRestores();
    expect(outcomes[0]?.action).toBe('needs_attention');
  });

  it('对账覆盖 completed 跳过、failed 重试、pre 缺失待人工', async () => {
    const checkpoints = store();
    const write = (id: string, body: Record<string, unknown>): Promise<void> =>
      atomicWriteFile(
        join(checkpointRoot, 'restores', `${id}.json`),
        Buffer.from(JSON.stringify({ checkpointId: id, taskId: 'task_1', startedAt: 1, ...body })),
      );
    await write('ck_done', { status: 'completed', preRestoreCheckpointId: 'ck_any' });
    await write('ck_failed', { status: 'failed', preRestoreCheckpointId: 'ck_missing_pre' });
    await write('ck_started', { status: 'started', preRestoreCheckpointId: 'ck_missing_pre' });
    const outcomes = await checkpoints.reconcilePendingRestores();
    expect(outcomes.map((item) => [item.checkpointId, item.action])).toEqual([
      ['ck_failed', 'needs_attention'],
      ['ck_started', 'needs_attention'],
    ]);
  });

  it('二进制文件按原始字节快照并可完整回滚', async () => {
    const binary = Buffer.from([0, 1, 2, 255, 0, 70, 13, 10]);
    await writeFile(join(workspace, 'blob.bin'), binary);
    const checkpoints = store();
    const manifest = await checkpoints.create({
      taskId: 'task_1',
      trigger: 'manual',
      message: 'bin',
      paths: ['blob.bin'],
    });
    await writeFile(join(workspace, 'blob.bin'), Buffer.from([9, 9, 9]));
    await checkpoints.restore(manifest.checkpointId);
    expect(Buffer.compare(await readFile(join(workspace, 'blob.bin')), binary)).toBe(0);
  });

  it('删除类变更（快照时文件不存在）恢复后文件被移除', async () => {
    const checkpoints = store();
    const manifest = await checkpoints.create({
      taskId: 'task_1',
      trigger: 'manual',
      message: 'new-file',
      paths: ['later.txt'],
    });
    expect(manifest.files[0]?.sha256).toBeNull();
    await writeFile(join(workspace, 'later.txt'), 'created\n', 'utf8');
    await checkpoints.restore(manifest.checkpointId);
    await expect(readFile(join(workspace, 'later.txt'), 'utf8')).rejects.toThrow();
  });

  it.each(['partial-write', 'before-rename', 'after-rename'] as const)(
    'kill -9 在产品原子写 %s 实物握手点不产生半写目标或范围外改动',
    async (stage) => {
      const target = join(workspace, 'atomic.txt');
      const outside = join(workspace, 'keep.bin');
      const oldBytes = Buffer.from(`${'A'.repeat(200_000)}\n`);
      const newBytes = Buffer.from(`${'B'.repeat(200_000)}\n`);
      const outsideBytes = Buffer.from([0, 255, 13, 10, 42]);
      await writeFile(target, oldBytes);
      await writeFile(outside, outsideBytes);
      const child = fork(
        fileURLToPath(new URL('./test-support/checkpoint-crash-helper.mjs', import.meta.url)),
        [target, stage],
        { execArgv: ['--experimental-transform-types'], silent: true },
      );
      const exited = once(child, 'exit');
      try {
        // 超时只用于拒绝没有到达故障点的运行；杀进程时机完全由 IPC 与磁盘实物决定。
        const [message] = await Promise.race([
          once(child, 'message', { signal: AbortSignal.timeout(3000) }),
          exited.then(() => {
            throw new Error('子进程在崩溃握手前退出');
          }),
        ]);
        const point = z
          .object({
            stage: z.enum(['partial-write', 'before-rename', 'after-rename']),
            material: z.string().regex(/^(?:\.aster-tmp-[0-9-]+|atomic\.txt)$/),
          })
          .strict()
          .parse(message);
        expect(point.stage).toBe(stage);
        const material = await readFile(join(workspace, point.material));
        const expectedMaterial = stage === 'partial-write' ? newBytes.subarray(0, 31) : newBytes;
        expect(sha256Bytes(material)).toBe(sha256Bytes(expectedMaterial));
        expect(child.kill('SIGKILL')).toBe(true);
        const [code, signal] = await exited;
        expect({ code, signal }).toEqual({ code: null, signal: 'SIGKILL' });
        const content = await readFile(target);
        expect(sha256Bytes(content)).toBe(
          sha256Bytes(stage === 'after-rename' ? newBytes : oldBytes),
        );
        expect(content.byteLength).toBe(200_001);
        expect(sha256Bytes(await readFile(outside))).toBe(sha256Bytes(outsideBytes));
      } finally {
        // 断言或握手失败也必须回收真实子进程，不能遗留仍持文件句柄的故障现场。
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await exited;
      }
    },
  );
});

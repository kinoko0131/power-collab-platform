/**
 * Checkpoint 用例：清单完整性、基线校验、回滚、崩溃对账、kill -9 半写注入。
 *
 * 作者：Sam（@sam）
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AgentRuntimeError } from '../errors.js';
import { atomicWriteFile } from '../fs/io.js';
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
    await expect(checkpoints.get(manifest.checkpointId)).rejects.toThrow(/回退点已损坏/);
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
    await expect(checkpoints.restore('ckpt_missing')).rejects.toThrow(/找不到可用回退点/);

    await atomicWriteFile(
      join(checkpointRoot, 'restores', 'broken.json'),
      Buffer.from('not-json', 'utf8'),
    );
    const outcomes = await checkpoints.reconcilePendingRestores();
    expect(outcomes[0]?.action).toBe('needs_attention');
  });

  it('kill -9 故障注入后目标文件不存在半写内容', async () => {
    const target = join(workspace, 'atomic.txt');
    const versions = [
      `${'A'.repeat(200_000)}\n`,
      `${'B'.repeat(200_000)}\n`,
      `${'C'.repeat(200_000)}\n`,
    ];
    await writeFile(target, versions[0] as string, 'utf8');
    const script = `
const fs = require('node:fs');
const target = process.argv[1];
const versions = JSON.parse(process.argv[2]);
let index = 0;
while (true) {
  const temp = target + '.tmp-' + process.pid;
  const fd = fs.openSync(temp, 'w');
  fs.writeSync(fd, versions[index % versions.length]);
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  fs.renameSync(temp, target);
  index += 1;
}
`;
    const child = spawn(process.execPath, ['-e', script, target, JSON.stringify(versions)], {
      stdio: 'ignore',
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
    child.kill('SIGKILL');
    await new Promise((resolve) => child.on('exit', resolve));
    const content = await readFile(target, 'utf8');
    expect(versions).toContain(content);
    expect(content).toHaveLength(200_001);
  });
});

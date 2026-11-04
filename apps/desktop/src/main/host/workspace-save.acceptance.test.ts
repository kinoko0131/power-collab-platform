/**
 * 验收（金标准）：真实 fs 通道保存 → 磁盘哈希变化；外部改动 → ASTER-FS-CHANGED。
 *
 * 作者：Sam（@sam）
 */
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createJsonRecentProjectStore } from './recent-store.js';
import { createWorkspaceHost } from './workspace-host.js';

const TRACE = '01JABCDEFGHJKMNPQRSTVWXYZ0';

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

describe('fs 保存与冲突（真实磁盘）', () => {
  it('保存后磁盘内容与哈希真实变化', async () => {
    const work = await mkdtemp(path.join(tmpdir(), 'aster-save-'));
    const meta = await mkdtemp(path.join(tmpdir(), 'aster-meta-'));
    const target = path.join(work, 'a.txt');
    const before = 'hello v1\n作者：Sam（@sam）\n';
    await writeFile(target, before, 'utf8');

    const host = createWorkspaceHost({
      store: createJsonRecentProjectStore(path.join(meta, 'recent.json')),
    });
    const opened = (await host.workspace.open({ traceId: TRACE, path: work })) as {
      workspaceId: string;
    };
    await host.workspace.setTrust({
      traceId: TRACE,
      workspaceId: opened.workspaceId,
      trust: 'trusted',
    });
    const read = (await host.fs.readFile({
      traceId: TRACE,
      workspaceId: opened.workspaceId,
      path: 'a.txt',
    })) as { sha256: string; content: string };
    expect(read.content).toBe(before);

    const next = 'hello v2 — 由编辑器保存\n';
    const saved = (await host.fs.save({
      traceId: TRACE,
      workspaceId: opened.workspaceId,
      path: 'a.txt',
      content: next,
      expectedSha256: read.sha256,
    })) as { sha256: string };
    expect(await readFile(target, 'utf8')).toBe(next);
    expect(saved.sha256).toBe(sha256(next));
    expect(saved.sha256).not.toBe(sha256(before));
    // eslint-disable-next-line no-console -- 验收取证输出（保存前后 sha256 对照），不进入应用结构化日志
    console.log(`[验收·保存] sha256 前=${sha256(before)} 后=${saved.sha256} 磁盘=${sha256(next)}`);
    await host.dispose();
  });

  it('外部改动后再保存被拒绝且不覆盖磁盘', async () => {
    const work = await mkdtemp(path.join(tmpdir(), 'aster-save-'));
    const meta = await mkdtemp(path.join(tmpdir(), 'aster-meta-'));
    const target = path.join(work, 'a.txt');
    await writeFile(target, 'v1\n', 'utf8');

    const host = createWorkspaceHost({
      store: createJsonRecentProjectStore(path.join(meta, 'recent.json')),
    });
    const opened = (await host.workspace.open({ traceId: TRACE, path: work })) as {
      workspaceId: string;
    };
    await host.workspace.setTrust({
      traceId: TRACE,
      workspaceId: opened.workspaceId,
      trust: 'trusted',
    });
    const read = (await host.fs.readFile({
      traceId: TRACE,
      workspaceId: opened.workspaceId,
      path: 'a.txt',
    })) as { sha256: string };
    const first = (await host.fs.save({
      traceId: TRACE,
      workspaceId: opened.workspaceId,
      path: 'a.txt',
      content: 'v2\n',
      expectedSha256: read.sha256,
    })) as { sha256: string };

    await writeFile(target, 'external edit\n', 'utf8');
    let code = '';
    let diskSha256 = '';
    try {
      await host.fs.save({
        traceId: TRACE,
        workspaceId: opened.workspaceId,
        path: 'a.txt',
        content: 'should not win\n',
        expectedSha256: first.sha256,
      });
    } catch (error) {
      const appError = error as { code?: string; details?: Record<string, unknown> };
      code = appError.code ?? '';
      diskSha256 = String(appError.details?.['diskSha256'] ?? '');
    }
    expect(code).toBe('ASTER-FS-CHANGED');
    expect(diskSha256).toBe(sha256('external edit\n'));
    expect(await readFile(target, 'utf8')).toBe('external edit\n');
    // eslint-disable-next-line no-console -- 验收取证输出（外部改动冲突码与磁盘哈希），不进入应用结构化日志
    console.log(`[验收·冲突] code=${code} diskSha256=${diskSha256} 磁盘内容=external edit`);
    await host.dispose();
  });
});

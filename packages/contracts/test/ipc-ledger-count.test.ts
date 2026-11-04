/**
 * 账本口径一致性用例：`gate:ipc-ledger` 解析到的契约通道数
 * 必须等于 `IPC_CHANNELS` 的真实长度。
 *
 * 背景：账本只比对“已登记的通道”，如果解析器漏读某条定义，
 * 缺口会永远显示为 0。这里用真实 TS 数组作为事实源反向校验解析结果。
 *
 * 作者：Sam（@sam）
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { IPC_CHANNEL_NAMES, IPC_CHANNELS } from '@aster/contracts';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

interface LedgerResult {
  readonly ok: boolean;
  readonly contract: readonly string[];
  readonly preloadOnly: readonly string[];
  readonly mainOnly: readonly string[];
  readonly contractMissing: readonly string[];
}

function runLedger(): { status: number; result: LedgerResult } {
  try {
    const stdout = execFileSync(process.execPath, ['scripts/gates/ipc-ledger.mjs'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    return { status: 0, result: JSON.parse(stdout) as LedgerResult };
  } catch (error) {
    const failure = error as { status?: number; stdout?: string };
    return {
      status: failure.status ?? 1,
      result: JSON.parse(failure.stdout ?? '{}') as LedgerResult,
    };
  }
}

describe('ipc-ledger 与契约事实源一致', () => {
  it('通道基线固定为 51 条（47 基线 + 自动化 4 通道，新增必须同步账本三侧）', () => {
    expect(IPC_CHANNELS).toHaveLength(51);
  });

  it('账本已登记数 == IPC_CHANNELS 实际条数，且名称集合一致', () => {
    const { result } = runLedger();

    expect(result.contract).toHaveLength(IPC_CHANNELS.length);
    expect([...result.contract].sort()).toEqual([...IPC_CHANNEL_NAMES].sort());
  });

  it('账本双向差集为 0（preload 与 handler 都覆盖全部通道）', () => {
    const { status, result } = runLedger();

    expect(status).toBe(0);
    expect(result.ok).toBe(true);
    expect(result.preloadOnly).toEqual([]);
    expect(result.mainOnly).toEqual([]);
    expect(result.contractMissing).toEqual([]);
  });
});

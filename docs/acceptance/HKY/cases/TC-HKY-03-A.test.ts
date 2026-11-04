/**
 * 验收用例 TC-HKY-03-A ｜ F-HKY-03 自定义与冲突检测（spec/34 §3.2，HKY 模块强制 1 条，门禁 G1）
 * 判据：冲突不静默覆盖（需确认）；可导出配置
 * 产物：`<ASTER_ACCEPTANCE_ARTIFACT_DIR ?? 临时目录>/TC-HKY-03-A/TC-HKY-03-A.artifact.json`
 * verifier-ticket：PENDING（实现方不得自签）
 * 范围标记：IN-V1
 *
 * 为什么是"诚实红"：spec/34 把自动化位置写在 `packages/contracts/test/commands`，
 * 但 @aster/contracts 的入口根本没有命令/键位契约（src 下只有 admin 系列与
 * agent-protocol/errors/events/ids/ipc/result）。冲突检测的前提是"命令 ID 与默认键位的注册表"，注册表不存在时
 * "冲突不静默覆盖"无法构造输入，因此这里断言注册表入口必须存在。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import * as contracts from '@aster/contracts';
import { pick, writeArtifact } from '../../_support/acceptance-artifact.js';

const COMMAND_APIS = ['CommandSchema', 'KeybindingSchema', 'DEFAULT_KEYBINDINGS', 'detectKeybindingConflicts'];

describe('TC-HKY-03-A 命令注册表与键位冲突检测', () => {
  it('契约层必须存在命令/键位注册表，冲突检测才有判定对象', () => {
    const candidates = COMMAND_APIS.map((name) => ({ name, defined: pick(contracts, name) !== undefined }));
    const hasRegistry = candidates.some((entry) => entry.defined);
    const artifact = writeArtifact('TC-HKY-03-A', {
      candidates,
      exportedNames: Object.keys(contracts).sort(),
      hasRegistry,
    });
    expect(artifact.file, '产物必须真实落盘').toContain('TC-HKY-03-A.artifact.json');
    expect(
      hasRegistry,
      'TC-HKY-03-A｜判据缺口：@aster/contracts 未导出命令/键位注册表' +
        `（候选 ${COMMAND_APIS.join('/')} 全部缺失），` +
        '无法断言「冲突不静默覆盖（需确认）」与「可导出配置」；P0 命令清单缺失也使 G1 的注册表核对无对象',
    ).toBe(true);
  });
});

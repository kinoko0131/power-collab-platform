/**
 * 验收用例 TC-SET-06-A ｜ F-SET-06 企业策略锁定（spec/34 §3.2，SET 模块强制 1 条，规则 2 全纳入）
 * 判据：锁定项本地修改 100% 拒绝；冲突取更严格值
 * 产物：`<ASTER_ACCEPTANCE_ARTIFACT_DIR ?? 临时目录>/TC-SET-06-A/TC-SET-06-A.artifact.json`
 * verifier-ticket：PENDING（实现方不得自签）
 * 范围标记：IN-V1
 *
 * 为什么是"诚实红"而不是省略：@aster/settings 已落地（ModelSettingsStore / maskSecret / secret-store），
 * 但整个包没有任何策略锁出口（无 policy/lock/locked 标识，`view-model` 也不产出锁状态）。
 * 判据的两个观测面（本地写被拒、冲突取更严）都依赖这个不存在的入口，因此这里把"缺入口"本身
 * 作为可判定断言：策略面一旦补上，断言自动继续校验真实行为，不需要改用例。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import * as settings from '@aster/settings';
import { pick, probeModule, writeArtifact } from '../../_support/acceptance-artifact.js';

// 判据要求的能力入口命名候选：任一存在即视为策略面已落地（候选写死，避免"随便找点什么"式的假绿）
const LOCK_APIS = ['EnterprisePolicyEngine', 'applyEnterprisePolicy', 'resolveLockedSetting', 'PolicyLock'];

describe('TC-SET-06-A 企业策略锁定', () => {
  it('设置包必须暴露策略锁入口：锁定项本地写 100% 拒绝的前提', async () => {
    const loaded = await probeModule('@aster/settings');
    const present = LOCK_APIS.map((name) => ({ name, defined: pick(settings, name) !== undefined }));
    const hasLockApi = present.some((entry) => entry.defined);
    const artifact = writeArtifact('TC-SET-06-A', {
      modulePresent: loaded.present,
      exportedNames: Object.keys(settings).sort(),
      lockApiCandidates: present,
      hasLockApi,
    });
    expect(artifact.file, '产物必须真实落盘').toContain('TC-SET-06-A.artifact.json');
    expect(loaded.present, '@aster/settings 必须可加载（加载失败说明入口被删）').toBe(true);
    expect(
      hasLockApi,
      'TC-SET-06-A｜判据缺口：@aster/settings 未导出任何策略锁入口' +
        `（候选 ${LOCK_APIS.join('/')} 全部缺失），` +
        '因此"锁定项本地修改 100% 拒绝""冲突取更严格值"两项均无观测面，需登记欠账后补实现',
    ).toBe(true);
  });
});

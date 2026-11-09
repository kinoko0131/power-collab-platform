/**
 * 验收用例 TC-WKS-07-A ｜ F-WKS-07 多项目与多窗口（spec/34 §3.2，WKS 模块强制 1 条）
 * 判据：两项目上下文互不污染（交叉引用 0 命中）
 * 产物：`<ASTER_ACCEPTANCE_ARTIFACT_DIR ?? 临时目录>/TC-WKS-07-A/TC-WKS-07-A.artifact.json`
 * verifier-ticket：PENDING（实现方不得自签）
 * 范围标记：IN-V1
 * 归档来源：docs/acceptance/M1-WKS/2026-11-03-m1-r5/verdict.md（上下文装配复核）
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  buildContext,
  type ContextBuildInput,
  type ContextMessage,
} from '@aster/agent-runtime';
import { writeArtifact } from '../../_support/acceptance-artifact.js';

const MARK_A = 'WKS07A-项目甲标记';
const MARK_B = 'WKS07B-项目乙标记';

const MESSAGES: readonly ContextMessage[] = [
  { seq: 1, role: 'user', content: '请检查登录流程' },
  { seq: 2, role: 'assistant', content: '已定位到登录入口' },
];

function inputOf(marker: string): ContextBuildInput {
  return {
    windowTokens: 8_192,
    systemSafety: '写操作必须经 checkpoint',
    rules: [{ id: `rule_${marker}`, text: `${marker}：禁止修改 .git`, priority: 10 }],
    instruction: `完成本项目任务：${marker}`,
    references: [{ ref: `src/${marker}.ts`, text: `${marker} 的源码片段` }],
    selection: `${marker} 的选区`,
    retrieval: [{ ref: `docs/${marker}.md`, text: `${marker} 的检索命中`, score: 0.9 }],
    repoMap: `${marker} 的仓库地图`,
    conversation: MESSAGES,
  };
}

/** 把装配结果压平成可全文检索的文本，交叉引用命中即在此计数 */
function flatten(result: ReturnType<typeof buildContext>): string {
  return result.sections
    .map((section) => `${section.layer}\n${section.text}\n${(section.messages ?? []).map((m) => m.content).join('\n')}`)
    .join('\n');
}

describe('TC-WKS-07-A 两项目上下文互不污染', () => {
  it('项目乙的装配结果里项目甲的引用命中为 0，且两次装配互不改变对方输出', () => {
    const before = buildContext(inputOf(MARK_A));
    const other = buildContext(inputOf(MARK_B));
    const after = buildContext(inputOf(MARK_A));

    const textA = flatten(after);
    const textB = flatten(other);
    const crossHitsInB = (textB.match(new RegExp(MARK_A, 'gu')) ?? []).length;
    const crossHitsInA = (textA.match(new RegExp(MARK_B, 'gu')) ?? []).length;

    const artifact = writeArtifact('TC-WKS-07-A', {
      sectionsA: after.sections.map((section) => section.layer),
      sectionsB: other.sections.map((section) => section.layer),
      crossHitsInA,
      crossHitsInB,
      tokensA: after.estimatedTokens,
      tokensB: other.estimatedTokens,
    });
    expect(artifact.file, '产物必须真实落盘').toContain('TC-WKS-07-A.artifact.json');

    // 本项目的标记必须真的进入上下文，否则"零交叉"只是因为什么都没装配
    expect(textA, `项目甲自身标记缺失`).toContain(MARK_A);
    expect(textB, '项目乙自身标记缺失').toContain(MARK_B);
    // 核心判据：交叉引用命中必须为 0
    expect(crossHitsInB, `项目乙命中项目甲引用 ${crossHitsInB} 次，应为 0`).toBe(0);
    expect(crossHitsInA, `项目甲命中项目乙引用 ${crossHitsInA} 次，应为 0`).toBe(0);
    // 装配必须是纯函数：后一次装配不得污染前一次的输出
    expect(after.sections.map((section) => section.text)).toEqual(
      before.sections.map((section) => section.text),
    );
  });
});

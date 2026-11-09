// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 对话内变更卡片：状态机、按钮上下文门槛与单文件不渲染标签条。
 * 作者：Sam（@sam）
 */
import { describe, expect, it, vi } from 'vitest';
import { createDiffCard, initialDiffStatus, nextDiffStatus } from '../views/diff-card.js';
import { NOW, makeDiff, makeTask } from './fixtures.js';

const ok = () => Promise.resolve({ ok: true as const, value: null });

describe('变更卡片状态机', () => {
  it('覆盖 apply / revert 的成功与失败终态', () => {
    expect(nextDiffStatus('idle', 'apply')).toBe('applying');
    expect(nextDiffStatus('applying', 'apply.ok')).toBe('applied');
    expect(nextDiffStatus('applying', 'apply.fail')).toBe('failed');
    expect(nextDiffStatus('applied', 'revert')).toBe('reverting');
    expect(nextDiffStatus('reverting', 'revert.ok')).toBe('reverted');
    expect(nextDiffStatus('reverting', 'revert.fail')).toBe('failed');
  });

  it('初始状态来自真实时间戳，不本地猜测', () => {
    expect(initialDiffStatus(makeTask())).toBe('idle');
    expect(initialDiffStatus(makeTask({ diffAppliedAt: NOW }))).toBe('applied');
    expect(initialDiffStatus(makeTask({ diffAppliedAt: NOW, diffRevertedAt: NOW }))).toBe(
      'reverted',
    );
  });
});

describe('变更卡片渲染', () => {
  it('没有变更时不渲染空块', () => {
    const card = createDiffCard({ onApply: ok, onRevert: ok });
    card.update(makeTask());
    expect(card.element.hidden).toBe(true);
    expect(card.element.childElementCount).toBe(0);
  });

  it('实时统计预览：无 unified 不渲染行内容，无 diffId 不提供按钮', () => {
    const onApply = vi.fn(ok);
    const card = createDiffCard({ onApply, onRevert: ok });
    card.update(
      makeTask({
        diffPreview: [{ path: 'src/a.ts', status: 'modified', additions: 3, deletions: 1 }],
      }),
    );
    expect(card.element.hidden).toBe(false);
    expect(card.element.querySelectorAll('button')).toHaveLength(0);
    expect(card.element.querySelector('.pc-diff__tabs')).toBeNull();
    expect(card.element.querySelector('.pc-diff__note')?.textContent).toContain('不可应用');
    expect(card.element.querySelectorAll('.pc-diff__line--del')).toHaveLength(0);
    expect(card.element.querySelectorAll('.pc-diff__line--add')).toHaveLength(0);
    expect(onApply).not.toHaveBeenCalled();
  });

  it('宿主给出真实 diffId/checkpointId 时预览可应用，unified 原样渲染', async () => {
    const onApply = vi.fn(ok);
    const card = createDiffCard({ onApply, onRevert: ok });
    card.update(
      makeTask({
        diffPreview: [
          {
            path: 'src/a.ts',
            status: 'modified',
            additions: 1,
            deletions: 1,
            unified: '@@ -1 +1 @@\n-old\n+new',
          },
        ],
        diffRef: { diffId: 'diff_1', checkpointId: 'ckpt_1' },
      }),
    );
    expect(card.element.querySelectorAll('.pc-diff__line--del')).toHaveLength(1);
    expect(card.element.querySelectorAll('.pc-diff__line--add')).toHaveLength(1);
    const apply = card.element.querySelector<HTMLButtonElement>('.pc-diff__actions button');
    expect(apply?.textContent).toBe('应用变更');
    apply?.click();

    await vi.waitFor(() => expect(card.element.dataset['status']).toBe('applied'));
    expect(onApply).toHaveBeenCalledTimes(1);
  });

  it('真实 diff 点击应用后转为 applied，再出现回滚入口', async () => {
    const onApply = vi.fn(ok);
    const card = createDiffCard({ onApply, onRevert: ok });
    const proposal = makeDiff();
    const single = { ...proposal, files: proposal.files.slice(0, 1) };
    card.update(makeTask({ diff: single }));

    expect(card.element.querySelectorAll('.pc-diff__tabs')).toHaveLength(0);
    const apply = card.element.querySelector<HTMLButtonElement>('.pc-diff__actions button');
    expect(apply?.textContent).toBe('应用变更');
    apply?.click();

    await vi.waitFor(() => expect(card.element.dataset['status']).toBe('applied'));
    expect(onApply).toHaveBeenCalledTimes(1);

    card.update(makeTask({ diff: single, diffAppliedAt: NOW }));
    expect(card.element.querySelector('.pc-diff__actions button')?.textContent).toBe('回滚');
  });

  it('两个文件才渲染标签条', () => {
    const card = createDiffCard({ onApply: ok, onRevert: ok });
    const proposal = makeDiff();
    const first = proposal.files[0];
    if (first === undefined) throw new Error('fixture 至少包含一个文件');
    const second = { ...first, path: 'src/b.ts' };
    card.update(makeTask({ diff: { ...proposal, files: [first, second] } }));
    expect(card.element.querySelectorAll('.pc-diff__tabs [role="tab"]')).toHaveLength(2);
  });

  it('hunk 级接受/拒绝：按钮反射真实决策，点击回传 hunkId', () => {
    const onHunkDecision = vi.fn();
    const card = createDiffCard({ onApply: ok, onRevert: ok, onHunkDecision });
    const hunk = {
      hunkId: 'hunk_diff_1_1',
      header: '@@ -1,3 +1,3 @@',
      decision: 'pending' as const,
      lines: [
        { kind: 'context' as const, oldLine: 0, newLine: 0, text: 'a' },
        { kind: 'del' as const, oldLine: 1, newLine: null, text: 'old' },
        { kind: 'add' as const, oldLine: null, newLine: 1, text: 'new' },
      ],
    };
    card.update(
      makeTask({
        diffPreview: [
          { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1, hunks: [hunk] },
        ],
        diffRef: { diffId: 'diff_1', checkpointId: 'ckpt_1' },
      }),
    );
    const actions = card.element.querySelectorAll<HTMLButtonElement>('.pc-diff__hunk-action');
    expect(actions).toHaveLength(2);
    expect(actions[0]?.getAttribute('aria-pressed')).toBe('false');
    actions[0]?.click();
    actions[1]?.click();
    expect(onHunkDecision).toHaveBeenNthCalledWith(1, hunk.hunkId, 'accepted');
    expect(onHunkDecision).toHaveBeenNthCalledWith(2, hunk.hunkId, 'rejected');
  });

  it('拒绝态在卡片上可见：拒绝 hunk 会标注并提示不写入', () => {
    const card = createDiffCard({ onApply: ok, onRevert: ok });
    const proposal = makeDiff();
    const first = proposal.files[0];
    if (first === undefined) throw new Error('fixture 至少包含一个文件');
    const hunk = first.hunks[0];
    if (hunk === undefined) throw new Error('fixture 至少包含一个 hunk');
    card.update(
      makeTask({
        diff: {
          ...proposal,
          files: [
            {
              ...first,
              hunks: first.hunks.map((item) =>
                item.hunkId === hunk.hunkId ? { ...item, decision: 'rejected' as const } : item,
              ),
            },
          ],
        },
      }),
    );
    expect(card.element.querySelector('.pc-diff__hunk--rejected')).not.toBeNull();
    expect(card.element.querySelector('.pc-diff__note')?.textContent).toContain('已拒绝 1 处');
  });

  it('多文件预览同样渲染标签条：模型提案不退化单文件', () => {
    const card = createDiffCard({ onApply: ok, onRevert: ok });
    card.update(
      makeTask({
        diffPreview: [
          { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1 },
          { path: 'src/b.ts', status: 'modified', additions: 1, deletions: 0 },
        ],
        diffRef: { diffId: 'diff_1', checkpointId: 'ckpt_1' },
      }),
    );
    expect(card.element.querySelectorAll('.pc-diff__tabs [role="tab"]')).toHaveLength(2);
  });

  it('应用失败停留可见失败态并给出真实错误文案', async () => {
    const onApply = vi.fn(() =>
      Promise.resolve({
        ok: false as const,
        error: {
          code: 'ASTER-TASK-STATE-INVALID',
          message: '计划缺失：当前会话还没有可执行计划（plan_missing）。',
          recoverAction: 'retry',
        },
      }),
    );
    const card = createDiffCard({ onApply, onRevert: ok });
    card.update(makeTask({ diff: makeDiff() }));
    card.element.querySelector<HTMLButtonElement>('.pc-diff__actions button')?.click();

    await vi.waitFor(() => expect(card.element.dataset['status']).toBe('failed'));
    expect(card.element.querySelector('.pc-diff__error')?.textContent).toContain('计划缺失');
  });
});

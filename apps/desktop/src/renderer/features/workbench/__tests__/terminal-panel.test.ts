// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 终端面板：无真实能力不渲染入口、空态不占块、输出跟随任务状态、
 * 运行与取消按钮只在真实可用时出现。
 * 作者：Sam（@sam）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../i18n.js';
import type { PageHandlers } from '../views/handlers.js';
import { createWorkbenchPage } from '../views/pages.js';
import { NOW, makeState, makeTask } from './fixtures.js';

function baseHandlers() {
  return {
    onDraft: vi.fn(),
    onSend: vi.fn(),
    onStop: vi.fn(),
    onModel: vi.fn(),
    onMenu: vi.fn(),
    onQuick: vi.fn(),
    onNotice: vi.fn(),
    onApprovePlan: vi.fn(),
    onRejectPlan: vi.fn(),
    onAllowOnce: vi.fn(),
    onAllowTask: vi.fn(),
    onDeny: vi.fn(),
    onRevokePreauth: vi.fn(),
    onRetry: vi.fn(),
    onPage: vi.fn(),
  };
}

function mount(handlers: PageHandlers): { page: ReturnType<typeof createWorkbenchPage> } {
  const page = createWorkbenchPage(handlers);
  document.body.append(page.element);
  page.update(makeState(makeTask(), NOW));
  return { page };
}

function textButton(root: HTMLElement, label: string): HTMLButtonElement | null {
  return (
    Array.from(root.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === label,
    ) ?? null
  );
}

describe('终端面板', () => {
  beforeEach(() => document.body.replaceChildren());

  it('网关未接通时不存在任何终端入口（禁止空壳）', () => {
    const { page } = mount(baseHandlers());
    expect(page.element.querySelector('.pc-terminal')).toBeNull();
    expect(page.element.querySelector('[aria-label="终端"]')).toBeNull();
  });

  it('接入后入口出现；打开面板且无输出时不渲染空块', () => {
    const onRun = vi.fn(async () => ({ ok: true as const, value: { terminalId: 'term-1' } }));
    const onCancel = vi.fn(async () => ({ ok: true as const, value: { cancelled: true } }));
    const { page } = mount({ ...baseHandlers(), onRunTerminal: onRun, onCancelTerminal: onCancel });

    const entry = page.element.querySelector('[aria-label="终端"]');
    expect(entry).not.toBeNull();
    expect((entry as HTMLElement).hidden).toBe(false);

    (entry as HTMLButtonElement).click();
    const output = page.element.querySelector<HTMLElement>('.pc-terminal__output');
    expect(output?.hidden).toBe(true);
    expect(output?.childElementCount).toBe(0);
    // 没有运行中的终端就不显示取消按钮（限定在终端面板内，避免命中技能选择等其他“取消”）
    const panel = page.element.querySelector<HTMLElement>('.pc-terminal');
    expect(textButton(panel ?? page.element, t('terminal.cancel'))?.hidden).toBe(true);
  });

  it('真实输出行与退出摘要来自任务状态', () => {
    const task = makeTask();
    const terminal = {
      taskId: task.taskId,
      command: 'node -e "for(let i=0;i<5;i++) console.log(i)"',
      cwd: '',
      running: false,
      cancelledAt: null as number | null,
      terminalId: 'term-1',
      lines: [
        { seq: 1, stream: 'system' as const, text: '$ node -e ...', at: NOW },
        { seq: 2, stream: 'stdout' as const, text: '0', at: NOW },
        { seq: 3, stream: 'stdout' as const, text: '4', at: NOW },
        { seq: 4, stream: 'system' as const, text: '进程结束：退出码 0', at: NOW },
      ],
    };
    const { page } = mount({
      ...baseHandlers(),
      onRunTerminal: vi.fn(),
      onCancelTerminal: vi.fn(),
    });
    (page.element.querySelector('[aria-label="终端"]') as HTMLButtonElement).click();
    page.update(makeState(makeTask({ terminal }), NOW));

    const output = page.element.querySelector<HTMLElement>('.pc-terminal__output');
    expect(output?.hidden).toBe(false);
    expect(output?.querySelectorAll('.pc-terminal__line')).toHaveLength(4);
    expect(page.element.querySelector('.pc-terminal__status')?.textContent).toBe(
      t('terminal.status.exit'),
    );
  });

  it('运行调用真实回调；取消只在运行中且带 terminalId 时出现', async () => {
    const onRun = vi.fn(async () => ({ ok: true as const, value: { terminalId: 'term-1' } }));
    const onCancel = vi.fn(async () => ({ ok: true as const, value: { cancelled: true } }));
    const { page } = mount({ ...baseHandlers(), onRunTerminal: onRun, onCancelTerminal: onCancel });
    (page.element.querySelector('[aria-label="终端"]') as HTMLButtonElement).click();

    const panel = page.element.querySelector<HTMLElement>('.pc-terminal') ?? page.element;
    const input = panel.querySelector<HTMLInputElement>('.pc-terminal__input');
    const run = textButton(panel, t('terminal.run'));
    expect(input).not.toBeNull();
    expect(run).not.toBeNull();
    if (input === null || run === null) return;

    input.value = 'pwd';
    run.click();
    await vi.waitFor(() => expect(onRun).toHaveBeenCalledWith('pwd'));

    const task = makeTask();
    page.update(
      makeState(
        makeTask({
          terminal: {
            taskId: task.taskId,
            command: 'sleep 30',
            cwd: '',
            running: true,
            cancelledAt: null,
            terminalId: 'term-1',
            lines: [{ seq: 1, stream: 'system', text: '$ sleep 30', at: NOW }],
          },
        }),
        NOW,
      ),
    );

    const cancel = textButton(panel, t('terminal.cancel'));
    expect(cancel?.hidden).toBe(false);
    cancel?.click();
    expect(onCancel).toHaveBeenCalledWith('term-1');
  });
});

// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 生产工作台首次使用的错误出口：没有可重绑的项目时，不得只提供「重新绑定」。
 *
 * 真实 Electron 跑测里 Agent 步骤以 `ASTER-AGENT-UNAVAILABLE` + `fix_workspace` 失败；
 * `recoverActionOf` 把"从未打开过目录"与"根不可还原"两种处境投影成同一个
 * 「重新绑定项目路径」。后者是对的出口，前者点了只会得到"没有可重新绑定的项目"，
 * E2「读→改→diff→回滚」就此卡在没有下一步的死路上。本文件守住分裂后的两条出口：
 * 真有可绑对象才显示重绑，没有才显示选目录。
 *
 * 注意：`projects.loaded` 会隐式选中第一个项目，所以"无可重绑对象"只对应项目列表为空
 * （从未选过目录的首次使用），不对应"有项目但未点选"。测试按这个事实断言，不按猜测断言。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it, vi } from 'vitest';
import { WorkbenchController } from '../controller.js';
import { t } from '../i18n.js';
import { createWorkbenchPage } from '../views/pages.js';
import type { PageHandlers } from '../views/handlers.js';
import { NOW, FakeGateway, makeState, makeTask } from './fixtures.js';

function pageHandlers(overrides: Partial<PageHandlers> = {}) {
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
    ...overrides,
  } satisfies PageHandlers;
}

/** 宿主在会话无归属时实际返回的信封形状（agent-turn-host.ts requireWorkspace + gateway 映射） */
function unattributedError() {
  return {
    code: 'ASTER-AGENT-UNAVAILABLE',
    message: 'diff 提案需要已信任的可写工作区',
    recoverAction: 'rebind-project',
  } as const;
}

function errorButton(view: ReturnType<typeof createWorkbenchPage>): HTMLButtonElement {
  const buttons = view.conversation.element.querySelectorAll<HTMLButtonElement>('.pc-error button');
  expect(buttons).toHaveLength(1);
  return buttons[0] as HTMLButtonElement;
}

describe('rebind-project 的两种处境必须给出不同出口', () => {
  it('从未绑过项目时出口是「选择项目目录」，且只调用选目录通道', () => {
    const onRebindProject = vi.fn();
    const onPickProject = vi.fn();
    const view = createWorkbenchPage(
      pageHandlers({
        onRebindProject,
        onPickProject,
        hasRebindTarget: () => false,
      }),
    );
    document.body.append(view.element);
    view.update({
      ...makeState(makeTask({ runtimeStatus: 'failed' }, NOW), NOW),
      error: unattributedError(),
    });

    const button = errorButton(view);
    expect(button.textContent).toBe(t('error.pickProject'));
    expect(button.textContent).not.toBe(t('error.rebind'));
    button.click();
    expect(onPickProject).toHaveBeenCalledTimes(1);
    expect(onRebindProject).not.toHaveBeenCalled();
  });

  it('确有可重绑对象时仍走带校验的「重新绑定项目路径」', () => {
    const onRebindProject = vi.fn();
    const onPickProject = vi.fn();
    const view = createWorkbenchPage(
      pageHandlers({
        onRebindProject,
        onPickProject,
        hasRebindTarget: () => true,
      }),
    );
    document.body.append(view.element);
    view.update({
      ...makeState(makeTask({ runtimeStatus: 'failed' }, NOW), NOW),
      error: unattributedError(),
    });

    const button = errorButton(view);
    expect(button.textContent).toBe(t('error.rebind'));
    button.click();
    expect(onRebindProject).toHaveBeenCalledTimes(1);
    expect(onPickProject).not.toHaveBeenCalled();
  });

  it('装配未给探针时保持原出口：未知不等于没有可绑对象', () => {
    const onRebindProject = vi.fn();
    const view = createWorkbenchPage(pageHandlers({ onRebindProject, onPickProject: vi.fn() }));
    document.body.append(view.element);
    view.update({
      ...makeState(makeTask({ runtimeStatus: 'failed' }, NOW), NOW),
      error: unattributedError(),
    });

    expect(errorButton(view).textContent).toBe(t('error.rebind'));
  });
});

describe('控制器提供出口判定所需的事实', () => {
  it('项目列表为空（从未选过目录）时没有可重绑对象', async () => {
    const gateway = new FakeGateway();
    gateway.listProjects = async () => ({ ok: true, value: [] });
    const controller = new WorkbenchController(gateway, { now: () => NOW });
    await controller.boot();

    expect(controller.getState().activeProjectId).toBeNull();
    expect(controller.hasRebindTarget()).toBe(false);
    controller.destroy();
  });

  it('项目列表非空时已被隐式选中，出口回到「重新绑定项目路径」', async () => {
    const gateway = new FakeGateway();
    const controller = new WorkbenchController(gateway, { now: () => NOW });
    await controller.boot();

    expect(controller.getState().activeProjectId).toBe('grid-console');
    expect(controller.hasRebindTarget()).toBe(true);
    controller.destroy();
  });
});

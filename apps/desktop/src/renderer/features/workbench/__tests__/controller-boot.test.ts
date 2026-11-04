// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 启动回填与重渲染抖动回归。
 * 作者：Sam（@sam）
 */
import { afterEach, describe, expect, it } from 'vitest';
import { WorkbenchController } from '../controller.js';
import { FakeGateway, NOW } from './fixtures.js';

const MODEL_STORAGE_KEY = 'aster.ui.model';

afterEach(() => {
  localStorage.removeItem(MODEL_STORAGE_KEY);
});

describe('WorkbenchController 启动回填', () => {
  it('settings.get 的已选端点优先于列表首项', async () => {
    const gateway = new FakeGateway();
    gateway.listModels = async () => ({
      ok: true,
      value: [
        { id: 'deepseek-chat', label: 'DeepSeek Chat', detail: 'deepseek.com' },
        { id: 'accept-local', label: '本地验收端点', detail: 'local' },
      ],
    });
    const controller = new WorkbenchController(gateway, {
      now: () => NOW,
      preferredModelId: 'accept-local',
    });
    await controller.boot();
    expect(controller.getState().composer.modelId).toBe('accept-local');
  });

  it('本地最近选择优先于 settings.get 回填', async () => {
    localStorage.setItem(MODEL_STORAGE_KEY, 'deepseek-reasoner');
    const gateway = new FakeGateway();
    const controller = new WorkbenchController(gateway, {
      now: () => NOW,
      preferredModelId: 'accept-local',
    });
    await controller.boot();
    expect(controller.getState().composer.modelId).toBe('deepseek-reasoner');
  });
});

describe('工作区信任只在本次会话内', () => {
  it('同一会话再次打开同一目录不再弹信任确认', async () => {
    const gateway = new FakeGateway();
    let asked = 0;
    const controller = new WorkbenchController(gateway, {
      now: () => NOW,
      askTrust: async () => {
        asked += 1;
        return 'trusted';
      },
    });
    await controller.boot();
    await controller.pickWorkspace();
    await controller.pickWorkspace();
    expect(asked).toBe(1);
    controller.destroy();
  });
});

describe('重渲染抖动', () => {
  it('无待审批时每秒 clock 不通知监听者（不整树重渲染）', async () => {
    const gateway = new FakeGateway();
    const controller = new WorkbenchController(gateway, { now: () => NOW });
    await controller.boot();
    const seen: number[] = [];
    controller.subscribe((state) => seen.push(state.now));
    controller.tick(NOW + 1_000);
    controller.tick(NOW + 2_000);
    controller.tick(NOW + 3_000);
    expect(seen).toHaveLength(0);
  });

  it('菜单已关闭时 pointerdown 触发的 closeMenu 不提交状态', async () => {
    const gateway = new FakeGateway();
    const controller = new WorkbenchController(gateway, { now: () => NOW });
    await controller.boot();
    const before = controller.getState();
    let notified = 0;
    controller.subscribe(() => {
      notified += 1;
    });
    controller.closeMenu();
    // 引用不变：外壳不会重建，按钮不会被替换
    expect(controller.getState()).toBe(before);
    expect(notified).toBe(0);
  });
});

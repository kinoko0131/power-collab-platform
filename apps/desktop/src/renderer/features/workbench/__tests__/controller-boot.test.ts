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

describe('未信任回合的“允许写入”：确认一次并原地重跑', () => {
  it('确认后 setTrust 恰好 1 次并重跑失败步骤；取消则零调用、错误保留', async () => {
    const gateway = new FakeGateway();
    let decision: 'trusted' | 'restricted' = 'restricted';
    let granted = false;
    const runSteps: string[] = [];
    const runStep = gateway.runStep.bind(gateway);
    // 模拟宿主：未信任时 diff 步骤失败；真实网关已把 fix_workspace 归一为 trust-workspace
    gateway.runStep = async (taskId, stepId) => {
      runSteps.push(stepId);
      if (!granted && stepId === 's1') {
        return {
          ok: true,
          value: {
            kind: 'failed',
            error: {
              code: 'ASTER-WORKSPACE-UNTRUSTED',
              message: 'diff 提案需要已信任的可写工作区',
              recoverAction: 'trust-workspace',
            },
          },
        };
      }
      return runStep(taskId, stepId);
    };
    const setTrust = gateway.setWorkspaceTrust.bind(gateway);
    gateway.setWorkspaceTrust = async (workspaceId) => {
      granted = true;
      return setTrust(workspaceId);
    };

    const controller = new WorkbenchController(gateway, {
      now: () => NOW,
      askTrust: async () => decision,
    });
    await controller.boot();
    await controller.selectSession('task-k2-001');
    await controller.approvePlan();

    // 真机同形：错误卡必须是「允许写入」而不是「重试」
    expect(controller.getState().error?.code).toBe('ASTER-WORKSPACE-UNTRUSTED');
    expect(controller.getState().error?.recoverAction).toBe('trust-workspace');
    expect(gateway.trustCalls).toEqual([]);
    const beforeCancel = runSteps.length;

    // 取消信任确认：不调用 setTrust、不重跑、未信任错误仍在
    await controller.grantWorkspaceAccess();
    expect(gateway.trustCalls).toEqual([]);
    expect(runSteps.length).toBe(beforeCancel);
    expect(controller.getState().error?.code).toBe('ASTER-WORKSPACE-UNTRUSTED');

    // 确认信任：setTrust 恰好 1 次，并从失败步骤原地重跑
    decision = 'trusted';
    await controller.grantWorkspaceAccess();
    expect(gateway.trustCalls).toEqual(['grid-console']);
    expect(runSteps.filter((stepId) => stepId === 's1')).toHaveLength(2);
    expect(controller.getState().error).toBeNull();
    controller.destroy();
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

describe('重启后打开会话：写入前的信任确认与修复入口', () => {
  it('首次打开会话必弹一次信任；确认后真实调用 setTrust', async () => {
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
    await controller.selectSession('task-k2-001');

    expect(asked).toBe(1);
    // 先真实打开目录（重开 descriptor 为 restricted），再经用户确认升级信任
    expect(gateway.openCalls).toEqual([{ path: '/work/grid-console' }]);
    expect(gateway.trustCalls).toEqual(['grid-console']);
    expect(controller.getState().error).toBeNull();
    controller.destroy();
  });

  it('点“仅浏览”保持 restricted：不调用 setTrust，并给出可见提示', async () => {
    const gateway = new FakeGateway();
    const controller = new WorkbenchController(gateway, {
      now: () => NOW,
      askTrust: async () => 'restricted',
    });
    await controller.boot();
    await controller.selectSession('task-k2-001');

    expect(gateway.trustCalls).toEqual([]);
    expect(controller.getState().toast).toContain('仅浏览');
    // 再次打开同一会话不重复弹窗（本次已确认仅浏览）
    await controller.selectSession('task-k2-001');
    expect(gateway.trustCalls).toEqual([]);
    controller.destroy();
  });

  it('目录不可还原时给出“重新绑定项目路径”，重绑成功后才更新列表', async () => {
    const gateway = new FakeGateway();
    gateway.pickFolder = async () => ({ ok: true, value: '/work/moved-grid-console' });
    const controller = new WorkbenchController(gateway, { now: () => NOW });
    await controller.boot();
    // 模拟目录已被移走：会话仍列着，但真实 open 失败
    const originalOpen = gateway.openWorkspace.bind(gateway);
    gateway.openWorkspace = async () => ({
      ok: false,
      error: { code: 'ASTER-FS-NOT-FOUND', message: '目录不存在', recoverAction: 'retry' },
    });
    await controller.selectSession('task-k2-001');

    expect(controller.getState().error?.recoverAction).toBe('rebind-project');

    // 用户选到新目录后，重新绑定会真实复用 workspace.open（带 rebindProjectId）
    gateway.openWorkspace = originalOpen;
    await controller.rebindProject();
    // 复用 workspace.open，带 rebindProjectId：宿主据此校验引用并迁移会话归属
    expect(gateway.openCalls.at(-1)).toEqual({
      path: '/work/moved-grid-console',
      rebindProjectId: 'grid-console',
    });
    expect(controller.getState().error).toBeNull();
    // 旧项目移除、新目录入列，避免会话继续挂在不存在的根上
    expect(controller.getState().projects.map((item) => item.projectId)).toEqual([
      'moved-grid-console',
    ]);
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

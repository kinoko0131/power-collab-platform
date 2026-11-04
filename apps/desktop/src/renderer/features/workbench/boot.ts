/**
 * 渲染层启动：登录门禁 → 偏好 → 设置 → 网关 → 控制器 → 外壳。
 * 默认先渲染「恢复中」再判定登录态，避免未恢复完就闪登录页；
 * 只有显式 `?demo=1` 才跳过门禁并使用本地预览适配器（界面有「预览数据」标识）；
 * 生产态一律走 createHostGateway()，真实对话经 agent.send/model.chat 与推送事件完成。
 * `?screen=auth&state=...` 固定展示五态夹具；`?screen=loading` 固定恢复态，便于截图核对。
 * 作者：Sam（@sam）
 */
import { AuthController } from '../auth/auth-controller.js';
import type { AccountView } from '@aster/contracts';
import { deriveAuthView } from '../auth/auth-model.js';
import { mountAuthPreview } from '../auth/auth-preview.js';
import { createAuthView } from '../auth/auth-view.js';
import { readAuthBridge } from '../auth/auth-bridge.js';
import { readUpdateBridge } from '../updates/update-bridge.js';
import { updateCheckMessage } from '../updates/update-model.js';
import { createUpdateOverlay } from '../updates/update-overlay.js';
import { mountUpdatePreview } from '../updates/update-preview.js';
import { WorkbenchController } from './controller.js';
import { createWorkspaceFilesController } from './files/workspace-files-controller.js';
import { createDemoGateway } from './demo-gateway.js';
import { createHostGateway } from './gateway.js';
import { t } from './i18n.js';
import { activeTask, toWorkState } from './machine.js';
import {
  getAppVersion,
  loadModelCatalog,
  loadSettings,
  removeCustomModel,
  saveCustomModel,
  saveSettings,
} from './settings-client.js';
import { applyPreferences, createAppShell, loadPreferences } from './views/app-shell.js';
import { createTrustDialog } from './views/trust-dialog.js';
import {
  DEFAULT_SETTINGS_FORM,
  type ProbeResult,
  type SettingsForm,
  type UiPreferences,
} from './views/settings-view.js';
import type { WorkbenchState, GatewayResult } from './types.js';

export async function boot(root: HTMLElement): Promise<void> {
  const preferences: UiPreferences = loadPreferences();
  applyPreferences(preferences);

  const screen = screenName();
  // 仅用于视觉核对；不进生产启动路径，也不接真实通道
  if (screen === 'update') {
    mountUpdatePreview(root);
    return;
  }
  if (screen === 'auth') {
    mountAuthPreview(root);
    return;
  }
  if (screen === 'loading') {
    mountAuthPreview(root, 'restoring');
    return;
  }

  // 预览模式显式跳过登录门禁，便于离线核对工作台
  if (isDemo()) {
    await mountWorkbench(root, preferences);
    return;
  }

  await mountAuthGate(root, preferences);
}

/**
 * 登录门禁：先挂载「恢复中」，等宿主给出结论后再决定去工作台还是停在登录页。
 * 桥缺失时降级为未登录页，不伪造已登录/离线状态。
 */
async function mountAuthGate(root: HTMLElement, preferences: UiPreferences): Promise<void> {
  let controller: AuthController | null = null;
  const view = createAuthView({
    onAction: (kind) => {
      if (controller === null) return;
      if (kind === 'cancel') {
        void controller.cancel();
        return;
      }
      if (kind === 'retry') {
        void controller.retry();
        return;
      }
      void controller.login();
    },
  });

  root.append(view.element);
  let entering = false;
  controller = new AuthController({
    bridge: readAuthBridge(),
    onChange: (next) => view.update(next),
    onReady: () => {
      if (entering) return;
      entering = true;
      view.element.remove();
      void mountWorkbench(root, preferences);
    },
  });
  view.update(deriveAuthView(controller.getState()));
  await controller.start();
}

async function mountWorkbench(root: HTMLElement, preferences: UiPreferences): Promise<void> {
  const settingsResult = await loadSettings();
  const form: SettingsForm = settingsResult.ok
    ? settingsResult.value
    : { ...DEFAULT_SETTINGS_FORM };
  const initialSettingsError = settingsResult.ok ? null : settingsResult.error.message;

  const demo = isDemo();
  // 生产态接真实 preload 通道；桥缺失时各调用如实返回“本地服务未连接”
  const gateway = demo ? createDemoGateway() : createHostGateway();

  // 更新能力独立于工作区网关：只接 preload 的 update 通道，缺失时静默
  const updates = createUpdateOverlay({ bridge: readUpdateBridge() });

  // 工作区信任确认独立于外壳：每次打开目录/最近项目弹一次，选择结果只作用于本次会话
  const trustDialog = createTrustDialog();
  // 文件树/编辑器控制器：真实读写全部走 gateway 的 fs 通道
  const files = createWorkspaceFilesController(gateway);
  const controller = new WorkbenchController(gateway, {
    autoTick: true,
    // settings.get（app-preferences.json 的 modelId）作为已选端点回填，不用列表首项
    preferredModelId: form.endpointId,
    askTrust: trustDialog.ask,
    files,
  });
  controller.setPreferences(preferences);
  // 侧栏姓名、账号页与模型页许可判定共用同一个 account.get 结果：成功结果缓存，失败不缓存以便重试
  let accountCache: GatewayResult<AccountView> | null = null;
  const loadAccount = async (): Promise<GatewayResult<AccountView>> => {
    if (accountCache !== null) return accountCache;
    const result = await window.aster.v1.account.get();
    const normalized: GatewayResult<AccountView> = result.ok
      ? result
      : {
          ok: false,
          error: {
            code: result.error.code,
            message: result.error.message,
            recoverAction: 'retry',
          },
        };
    if (normalized.ok) accountCache = normalized;
    return normalized;
  };
  const shell = createAppShell({
    controller,
    files,
    settings: {
      form,
      preferences,
      onPreferences: (next) => {
        controller.setPreferences(next);
        applyPreferences(next);
        controller.notify(t('settings.pref.toast'));
      },
      model: {
        catalog: loadModelCatalog,
        licenses: loadAccount,
        save: saveCustomModel,
        remove: removeCustomModel,
        probe: probeEndpoint,
        select: (endpointId) => saveSettings({ ...form, endpointId }),
      },
    },
    version: getAppVersion,
    initialSettingsError,
    onRequestAccess: () => controller.notify(t('settings.requestAccess.detail')),
    account: {
      // 账户页只读；退出后回到登录门
      load: loadAccount,
      logout: async () => {
        const result = await window.aster.v1.auth.logout();
        return result.ok
          ? result
          : {
              ok: false,
              error: {
                code: result.error.code,
                message: result.error.message,
                recoverAction: 'retry',
              },
            };
      },
      onLoggedOut: () => window.location.reload(),
    },
    ...(updates.available
      ? {
          onCheckUpdate: async () =>
            updateCheckMessage(await updates.checkManually(), updates.isDisabled),
        }
      : {}),
  });

  root.append(shell.element, updates.element, updates.marker, trustDialog.element);
  controller.subscribe((state) => {
    shell.update(state);
    updates.setRunning(isRunning(state));
  });
  shell.update(controller.getState());
  updates.setRunning(isRunning(controller.getState()));
  await controller.boot();
  updates.start();
  shell.focusActiveInput();

  if (demo) {
    document.documentElement.dataset['demo'] = '1';
    (window as unknown as { __k2?: unknown }).__k2 = { controller, shell };
  }
}

/**
 * 模型连通性探测：向所选端点发起一次最小真实请求。
 * 不做本地假判断；失败时把宿主错误码与原因原样交给界面。
 */
async function probeEndpoint(endpointId: string): Promise<ProbeResult> {
  const preload = typeof window === 'undefined' ? null : window.aster?.v1;
  if (preload === null || preload === undefined) {
    return { ok: false, message: t('settings.probe.unavailable') };
  }
  const result = await preload.model.chat({
    modelId: endpointId,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }],
  });
  return result.ok
    ? { ok: true, message: t('settings.probe.ok') }
    : { ok: false, message: `${result.error.code} · ${result.error.message}` };
}

/** W-RUN：有任务正在执行；更新浮层在此期间不弹，只在侧栏留静默标记 */
function isRunning(state: WorkbenchState): boolean {
  const task = activeTask(state);
  return task !== null && toWorkState(task) === 'W-RUN';
}

function screenName(): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get('screen');
}

function isDemo(): boolean {
  if (typeof window === 'undefined') return false;
  // 只认显式 `?demo=1`：不再从 window 上读取隐式标记，避免生产环境误用演示数据
  return new URLSearchParams(window.location.search).get('demo') === '1';
}

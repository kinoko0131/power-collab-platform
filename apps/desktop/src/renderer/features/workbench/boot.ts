/**
 * 渲染层启动：登录页（可选）→ 偏好 → 设置 → 网关 → 控制器 → 外壳。
 * 只有显式 `?demo=1` 才使用本地预览适配器（界面有「预览数据」标识）；
 * 生产态一律走 createUnavailableGateway()，待 K1 通道合入后再接真实宿主。
 * `?screen=login` 先渲染品牌登录页；`?screen=loading` 固定展示加载态，便于截图核对。
 * 作者：Sam（@sam）
 */
import { WorkbenchController } from './controller.js';
import { createDemoGateway } from './demo-gateway.js';
import { createUnavailableGateway } from './gateway.js';
import { t } from './i18n.js';
import { loadSettings, saveSettings } from './settings-client.js';
import {
  DEFAULT_SETTINGS_FORM,
  type SettingsForm,
  type UiPreferences,
} from './views/settings-view.js';
import { applyPreferences, createAppShell, loadPreferences } from './views/app-shell.js';
import { createLoginView } from './views/login-view.js';

/** 加载态最短停留：避免 logo 出现即消失的闪烁 */
const MIN_LOADING_MS = 600;

export async function boot(root: HTMLElement): Promise<void> {
  const preferences: UiPreferences = loadPreferences();
  applyPreferences(preferences);

  const screen = screenName();
  if (screen === 'login' || screen === 'loading') {
    const login = createLoginView({ onEnter: () => void enterWorkbench(root, login) });
    root.append(login.element);
    if (screen === 'loading') login.showLoading();
    return;
  }

  await mountWorkbench(root, preferences);
}

async function enterWorkbench(
  root: HTMLElement,
  login: ReturnType<typeof createLoginView>,
): Promise<void> {
  login.showLoading();
  await delay(MIN_LOADING_MS);
  login.element.remove();
  await mountWorkbench(root, loadPreferences());
}

async function mountWorkbench(root: HTMLElement, preferences: UiPreferences): Promise<void> {
  const settingsResult = await loadSettings();
  const form: SettingsForm = settingsResult.ok
    ? settingsResult.value
    : { ...DEFAULT_SETTINGS_FORM };
  const initialSettingsError = settingsResult.ok ? null : settingsResult.error.message;

  const demo = isDemo();
  // 生产态只接真实通道的「未装配」兜底：四个永久桩未接线前，不允许任何演示数据冒充可用。
  // K1 合入（window.aster.v1 就绪）后，此处再切换为 createHostGateway()。
  const gateway = demo ? createDemoGateway() : createUnavailableGateway();

  const controller = new WorkbenchController(gateway, { autoTick: true });
  controller.setPreferences(preferences);
  const shell = createAppShell({
    controller,
    settings: {
      form,
      preferences,
      save: saveSettings,
      onPreferences: (next) => {
        controller.setPreferences(next);
        applyPreferences(next);
        controller.notify(t('settings.pref.toast'));
      },
    },
    initialSettingsError,
  });

  root.append(shell.element);
  controller.subscribe((state) => shell.update(state));
  shell.update(controller.getState());
  await controller.boot();
  shell.focusActiveInput();

  if (demo) {
    document.documentElement.dataset['demo'] = '1';
    (window as unknown as { __k2?: unknown }).__k2 = { controller, shell };
  }
}

function screenName(): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get('screen');
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isDemo(): boolean {
  if (typeof window === 'undefined') return false;
  // 只认显式 `?demo=1`：不再从 window 上读取隐式标记，避免生产环境误用演示数据
  return new URLSearchParams(window.location.search).get('demo') === '1';
}

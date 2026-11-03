/**
 * 渲染层启动：偏好 → 设置 → 网关 → 控制器 → 外壳。
 * `?demo=1` 时使用本地预览适配器（界面有「预览数据」标识），否则只接真实宿主通道。
 * 作者：Sam（@sam）
 */
import { WorkbenchController } from './controller.js';
import { createDemoGateway } from './demo-gateway.js';
import { createHostGateway, createUnavailableGateway, getAsterV1 } from './gateway.js';
import { t } from './i18n.js';
import { loadSettings, saveSettings } from './settings-client.js';
import {
  DEFAULT_SETTINGS_FORM,
  type SettingsForm,
  type UiPreferences,
} from './views/settings-view.js';
import { applyPreferences, createAppShell, loadPreferences } from './views/app-shell.js';

export async function boot(root: HTMLElement): Promise<void> {
  const preferences: UiPreferences = loadPreferences();
  applyPreferences(preferences);

  const settingsResult = await loadSettings();
  const form: SettingsForm = settingsResult.ok
    ? settingsResult.value
    : { ...DEFAULT_SETTINGS_FORM };
  const initialSettingsError = settingsResult.ok ? null : settingsResult.error.message;

  const demo = isDemo();
  const gateway = demo
    ? createDemoGateway()
    : getAsterV1() !== null
      ? createHostGateway()
      : createUnavailableGateway();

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

function isDemo(): boolean {
  if (typeof window === 'undefined') return false;
  const flag = (window as unknown as { __K2_DEMO__?: unknown }).__K2_DEMO__;
  if (flag === true) return true;
  return new URLSearchParams(window.location.search).get('demo') === '1';
}

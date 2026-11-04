/**
 * PG-SETTINGS：独立全页设置，四页导航（账号 / 通用 / 模型 / 关于与更新）。
 *
 * 页面结构固定：左上「← 返回应用」+ 页内搜索（只过滤当前页可见行），
 * 左侧导航切换四页；每页的数据都来自真实通道，没有占位页与置灰整页。
 *
 * 作者：Sam（@sam）
 */
import type { AccountView, ModelRemoveResult, ModelSaveResult } from '@aster/contracts';
import { t } from '../i18n.js';
import type { GatewayResult } from '../types.js';
import type { CustomModelPayload, ModelCatalogItem } from '../settings-client.js';
import type { AccountViewHandlers } from './account-view.js';
import { createAccountView } from './account-view.js';
import { button, el, icon } from './primitives.js';
import { createModelPage, type ProbeResult } from './settings-model-page.js';

/** 已授权端点：来自部署预置清单，桌面端只读展示与选择（地址不下发） */
export interface SettingsEndpoint {
  readonly endpointId: string;
  readonly label: string;
  readonly provider: 'deepseek' | 'openai-compatible';
  readonly model: string;
  /** 能力值：未声明时为 null，界面显示“未探测” */
  readonly contextWindowLimit: number | null;
  readonly keyRef: string | null;
}

export interface SettingsForm {
  endpointId: string;
  label: string;
  provider: 'deepseek' | 'openai-compatible';
  model: string;
  apiKey: string;
  contextWindowLimit: number | null;
  keyRef: string | null;
  /** 部署下发的授权端点清单；空数组表示尚未授权 */
  endpoints: readonly SettingsEndpoint[];
}

/** 能力状态：只读展示，数据来自真实市场通道 */
export interface CapabilityStatus {
  readonly available: boolean;
  readonly pluginsInstalled: number;
  readonly skillsInstalled: number;
}

export interface UiPreferences {
  readonly plugins: boolean;
  readonly skills: boolean;
  readonly theme: 'light' | 'dark';
  readonly motion: 'full' | 'reduced';
}

export interface SettingsSaveValue {
  readonly keyRef: string | null;
}

/** 模型页端口：四个动作都有真实通道，无许可时界面只保留申请入口 */
export interface SettingsModelHandlers {
  readonly catalog: () => Promise<GatewayResult<readonly ModelCatalogItem[]>>;
  readonly licenses: () => Promise<GatewayResult<AccountView>>;
  readonly save: (payload: CustomModelPayload) => Promise<GatewayResult<ModelSaveResult>>;
  readonly remove: (endpointId: string) => Promise<GatewayResult<ModelRemoveResult>>;
  readonly probe: (endpointId: string) => Promise<ProbeResult>;
  readonly select: (endpointId: string) => Promise<GatewayResult<SettingsSaveValue>>;
  /** 仅开发构建允许填写密钥；生产构建不渲染明文输入 */
  readonly devBuild?: boolean;
}

export interface SettingsViewHandlers {
  readonly onBack: () => void;
  readonly onPreferences: (preferences: UiPreferences) => void;
  /** 能力状态只读快照；市场通道不可用时 available=false */
  readonly capabilities: () => CapabilityStatus;
  readonly onOpenMarket: () => void;
  /** 「申请接入」入口：不在桌面端写入，只提示联系管理员 */
  readonly onRequestAccess: () => void;
  readonly account: AccountViewHandlers;
  readonly model: SettingsModelHandlers;
  /** 关于页：宿主版本号（app.getVersion） */
  readonly version: () => Promise<GatewayResult<{ readonly version: string }>>;
  /** 「检查更新」入口：返回要展示的结果文案（空串表示有更新、交给浮层） */
  readonly onCheckUpdate?: () => Promise<string | null>;
}

export interface SettingsView {
  readonly element: HTMLElement;
  update(state: { readonly toast: string | null; readonly error: string | null }): void;
  /** 市场状态变化后重取能力快照，避免展示过期的安装数 */
  refreshCapabilities(): void;
}

type SettingsPageId = 'account' | 'general' | 'model' | 'about';

const PAGES: readonly SettingsPageId[] = ['account', 'general', 'model', 'about'];

/**
 * 默认表单必须与主进程内置授权端点一致（endpointId/model），
 * 避免 UI 出现空白模型名。
 */
export const DEFAULT_SETTINGS_FORM: SettingsForm = {
  endpointId: 'deepseek',
  label: 'DeepSeek Chat',
  provider: 'deepseek',
  model: 'deepseek-chat',
  apiKey: '',
  contextWindowLimit: null,
  keyRef: null,
  endpoints: [],
};

export const DEFAULT_PREFERENCES: UiPreferences = {
  plugins: true,
  skills: true,
  theme: 'light',
  motion: 'full',
};

export function createSettingsView(
  handlers: SettingsViewHandlers,
  _initialForm: SettingsForm,
  initialPreferences: UiPreferences,
): SettingsView {
  const element = el('section', {
    className: 'pc-settings pc-settings--full',
    attrs: { 'aria-label': t('settings.title') },
  });

  // 顶部：返回应用 + 页内搜索
  const top = el('header', { className: 'pc-settings__top' });
  const back = button(t('settings.back'), { variant: 'secondary', size: 'sm' });
  back.id = 'pc-settings-back';
  back.addEventListener('click', () => handlers.onBack());
  const searchInput = el('input', {
    className: 'pc-field__input pc-settings__search',
    attrs: {
      type: 'search',
      placeholder: t('settings.search'),
      'aria-label': t('settings.search'),
      spellcheck: 'false',
    },
  });
  const status = el('p', { className: 'pc-settings__status', attrs: { role: 'status' } });
  top.append(back, searchInput, status);

  // 左侧导航：四页，全部有真实数据源
  const nav = el('nav', {
    className: 'pc-settings__nav',
    attrs: { 'aria-label': t('settings.nav') },
  });
  const navButtons = new Map<SettingsPageId, HTMLButtonElement>();
  for (const page of PAGES) {
    const item = button(t(`settings.nav.${page}`), { variant: 'secondary' });
    item.dataset['page'] = page;
    item.addEventListener('click', () => activate(page));
    navButtons.set(page, item);
    nav.append(item);
  }

  const panels = el('div', { className: 'pc-settings__panels' });
  const panelMap = new Map<SettingsPageId, HTMLElement>();

  // 账号页：只读资料 + 许可 + 唯一动作「退出登录」
  const accountPanel = el('div', { className: 'pc-settings__panel' });
  accountPanel.dataset['page'] = 'account';
  const accountView = createAccountView(handlers.account);
  accountPanel.append(accountView.element);
  panelMap.set('account', accountPanel);

  // 通用页：外观偏好（本机）与市场安装状态（真实通道）
  const generalPanel = el('div', { className: 'pc-settings__panel' });
  generalPanel.dataset['page'] = 'general';
  const appearanceCard = card(t('settings.appearance'), '');
  const state = { preferences: { ...initialPreferences } };
  const theme = radioRow(
    'theme',
    t('settings.theme'),
    [
      ['light', t('settings.theme.light')],
      ['dark', t('settings.theme.dark')],
    ],
    state.preferences.theme,
  );
  const motion = select(
    'motion',
    t('settings.motion'),
    [
      ['full', t('settings.motion.full')],
      ['reduced', t('settings.motion.reduced')],
    ],
    state.preferences.motion,
  );
  appearanceCard.body.append(theme.wrap, motion.wrap);
  const capabilityCard = card(t('settings.capabilities'), '');
  const pluginStatus = el('p', {
    className: 'pc-settings__local',
    attrs: { id: 'pc-plugin-status' },
  });
  const skillsStatus = el('p', {
    className: 'pc-settings__local',
    attrs: { id: 'pc-skills-status' },
  });
  const openMarket = button(t('settings.goMarket'), { variant: 'secondary' });
  openMarket.id = 'pc-open-market';
  openMarket.addEventListener('click', () => handlers.onOpenMarket());
  capabilityCard.body.append(pluginStatus, skillsStatus, openMarket);
  generalPanel.append(appearanceCard.element, capabilityCard.element);
  panelMap.set('general', generalPanel);

  // 模型页：预置只读清单 + 自定义模型（全部动作接真实通道）
  const modelPanel = el('div', { className: 'pc-settings__panel' });
  modelPanel.dataset['page'] = 'model';
  const modelPage = createModelPage({
    ...handlers.model,
    onRequestAccess: handlers.onRequestAccess,
  });
  modelPanel.append(modelPage.element);
  panelMap.set('model', modelPanel);

  // 关于与更新：版本号来自 app.getVersion，更新状态复用现有浮层的同一通道
  const aboutPanel = el('div', { className: 'pc-settings__panel' });
  aboutPanel.dataset['page'] = 'about';
  const versionCard = card(t('settings.about.title'), '');
  versionCard.element.dataset['searchable'] = '1';
  const versionText = el('p', {
    className: 'pc-settings__local',
    text: t('settings.about.loading'),
  });
  versionCard.body.append(versionText);
  const updateCard = card(t('update.settings.title'));
  const updateStatus = el('p', { className: 'pc-settings__local' });
  const checkUpdate = button(t('update.settings.check'), { variant: 'secondary' });
  let versionLoaded = false;
  let clearTimer: number | null = null;
  const renderCheckResult = (text: string | null): void => {
    updateStatus.textContent = text ?? '';
    if (clearTimer !== null) window.clearTimeout(clearTimer);
    clearTimer = window.setTimeout(() => {
      updateStatus.textContent = '';
    }, 10_000);
  };
  checkUpdate.addEventListener('click', () => {
    const handler = handlers.onCheckUpdate;
    if (handler === undefined) return;
    checkUpdate.disabled = true;
    updateStatus.textContent = t('update.settings.checking');
    void handler()
      .then(renderCheckResult)
      .catch(() =>
        renderCheckResult(t('update.settings.failed', { message: t('update.settings.retry') })),
      )
      .finally(() => {
        checkUpdate.disabled = false;
      });
  });
  updateCard.body.append(checkUpdate, updateStatus);
  aboutPanel.append(versionCard.element, updateCard.element);
  panelMap.set('about', aboutPanel);

  panels.append(accountPanel, generalPanel, modelPanel, aboutPanel);
  element.append(top, nav, panels);

  let activePage: SettingsPageId = 'account';

  function activate(page: SettingsPageId): void {
    activePage = page;
    for (const [id, panel] of panelMap) panel.hidden = id !== page;
    for (const [id, item] of navButtons) {
      if (id === page) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    }
    if (page === 'model') modelPage.activate();
    if (page === 'account') accountView.update({});
    if (page === 'about') void loadVersion();
    searchInput.value = '';
    modelPage.search('');
  }

  async function loadVersion(): Promise<void> {
    if (versionLoaded) return;
    versionLoaded = true;
    const result = await handlers.version();
    versionText.textContent = result.ok
      ? t('settings.about.version', { version: result.value.version })
      : t('settings.about.versionFailed', { message: result.error.message });
  }

  function refreshCapabilities(): void {
    const caps = handlers.capabilities();
    if (!caps.available) {
      pluginStatus.textContent = t('settings.capabilities.unavailable');
      skillsStatus.textContent = '';
      return;
    }
    pluginStatus.textContent = t('settings.plugins.status', { count: caps.pluginsInstalled });
    skillsStatus.textContent = t('settings.skills.status', { count: caps.skillsInstalled });
  }

  function syncPreferences(): void {
    const next: UiPreferences = {
      ...state.preferences,
      theme: theme.inputs[0]?.checked === true ? 'light' : 'dark',
      motion: motion.input.value === 'reduced' ? 'reduced' : 'full',
    };
    state.preferences = next;
    handlers.onPreferences(next);
  }

  theme.inputs.forEach((input) => input.addEventListener('change', syncPreferences));
  motion.input.addEventListener('change', syncPreferences);

  // 搜索只做页内过滤：不跨页跳转，也不触发任何数据请求
  searchInput.addEventListener('input', () => {
    const query = searchInput.value;
    if (activePage === 'model') {
      modelPage.search(query);
      return;
    }
    const panel = panelMap.get(activePage);
    if (panel === undefined) return;
    const needle = query.trim().toLowerCase();
    for (const node of Array.from(panel.querySelectorAll<HTMLElement>('[data-searchable]'))) {
      node.hidden =
        needle !== '' &&
        node.textContent !== null &&
        !node.textContent.toLowerCase().includes(needle);
    }
  });

  activate('account');
  refreshCapabilities();

  return {
    element,
    update(next): void {
      if (next.error !== null) {
        status.textContent = next.error;
        status.className = 'pc-settings__status pc-settings__status--error';
      } else if (next.toast !== null) {
        status.textContent = next.toast;
        status.className = 'pc-settings__status pc-settings__status--ok';
      }
      if (activePage === 'account') accountView.update({ error: next.error, toast: next.toast });
      refreshCapabilities();
    },
    refreshCapabilities,
  };
}

function card(title: string, note = ''): { element: HTMLElement; body: HTMLElement } {
  const element = el('section', { className: 'pc-card' });
  element.dataset['searchable'] = '1';
  const head = el('div', { className: 'pc-card__head' });
  head.append(icon('settings'), el('h2', { text: title }));
  const body = el('div', { className: 'pc-card__body' });
  element.append(head);
  if (note !== '') element.appendChild(el('p', { className: 'pc-card__note', text: note }));
  element.appendChild(body);
  return { element, body };
}

function select(
  id: string,
  labelText: string,
  options: readonly (readonly [string, string])[],
  value: string,
): { wrap: HTMLElement; input: HTMLSelectElement } {
  const wrap = el('div', { className: 'pc-field' });
  const label = el('label', {
    className: 'pc-field__label',
    text: labelText,
    attrs: { for: `pc-${id}` },
  });
  const input = el('select', { className: 'pc-field__input', attrs: { id: `pc-${id}` } });
  for (const [optionValue, text] of options) {
    const option = el('option', { text, attrs: { value: optionValue } });
    option.selected = optionValue === value;
    input.appendChild(option);
  }
  wrap.append(label, input);
  return { wrap, input };
}

function radioRow(
  name: string,
  legend: string,
  options: readonly (readonly [string, string])[],
  value: string,
): { wrap: HTMLElement; inputs: HTMLInputElement[] } {
  const wrap = el('fieldset', { className: 'pc-field pc-field--radio' });
  wrap.appendChild(el('legend', { className: 'pc-field__label', text: legend }));
  const inputs: HTMLInputElement[] = [];
  for (const [optionValue, text] of options) {
    const id = `pc-${name}-${optionValue}`;
    const label = el('label', { className: 'pc-radio', attrs: { for: id } });
    const input = el('input', { attrs: { id, type: 'radio', name, value: optionValue } });
    input.checked = optionValue === value;
    label.append(input, el('span', { text }));
    wrap.appendChild(label);
    inputs.push(input);
  }
  return { wrap, inputs };
}

export type { ProbeResult };

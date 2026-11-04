/**
 * PG-SETTINGS：模型端点（只读展示已授权项）、插件与 Skills 状态、主题与动效。
 * 用户只「使用」已授权端点；配置由服务端/部署下发，桌面端不提供自由填写。
 *
 * 作者：Sam（@sam）
 */
import { t } from '../i18n.js';
import type { GatewayResult } from '../types.js';
import { button, el, icon } from './primitives.js';

/** 已授权端点：来自设置记录（部署下发），桌面端只读展示与选择 */
export interface SettingsEndpoint {
  readonly endpointId: string;
  readonly label: string;
  readonly provider: 'deepseek' | 'openai-compatible';
  readonly baseUrl: string;
  readonly model: string;
  readonly contextWindowLimit: number;
  readonly keyRef: string | null;
}

export interface SettingsForm {
  endpointId: string;
  label: string;
  provider: 'deepseek' | 'openai-compatible';
  baseUrl: string;
  model: string;
  apiKey: string;
  contextWindowLimit: number;
  maxOutputTokens: number;
  enabled: boolean;
  keyRef: string | null;
  /** 服务端/部署下发的端点清单；空数组表示尚未授权 */
  endpoints: readonly SettingsEndpoint[];
}

/** 能力状态：只读展示，数据来自真实市场通道 */
export interface CapabilityStatus {
  readonly available: boolean;
  readonly pluginsInstalled: number;
  readonly skillsInstalled: number;
}

export interface ProbeResult {
  readonly ok: boolean;
  readonly message: string;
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

export interface SettingsViewHandlers {
  readonly onSave: (form: SettingsForm) => Promise<GatewayResult<SettingsSaveValue>>;
  readonly onPreferences: (preferences: UiPreferences) => void;
  /** 真实连通性探测：会向所选端点发起一次最小模型请求 */
  readonly onProbe: (endpointId: string) => Promise<ProbeResult>;
  /** 能力状态只读快照；市场通道不可用时 available=false */
  readonly capabilities: () => CapabilityStatus;
  /** 「去市场」入口 */
  readonly onOpenMarket: () => void;
  /** 「申请接入」入口：不在桌面端写入，只提示联系管理员 */
  readonly onRequestAccess: () => void;
  /** 仅开发构建允许填写 apiKey；生产构建不渲染该输入 */
  readonly devBuild?: boolean;
  /** 「检查更新」入口：更新能力缺失时不渲染该卡片 */
  readonly onCheckUpdate?: () => void;
}

export interface SettingsView {
  readonly element: HTMLElement;
  update(state: { readonly toast: string | null; readonly error: string | null }): void;
  /** 市场状态变化后重取能力快照，避免展示过期的安装数 */
  refreshCapabilities(): void;
}

/**
 * 默认表单必须与主进程内置预设一致（endpointId/baseUrl/model），
 * 避免 UI 出现空白 baseUrl，也避免同一端点长出两条记录。
 */
export const DEFAULT_SETTINGS_FORM: SettingsForm = {
  endpointId: 'deepseek',
  label: 'DeepSeek Chat',
  provider: 'deepseek',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  apiKey: '',
  contextWindowLimit: 65_536,
  maxOutputTokens: 8_192,
  enabled: true,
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
  initialForm: SettingsForm,
  initialPreferences: UiPreferences,
): SettingsView {
  const element = el('section', {
    className: 'pc-settings',
    attrs: { 'aria-label': t('settings.title') },
  });
  const header = el('header', { className: 'pc-pagehead' });
  const titles = el('div', {});
  // S-01：页头只留标题，分区说明由各分区标题承担
  titles.append(el('h1', { className: 'pc-pagehead__title', text: t('settings.title') }));
  header.append(titles);

  const form = el('form', {
    className: 'pc-settings__form',
    attrs: { id: 'pc-settings-form', novalidate: 'true' },
  });
  const status = el('div', { className: 'pc-settings__status', attrs: { role: 'status' } });
  const modelCard = card(t('settings.model'), '');

  const state = { form: { ...initialForm }, preferences: { ...initialPreferences }, saving: false };

  // 已授权端点：只读列表 + 单选；用户不能在桌面端新建或改端点地址
  const endpointList = el('div', {
    className: 'pc-field pc-endpointlist',
    attrs: { role: 'radiogroup', 'aria-label': t('settings.endpoints') },
  });
  const endpointEmpty = el('p', {
    className: 'pc-settings__local',
    text: t('settings.endpoints.empty'),
  });
  endpointEmpty.hidden = state.form.endpoints.length > 0;
  endpointList.hidden = state.form.endpoints.length === 0;
  for (const endpoint of state.form.endpoints) {
    const id = `pc-endpoint-${endpoint.endpointId}`;
    const row = el('label', { className: 'pc-radio', attrs: { for: id } });
    const input = el('input', {
      attrs: { id, type: 'radio', name: 'endpoint', value: endpoint.endpointId },
    });
    input.checked = endpoint.endpointId === state.form.endpointId;
    input.addEventListener('change', () => {
      selectEndpoint(endpoint);
    });
    row.append(input, el('span', { text: `${endpoint.label} · ${endpoint.model}` }));
    endpointList.appendChild(row);
  }

  const summary = el('div', { className: 'pc-fieldgrid' });
  const baseUrl = readonlyRow(t('settings.baseurl'), state.form.baseUrl);
  const modelName = readonlyRow(t('settings.modelname'), state.form.model);
  const ctx = readonlyRow(t('settings.ctx'), String(state.form.contextWindowLimit));
  const keyRef = el('p', { className: 'pc-settings__keyref' });
  summary.append(baseUrl.wrap, modelName.wrap, ctx.wrap);

  // 连通状态来自真实探测：初始未检测，不做任何假装
  const probeStatus = el('p', { className: 'pc-settings__local', text: t('settings.probe.idle') });
  const probe = button(t('settings.probe'), { variant: 'secondary' });
  probe.addEventListener('click', () => {
    void runProbe();
  });
  const requestAccess = button(t('settings.requestAccess'), { variant: 'secondary' });
  requestAccess.addEventListener('click', () => handlers.onRequestAccess());

  // apiKey 只在开发构建出现，并明确标注；生产构建不渲染该输入
  let apiKeyField: Field | null = null;
  if (handlers.devBuild === true) {
    apiKeyField = textField(
      'apiKey',
      t('settings.apikey'),
      '',
      t('settings.apikey.placeholder'),
      'password',
    );
    const hint = el('small', { className: 'pc-settings-hint', text: t('settings.apikey.hint') });
    apiKeyField.wrap.appendChild(hint);
  }

  modelCard.body.append(
    endpointList,
    endpointEmpty,
    summary,
    keyRef,
    probe,
    probeStatus,
    requestAccess,
  );
  if (apiKeyField !== null) modelCard.body.appendChild(apiKeyField.wrap);
  const modelSubmit = button(t('settings.save'), { variant: 'primary' });
  modelSubmit.addEventListener('click', () => {
    form.requestSubmit();
  });
  modelCard.element.appendChild(modelSubmit);

  // 能力状态：只读观察真实市场数据，不再提供任何「看起来能开关」的控件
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

  const appearanceCard = card(t('settings.appearance'), '');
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
  // S-07：偏好只保存在本机是隐性事实，改由底部 toast 提示，不再常驻一行说明

  /** 更新入口始终在设置页可用；点击后由浮层/静默标记呈现宿主状态 */
  const updateCard = card(t('update.settings.title'), t('update.settings.note'));
  const updateStatus = el('p', { className: 'pc-settings__local' });
  const checkUpdate = button(t('update.settings.check'), { variant: 'secondary' });
  checkUpdate.addEventListener('click', () => {
    handlers.onCheckUpdate?.();
    updateStatus.textContent = t('update.settings.checking');
    updateStatus.classList.add('pc-settings__local--saved');
    // 检查结果由浮层/静默标记呈现；这里只做短时反馈，避免文案常驻
    window.setTimeout(() => {
      updateStatus.textContent = '';
      updateStatus.classList.remove('pc-settings__local--saved');
    }, 10_000);
  });
  updateCard.body.append(checkUpdate, updateStatus);

  form.append(modelCard.element, capabilityCard.element, appearanceCard.element);
  if (handlers.onCheckUpdate !== undefined) form.appendChild(updateCard.element);
  form.appendChild(status);
  element.append(header, form);
  keyRef.hidden = state.form.keyRef === null;
  renderKeyRef();
  refreshCapabilities();

  function selectedEndpoint(): SettingsEndpoint | null {
    return state.form.endpoints.find((item) => item.endpointId === state.form.endpointId) ?? null;
  }

  /** 选择端点只更新本地表单镜像，保存时才写回设置记录 */
  function selectEndpoint(endpoint: SettingsEndpoint): void {
    state.form = {
      ...state.form,
      endpointId: endpoint.endpointId,
      label: endpoint.label,
      provider: endpoint.provider,
      baseUrl: endpoint.baseUrl,
      model: endpoint.model,
      contextWindowLimit: endpoint.contextWindowLimit,
      keyRef: endpoint.keyRef,
    };
    baseUrl.value.textContent = endpoint.baseUrl;
    modelName.value.textContent = endpoint.model;
    ctx.value.textContent = String(endpoint.contextWindowLimit);
    renderKeyRef();
    probeStatus.textContent = t('settings.probe.idle');
  }

  function renderKeyRef(): void {
    keyRef.textContent =
      state.form.keyRef === null ? '' : t('settings.keyref', { ref: state.form.keyRef });
    keyRef.hidden = state.form.keyRef === null;
  }

  async function runProbe(): Promise<void> {
    const endpoint = selectedEndpoint();
    if (endpoint === null) {
      probeStatus.textContent = t('settings.probe.noEndpoint');
      return;
    }
    probe.disabled = true;
    probeStatus.textContent = t('settings.probe.running');
    try {
      const result = await handlers.onProbe(endpoint.endpointId);
      probeStatus.textContent = result.ok
        ? t('settings.probe.ok')
        : t('settings.probe.fail', { message: result.message });
    } catch (error) {
      probeStatus.textContent = t('settings.probe.fail', {
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      probe.disabled = false;
    }
  }

  /** 能力状态来自真实市场通道；不可用时照实说明，不显示假状态 */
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

  function readForm(): SettingsForm {
    return {
      ...state.form,
      apiKey: apiKeyField?.input.value ?? '',
      endpoints: state.form.endpoints,
    };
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

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (state.saving) return;
    state.saving = true;
    modelSubmit.disabled = true;
    status.textContent = t('settings.saving');
    const current = readForm();
    void handlers.onSave(current).then((result) => {
      state.saving = false;
      modelSubmit.disabled = false;
      if (!result.ok) {
        status.textContent = `${t('error.title')} · ${result.error.message}（${result.error.code}）`;
        status.className = 'pc-settings__status pc-settings__status--error';
        return;
      }
      state.form = { ...current, apiKey: '', keyRef: result.value.keyRef };
      if (apiKeyField !== null) apiKeyField.input.value = '';
      renderKeyRef();
      status.textContent = t('settings.saved');
      status.className = 'pc-settings__status pc-settings__status--ok';
    });
  });

  return {
    element,
    update(state2): void {
      if (state2.error !== null) {
        status.textContent = state2.error;
        status.className = 'pc-settings__status pc-settings__status--error';
      }
      if (state2.toast !== null) {
        status.textContent = state2.toast;
        status.className = 'pc-settings__status pc-settings__status--ok';
      }
      // 进入设置页时刷新只读能力状态
      refreshCapabilities();
    },
    refreshCapabilities,
  };
}

function card(title: string, note: string): { element: HTMLElement; body: HTMLElement } {
  const element = el('section', { className: 'pc-card' });
  const head = el('div', { className: 'pc-card__head' });
  head.append(icon('settings'), el('h2', { text: title }));
  const body = el('div', { className: 'pc-card__body' });
  element.append(head);
  if (note !== '') element.appendChild(el('p', { className: 'pc-card__note', text: note }));
  element.appendChild(body);
  return { element, body };
}

interface Field {
  readonly wrap: HTMLElement;
  readonly input: HTMLInputElement;
}

function textField(
  id: string,
  labelText: string,
  value: string,
  placeholder: string,
  type = 'text',
): Field {
  const wrap = el('div', { className: 'pc-field' });
  const label = el('label', {
    className: 'pc-field__label',
    text: labelText,
    attrs: { for: `pc-${id}` },
  });
  const input = el('input', {
    className: 'pc-field__input',
    attrs: { id: `pc-${id}`, type, placeholder, value, spellcheck: 'false', autocomplete: 'off' },
  });
  wrap.append(label, input);
  return { wrap, input };
}

/** 只读字段：用文本而非禁用的输入框，避免被误认为可编辑 */
function readonlyRow(labelText: string, value: string): { wrap: HTMLElement; value: HTMLElement } {
  const wrap = el('div', { className: 'pc-field' });
  const label = el('span', { className: 'pc-field__label', text: labelText });
  const text = el('p', { className: 'pc-settings__local', text: value });
  wrap.append(label, text);
  return { wrap, value: text };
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

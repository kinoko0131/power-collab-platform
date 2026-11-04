/**
 * PG-SETTINGS：模型接入（DeepSeek / 私有化端点）、插件与 Skills 开关、主题与动效。
 * 模型字段走既有 settings.get/save 通道；插件宿主管道尚未由 K1 提供，
 * 开关只保存本机偏好并在界面明确标注，不伪装成已生效。
 *
 * 作者：Sam（@sam）
 */
import { t } from '../i18n.js';
import type { GatewayResult } from '../types.js';
import { button, el, icon } from './primitives.js';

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
  /** 「检查更新」入口：返回要展示的结果文案（空串表示有更新、交给浮层）；能力缺失时不渲染该卡片 */
  readonly onCheckUpdate?: () => Promise<string | null>;
}

export interface SettingsView {
  readonly element: HTMLElement;
  update(state: { readonly toast: string | null; readonly error: string | null }): void;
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
  // S-02：模型分区不再挂说明文案
  const modelCard = card(t('settings.model'), '');
  const fields = el('div', { className: 'pc-fieldgrid' });

  const state = { form: { ...initialForm }, preferences: { ...initialPreferences }, saving: false };

  const provider = select(
    'provider',
    t('settings.provider'),
    [
      ['deepseek', 'DeepSeek'],
      ['openai-compatible', 'OpenAI 兼容 / 私有化'],
    ],
    state.form.provider,
  );
  const endpoint = textField(
    'endpointId',
    t('settings.endpoint'),
    state.form.endpointId,
    'deepseek',
  );
  const label = textField('label', '名称', state.form.label, 'DeepSeek Chat');
  const baseUrl = textField(
    'baseUrl',
    t('settings.baseurl'),
    state.form.baseUrl,
    'https://api.deepseek.com',
  );
  // M1：baseUrl 不允许自由填写（防止数据外流），只读展示部署注入值或开发态云端默认值
  baseUrl.input.readOnly = true;
  baseUrl.input.setAttribute('aria-describedby', 'pc-baseurl-hint');
  // S-03：策略说明收进字段右侧 info 图标的 tooltip，读屏仍可访问
  const baseUrlHint = el('span', {
    className: 'pc-field__info',
    text: 'ⓘ',
    attrs: {
      id: 'pc-baseurl-hint',
      title: t('settings.baseurlLocked'),
      'aria-label': t('settings.baseurlLocked'),
      role: 'note',
    },
  });
  baseUrl.wrap.appendChild(baseUrlHint);
  const model = textField('model', t('settings.modelname'), state.form.model, 'deepseek-chat');
  // 内置两个官方模型作为建议项：既便于选择，也允许自定义端点手填模型名
  const modelOptions = el('datalist', { attrs: { id: 'pc-model-options' } });
  for (const id of ['deepseek-chat', 'deepseek-reasoner']) {
    modelOptions.appendChild(el('option', { attrs: { value: id } }));
  }
  model.input.setAttribute('list', 'pc-model-options');
  const apiKey = textField(
    'apiKey',
    t('settings.apikey'),
    '',
    t('settings.apikey.placeholder'),
    'password',
  );
  const ctx = numberField('contextWindowLimit', t('settings.ctx'), state.form.contextWindowLimit);
  const enabled = checkbox('enabled', t('settings.enabled'), state.form.enabled);
  // S-01：密钥存储事实放在密钥字段下，替代原页头说明
  const apiKeyHint = el('small', {
    className: 'pc-settings-hint',
    text: t('settings.apikey.hint'),
  });
  apiKey.wrap.appendChild(apiKeyHint);
  fields.append(
    provider.wrap,
    endpoint.wrap,
    label.wrap,
    baseUrl.wrap,
    model.wrap,
    modelOptions,
    apiKey.wrap,
    ctx.wrap,
    enabled.wrap,
  );
  const keyRef = el('p', { className: 'pc-settings__keyref' });
  modelCard.body.append(fields, keyRef);
  const modelSubmit = button(t('settings.save'), { variant: 'primary' });
  modelSubmit.addEventListener('click', () => {
    form.requestSubmit();
  });
  modelCard.element.appendChild(modelSubmit);

  // S-04：能力分区不再挂说明文案
  const capabilityCard = card(t('settings.capabilities'), '');
  // S-05 / S-06：开关行只留标题，能力范围不再逐条描述
  const pluginToggle = switchRow('plugins', t('settings.plugin'), state.preferences.plugins);
  const skillsToggle = switchRow('skills', t('settings.skills'), state.preferences.skills);
  capabilityCard.body.append(pluginToggle.wrap, skillsToggle.wrap);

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

  /** 更新入口始终在设置页可用；检查结果来自宿主真实状态，不保留「假 loading」 */
  const updateCard = card(t('update.settings.title'));
  const updateStatus = el('p', { className: 'pc-settings__local' });
  const checkUpdate = button(t('update.settings.check'), { variant: 'secondary' });
  let clearTimer: number | null = null;
  const renderCheckResult = (text: string | null): void => {
    updateStatus.textContent = text ?? '';
    if (clearTimer !== null) window.clearTimeout(clearTimer);
    // 结果短时展示；有更新时文案为空，由「更新就绪」浮层承担提示
    clearTimer = window.setTimeout(() => {
      updateStatus.textContent = '';
      updateStatus.classList.remove('pc-settings__local--saved');
    }, 10_000);
  };
  checkUpdate.addEventListener('click', () => {
    const handler = handlers.onCheckUpdate;
    if (handler === undefined) return;
    updateStatus.textContent = t('update.settings.checking');
    updateStatus.classList.add('pc-settings__local--saved');
    void handler()
      .then(renderCheckResult)
      .catch(() =>
        renderCheckResult(t('update.settings.failed', { message: t('update.settings.retry') })),
      );
  });
  updateCard.body.append(checkUpdate, updateStatus);

  form.append(modelCard.element, capabilityCard.element, appearanceCard.element);
  if (handlers.onCheckUpdate !== undefined) form.appendChild(updateCard.element);
  form.appendChild(status);
  element.append(header, form);
  keyRef.hidden = state.form.keyRef === null;

  function readForm(): SettingsForm {
    return {
      endpointId: endpoint.input.value.trim(),
      label: label.input.value.trim(),
      provider: provider.input.value === 'openai-compatible' ? 'openai-compatible' : 'deepseek',
      baseUrl: baseUrl.input.value.trim(),
      model: model.input.value.trim(),
      apiKey: apiKey.input.value,
      contextWindowLimit: Number(ctx.input.value),
      maxOutputTokens: state.form.maxOutputTokens,
      enabled: enabled.input.checked,
      keyRef: state.form.keyRef,
    };
  }

  function syncPreferences(): void {
    const next: UiPreferences = {
      plugins: pluginToggle.input.checked,
      skills: skillsToggle.input.checked,
      theme: theme.inputs[0]?.checked === true ? 'light' : 'dark',
      motion: motion.input.value === 'reduced' ? 'reduced' : 'full',
    };
    state.preferences = next;
    handlers.onPreferences(next);
  }

  pluginToggle.input.addEventListener('change', syncPreferences);
  skillsToggle.input.addEventListener('change', syncPreferences);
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
      apiKey.input.value = '';
      keyRef.textContent =
        result.value.keyRef === null ? '' : t('settings.keyref', { ref: result.value.keyRef });
      keyRef.hidden = result.value.keyRef === null;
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
    },
  };
}

function card(title: string, note = ''): { element: HTMLElement; body: HTMLElement } {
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

function numberField(id: string, labelText: string, value: number): Field {
  const field = textField(id, labelText, String(value), '65536', 'number');
  field.input.min = '1';
  return field;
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

function checkbox(
  id: string,
  labelText: string,
  checked: boolean,
): { wrap: HTMLElement; input: HTMLInputElement } {
  const wrap = el('div', { className: 'pc-field pc-field--check' });
  const input = el('input', {
    className: 'pc-checkbox',
    attrs: { id: `pc-${id}`, type: 'checkbox' },
  });
  input.checked = checked;
  wrap.append(
    input,
    el('label', { className: 'pc-field__label', text: labelText, attrs: { for: `pc-${id}` } }),
  );
  return { wrap, input };
}

interface SwitchField {
  readonly wrap: HTMLElement;
  readonly input: HTMLInputElement;
}

function switchRow(id: string, title: string, checked: boolean): SwitchField {
  const wrap = el('div', { className: 'pc-switchrow' });
  const text = el('div', {});
  text.append(el('strong', { text: title }));
  const input = el('input', {
    className: 'pc-switch',
    attrs: { id: `pc-${id}`, type: 'checkbox', role: 'switch' },
  });
  input.checked = checked;
  wrap.append(text, input);
  wrap.addEventListener('click', (event) => {
    if (event.target !== input) input.click();
  });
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

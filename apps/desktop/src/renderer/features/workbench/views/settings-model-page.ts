/**
 * PG-SETTINGS › 模型页：预置模型只读清单 + 自定义模型（BYO）增删改与真实连通性测试。
 *
 * 每个控件都有真实执行点：
 * - 预置行「设为当前」→ `settings.set`（预置 ∪ 用户的校验源）
 * - 添加/保存 → `model.save`（verify:true，一次真实请求，失败不落盘）
 * - 删除 → `model.remove`（返回回落端点，界面原样展示）
 * - 已保存项「测试连通」→ `model.chat` 最小请求
 * - 无许可时「添加模型」置灰，只有唯一「如何申请」入口，不弹必然失败的窗
 *
 * 作者：Sam（@sam）
 */
import type { AccountView, ModelRemoveResult, ModelSaveResult } from '@aster/contracts';
import { t } from '../i18n.js';
import type { GatewayResult } from '../types.js';
import type { CustomModelPayload, ModelCatalogItem } from '../settings-client.js';
import { button, el } from './primitives.js';

/**
 * 构建期注入：仅开发构建为 true。
 * 模块级声明让 node / renderer 两套 tsconfig 都能看见（env.d.ts 只被 renderer 配置加载），
 * 保持构建期字面量替换语义，不做运行时猜测。
 */
declare const __ASTER_DEV_BUILD__: boolean;

export interface ProbeResult {
  readonly ok: boolean;
  readonly message: string;
}

export interface ModelPageHandlers {
  readonly catalog: () => Promise<GatewayResult<readonly ModelCatalogItem[]>>;
  /** 许可来源：与账号页同一次 `account.get` 读取 */
  readonly licenses: () => Promise<GatewayResult<AccountView>>;
  readonly save: (payload: CustomModelPayload) => Promise<GatewayResult<ModelSaveResult>>;
  readonly remove: (endpointId: string) => Promise<GatewayResult<ModelRemoveResult>>;
  /** 已保存项走 model.chat 的最小请求 */
  readonly probe: (endpointId: string) => Promise<ProbeResult>;
  readonly select: (
    endpointId: string,
  ) => Promise<GatewayResult<{ readonly keyRef: string | null }>>;
  readonly onRequestAccess: () => void;
  /** 仅影响提示文案等体验项；能否填写密钥由端点来源 + 许可决定 */
  readonly devBuild?: boolean;
}

export interface ModelPage {
  readonly element: HTMLElement;
  activate(): void;
  search(query: string): void;
}

export interface LicenseGate {
  readonly allowed: boolean;
  readonly reason: string | null;
  readonly loaded: boolean;
}

/** 端点来源：预置端点由管理员发放，用户端点是自带地址与密钥 */
export type EndpointSource = 'preset' | 'user';

/**
 * 密钥收集判据（唯一判据）：只有「用户自带端点 + 许可放行」才渲染密钥输入。
 * 预置端点的密钥由组织提供，界面不收集；构建档位不参与该判定。
 */
export function allowsSecretEntry(source: EndpointSource, gate: LicenseGate): boolean {
  return source === 'user' && gate.allowed;
}

/** 许可判定：同键 deny 优先；没有 allow 即拒绝（fail-closed） */
export function evaluateLicense(view: AccountView): LicenseGate {
  const entries = view.licenses.filter(
    (item) => item.resourceType === 'model.custom' && item.resourceId === 'byo',
  );
  const denied = entries.find((item) => item.effect === 'deny');
  if (denied !== undefined) {
    return {
      allowed: false,
      reason: denied.reason ?? t('settings.model.license.denied'),
      loaded: true,
    };
  }
  if (!entries.some((item) => item.effect === 'allow')) {
    return { allowed: false, reason: t('settings.model.license.notGranted'), loaded: true };
  }
  return { allowed: true, reason: null, loaded: true };
}

/** 前端超时兜底：主进程 20s 超时之外再兜一层，界面绝不长时间停在「检测中」 */
const SAVE_TIMEOUT_MS = 25_000;

function numberOrNull(value: string): number | null {
  if (value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

function field(
  id: string,
  labelText: string,
  options: { readonly type?: string; readonly value?: string; readonly placeholder?: string } = {},
): { readonly wrap: HTMLElement; readonly input: HTMLInputElement } {
  const wrap = el('div', { className: 'pc-field' });
  const label = el('label', {
    className: 'pc-field__label',
    text: labelText,
    attrs: { for: `pc-model-${id}` },
  });
  const input = el('input', {
    className: 'pc-field__input',
    attrs: {
      id: `pc-model-${id}`,
      type: options.type ?? 'text',
      ...(options.value === undefined ? {} : { value: options.value }),
      ...(options.placeholder === undefined ? {} : { placeholder: options.placeholder }),
      spellcheck: 'false',
      autocomplete: 'off',
    },
  });
  wrap.append(label, input);
  return { wrap, input };
}

export function createModelPage(handlers: ModelPageHandlers): ModelPage {
  // 档位只用于提示文案：密钥入口的真实判据是「端点来源 + 许可」
  // 构建期常量被替换为字面量 true/false，测试环境未注入时按生产档处理
  const devBuild =
    handlers.devBuild ?? (typeof __ASTER_DEV_BUILD__ === 'boolean' ? __ASTER_DEV_BUILD__ : false);
  const element = el('section', {
    className: 'pc-page pc-model-page',
    attrs: { 'aria-label': t('settings.model.title') },
  });
  const title = el('h2', { className: 'pc-page__title', text: t('settings.model.title') });
  const status = el('p', { className: 'pc-settings__status', attrs: { role: 'status' } });

  const presetCard = el('section', { className: 'pc-card' });
  presetCard.dataset['searchable'] = '1';
  const presetHead = el('div', { className: 'pc-card__head' });
  presetHead.append(el('h3', { text: t('settings.model.preset') }));
  const presetBody = el('div', { className: 'pc-card__body' });
  // 预置端点只读说明：密钥由组织发放，界面不收集明文
  const presetKeyNote = el('p', {
    className: 'pc-settings__local',
    text: t('settings.model.apiKey.orgManaged'),
    attrs: { id: 'pc-model-preset-key-note' },
  });
  presetCard.append(presetHead, presetBody, presetKeyNote);

  const customCard = el('section', { className: 'pc-card' });
  customCard.dataset['searchable'] = '1';
  const customHead = el('div', { className: 'pc-card__head' });
  customHead.append(el('h3', { text: t('settings.model.custom') }));
  const addButton = button(t('settings.model.add'), { variant: 'primary', size: 'sm' });
  addButton.id = 'pc-model-add';
  addButton.disabled = true;
  customHead.append(addButton);
  const customBody = el('div', { className: 'pc-card__body' });
  const requestAccess = button(t('settings.model.howToApply'), {
    variant: 'secondary',
    size: 'sm',
  });
  requestAccess.id = 'pc-model-request-access';
  requestAccess.addEventListener('click', () => handlers.onRequestAccess());
  const gateNote = el('p', {
    className: 'pc-settings__local',
    attrs: { id: 'pc-model-gate-note' },
  });
  customCard.append(customHead, customBody, gateNote, requestAccess);

  const formHost = el('div', { className: 'pc-model-form' });
  formHost.hidden = true;

  element.append(title, status, presetCard, customCard, formHost);

  let catalog: readonly ModelCatalogItem[] = [];
  let gate: LicenseGate = { allowed: false, reason: null, loaded: false };
  let loaded = false;
  let loading = false;
  let editing: ModelCatalogItem | null = null;

  // ── 表单 ────────────────────────────────────────────────
  const form = el('form', { className: 'pc-model-form__fields', attrs: { novalidate: 'true' } });
  const nameField = field('name', t('settings.model.displayName'), {
    placeholder: t('settings.model.displayName.placeholder'),
  });
  nameField.input.maxLength = 64;
  const modelField = field('id', t('settings.model.modelId'), {
    placeholder: t('settings.model.modelId.placeholder'),
  });
  const formatRow = el('div', { className: 'pc-field' });
  formatRow.append(
    el('span', { className: 'pc-field__label', text: t('settings.model.apiFormat') }),
    el('p', { className: 'pc-settings__local', text: 'OpenAI Chat Completions' }),
  );
  const urlField = field('baseurl', t('settings.model.baseUrl'), {
    placeholder: 'https://llm.example.internal/v1',
  });
  const fullUrlRow = el('label', { className: 'pc-radio pc-model-form__toggle' });
  const fullUrlInput = el('input', { attrs: { type: 'checkbox' } });
  fullUrlRow.append(fullUrlInput, el('span', { text: t('settings.model.fullUrl') }));
  const ctxField = field('ctx', t('settings.model.contextWindow'), {
    type: 'number',
    placeholder: '32768',
  });
  const outField = field('out', t('settings.model.maxOutput'), {
    type: 'number',
    placeholder: '2048',
  });
  const keyField = field('apikey', t('settings.model.apiKey'), {
    type: 'password',
    placeholder: t('settings.model.apiKey.placeholder'),
  });
  const keyToggle = button(t('settings.model.apiKey.show'), { variant: 'secondary', size: 'sm' });
  keyToggle.addEventListener('click', () => {
    const showing = keyField.input.type === 'password';
    keyField.input.type = showing ? 'text' : 'password';
    keyToggle.textContent = showing
      ? t('settings.model.apiKey.hide')
      : t('settings.model.apiKey.show');
  });
  const keyRow = el('div', { className: 'pc-model-form__key' });
  keyRow.append(keyField.wrap, keyToggle);

  const hint = el('p', {
    className: 'pc-settings__local',
    text: devBuild
      ? `${t('settings.model.verifyHint')} ${t('settings.model.verifyHint.dev')}`
      : t('settings.model.verifyHint'),
    attrs: { id: 'pc-model-verify-hint' },
  });
  const formStatus = el('p', { className: 'pc-settings__status', attrs: { role: 'status' } });
  const resetButton = button(t('settings.model.reset'), { variant: 'secondary' });
  const submitButton = button(t('settings.model.add'), { variant: 'primary' });
  // 表单提交走 form 的 submit 事件：按钮必须是 submit 型，否则点击不会触发表单提交
  submitButton.type = 'submit';
  const cancelButton = button(t('settings.model.cancel'), { variant: 'secondary' });
  const actions = el('div', { className: 'pc-model-form__actions' });
  actions.append(resetButton, cancelButton, submitButton);
  // 密钥行初始不入 DOM，由 syncSecretRow 按「端点来源 + 许可」挂载
  form.append(
    nameField.wrap,
    modelField.wrap,
    formatRow,
    urlField.wrap,
    fullUrlRow,
    ctxField.wrap,
    outField.wrap,
    hint,
    formStatus,
    actions,
  );
  formHost.append(form);

  let secretRowAttached = false;

  /** 单一判据挂载/摘除密钥行：用户端点 + 许可放行才收集明文密钥 */
  function syncSecretRow(): void {
    const show = allowsSecretEntry('user', gate);
    if (show && !secretRowAttached) {
      form.insertBefore(keyRow, hint);
      secretRowAttached = true;
    } else if (!show && secretRowAttached) {
      keyRow.remove();
      secretRowAttached = false;
    }
  }

  // ── 数据加载 ────────────────────────────────────────────
  async function refresh(): Promise<void> {
    if (loading) return;
    loading = true;
    const result = await handlers.catalog();
    const licenseResult = await handlers.licenses();
    loading = false;
    if (!result.ok) {
      status.textContent = `${t('settings.model.loadFailed')} · ${result.error.code}`;
      status.className = 'pc-settings__status pc-settings__status--error';
      return;
    }
    catalog = result.value;
    if (licenseResult.ok) {
      gate = evaluateLicense(licenseResult.value);
    } else {
      // 账户读取失败时按未授权处理，避免「点了必然失败」
      gate = {
        allowed: false,
        reason: t('settings.model.license.unavailable'),
        loaded: true,
      };
    }
    renderPreset();
    renderCustom();
    applyGate();
  }

  function renderPreset(): void {
    presetBody.replaceChildren();
    const presets = catalog.filter((item) => item.source !== 'user');
    if (presets.length === 0) {
      presetBody.append(
        el('p', { className: 'pc-settings__local', text: t('settings.model.preset.empty') }),
      );
      return;
    }
    for (const item of presets) {
      const row = el('div', { className: 'pc-model-row' });
      row.dataset['searchable'] = '1';
      const main = el('div', { className: 'pc-model-row__main' });
      const heading = el('strong', { text: item.displayName });
      if (item.isDefault) {
        heading.append(el('span', { className: 'pc-tag', text: t('settings.model.inUse') }));
      }
      main.append(
        heading,
        el('span', {
          className: 'pc-model-row__meta',
          text: `${item.model} · ${t('settings.model.source.preset')} · ${t('settings.model.contextLabel')} ${item.contextWindowLimit === null ? t('settings.model.unknown') : String(item.contextWindowLimit)}`,
        }),
      );
      const actions = el('div', { className: 'pc-model-row__actions' });
      const use = button(item.isDefault ? t('settings.model.inUse') : t('settings.model.use'), {
        variant: 'secondary',
        size: 'sm',
      });
      use.disabled = item.isDefault;
      use.addEventListener('click', () => {
        void selectModel(item.id, use);
      });
      actions.append(use);
      row.append(main, actions);
      presetBody.append(row);
    }
  }

  function renderCustom(): void {
    customBody.replaceChildren();
    const custom = catalog.filter((item) => item.source === 'user');
    if (custom.length === 0) {
      customBody.append(
        el('p', { className: 'pc-settings__local', text: t('settings.model.custom.empty') }),
      );
      return;
    }
    for (const item of custom) {
      const row = el('div', { className: 'pc-model-row' });
      row.dataset['searchable'] = '1';
      const main = el('div', { className: 'pc-model-row__main' });
      const heading = el('strong', { text: item.displayName });
      if (item.isDefault) {
        heading.append(el('span', { className: 'pc-tag', text: t('settings.model.inUse') }));
      }
      main.append(
        heading,
        el('span', {
          className: 'pc-model-row__meta',
          text: `${item.model} · ${t('settings.model.source.user')} · ${t('settings.model.keyState')} ${item.keyState === 'set' ? t('settings.model.keyState.set') : t('settings.model.keyState.none')}`,
        }),
      );
      const actions = el('div', { className: 'pc-model-row__actions' });
      const test = button(t('settings.model.probe'), { variant: 'secondary', size: 'sm' });
      const edit = button(t('settings.model.edit'), { variant: 'secondary', size: 'sm' });
      const remove = button(t('settings.model.remove'), { variant: 'secondary', size: 'sm' });
      test.addEventListener('click', () => void probeModel(item.id, test));
      edit.addEventListener('click', () => openForm(item));
      remove.addEventListener('click', () => void removeModel(item.id, remove));
      actions.append(test, edit, remove);
      row.append(main, actions);
      customBody.append(row);
    }
  }

  function applyGate(): void {
    addButton.disabled = !gate.allowed || !gate.loaded;
    requestAccess.hidden = gate.allowed;
    gateNote.textContent = gate.allowed ? '' : (gate.reason ?? '');
    gateNote.hidden = gate.allowed;
    gateNote.dataset['searchable'] = gate.allowed ? '' : '1';
    syncSecretRow();
  }

  async function selectModel(endpointId: string, control: HTMLButtonElement): Promise<void> {
    control.disabled = true;
    const result = await handlers.select(endpointId);
    control.disabled = false;
    if (!result.ok) {
      status.textContent = `${t('settings.model.selectFailed')} · ${result.error.code}`;
      status.className = 'pc-settings__status pc-settings__status--error';
      return;
    }
    status.textContent = t('settings.model.selected');
    status.className = 'pc-settings__status pc-settings__status--ok';
    await refresh();
  }

  async function probeModel(endpointId: string, control: HTMLButtonElement): Promise<void> {
    control.disabled = true;
    status.textContent = t('settings.model.probing');
    status.className = 'pc-settings__status';
    try {
      const result = await handlers.probe(endpointId);
      status.textContent = result.ok
        ? t('settings.model.probe.ok')
        : t('settings.model.probe.fail', { message: result.message });
      status.className = `pc-settings__status ${result.ok ? 'pc-settings__status--ok' : 'pc-settings__status--error'}`;
    } catch (error) {
      status.textContent = t('settings.model.probe.fail', {
        message: error instanceof Error ? error.message : String(error),
      });
      status.className = 'pc-settings__status pc-settings__status--error';
    } finally {
      control.disabled = false;
    }
  }

  async function removeModel(endpointId: string, control: HTMLButtonElement): Promise<void> {
    control.disabled = true;
    const result = await handlers.remove(endpointId);
    control.disabled = false;
    if (!result.ok) {
      status.textContent = `${t('settings.model.removeFailed')} · ${result.error.code} · ${result.error.message}`;
      status.className = 'pc-settings__status pc-settings__status--error';
      return;
    }
    const selected = result.value.selected;
    status.textContent =
      selected.changed && selected.endpointId !== null
        ? t('settings.model.removedFallback', { id: selected.endpointId })
        : t('settings.model.removed');
    status.className = 'pc-settings__status pc-settings__status--ok';
    await refresh();
  }

  function openForm(item: ModelCatalogItem | null): void {
    if (!gate.allowed) return;
    editing = item;
    formHost.hidden = false;
    formStatus.textContent = '';
    formStatus.className = 'pc-settings__status';
    syncSecretRow();
    nameField.input.value = item === null ? '' : item.displayName;
    modelField.input.value = item === null ? '' : item.model;
    // 自定义模型的地址由服务端回显；预置端点不回显地址
    urlField.input.value = item?.baseUrl ?? '';
    fullUrlInput.checked = item?.fullUrl === true;
    ctxField.input.value =
      item?.contextWindowLimit === null ? '' : String(item?.contextWindowLimit ?? '');
    outField.input.value = '';
    keyField.input.value = '';
    keyField.input.type = 'password';
    keyToggle.textContent = t('settings.model.apiKey.show');
    submitButton.textContent = item === null ? t('settings.model.add') : t('settings.model.save');
    nameField.input.focus();
  }

  function closeForm(): void {
    formHost.hidden = true;
    editing = null;
    form.reset();
  }

  resetButton.addEventListener('click', () => {
    const target = editing;
    openForm(target);
  });
  cancelButton.addEventListener('click', () => closeForm());
  addButton.addEventListener('click', () => openForm(null));

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void submit();
  });

  async function submit(): Promise<void> {
    if (submitButton.disabled) return;
    const label = nameField.input.value.trim();
    const modelId = modelField.input.value.trim();
    const baseUrl = urlField.input.value.trim();
    if (modelId === '') {
      formStatus.textContent = t('settings.model.requireModelId');
      formStatus.className = 'pc-settings__status pc-settings__status--error';
      return;
    }
    if (editing === null && baseUrl === '') {
      formStatus.textContent = t('settings.model.requireBaseUrl');
      formStatus.className = 'pc-settings__status pc-settings__status--error';
      return;
    }
    if (allowsSecretEntry('user', gate) && editing === null && keyField.input.value.length === 0) {
      formStatus.textContent = t('settings.model.requireApiKey');
      formStatus.className = 'pc-settings__status pc-settings__status--error';
      return;
    }
    const payload: CustomModelPayload = {
      mode: editing === null ? 'create' : 'update',
      ...(editing === null ? {} : { endpointId: editing.id }),
      label: label === '' ? modelId : label,
      baseUrl,
      fullUrl: fullUrlInput.checked,
      model: modelId,
      contextWindowLimit: numberOrNull(ctxField.input.value),
      maxOutputTokens: numberOrNull(outField.input.value),
      // 无密钥入口时不提交该字段（client 只在非空时带入）
      apiKey: allowsSecretEntry('user', gate) ? keyField.input.value : '',
    };
    submitButton.disabled = true;
    resetButton.disabled = true;
    formStatus.textContent = t('settings.model.verifying');
    formStatus.className = 'pc-settings__status';
    try {
      const result = await Promise.race([
        handlers.save(payload),
        new Promise<never>((_resolve, reject) => {
          window.setTimeout(() => reject(new Error('timeout')), SAVE_TIMEOUT_MS);
        }),
      ]);
      if (!result.ok) {
        formStatus.textContent = `${result.error.code} · ${result.error.message}`;
        formStatus.className = 'pc-settings__status pc-settings__status--error';
        return;
      }
      formStatus.textContent = t('settings.model.savedVerified');
      formStatus.className = 'pc-settings__status pc-settings__status--ok';
      closeForm();
      status.textContent = '';
      await refresh();
    } catch (error) {
      // 超时也必须有终态：明确告知失败，可重试
      formStatus.textContent = t('settings.model.verifyTimeout', {
        message: error instanceof Error ? error.message : String(error),
      });
      formStatus.className = 'pc-settings__status pc-settings__status--error';
    } finally {
      submitButton.disabled = false;
      resetButton.disabled = false;
    }
  }

  function search(query: string): void {
    const needle = query.trim().toLowerCase();
    for (const node of Array.from(element.querySelectorAll<HTMLElement>('[data-searchable]'))) {
      if (needle === '') {
        node.hidden = false;
        continue;
      }
      node.hidden = node.textContent === null || !node.textContent.toLowerCase().includes(needle);
    }
  }

  return {
    element,
    activate() {
      if (loaded) return;
      loaded = true;
      void refresh();
    },
    search,
  };
}

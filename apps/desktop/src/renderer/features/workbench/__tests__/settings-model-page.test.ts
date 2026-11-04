// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 设置页密钥输入守卫：重建合并时被删的「生产构建不出现密钥输入」自动化证据。
 *
 * 裁定：密钥入口按「端点来源 + 许可」判定，不按构建档位。
 * - 预置端点：任何档位都不渲染密钥输入，只读说明「密钥由组织发放」；
 * - 用户端点（BYO）+ 许可 allow：生产态同样渲染 1 个密钥输入；
 * - 许可 deny：添加置灰、表单打不开、整页无密钥输入。
 *
 * 判据用整页扫描（`type=password` 且标识含 key），能抓住未来把输入框加回来。
 *
 * 作者：Sam（@sam）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../i18n.js';
import type { AccountView } from '@aster/contracts';
import {
  DEFAULT_PREFERENCES,
  DEFAULT_SETTINGS_FORM,
  createSettingsView,
  type SettingsViewHandlers,
} from '../views/settings-view.js';
import type { CustomModelPayload, ModelCatalogItem } from '../settings-client.js';

function accountWith(effect: 'allow' | 'deny'): AccountView {
  return {
    userId: 'u-8899aabbccdd0011',
    name: '张三',
    title: '工程师',
    orgId: 'org-1001',
    orgName: '示例电力集团',
    orgStatus: 'active',
    deptId: 'd-1024',
    deptName: '数字技术部',
    deptPath: '示例电力集团 / 数字技术部',
    roles: ['ADM-USER'],
    licenses: [
      {
        resourceType: 'model.custom',
        resourceId: 'byo',
        label: '自定义模型（BYO）',
        effect,
        reason: effect === 'deny' ? '管理员已关闭 BYO' : null,
      },
    ],
    loginAt: null,
  };
}

const PRESET_MODEL: ModelCatalogItem = {
  id: 'preset-corp',
  displayName: '组织预置模型',
  provider: 'openai-compatible',
  model: 'corp-chat',
  contextWindowLimit: 32_768,
  isDefault: true,
  source: 'preset',
  keyState: 'set',
  baseUrl: null,
  fullUrl: false,
};

const USER_MODEL: ModelCatalogItem = {
  id: 'user-0123abcd',
  displayName: '内网模型',
  provider: 'openai-compatible',
  model: 'corp-chat',
  contextWindowLimit: 32_768,
  isDefault: false,
  source: 'user',
  keyState: 'set',
  baseUrl: 'https://llm.corp.example/v1',
  fullUrl: false,
};

/** 扫描判据：密码型且标识（id/name）含 key 的输入，整页生效 */
function passwordKeyInputs(root: ParentNode): HTMLInputElement[] {
  return Array.from(root.querySelectorAll('input')).filter((input) => {
    const type = input.getAttribute('type') ?? 'text';
    const identity = `${input.id} ${input.getAttribute('name') ?? ''}`.toLowerCase();
    return type === 'password' && identity.includes('key');
  });
}

function handlersWith(
  devBuild: boolean,
  effect: 'allow' | 'deny',
  save: ReturnType<typeof vi.fn>,
): SettingsViewHandlers {
  const account = accountWith(effect);
  return {
    onBack: vi.fn(),
    onPreferences: vi.fn(),
    capabilities: () => ({ available: true, pluginsInstalled: 2, skillsInstalled: 1 }),
    onOpenMarket: vi.fn(),
    onRequestAccess: vi.fn(),
    account: {
      load: async () => ({ ok: true as const, value: account }),
      onLogout: async () => ({ ok: true as const, value: { ok: true as const } }),
      onLoggedOut: vi.fn(),
    },
    model: {
      catalog: async () => ({ ok: true as const, value: [PRESET_MODEL, USER_MODEL] }),
      licenses: async () => ({ ok: true as const, value: account }),
      save: save as unknown as (payload: CustomModelPayload) => Promise<{ ok: true; value: never }>,
      remove: async () => ({ ok: true as const, value: {} as never }),
      probe: async () => ({ ok: true, message: '已连通' }),
      select: async () => ({ ok: true as const, value: { keyRef: null } }),
      devBuild,
    },
    version: async () => ({ ok: true as const, value: { version: '1.0.0' } }),
  };
}

async function flush(): Promise<void> {
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** 打开设置全页 → 模型页；返回根节点与「添加模型」按钮 */
async function openModelPage(
  devBuild: boolean,
  effect: 'allow' | 'deny',
  save = vi.fn(),
): Promise<{ root: HTMLElement; add: HTMLButtonElement }> {
  const view = createSettingsView(
    handlersWith(devBuild, effect, save),
    DEFAULT_SETTINGS_FORM,
    DEFAULT_PREFERENCES,
  );
  document.body.append(view.element);

  view.element.querySelector<HTMLButtonElement>('.pc-settings__nav [data-page="model"]')?.click();
  await flush();

  const add = view.element.querySelector<HTMLButtonElement>('#pc-model-add');
  if (add === null) throw new Error('未找到「添加模型」按钮');
  return { root: view.element, add };
}

async function openModelForm(
  devBuild: boolean,
  effect: 'allow' | 'deny',
  save = vi.fn(),
): Promise<{ root: HTMLElement; add: HTMLButtonElement }> {
  const page = await openModelPage(devBuild, effect, save);
  page.add.click();
  await flush();
  return page;
}

/** 表单里的最后一个动作按钮是「添加/保存」 */
function submitButton(root: HTMLElement): HTMLButtonElement {
  const buttons = root.querySelectorAll<HTMLButtonElement>('.pc-model-form__actions button');
  const submit = buttons[buttons.length - 1];
  if (submit === undefined) throw new Error('未找到提交按钮');
  return submit;
}

function fillRequired(root: HTMLElement, withKey: boolean): void {
  const model = root.querySelector<HTMLInputElement>('#pc-model-id');
  const url = root.querySelector<HTMLInputElement>('#pc-model-baseurl');
  if (model === null || url === null) throw new Error('表单字段缺失');
  model.value = 'crew-chat';
  url.value = 'https://llm.corp.example/v1';
  if (withKey) {
    const key = root.querySelector<HTMLInputElement>('#pc-model-apikey');
    if (key === null) throw new Error('未找到密钥输入');
    key.value = 'sk-user-secret';
  }
}

describe('设置页密钥输入守卫（端点来源 + 许可）', () => {
  beforeEach(() => document.body.replaceChildren());

  it('生产档 · 预置端点：无密钥输入，只有「密钥由组织发放」只读说明', async () => {
    const { root } = await openModelPage(false, 'allow');

    const note = root.querySelector('#pc-model-preset-key-note');
    expect(note?.textContent).toBe(t('settings.model.apiKey.orgManaged'));
    const presetCard = note?.closest('.pc-card') ?? null;
    expect(presetCard).not.toBeNull();
    if (presetCard === null) throw new Error('预置卡片缺失');
    expect(presetCard.querySelectorAll('#pc-apiKey')).toHaveLength(0);
    expect(passwordKeyInputs(presetCard)).toEqual([]);
    expect(
      Array.from(presetCard.querySelectorAll('input')).filter(
        (input) => input.type === 'password' || input.type === 'file',
      ),
    ).toEqual([]);
  });

  it('生产档 · 自定义端点 + 许可 allow：仍渲染 1 个密钥输入并支持明文切换', async () => {
    const { root } = await openModelForm(false, 'allow');

    const keyInputs = passwordKeyInputs(root);
    expect(keyInputs).toHaveLength(1);
    expect(keyInputs[0]?.id).toBe('pc-model-apikey');
    expect(keyInputs[0]?.closest('.pc-model-form')).not.toBeNull();

    const toggle = root.querySelector<HTMLButtonElement>('.pc-model-form__key button');
    expect(toggle?.textContent).toBe(t('settings.model.apiKey.show'));
    toggle?.click();
    expect(keyInputs[0]?.type).toBe('text');
    expect(toggle?.textContent).toBe(t('settings.model.apiKey.hide'));
  });

  it('生产档 · 自定义端点提交：密钥非空才带入 model.save', async () => {
    const save = vi.fn(async () => ({ ok: true as const, value: {} as never }));
    const { root } = await openModelForm(false, 'allow', save);
    fillRequired(root, true);
    submitButton(root).click();
    await flush();

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'create',
        model: 'crew-chat',
        apiKey: 'sk-user-secret',
      }),
    );
  });

  it('生产档 · 自定义端点新增时密钥为空：拦住并提示，不发请求', async () => {
    const save = vi.fn(async () => ({ ok: true as const, value: {} as never }));
    const { root } = await openModelForm(false, 'allow', save);
    fillRequired(root, false);
    submitButton(root).click();
    await flush();

    expect(save).not.toHaveBeenCalled();
    expect(root.querySelector('.pc-model-form__fields .pc-settings__status')?.textContent).toBe(
      t('settings.model.requireApiKey'),
    );
  });

  it('许可 deny：添加置灰、表单打不开、整页无密钥输入', async () => {
    const { root, add } = await openModelPage(false, 'deny');

    expect(add.disabled).toBe(true);
    add.click();
    await flush();
    expect(root.querySelector<HTMLElement>('.pc-model-form')?.hidden).toBe(true);
    expect(root.querySelectorAll('#pc-apiKey')).toHaveLength(0);
    expect(passwordKeyInputs(root)).toEqual([]);
    expect(root.querySelector('#pc-model-gate-note')?.textContent).toBe(
      accountWith('deny').licenses[0]?.reason,
    );
  });

  it('devBuild 只影响提示文案：两侧密钥入口均由「用户端点 + 许可 allow」决定', async () => {
    const dev = await openModelForm(true, 'allow');
    const prod = await openModelForm(false, 'allow');

    expect(passwordKeyInputs(dev.root)).toHaveLength(1);
    expect(passwordKeyInputs(prod.root)).toHaveLength(1);
    expect(dev.root.querySelector('#pc-model-verify-hint')?.textContent).toContain(
      t('settings.model.verifyHint.dev'),
    );
    expect(prod.root.querySelector('#pc-model-verify-hint')?.textContent).toBe(
      t('settings.model.verifyHint'),
    );
  });

  it('扫描判据能抓住未来被加回的密码框（非元素存在性反向推断）', async () => {
    const { root } = await openModelForm(false, 'allow');
    expect(passwordKeyInputs(root)).toHaveLength(1);

    const regressed = document.createElement('input');
    regressed.type = 'password';
    regressed.name = 'apiKey';
    root.querySelector('.pc-model-form')?.append(regressed);
    expect(passwordKeyInputs(root)).toHaveLength(2);
    regressed.remove();
    expect(passwordKeyInputs(root)).toHaveLength(1);
  });
});

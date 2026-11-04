// @vitest-environment jsdom
/// <reference lib="dom" />
/**
 * 设置页密钥输入守卫：重建合并时被删的「生产构建不出现密钥输入」自动化证据。
 *
 * 判据不看某个具体元素是否存在，而是扫描整页：
 * - dev 档：自定义模型表单允许出现密钥输入，并支持切换明文；
 * - 生产档：整页密码型且标识含 key 的输入为 0，旧 `#pc-apiKey` 也为 0，
 *   同时只读说明与「密钥 已保存」状态文案仍在。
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
import type { ModelCatalogItem } from '../settings-client.js';

const ACCOUNT: AccountView = {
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
      effect: 'allow',
      reason: null,
    },
  ],
  loginAt: null,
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
  return [...root.querySelectorAll('input')].filter((input) => {
    const type = input.getAttribute('type') ?? 'text';
    const identity = `${input.id} ${input.getAttribute('name') ?? ''}`.toLowerCase();
    return type === 'password' && identity.includes('key');
  });
}

function handlersWith(devBuild: boolean): SettingsViewHandlers {
  return {
    onBack: vi.fn(),
    onPreferences: vi.fn(),
    capabilities: () => ({ available: true, pluginsInstalled: 2, skillsInstalled: 1 }),
    onOpenMarket: vi.fn(),
    onRequestAccess: vi.fn(),
    account: {
      load: async () => ({ ok: true as const, value: ACCOUNT }),
      onLogout: async () => ({ ok: true as const, value: { ok: true as const } }),
      onLoggedOut: vi.fn(),
    },
    model: {
      catalog: async () => ({ ok: true as const, value: [USER_MODEL] }),
      licenses: async () => ({ ok: true as const, value: ACCOUNT }),
      save: async () => ({ ok: true as const, value: {} as never }),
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

/** 打开设置全页 → 模型页 → 自定义模型表单 */
async function openModelForm(devBuild: boolean): Promise<HTMLElement> {
  const view = createSettingsView(
    handlersWith(devBuild),
    DEFAULT_SETTINGS_FORM,
    DEFAULT_PREFERENCES,
  );
  document.body.append(view.element);

  view.element.querySelector<HTMLButtonElement>('.pc-settings__nav [data-page="model"]')?.click();
  await flush();

  const add = view.element.querySelector<HTMLButtonElement>('#pc-model-add');
  expect(add?.disabled).toBe(false);
  add?.click();
  await flush();
  return view.element;
}

describe('设置页密钥输入守卫', () => {
  beforeEach(() => document.body.replaceChildren());

  it('dev 档：自定义模型表单渲染密钥输入并支持明文切换', async () => {
    const root = await openModelForm(true);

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

  it('生产档：整页不存在任何密码型密钥输入，旧 #pc-apiKey 也为 0', async () => {
    const root = await openModelForm(false);

    expect(root.querySelectorAll('#pc-apiKey')).toHaveLength(0);
    expect(passwordKeyInputs(root)).toEqual([]);
    // 反向加固：任何字段名含 key/apiKey 的输入都不得是密码型
    const namedKey = [...root.querySelectorAll('input')].filter((input) =>
      `${input.id} ${input.getAttribute('name') ?? ''}`.toLowerCase().includes('key'),
    );
    expect(namedKey.filter((input) => input.type === 'password')).toEqual([]);
    expect(namedKey).toEqual([]);
  });

  it('生产档：只读说明与「密钥 已保存」状态仍可见', async () => {
    const root = await openModelForm(false);

    expect(root.querySelector('#pc-model-apikey-managed')?.textContent).toBe(
      t('settings.model.apiKey.managed'),
    );
    const meta = [...root.querySelectorAll('.pc-model-row__meta')].map((node) => node.textContent);
    expect(
      meta.some((text) =>
        text?.includes(`${t('settings.model.keyState')} ${t('settings.model.keyState.set')}`),
      ),
    ).toBe(true);
  });

  it('扫描判据能抓住未来被加回的密码框（非元素存在性反向推断）', async () => {
    const root = await openModelForm(false);
    expect(passwordKeyInputs(root)).toEqual([]);

    // 模拟有人把输入框加回来：扫描器必须报出来
    const regressed = document.createElement('input');
    regressed.type = 'password';
    regressed.name = 'apiKey';
    root.querySelector('.pc-model-form')?.append(regressed);
    expect(passwordKeyInputs(root)).toHaveLength(1);
    regressed.remove();
    expect(passwordKeyInputs(root)).toEqual([]);
  });
});

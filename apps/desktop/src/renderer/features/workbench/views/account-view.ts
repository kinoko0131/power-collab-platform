/**
 * PG-ACCOUNT：只读个人中心。
 *
 * 数据来自主进程 `account.get`（后台 `/me` 同一套身份/许可读取）；
 * 页面只有「退出登录」一个动作，不提供任何资料或权限修改。
 *
 * 作者：Sam（@sam）
 */
import type { AccountView } from '@aster/contracts';
import { roleLabel, t } from '../i18n.js';
import type { GatewayResult } from '../types.js';
import { button, el } from './primitives.js';

export interface AccountViewHandlers {
  readonly load: () => Promise<GatewayResult<AccountView>>;
  readonly onLogout: () => Promise<GatewayResult<{ ok: true }>>;
  /** 退出成功后回到登录门 */
  readonly onLoggedOut: () => void;
}

export interface AccountViewState {
  readonly toast?: string | null;
  readonly error?: string | null;
}

export interface AccountViewHandle {
  readonly element: HTMLElement;
  update(state: AccountViewState): void;
}

/** 账号标识脱敏：仅保留前后各 4 位，避免整串用户 ID 出现在屏幕与截图里 */
export function maskIdentifier(value: string): string {
  if (value.length <= 8) return '****';
  return `${value.slice(0, 4)}****${value.slice(-4)}`;
}

export function createAccountView(handlers: AccountViewHandlers): AccountViewHandle {
  const element = el('section', { className: 'pc-page pc-account' });
  const title = el('h2', { className: 'pc-page__title', text: t('account.title') });
  const status = el('p', { className: 'pc-settings__status' });
  const body = el('div', { className: 'pc-account__body' });
  const logout = button(t('account.logout'), { variant: 'secondary' });
  element.append(title, status, body, logout);

  let loaded: AccountView | null = null;
  let loading = false;

  logout.addEventListener('click', () => {
    logout.disabled = true;
    void (async () => {
      try {
        const result = await handlers.onLogout();
        if (!result.ok) {
          status.textContent = t('account.logoutFailed', { message: result.error.message });
          status.className = 'pc-settings__status pc-settings__status--error';
          logout.disabled = false;
          return;
        }
        handlers.onLoggedOut();
      } catch (error) {
        status.textContent = t('account.logoutFailed', {
          message: error instanceof Error ? error.message : String(error),
        });
        status.className = 'pc-settings__status pc-settings__status--error';
        logout.disabled = false;
      }
    })();
  });

  function row(label: string, value: string): HTMLElement {
    const line = el('p', { className: 'pc-account__row' });
    line.append(
      el('span', { className: 'pc-account__label', text: label }),
      el('span', { text: value }),
    );
    return line;
  }

  function render(account: AccountView): void {
    // 页标题直接显示当前登录人姓名；姓名缺失时回退到“账户”，不编造身份
    title.textContent = account.name === '' ? t('account.title') : account.name;
    body.replaceChildren(
      row(t('account.name'), account.name),
      row(t('account.id'), maskIdentifier(account.userId)),
      row(t('account.titleField'), account.title || t('account.emptyValue')),
      row(t('account.org'), `${account.orgName}（${account.orgId}）`),
      row(t('account.dept'), account.deptPath || account.deptName),
      row(
        t('account.roles'),
        account.roles.length === 0
          ? t('account.emptyValue')
          : account.roles.map(roleLabel).join('、'),
      ),
    );

    const licenses = el('div', { className: 'pc-account__licenses' });
    licenses.appendChild(el('h3', { text: t('account.licenses') }));
    if (account.licenses.length === 0) {
      licenses.appendChild(
        el('p', { className: 'pc-settings__local', text: t('account.noLicenses') }),
      );
    }
    for (const license of account.licenses) {
      const line = el('p', { className: 'pc-account__license' });
      const effect = license.effect === 'allow' ? t('account.allowed') : t('account.denied');
      line.append(
        el('span', {
          className: 'pc-account__label',
          text: `${license.label}（${license.resourceId}）`,
        }),
        el('span', { text: `：${effect}` }),
      );
      // 被拒原因原样透出；服务端没给原因也不编造
      if (license.effect === 'deny') {
        line.appendChild(
          el('span', {
            className: 'pc-account__reason',
            text: ` ${t('account.reason')}：${license.reason ?? t('account.emptyValue')}`,
          }),
        );
      }
      licenses.appendChild(line);
    }
    body.appendChild(licenses);
  }

  async function ensureLoaded(): Promise<void> {
    if (loaded !== null || loading) return;
    loading = true;
    status.textContent = t('account.loading');
    status.className = 'pc-settings__status';
    let result: GatewayResult<AccountView>;
    try {
      result = await handlers.load();
    } catch (error) {
      // 通道缺失等异常也要落到错误态，避免停留在「加载中」
      result = {
        ok: false,
        error: {
          code: 'ASTER-INTERNAL',
          message: error instanceof Error ? error.message : String(error),
          recoverAction: 'retry',
        },
      };
    }
    loading = false;
    if (!result.ok) {
      status.textContent = t('account.loadFailed', { message: result.error.message });
      status.className = 'pc-settings__status pc-settings__status--error';
      return;
    }
    loaded = result.value;
    status.textContent = '';
    render(result.value);
  }

  return {
    element,
    update(state) {
      if (state.error !== null && state.error !== undefined) {
        status.textContent = state.error;
        status.className = 'pc-settings__status pc-settings__status--error';
        return;
      }
      if (state.toast !== null && state.toast !== undefined) {
        status.textContent = state.toast;
        status.className = 'pc-settings__status pc-settings__status--ok';
      }
      void ensureLoaded();
    },
  };
}

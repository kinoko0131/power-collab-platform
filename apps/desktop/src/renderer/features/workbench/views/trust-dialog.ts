/**
 * 工作区信任确认：打开目录或最近项目后弹一次，决定 Agent 是否可写入。
 *
 * 只做两件事：展示目录路径、把用户选择返回给控制器。
 * 不持久化、不缓存、不默认信任；点“仅浏览”或按 Esc 都返回 restricted。
 *
 * 作者：Sam（@sam）
 */
import { t } from '../i18n.js';
import type { TrustPromptInput } from '../types.js';
import { button, el } from './primitives.js';

export type TrustDecision = 'trusted' | 'restricted';

export interface TrustDialog {
  readonly element: HTMLElement;
  /** 打开确认并等待用户选择；同一时刻只应有一个未决请求 */
  ask(input: TrustPromptInput): Promise<TrustDecision>;
}

export function createTrustDialog(): TrustDialog {
  const overlay = el('div', {
    className: 'pc-trust',
    attrs: {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': t('trust.title'),
      tabindex: '-1',
    },
  });
  overlay.hidden = true;

  const box = el('div', { className: 'pc-trust__box' });
  const title = el('p', { className: 'pc-trust__title', text: t('trust.title') });
  const pathLine = el('p', { className: 'pc-trust__path' });
  const actions = el('div', { className: 'pc-trust__actions' });

  let settle: ((decision: TrustDecision) => void) | null = null;
  const finish = (decision: TrustDecision): void => {
    overlay.hidden = true;
    const pending = settle;
    settle = null;
    pending?.(decision);
  };

  const browse = button(t('trust.browse'), {
    variant: 'secondary',
    onClick: () => finish('restricted'),
  });
  const confirm = button(t('trust.confirm'), {
    variant: 'primary',
    onClick: () => finish('trusted'),
  });
  actions.append(browse, confirm);
  box.append(title, pathLine, actions);
  overlay.append(box);
  overlay.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') finish('restricted');
  });

  return {
    element: overlay,
    ask(input) {
      pathLine.textContent = input.path;
      overlay.hidden = false;
      overlay.focus();
      return new Promise<TrustDecision>((resolve) => {
        settle = resolve;
      });
    },
  };
}

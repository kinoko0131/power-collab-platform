/**
 * `?screen=auth` 的视觉预览：只用于截图核对五态，固定夹具、不接真实认证桥。
 *
 * 生产启动路径不会进入本模块；页面左上角明确标注「固定夹具」。
 *
 * 作者：Sam（@sam）
 */
import { t } from '../workbench/i18n.js';
import { el } from '../workbench/views/primitives.js';
import { createAuthView } from './auth-view.js';
import { deriveAuthView, type AuthPhase, type AuthState } from './auth-model.js';

const PHASES: readonly AuthPhase[] = [
  'restoring',
  'unauthenticated',
  'authorizing',
  'offline',
  'error',
];

function previewPhase(value: string | null): AuthPhase {
  return value !== null && (PHASES as readonly string[]).includes(value)
    ? (value as AuthPhase)
    : 'unauthenticated';
}

/** `phaseOverride` 用于旧截图路由 `?screen=loading` 固定展示恢复态 */
export function mountAuthPreview(root: HTMLElement, phaseOverride?: AuthPhase): void {
  const params = new URLSearchParams(window.location.search);
  const phase = phaseOverride ?? previewPhase(params.get('state'));
  const state: AuthState = {
    phase,
    code: params.get('code') ?? (phase === 'error' ? 'AUTH-2008' : null),
    cancelAvailable: params.get('cancel') !== '0',
    degraded: params.get('degraded') === '1',
  };

  const view = createAuthView({ onAction: () => undefined });
  view.update(deriveAuthView(state));

  const page = el('div', { className: 'pc-auth-preview' });
  page.append(
    el('div', {
      className: 'pc-auth-preview__note',
      text: t('auth.preview.note'),
    }),
    view.element,
  );
  root.replaceChildren(page);
}

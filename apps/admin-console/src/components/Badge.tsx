/**
 * 状态徽标：颜色仅表达语义，文字始终同时给出。
 * 作者：Sam（@sam）
 */
import type { ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'brand' | 'success' | 'warning' | 'error' | 'info' | 'review';

interface BadgeProps {
  tone?: BadgeTone;
  pill?: boolean;
  dot?: boolean;
  children: ReactNode;
}

export function Badge({
  tone = 'neutral',
  pill = false,
  dot = false,
  children,
}: BadgeProps): JSX.Element {
  const toneClass = tone === 'neutral' ? '' : `badge-${tone}`;
  return (
    <span className={['badge', toneClass, pill ? 'badge-pill' : ''].filter(Boolean).join(' ')}>
      {dot ? <span className="dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

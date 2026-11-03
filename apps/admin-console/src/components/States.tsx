/**
 * 加载 / 空 / 错误三态组件。错误态必须提供重试，空态说明下一步。
 * 作者：Sam（@sam）
 */
import type { ReactNode } from 'react';

interface StateBlockProps {
  tone?: 'empty' | 'error';
  title: string;
  description: string;
  action?: ReactNode;
}

export function StateBlock({
  tone = 'empty',
  title,
  description,
  action,
}: StateBlockProps): JSX.Element {
  return (
    <div
      className={['state-block', tone === 'error' ? 'state-error' : ''].filter(Boolean).join(' ')}
    >
      <div className="state-icon" aria-hidden="true">
        {tone === 'error' ? '!' : '—'}
      </div>
      <div className="state-title">{title}</div>
      <p className="state-desc">{description}</p>
      {action}
    </div>
  );
}

export function Skeleton({ rows = 4 }: { rows?: number }): JSX.Element {
  return (
    <div className="skeleton" aria-busy="true" aria-label="加载中">
      {Array.from({ length: rows }, (_, index) => (
        <div className="skeleton-line" key={`skeleton-${index}`} />
      ))}
    </div>
  );
}

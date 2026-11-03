/**
 * 弹窗与二次确认。
 * 键盘契约：打开后焦点进入弹窗；Tab 在弹窗内循环；Esc 关闭（执行中除外）；关闭后焦点回到触发元素。
 * 作者：Sam（@sam）
 */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from './Button';
import { Icon } from './Icon';

interface ModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'md' | 'lg';
  busy?: boolean;
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  size = 'md',
  busy = false,
}: ModalProps): JSX.Element | null {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  // 用 ref 保存最新回调与忙状态，避免父组件内联函数导致 effect 重跑并重复聚焦
  const onCloseRef = useRef(onClose);
  const busyRef = useRef(busy);
  onCloseRef.current = onClose;
  busyRef.current = busy;

  useEffect(() => {
    if (!open) return;
    restoreRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const first = dialog?.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busyRef.current) {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !dialog) return;
      const nodes = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (nodes.length === 0) return;
      const firstNode = nodes[0];
      const lastNode = nodes[nodes.length - 1];
      if (!firstNode || !lastNode) return;
      if (event.shiftKey && document.activeElement === firstNode) {
        event.preventDefault();
        lastNode.focus();
      } else if (!event.shiftKey && document.activeElement === lastNode) {
        event.preventDefault();
        firstNode.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      restoreRef.current?.focus();
    };
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div
      className="backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className={['modal', size === 'lg' ? 'modal-lg' : ''].filter(Boolean).join(' ')}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="modal-header">
          <span id={titleId}>{title}</span>
          <button
            className="icon-btn"
            type="button"
            aria-label="关闭"
            onClick={onClose}
            disabled={busy}
          >
            <Icon name="close" />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-footer">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  consequence?: string;
  confirmLabel: string;
  tone?: 'primary' | 'danger';
  requireReason?: boolean;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  consequence,
  confirmLabel,
  tone = 'primary',
  requireReason = false,
  reasonLabel = '操作理由',
  reasonPlaceholder = '请填写至少 5 个字的理由，将写入审计日志',
  busy = false,
  error,
  onCancel,
  onConfirm,
}: ConfirmDialogProps): JSX.Element {
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (open) {
      setReason('');
      setTouched(false);
    }
  }, [open]);

  const tooShort = requireReason && reason.trim().length < 5;
  const canConfirm = !busy && (!requireReason || !tooShort);

  const submit = useCallback(() => {
    setTouched(true);
    if (tooShort) return;
    onConfirm(reason.trim());
  }, [onConfirm, reason, tooShort]);

  return (
    <Modal
      open={open}
      title={title}
      onClose={onCancel}
      busy={busy}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            取消
          </Button>
          <Button variant={tone} onClick={submit} disabled={!canConfirm} loading={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="page-stack" style={{ gap: 'var(--pn-space-4)' }}>
        <p style={{ margin: 0 }}>{description}</p>
        {consequence ? (
          <div className="badge badge-warning" style={{ height: 'auto', padding: '8px' }}>
            {consequence}
          </div>
        ) : null}
        {requireReason ? (
          <div className="field">
            <label className="field-label" htmlFor="confirm-reason">
              {reasonLabel}
            </label>
            <textarea
              id="confirm-reason"
              className={['textarea', touched && tooShort ? 'textarea-error' : '']
                .filter(Boolean)
                .join(' ')}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              onBlur={() => setTouched(true)}
              placeholder={reasonPlaceholder}
              aria-describedby="confirm-reason-hint"
              aria-invalid={touched && tooShort}
            />
            <div
              id="confirm-reason-hint"
              className={touched && tooShort ? 'field-error' : 'field-hint'}
            >
              {touched && tooShort
                ? '理由至少 5 个字，未填写不会提交。'
                : '理由与操作人、结果一并写入不可变审计日志。'}
            </div>
          </div>
        ) : null}
        {error ? <div className="field-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

/**
 * 全局 Toast。成功/失败提示与乐观回滚错峰展示，4 秒后自动消失，可手动关闭。
 * 作者：Sam（@sam）
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Icon, type IconName } from './Icon';

export type ToastTone = 'success' | 'error' | 'warning' | 'info';

interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
}

interface ToastContextValue {
  notify: (tone: ToastTone, message: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const ICONS: Record<ToastTone, IconName> = {
  success: 'check',
  error: 'alert',
  warning: 'alert',
  info: 'info',
};

export function ToastProvider({ children }: { children: ReactNode }): JSX.Element {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const timers = useRef<number[]>([]);

  useEffect(
    () => () => {
      timers.current.forEach((timer) => window.clearTimeout(timer));
    },
    [],
  );

  const dismiss = useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const notify = useCallback(
    (tone: ToastTone, message: string) => {
      seq.current += 1;
      const id = seq.current;
      setItems((current) => [...current.slice(-2), { id, tone, message }]);
      const timer = window.setTimeout(() => dismiss(id), 4000);
      timers.current.push(timer);
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={{ notify }}>
      {children}
      <div className="toast-host" aria-live="polite" aria-atomic="false">
        {items.map((item) => (
          <div className={`toast toast-${item.tone}`} key={item.id} role="status">
            <span className="toast-icon" aria-hidden="true">
              <Icon name={ICONS[item.tone]} />
            </span>
            <span style={{ flex: 1 }}>{item.message}</span>
            <button
              className="icon-btn"
              type="button"
              aria-label="关闭提示"
              onClick={() => dismiss(item.id)}
            >
              <Icon name="close" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const value = useContext(ToastContext);
  if (!value) throw new Error('ToastProvider 未初始化');
  return value;
}

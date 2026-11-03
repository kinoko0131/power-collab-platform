/**
 * 异步加载状态：loading / success / error，附重试。
 * key 变化时重新取数，避免在渲染期比较函数引用。
 * 作者：Sam（@sam）
 */
import { useEffect, useRef, useState } from 'react';

export interface AsyncState<T> {
  status: 'loading' | 'success' | 'error';
  data: T | null;
  error: Error | null;
  reload: () => void;
}

export function useAsync<T>(loader: () => Promise<T>, key: string): AsyncState<T> {
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<Omit<AsyncState<T>, 'reload'>>({
    status: 'loading',
    data: null,
    error: null,
  });

  useEffect(() => {
    let active = true;
    setState((current) => ({ status: 'loading', data: current.data, error: null }));
    loaderRef
      .current()
      .then((data) => {
        if (active) setState({ status: 'success', data, error: null });
      })
      .catch((error: unknown) => {
        if (active) {
          setState({
            status: 'error',
            data: null,
            error: error instanceof Error ? error : new Error('未知错误'),
          });
        }
      });
    return () => {
      active = false;
    };
  }, [key, tick]);

  return { ...state, reload: () => setTick((value) => value + 1) };
}

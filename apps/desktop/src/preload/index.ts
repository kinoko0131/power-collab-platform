/**
 * preload 入口：只做 window 级别的绑定。
 *
 * 用契约登记的通道名做运行时白名单：只接受已登记通道，
 * 不接受任意字符串，也不把 ipcRenderer 本体暴露给渲染进程。
 *
 * 作者：Sam（@sam）
 */
import {
  IPC_CHANNEL_NAMES,
  UPDATE_EVENT_NAMES,
  UpdateEventSchema,
  createAppError,
  createTraceId,
  type UpdateEvent,
} from '@aster/contracts';
import { contextBridge, ipcRenderer } from 'electron';
import { createPreloadApi, type PreloadInvoke } from './api.js';

const invoke: PreloadInvoke = (channelName: string, request: unknown): Promise<unknown> => {
  // 白名单来自契约登记表，任何未登记名称在到达 ipcRenderer 前就被拒绝
  if (!IPC_CHANNEL_NAMES.includes(channelName)) {
    return Promise.reject(createAppError('ASTER-IPC-UNKNOWN-CHANNEL', createTraceId()));
  }
  return ipcRenderer.invoke(channelName, request);
};

const api = createPreloadApi(invoke);

contextBridge.exposeInMainWorld('aster', api);

/**
 * 更新事件桥：只订阅契约登记的 5 个事件名，逐条校验 schema，
 * 非法事件直接丢弃（与 spec/12 §6.3 的事件丢弃策略一致），不把 ipcRenderer 暴露给渲染进程。
 */
contextBridge.exposeInMainWorld('asterUpdates', {
  onEvent(listener: (event: UpdateEvent) => void): () => void {
    const handlers = new Map<string, (_event: unknown, payload: unknown) => void>();
    for (const name of UPDATE_EVENT_NAMES) {
      const handler = (_event: unknown, payload: unknown): void => {
        const parsed = UpdateEventSchema.safeParse(payload);
        if (!parsed.success) {
          return;
        }
        listener(parsed.data);
      };
      handlers.set(name, handler);
      ipcRenderer.on(name, handler);
    }
    return (): void => {
      for (const [name, handler] of handlers) {
        ipcRenderer.removeListener(name, handler);
      }
      handlers.clear();
    };
  },
});

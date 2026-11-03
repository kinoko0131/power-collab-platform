/**
 * preload 入口：只做 window 级别的绑定。
 *
 * 用契约登记的通道名做运行时白名单：只接受已登记通道，
 * 不接受任意字符串，也不把 ipcRenderer 本体暴露给渲染进程。
 *
 * 作者：Sam（@sam）
 */
import { IPC_CHANNEL_NAMES, createAppError, createTraceId } from '@aster/contracts';
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { createPreloadApi, type PreloadEventSource, type PreloadInvoke } from './api.js';
import { createAsterBridge } from './bridge.js';

const invoke: PreloadInvoke = (channelName: string, request: unknown): Promise<unknown> => {
  // 白名单来自契约登记表，任何未登记名称在到达 ipcRenderer 前就被拒绝
  if (!IPC_CHANNEL_NAMES.includes(channelName)) {
    return Promise.reject(createAppError('ASTER-IPC-UNKNOWN-CHANNEL', createTraceId()));
  }
  return ipcRenderer.invoke(channelName, request);
};

/** 只转发 payload，不把 IpcRendererEvent（含 sender）暴露给渲染进程 */
const events: PreloadEventSource = {
  subscribe(channelName: string, listener: (payload: unknown) => void): () => void {
    const handler = (_event: IpcRendererEvent, payload: unknown): void => listener(payload);
    ipcRenderer.on(channelName, handler);
    return (): void => {
      ipcRenderer.removeListener(channelName, handler);
    };
  },
};

const api = createPreloadApi(invoke, events);

/**
 * 桥形状按契约通道名对齐：`aster.v1.<domain>.<method>`。
 * 构造逻辑在 bridge.ts 中保持纯函数，编译器与运行时各有一道防线。
 * 唯一形状：不再额外暴露 `asterUpdates` 等第二全局对象（K8 更新事件后续经 agent.subscribeEvents 收敛）。
 */
const bridge = createAsterBridge(api);

contextBridge.exposeInMainWorld('aster', bridge);

/**
 * preload 入口：只做 window 级别的绑定。
 *
 * 用契约登记的通道名做运行时白名单：只接受已登记通道，
 * 不接受任意字符串，也不把 ipcRenderer 本体暴露给渲染进程。
 *
 * 作者：Sam（@sam）
 */
import { IPC_CHANNEL_NAMES, createAppError, createTraceId } from '@aster/contracts';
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

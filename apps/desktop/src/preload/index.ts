/**
 * preload 入口：只做 window 级别的绑定。
 *
 * 用契约通道常量逐个映射到 ipcRenderer.invoke，不接受任意字符串通道，
 * 也不把 ipcRenderer 本体暴露给渲染进程。
 *
 * 作者：Sam（@sam）
 */
import {
  agentPing,
  appGetVersion,
  appHealth,
  createAppError,
  createTraceId,
  type AnyIpcChannel,
} from '@aster/contracts';
import { contextBridge, ipcRenderer } from 'electron';
import { createPreloadApi, type PreloadInvoke } from './api.js';

const invoke: PreloadInvoke = (channel: AnyIpcChannel, request: unknown): Promise<unknown> => {
  // 只接受契约中已登记的通道对象，其它输入直接拒绝
  if (channel === appGetVersion) {
    return ipcRenderer.invoke(appGetVersion.name, request);
  }
  if (channel === appHealth) {
    return ipcRenderer.invoke(appHealth.name, request);
  }
  if (channel === agentPing) {
    return ipcRenderer.invoke(agentPing.name, request);
  }
  return Promise.reject(
    createAppError('ASTER-INTERNAL', createTraceId(), { channel: channel.name }),
  );
};

const api = createPreloadApi(invoke);

contextBridge.exposeInMainWorld('aster', api);

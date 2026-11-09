/**
 * D-1 根因回归：router 交给事件中心的 sender 包装必须带 webContents id。
 * `event.sender` 每次 IPC 调用给出的包装对象不保证是同一个 JS 引用，只有 id 能稳定
 * 判定「同一个窗口」；缺 id 时事件中心退回对象身份，同一窗口因此登记多份，
 * 一条事件被 send 多次，渲染层正文翻倍（生产实测 2.00×）。
 * 作者：Sam（@sam）
 */
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { appHealth } from '@aster/contracts';
import type { BrowserWindow } from 'electron';

import { senderKeyOf, type IpcEventSender } from '../agent/event-hub.js';
import type { IpcChannelHandler } from './handlers.js';
import { registerIpcRouter } from './router.js';

interface FakeInvokeEvent {
  readonly senderFrame: { frameTreeNodeId: number; processId: number; url: string };
  readonly sender: {
    readonly id: number;
    readonly send: (channel: string, payload: unknown) => void;
    readonly isDestroyed: () => boolean;
  };
}

const electronMock = vi.hoisted(() => ({
  registrations: [] as { channel: string; handler: (...args: never[]) => unknown }[],
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: never[]) => unknown): void => {
      electronMock.registrations.push({ channel, handler });
    },
  },
}));

const ALLOWED_URL = pathToFileURL('/app/dist/renderer/index.html').href;
const FRAME = { frameTreeNodeId: 7, processId: 4242, url: ALLOWED_URL };
const TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const HEALTH = {
  status: 'ok',
  uptimeMs: 1,
  startedAt: 1,
  agent: { state: 'ready', restarts: 0, lastHeartbeatAt: null },
} as const;

const noopLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
} as never;

/** 用真实 router 走一次受信任调用，取出它下发给 handler 的 sender 包装 */
async function captureSender(webContentsId: number): Promise<IpcEventSender> {
  electronMock.registrations.length = 0;
  let captured: IpcEventSender | undefined;
  const handler: IpcChannelHandler = async (_request, context) => {
    captured = context.sender;
    return HEALTH;
  };
  registerIpcRouter({
    logger: noopLogger,
    getMainWindow: (): BrowserWindow =>
      ({
        webContents: {
          isDestroyed: () => false,
          mainFrame: FRAME,
          id: webContentsId,
          send: () => undefined,
        },
      }) as never,
    allowedUrlPrefixes: [ALLOWED_URL],
    handlers: new Map([[appHealth.name, handler]]),
  });
  const registration = electronMock.registrations.find((item) => item.channel === appHealth.name);
  if (registration === undefined) throw new Error('通道未被注册');
  const result = await (
    registration.handler as unknown as (
      event: FakeInvokeEvent,
      request: unknown,
    ) => Promise<{ ok: boolean; error?: { code: string } }>
  )(
    {
      senderFrame: FRAME,
      sender: { id: webContentsId, send: () => undefined, isDestroyed: () => false },
    },
    { traceId: TRACE_ID },
  );
  if (captured === undefined) {
    throw new Error(`router 未调用处理器：${result.error?.code ?? 'ok'}`);
  }
  return captured;
}

describe('router 的 sender 包装携带 webContents id', () => {
  it('把 event.sender.id 原样透出，供事件中心按窗口去重', async () => {
    expect((await captureSender(7)).id).toBe(7);
  });

  it('同一窗口两次调用得到同一去重键；不同窗口得到不同键', async () => {
    const first = await captureSender(7);
    const second = await captureSender(7);
    const otherWindow = await captureSender(8);
    // 两次调用给出不同的 JS 引用，只有 id 能判定是同一个窗口
    expect(first).not.toBe(second);
    expect(senderKeyOf(first)).toBe(senderKeyOf(second));
    expect(senderKeyOf(first)).not.toBe(senderKeyOf(otherWindow));
  });
});

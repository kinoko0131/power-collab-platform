/**
 * 验收用例专用的 electron 替身。
 *
 * 通过验收配置的 `resolve.alias` 把 `electron` 指向本文件，
 * 使被测实现（window/router/security）在不启动真实窗口的情况下运行，
 * 同时把内部状态暴露给验收用例读取。仅存在于验收临时目录，不进入实现代码。
 *
 * 作者：验收代理（Sam @sam）
 */
type AnyRecord = Record<string, unknown>;

interface Registration {
  readonly channel: string;
  readonly handler: (...args: never[]) => unknown;
}

interface Captured {
  windows: AnyRecord[];
  registrations: Registration[];
  permissionRequestHandlers: Array<(wc: unknown, permission: string, cb: (v: boolean) => void) => void>;
  permissionCheckHandlers: Array<(wc: unknown, permission: string) => boolean>;
}

export const __captured: Captured = {
  windows: [],
  registrations: [],
  permissionRequestHandlers: [],
  permissionCheckHandlers: [],
};

/** 只实现被测实现真正调用到的成员，其余一律不提供（防止测试依赖未定义行为） */
export class BrowserWindow {
  readonly options: AnyRecord;
  readonly webContents: AnyRecord;
  readonly listeners: AnyRecord = {};
  readonly onceListeners: AnyRecord = {};
  readonly showCalls = { count: 0 };

  constructor(options: AnyRecord) {
    this.options = options;
    const listeners: AnyRecord = {};
    this.listeners = listeners;
    this.webContents = {
      setWindowOpenHandler: (cb: () => unknown) => {
        listeners['window-open-handler'] = cb;
      },
      on: (event: string, cb: () => unknown) => {
        listeners[event] = cb;
      },
    };
    __captured.windows.push(this as unknown as AnyRecord);
  }

  getBounds() {
    return { width: 1120, height: 760 };
  }

  isMaximized() {
    return false;
  }

  once(event: string, cb: () => void) {
    this.onceListeners[event] = cb;
  }

  on(event: string, cb: () => void) {
    this.onceListeners[event] = cb;
  }

  show() {
    this.showCalls.count += 1;
  }
}

export const ipcMain = {
  handle: (channel: string, handler: (...args: never[]) => unknown): void => {
    __captured.registrations.push({ channel, handler });
  },
};

export const session = {
  defaultSession: {
    setPermissionRequestHandler: (
      cb: (wc: unknown, permission: string, done: (v: boolean) => void) => void,
    ): void => {
      __captured.permissionRequestHandlers.push(cb);
    },
    setPermissionCheckHandler: (cb: (wc: unknown, permission: string) => boolean): void => {
      __captured.permissionCheckHandlers.push(cb);
    },
  },
};

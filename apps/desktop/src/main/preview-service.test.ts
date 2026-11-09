/**
 * 预览服务的出网闸门用例（B-2 整改）。
 *
 * 唯一判定口径：`loadURL` 之前必须完成主机白名单判定，未授权主机的实际请求数必须为 0
 * （不可妥协项 #1）。这里的断言顺序即证据顺序：先证明「没发出请求」，再证明「落了审计行」。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import type { WebContents } from 'electron';
import type { PreviewArtifactFile, PreviewArtifactStore } from './preview-artifacts.js';
import type { PreviewGuestRegistry } from './preview-guest.js';
import { createPreviewService, type PreviewServiceDeps } from './preview-service.js';

interface LogRow {
  readonly level: 'info' | 'warn';
  readonly event: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

/** 受控 guest 替身：只暴露服务真正会用的方法，并允许测试回放导航事件 */
function fakeGuest(currentUrl = 'about:blank') {
  const loaded: string[] = [];
  const listeners = new Map<string, (event: { preventDefault(): void }, url: string) => void>();
  const contents = {
    id: 7,
    getURL: () => currentUrl,
    loadURL: async (target: string) => {
      loaded.push(target);
    },
    setWindowOpenHandler: () => undefined,
    on: (event: string, listener: (e: { preventDefault(): void }, url: string) => void) => {
      listeners.set(event, listener);
    },
  } as unknown as WebContents;
  return {
    contents,
    loaded,
    /** 回放 guest 事件：返回该次导航是否被拦截 */
    emit(event: 'will-navigate' | 'will-redirect', url: string): boolean {
      let blocked = false;
      listeners.get(event)?.({ preventDefault: () => (blocked = true) }, url);
      return blocked;
    },
    has(event: string): boolean {
      return listeners.has(event);
    },
  };
}

const ARTIFACT = {
  artifactId: 'preview-1.png',
  name: 'preview-1.png',
  sha256: 'b'.repeat(64),
  bytes: 1,
  width: 1,
  height: 1,
  at: 1_700_000_000_000,
  path: '/tmp/preview-1.png',
} as const satisfies PreviewArtifactFile;

function depsOf(
  guest: WebContents | null,
  overrides: Partial<PreviewServiceDeps> = {},
): { deps: PreviewServiceDeps; logs: LogRow[] } {
  const logs: LogRow[] = [];
  const guests: PreviewGuestRegistry = {
    resolve: () => guest,
    readConsole: () => ({ entries: [], truncated: false, dropped: 0 }),
    register: () => undefined,
    unregister: () => undefined,
    size: 1,
  };
  const artifacts: PreviewArtifactStore = {
    capture: async () => ARTIFACT,
    resolve: async () => null,
    sessionDir: () => '/tmp',
  };
  const deps: PreviewServiceDeps = {
    guests,
    artifacts,
    tasks: { readTask: async () => null, writeTask: async () => undefined },
    openPath: async () => '',
    logger: {
      info: (message, fields) => {
        logs.push({ level: 'info', event: message, fields: fields ?? {} });
      },
      warn: (message, fields) => {
        logs.push({ level: 'warn', event: message, fields: fields ?? {} });
      },
    },
    now: () => 1_700_000_000_000,
    ...overrides,
  };
  return { deps, logs };
}

describe('preview.navigate 出网白名单', () => {
  it('白名单外主机：拒绝 + 审计行 + loadURL 调用数为 0', async () => {
    const guest = fakeGuest();
    const { deps, logs } = depsOf(guest.contents, {
      egress: { allowedHosts: new Set<string>() },
    });
    const service = createPreviewService(deps);

    await expect(
      service.navigate({ traceId: 'trace-1', sessionId: 's-1', url: 'https://example.com/x' }),
    ).rejects.toMatchObject({
      code: 'ASTER-PREVIEW-URL-REJECTED',
      details: { reason: 'host-not-allowlisted' },
    });
    // 不可妥协项 #1 的直接证据：一次请求都没有发出
    expect(guest.loaded).toEqual([]);
    expect(logs).toContainEqual({
      level: 'warn',
      event: 'preview.egress_denied',
      fields: { reason: 'host-not-allowlisted', host: 'example.com' },
    });
  });

  it('命中白名单的主机正常导航，并回写规范化地址', async () => {
    const guest = fakeGuest();
    const { deps } = depsOf(guest.contents, {
      egress: { allowedHosts: new Set(['intranet.corp']) },
    });
    const service = createPreviewService(deps);
    await expect(
      service.navigate({ traceId: 'trace-1', sessionId: 's-1', url: 'intranet.corp/app' }),
    ).resolves.toEqual({ url: 'http://intranet.corp/app' });
    expect(guest.loaded).toEqual(['http://intranet.corp/app']);
  });

  it('https 白名单主机可用（内网业务系统的正常预览路径）', async () => {
    const guest = fakeGuest();
    const { deps } = depsOf(guest.contents, {
      egress: { allowedHosts: new Set(['intranet.corp']) },
    });
    await expect(
      createPreviewService(deps).navigate({
        traceId: 'trace-1',
        sessionId: 's-1',
        url: 'https://intranet.corp/ticket/1',
      }),
    ).resolves.toEqual({ url: 'https://intranet.corp/ticket/1' });
    expect(guest.loaded).toEqual(['https://intranet.corp/ticket/1']);
  });

  it('回环地址始终可用：本地 dev server 预览不需要配置白名单', async () => {
    const guest = fakeGuest();
    const { deps } = depsOf(guest.contents, { egress: { allowedHosts: new Set<string>() } });
    const service = createPreviewService(deps);
    await expect(
      service.navigate({ traceId: 'trace-1', sessionId: 's-1', url: 'http://127.0.0.1:8899/' }),
    ).resolves.toEqual({ url: 'http://127.0.0.1:8899/' });
    expect(guest.loaded).toEqual(['http://127.0.0.1:8899/']);
  });

  it.each([
    ['file:///etc/passwd', 'scheme'],
    ['http://169.254.169.254/latest/meta-data/', 'metadata-address'],
    ['javascript:alert(1)', 'scheme'],
  ])('高危地址 %s 在 loadURL 之前被拒（%s）', async (url, reason) => {
    const guest = fakeGuest();
    const { deps, logs } = depsOf(guest.contents, {
      egress: { allowedHosts: new Set(['169.254.169.254']) },
    });
    const service = createPreviewService(deps);
    await expect(
      service.navigate({ traceId: 'trace-1', sessionId: 's-1', url }),
    ).rejects.toMatchObject({
      code: 'ASTER-PREVIEW-URL-REJECTED',
      details: { reason },
    });
    expect(guest.loaded).toEqual([]);
    // 出网类拒绝必须留审计行；协议类拒绝在 normalizePreviewUrl 就该拦下
    if (reason === 'metadata-address') {
      expect(logs.filter((row) => row.event === 'preview.egress_denied')).toHaveLength(1);
    } else {
      expect(logs.filter((row) => row.event === 'preview.egress_denied')).toHaveLength(0);
    }
  });

  it('导航成功后把同一判据挂到 guest：后续跳转到白名单外必须被拦截', async () => {
    const guest = fakeGuest('https://intranet.corp/');
    const { deps } = depsOf(guest.contents, {
      egress: { allowedHosts: new Set(['intranet.corp']) },
    });
    await createPreviewService(deps).navigate({
      traceId: 'trace-1',
      sessionId: 's-1',
      url: 'https://intranet.corp/',
    });
    expect(guest.has('will-redirect')).toBe(true);
    expect(guest.emit('will-redirect', 'https://evil.example/steal')).toBe(true);
    expect(guest.emit('will-navigate', 'http://169.254.169.254/')).toBe(true);
    expect(guest.emit('will-redirect', 'https://intranet.corp/page2')).toBe(false);
    expect(guest.emit('will-navigate', 'http://127.0.0.1:5173/')).toBe(false);
  });

  it('未注入出网清单时按环境变量解析，缺失即空集（不允许「没配置=全放行」）', async () => {
    const guest = fakeGuest();
    const { deps } = depsOf(guest.contents);
    const original = process.env['ASTER_MODEL_ALLOWED_HOSTS'];
    delete process.env['ASTER_MODEL_ALLOWED_HOSTS'];
    try {
      await expect(
        createPreviewService(deps).navigate({
          traceId: 'trace-1',
          sessionId: 's-1',
          url: 'https://example.com/',
        }),
      ).rejects.toMatchObject({ code: 'ASTER-PREVIEW-URL-REJECTED' });
      expect(guest.loaded).toEqual([]);
    } finally {
      if (original !== undefined) {
        process.env['ASTER_MODEL_ALLOWED_HOSTS'] = original;
      } else {
        delete process.env['ASTER_MODEL_ALLOWED_HOSTS'];
      }
    }
  });

  it('环境变量下发的白名单在无显式注入时生效', async () => {
    const guest = fakeGuest();
    const { deps } = depsOf(guest.contents);
    const original = process.env['ASTER_MODEL_ALLOWED_HOSTS'];
    process.env['ASTER_MODEL_ALLOWED_HOSTS'] = 'Intranet.Corp';
    try {
      await expect(
        createPreviewService(deps).navigate({
          traceId: 'trace-1',
          sessionId: 's-1',
          url: 'https://intranet.corp/',
        }),
      ).resolves.toEqual({ url: 'https://intranet.corp/' });
    } finally {
      if (original !== undefined) {
        process.env['ASTER_MODEL_ALLOWED_HOSTS'] = original;
      } else {
        delete process.env['ASTER_MODEL_ALLOWED_HOSTS'];
      }
    }
  });
});

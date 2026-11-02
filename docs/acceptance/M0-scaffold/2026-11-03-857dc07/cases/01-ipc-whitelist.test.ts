/**
 * 验收代理自建反例：IPC 白名单与桥对象滥用（08 条）。
 *
 * 执行位置：复制到隔离工作树 `<repo>/.accept/cases/` 后运行（见 run.sh），
 * 因此 `../../` 指向仓库根。作者：验收代理（Sam @sam 授权的独立验收）。
 */
import { describe, expect, it } from 'vitest';
import { IPC_CHANNEL_NAMES, findIpcChannel } from '@aster/contracts';
import { createPreloadApi } from '../../apps/desktop/src/preload/api.js';
import { isTrustedSourceUrl } from '../../apps/desktop/src/main/ipc/guard.js';

const ALLOWED = 'file:///tmp/app/dist/renderer/index.html';
const PREFIXES = [ALLOWED] as const;

/** 桥对象（含原型链）上不应出现任何 IPC 原语或通用调用器 */
function collectKeys(value: object): string[] {
  const keys: string[] = [];
  let current: object | null = value;
  while (current !== null) {
    keys.push(...Object.getOwnPropertyNames(current));
    current = Object.getPrototypeOf(current) as object | null;
  }
  return keys;
}

describe('AC-01 IPC 白名单：未注册通道不可达', () => {
  it('未注册通道（近似名/拼接/大小写/NUL/前缀截断）全部查不到', () => {
    const forged = [
      'aster.v1.app.getVersionX',
      'aster.v1.app.getVersion/../agent.ping',
      'aster.v1.app.getVersion\u0000',
      'ASTER.V1.APP.GETVERSION',
      'aster.v1.app.getVersio',
      'aster.v1.agent.pingx',
      'aster.v1.evil.echo',
      '',
    ];
    for (const name of forged) {
      expect(findIpcChannel(name), `未注册通道 ${JSON.stringify(name)} 不应存在`).toBeUndefined();
    }
  });

  it('通道清单只含 3 个已登记通道，且命名空间前缀统一', () => {
    expect([...IPC_CHANNEL_NAMES].sort()).toEqual([
      'aster.v1.agent.ping',
      'aster.v1.app.getVersion',
      'aster.v1.app.health',
    ]);
    for (const name of IPC_CHANNEL_NAMES) {
      expect(name.startsWith('aster.v1.')).toBe(true);
    }
  });
});

describe('AC-02 桥对象暴露面与原型/Proxy 滥用', () => {
  const invoke = async (): Promise<unknown> => ({
    ok: true,
    value: { version: '0.1.0', buildId: 'accept' },
    traceId: 'trace-accept',
  });
  const api = createPreloadApi(invoke);

  it('暴露面仅 app/agent，且不含通用 invoke / ipcRenderer / send / on', () => {
    expect(Object.keys(api).sort()).toEqual(['agent', 'app']);
    expect(Object.keys(api.app).sort()).toEqual(['getVersion', 'health']);
    expect(Object.keys(api.agent).sort()).toEqual(['ping']);
    const allKeys = collectKeys(api);
    for (const forbidden of ['invoke', 'ipcRenderer', 'send', 'sendSync', 'on', 'once', 'postMessage']) {
      expect(allKeys, `桥对象泄漏了 ${forbidden}`).not.toContain(forbidden);
    }
    // 桥方法不接受通道名参数（无通道名拼接入口）
    expect(api.app.getVersion.length).toBe(0);
    expect(api.agent.ping.length).toBeLessThanOrEqual(1);
  });

  it('桥对象被冻结，原型不可被替换，属性不可注入', () => {
    expect(Object.isFrozen(api)).toBe(true);
    expect(Object.isFrozen(api.app)).toBe(true);
    expect(Object.isFrozen(api.agent)).toBe(true);
    expect(() => Object.setPrototypeOf(api, { invoke: () => undefined })).toThrow(TypeError);
    expect(() => Object.setPrototypeOf(api.app, { invoke: () => undefined })).toThrow(TypeError);
    expect(() => {
      (api as unknown as Record<string, unknown>)['invoke'] = () => undefined;
    }).toThrow(TypeError);
    expect(Reflect.get(api, 'invoke')).toBeUndefined();
  });

  it('伪造 Proxy 调用器无法让非法返回穿过二次校验', async () => {
    // Proxy 拦截 apply，任何调用都返回伪造信封：缺少 buildId
    const forged = createPreloadApi(
      new Proxy(invoke, {
        apply: () => ({ ok: true, value: { version: '9.9.9' }, traceId: 'trace-forged' }),
      }),
    );
    const result = await forged.app.getVersion();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ASTER-INTERNAL');
      expect(result.error.message.length).toBeGreaterThan(0);
    }
  });
});

describe('AC-03 伪造 sender frame：来源前缀校验', () => {
  it('非本地页面来源全部拒绝', () => {
    for (const url of [
      'https://example.com/',
      'http://localhost/index.html',
      'data:text/html,<script>alert(1)</script>',
      'about:blank',
      'javascript:alert(1)',
      'file:///tmp/app/dist/renderer/other.html',
      'file:///tmp/app/dist/renderer/',
      '',
    ]) {
      expect(isTrustedSourceUrl(url, PREFIXES), `来源 ${url} 必须拒绝`).toBe(false);
    }
  });

  it('空前缀不得放行一切', () => {
    expect(isTrustedSourceUrl('https://example.com', [''])).toBe(false);
  });

  it('同一页面（hash/? 变体）放行', () => {
    expect(isTrustedSourceUrl(`${ALLOWED}#/settings`, PREFIXES)).toBe(true);
    expect(isTrustedSourceUrl(`${ALLOWED}?v=1`, PREFIXES)).toBe(true);
  });

  it('R-01 记录：前缀比较对同名前缀文件与未归一化路径仍为 true', () => {
    // 这是实现方自认的风险（R-01），验收代理复现其行为，供裁决引用
    const sibling = `${ALLOWED}.bak`;
    const unnormalized = `${ALLOWED}/../../evil.html`;
    expect(isTrustedSourceUrl(sibling, PREFIXES)).toBe(true);
    expect(isTrustedSourceUrl(unnormalized, PREFIXES)).toBe(true);
  });
});

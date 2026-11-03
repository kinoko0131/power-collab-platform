/**
 * 通道契约与静态暴露面测试（spec/34 §1.4：contract 位置）。
 * 覆盖：通道唯一映射、preload 无 Proxy / 无 ipcRenderer 暴露、router 只遍历 IPC_CHANNELS。
 *
 * 作者：Sam（@sam）
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS, findIpcChannel } from '@aster/contracts';

// apps/desktop/src/main/ipc → 仓库根，共 5 层
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');

function readSource(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
}

/** 去掉注释后再做“代码里是否出现某标识”的静态断言，避免注释文案造成误报 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

describe('通道登记表', () => {
  it('通道名唯一，findIpcChannel 返回同一个通道对象', () => {
    const names = IPC_CHANNELS.map((channel) => channel.name);
    expect(new Set(names).size).toBe(names.length);

    for (const channel of IPC_CHANNELS) {
      expect(findIpcChannel(channel.name)).toBe(channel);
    }
    expect(findIpcChannel('aster.v1.unknown.channel')).toBeUndefined();
  });
});

describe('preload 静态暴露面', () => {
  it('不使用 Proxy，只通过 contextBridge 暴露 aster，且不暴露 ipcRenderer', () => {
    const apiSource = stripComments(readSource('apps/desktop/src/preload/api.ts'));
    const indexSource = stripComments(readSource('apps/desktop/src/preload/index.ts'));
    const bridgeSource = stripComments(readSource('apps/desktop/src/preload/bridge.ts'));

    expect(apiSource).not.toMatch(/\bProxy\b/);
    expect(indexSource).not.toMatch(/\bProxy\b/);

    // 唯一形状：只允许一个 exposeInMainWorld('aster', …)，禁止第二全局桥（K8 asterUpdates 已收敛）
    expect(indexSource.match(/exposeInMainWorld\(/g) ?? []).toHaveLength(1);
    expect(indexSource).toMatch(/contextBridge\.exposeInMainWorld\('aster',\s*bridge\)/);
    // M4：桥必须是 `{ v1: api }`，由 createAsterBridge 显式标注 AsterBridge；
    // 禁止用 as unknown as 掩盖缺口
    expect(indexSource).toMatch(/createAsterBridge\(api\)/);
    expect(bridgeSource).toMatch(/createAsterBridge\(api: PreloadApi\): AsterBridge/);
    expect(bridgeSource).toMatch(/return \{ v1: api \}/);
    expect(indexSource).not.toMatch(/as unknown as/);
    expect(bridgeSource).not.toMatch(/as unknown as/);
    expect(indexSource).not.toMatch(/exposeInMainWorld\(\s*'ipcRenderer'/);
    expect(indexSource).not.toMatch(/exposeInMainWorld\('aster',\s*ipcRenderer/);
  });
});

describe('router 静态注册逻辑', () => {
  it('只在遍历 IPC_CHANNELS 的循环内注册 ipcMain.handle，不存在通配通道', () => {
    const source = readSource('apps/desktop/src/main/ipc/router.ts');

    expect(source).toContain('IPC_CHANNELS');
    expect(source).not.toContain('aster.v1.*');
    expect(source.match(/ipcMain\.handle/g) ?? []).toHaveLength(1);

    const lines = source.split('\n');
    const loopLine = lines.findIndex((line) =>
      line.includes('for (const channel of IPC_CHANNELS)'),
    );
    expect(loopLine).toBeGreaterThanOrEqual(0);

    const handleLine = lines.findIndex((line) => line.includes('ipcMain.handle'));
    expect(handleLine).toBeGreaterThan(loopLine);

    // 用简单括号计数定位 for 循环体范围，确认 handle 注册落在循环内部
    let depth = 0;
    let loopEnd = -1;
    for (let index = loopLine; index < lines.length; index += 1) {
      const current = lines[index] ?? '';
      for (const character of current) {
        if (character === '{') {
          depth += 1;
        } else if (character === '}') {
          depth -= 1;
        }
      }
      if (depth === 0) {
        loopEnd = index;
        break;
      }
    }

    expect(loopEnd).toBeGreaterThan(loopLine);
    expect(handleLine).toBeLessThanOrEqual(loopEnd);
  });
});

/**
 * 运行形态单点判定用例：直启=dev、打包=production。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { isPackagedRun } from './runtime-mode.js';
import { resolveModelProfile } from '../host/model-egress.js';

describe('isPackagedRun', () => {
  it('electron 直启（isPackaged=true 且 defaultApp=true）判为非打包', () => {
    expect(isPackagedRun({ isPackaged: true }, true)).toBe(false);
  });

  it('打包产物（isPackaged=true 且 defaultApp=false）判为打包', () => {
    expect(isPackagedRun({ isPackaged: true }, false)).toBe(true);
  });

  it('未打包且 defaultApp 缺省判为非打包', () => {
    expect(isPackagedRun({ isPackaged: false }, undefined)).toBe(false);
  });
});

describe('resolveModelProfile', () => {
  it('直启时模型档位为 dev（允许写 API Key）', () => {
    expect(resolveModelProfile(isPackagedRun({ isPackaged: true }, true))).toBe('dev');
  });

  it('打包后模型档位为 production（不接受 apiKey）', () => {
    expect(resolveModelProfile(isPackagedRun({ isPackaged: true }, false))).toBe('production');
    expect(resolveModelProfile(isPackagedRun({ isPackaged: false }, undefined))).toBe('dev');
  });
});

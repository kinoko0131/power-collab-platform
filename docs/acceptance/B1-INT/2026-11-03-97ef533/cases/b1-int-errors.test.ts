/**
 * B1-INT 验收自建用例：错误码 76 项一一对应、通道 errorCodes 全部已登记、白名单 65 项。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  AGENT_EVENT_NAMES,
  ERROR_CODES,
  ERROR_REGISTRY,
  IPC_CHANNELS,
} from '@aster/contracts';

describe('错误码登记', () => {
  it('清单与元数据一一对应', () => {
    const registryKeys = Object.keys(ERROR_REGISTRY);
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
    expect(registryKeys.length).toBe(ERROR_CODES.length);
    // 若清单有码而元数据缺失，createAppError 会在运行时抛 TypeError
    expect(registryKeys.sort()).toEqual([...ERROR_CODES].sort());
    expect(ERROR_CODES.length).toBe(76);
  });

  it('每条通道的错误码都在闭集内', () => {
    const known = new Set<string>(ERROR_CODES);
    const unknown = IPC_CHANNELS.flatMap((channel) =>
      channel.errorCodes.filter((code) => !known.has(code)).map((code) => `${channel.name}:${code}`),
    );
    expect(unknown).toEqual([]);
  });

  it('storage: 目录错误码两条并存且元数据相同', () => {
    const a = ERROR_REGISTRY['ASTER-FS-NOT-DIRECTORY'];
    const b = ERROR_REGISTRY['ASTER-FS-NOT-A-DIRECTORY'];
    expect(a.message).toBe(b.message);
    expect(a.retryable).toBe(b.retryable);
  });
});

describe('事件白名单', () => {
  it('共 65 项且无重复', () => {
    expect(AGENT_EVENT_NAMES.length).toBe(65);
    expect(new Set(AGENT_EVENT_NAMES).size).toBe(65);
    expect(AGENT_EVENT_NAMES).not.toContain('tool.invoke');
    expect(AGENT_EVENT_NAMES).toContain('tool.requested');
  });
});

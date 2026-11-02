/**
 * 工具描述符自检用例（spec/13 §1.2）：非法描述符必须在注册期失败。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { AgentRuntimeError } from '../errors.js';
import {
  assertDescriptor,
  executionMode,
  TOOL_NAME_PATTERN,
  type ToolDescriptor,
} from './descriptor.js';

function descriptor(overrides: Partial<ToolDescriptor> = {}): ToolDescriptor {
  return {
    name: 'fs.read_file',
    domain: 'fs',
    version: '1.0.0',
    description: '读取文件',
    sideEffects: ['fs.read'],
    risk: 'R0',
    requiresApproval: 'never',
    requiresCheckpoint: false,
    timeoutMs: 30_000,
    maxOutputBytes: 1_048_576,
    pathExposure: 'workspace',
    concurrency: 'per_file',
    idempotent: true,
    dryRunSupported: false,
    ...overrides,
  };
}

function reasonOf(overrides: Partial<ToolDescriptor>): string | undefined {
  try {
    assertDescriptor(descriptor(overrides));
  } catch (error) {
    if (error instanceof AgentRuntimeError) {
      return String(error.details['reason']);
    }
    throw error;
  }
  return undefined;
}

describe('assertDescriptor', () => {
  it('合法描述符通过，含单段工具名 ask_user', () => {
    expect(() => assertDescriptor(descriptor())).not.toThrow();
    expect(() => assertDescriptor(descriptor({ name: 'ask_user' }))).not.toThrow();
    expect(TOOL_NAME_PATTERN.test('fs.read_file')).toBe(true);
    expect(TOOL_NAME_PATTERN.test('Bad-Name')).toBe(false);
  });

  it('各类不合规均抛规范内部错误', () => {
    expect(reasonOf({ name: 'Bad-Name' })).toBe('tool_name_invalid');
    expect(reasonOf({ name: '' })).toBe('tool_name_invalid');
    expect(reasonOf({ timeoutMs: 500 })).toBe('tool_timeout_out_of_range');
    expect(reasonOf({ timeoutMs: 3_600_001 })).toBe('tool_timeout_out_of_range');
    expect(reasonOf({ maxOutputBytes: 0 })).toBe('tool_output_limit_invalid');
    expect(reasonOf({ requiresCheckpoint: true })).toBe('checkpoint_without_write');
    expect(reasonOf({ risk: 'R0', requiresApproval: 'policy' })).toBe('approval_without_risk');
    expect(reasonOf({})).toBeUndefined();
    expect(reasonOf({ requiresCheckpoint: true, sideEffects: ['fs.write'] })).toBeUndefined();
  });

  it('并发模式映射', () => {
    expect(executionMode(descriptor({ concurrency: 'exclusive' }))).toBe('exclusive');
    expect(executionMode(descriptor({ concurrency: 'parallel' }))).toBe('parallel');
    expect(executionMode(descriptor({ concurrency: 'per_file' }))).toBe('sequential');
    expect(executionMode(descriptor({ concurrency: 'per_session' }))).toBe('sequential');
    expect(executionMode(descriptor({ concurrency: 'per_task' }))).toBe('sequential');
  });
});

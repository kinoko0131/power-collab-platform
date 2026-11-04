/**
 * 首批 8 个工具的注册表（spec/13 全量 26 个中的本批子集）。
 * 其余工具（web/git/test/mcp 等）留待后续批次，本批不注册也不放行。
 *
 * 作者：Sam（@sam）
 */
import { validateToolDescriptorPolicy, type ErrorCode } from '@aster/contracts';
import { AgentRuntimeError } from '../errors.js';
import {
  assertDescriptor,
  type ToolDescriptor,
  type ToolExecutor,
  type ToolRegistry,
} from '../tool-bus/descriptor.js';
import { applyPatchTool } from './apply-patch.js';
import { askUserTool } from './ask-user.js';
import { BROWSER_EXECUTORS, BROWSER_TOOL_NAMES } from './browser.js';
import type { ToolContext } from './context.js';
import { grepTool } from './grep-search.js';
import { listDirTool } from './list-dir.js';
import { proposePatchTool } from './propose-patch.js';
import { readFileTool } from './read-file.js';
import { runCommandTool } from './run-command.js';
import { todoWriteTool } from './todo-write.js';

export const FIRST_BATCH_TOOL_NAMES = [
  'fs.read_file',
  'fs.list_dir',
  'search.text',
  'fs.propose_patch',
  'fs.apply_patch',
  'term.run',
  'todo.write',
  'ask_user',
] as const;

export type FirstBatchToolName = (typeof FIRST_BATCH_TOOL_NAMES)[number];

/** 按 spec/13 风险等级标注；注册时二次校验描述符一致性 */
export const FIRST_BATCH_EXECUTORS: readonly ToolExecutor<ToolContext>[] = [
  readFileTool,
  listDirTool,
  grepTool,
  proposePatchTool,
  applyPatchTool,
  runCommandTool,
  todoWriteTool,
  askUserTool,
];

/**
 * 描述符「风险×副作用×审批」自洽在注册边界的机器校验（AGENTS §7 红线 3）。
 * 不自洽即拒绝注册（宁可启动失败），具体违例码放进 details 供上层区分排查；
 * 码清单与 contracts 登记一字不差，禁止在这里悄悄放行新形态。
 */
const POLICY_REJECT_CODES: readonly ErrorCode[] = [
  'ASTER-TOOL-DESC-APPROVAL-INCOHERENT',
  'ASTER-TOOL-DESC-EGRESS-OPTOUT',
];

function assertDescriptorPolicyCoherence(descriptor: ToolDescriptor): void {
  const violation = validateToolDescriptorPolicy(descriptor, `registry.${descriptor.name}`);
  if (violation === null) return;
  if (!POLICY_REJECT_CODES.includes(violation.code)) {
    throw new AgentRuntimeError('ASTER-INTERNAL', {
      reason: 'policy_code_unregistered',
      tool: descriptor.name,
    });
  }
  throw new AgentRuntimeError('ASTER-INTERNAL', {
    reason: 'tool_descriptor_policy_violation',
    policyCode: violation.code,
    tool: descriptor.name,
  });
}

export class StaticToolRegistry implements ToolRegistry<ToolContext> {
  private readonly tools: ReadonlyMap<string, ToolExecutor<ToolContext>>;

  /**
   * `allowedNames` 必须显式传入：首批注册表继续锁定 8 个名字，
   * 浏览器工具走独立白名单，避免为了新增能力放宽首批断言。
   */
  constructor(
    executors: readonly ToolExecutor<ToolContext>[],
    allowedNames: readonly string[] = FIRST_BATCH_TOOL_NAMES,
  ) {
    const map = new Map<string, ToolExecutor<ToolContext>>();
    for (const executor of executors) {
      assertDescriptor(executor.descriptor);
      assertDescriptorPolicyCoherence(executor.descriptor);
      if (!allowedNames.includes(executor.descriptor.name)) {
        throw new AgentRuntimeError('ASTER-INTERNAL', {
          reason: 'tool_not_allowed',
          tool: executor.descriptor.name,
        });
      }
      if (map.has(executor.descriptor.name)) {
        throw new AgentRuntimeError('ASTER-INTERNAL', {
          reason: 'duplicate_tool',
          tool: executor.descriptor.name,
        });
      }
      map.set(executor.descriptor.name, executor);
    }
    this.tools = map;
  }

  get(name: string): ToolExecutor<ToolContext> | undefined {
    return this.tools.get(name);
  }

  list(): readonly ToolExecutor<ToolContext>[] {
    return [...this.tools.values()];
  }

  descriptors(): readonly ToolDescriptor[] {
    return this.list().map((executor) => executor.descriptor);
  }
}

/** 首批工具注册：数量必须恰好 8，少一个说明构建漏配 */
export function createFirstBatchRegistry(
  executors: readonly ToolExecutor<ToolContext>[] = FIRST_BATCH_EXECUTORS,
): StaticToolRegistry {
  const registry = new StaticToolRegistry(executors, FIRST_BATCH_TOOL_NAMES);
  if (registry.list().length !== FIRST_BATCH_TOOL_NAMES.length) {
    throw new AgentRuntimeError('ASTER-INTERNAL', {
      reason: 'first_batch_incomplete',
      expected: FIRST_BATCH_TOOL_NAMES.length,
      actual: registry.list().length,
    });
  }
  return registry;
}

/**
 * 浏览器工具注册（P7 二期）：独立白名单，不改变首批 8 个的断言。
 * 只有注入了预览端口才应构建；无端口时装配层不得注册这三条工具。
 */
export function createBrowserRegistry(
  executors: readonly ToolExecutor<ToolContext>[] = BROWSER_EXECUTORS,
): StaticToolRegistry {
  return new StaticToolRegistry(executors, BROWSER_TOOL_NAMES);
}

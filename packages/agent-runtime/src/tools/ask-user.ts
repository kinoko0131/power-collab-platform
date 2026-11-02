/**
 * ask_user（R0）：向用户发起结构化提问。
 * 没有可应答窗口时失败即拒绝（ASTER-UI-NO-ACTIVE-WINDOW），不允许静默伪造答案。
 *
 * 作者：Sam（@sam）
 */
import { AgentRuntimeError } from '../errors.js';
import { readOptionalNumber, readString } from '../fs/paths.js';
import type { ToolDescriptor, ToolExecution, ToolExecutor } from '../tool-bus/descriptor.js';
import type { ToolContext } from './context.js';

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_OPTIONS = 6;

export const ASK_USER_DESCRIPTOR: ToolDescriptor = {
  name: 'ask_user',
  domain: 'ui',
  version: '1.0.0',
  description: '向用户发起提问并等待应答',
  sideEffects: ['external'],
  risk: 'R0',
  requiresApproval: 'never',
  requiresCheckpoint: false,
  timeoutMs: 600_000,
  maxOutputBytes: 16_384,
  pathExposure: 'none',
  concurrency: 'parallel',
  idempotent: false,
  dryRunSupported: false,
};

function parseOptions(value: unknown): readonly string[] {
  if (value === undefined) {
    return [];
  }
  if (
    !Array.isArray(value) ||
    value.length > MAX_OPTIONS ||
    value.some((item) => typeof item !== 'string')
  ) {
    throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'options_invalid' });
  }
  return value as string[];
}

export const askUserTool: ToolExecutor<ToolContext> = {
  descriptor: ASK_USER_DESCRIPTOR,
  async execute(context, args): Promise<ToolExecution> {
    if (context.askUser === undefined) {
      throw new AgentRuntimeError('ASTER-UI-NO-ACTIVE-WINDOW', {});
    }
    const question = readString(args, 'question');
    const options = parseOptions(args['options']);
    const timeoutMs = Math.min(
      MAX_TIMEOUT_MS,
      Math.max(1_000, Math.floor(readOptionalNumber(args, 'timeoutMs') ?? DEFAULT_TIMEOUT_MS)),
    );
    const response = await context.askUser({ question, options, timeoutMs });
    if (response.timedOut) {
      throw new AgentRuntimeError('ASTER-ASK-EXPIRED', { question });
    }
    return { result: { question, answer: response.answer, answeredAt: context.now() } };
  },
};

export function askUserExecutor(): ToolExecutor<ToolContext> {
  return askUserTool;
}

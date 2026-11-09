/**
 * 市场工具（Agent 侧）：列出已装 / 安装插件 / 调用插件命令。
 *
 * 只做三件事：参数收窄、调用主进程注入的 MarketToolPort、把失败收敛成运行时错误。
 * 真正的许可校验、验签、审计与启停判定都在 MarketToolPort 背后（extension-host / market-host），
 * 工具层不得自行放行，任何"无许可也执行"的捷径都不在这里。
 *
 * 风险与审批：install / invoke 是 R2 且 requiresApproval=always，
 * 必须由调用方在用户确认后签发一次性令牌，ToolBus 校验通过才会执行（spec/13）。
 *
 * 作者：Sam（@sam）
 */
import { readOptionalString, readString } from '../fs/paths.js';
import { AgentRuntimeError } from '../errors.js';
import {
  assertDescriptor,
  type ToolDescriptor,
  type ToolExecutor,
  type ToolRegistry,
} from '../tool-bus/descriptor.js';
import type { ToolContext } from './context.js';

export interface MarketInstalledItem {
  readonly packageId: string;
  readonly name: string;
  readonly version: string;
  readonly installed: boolean;
  readonly installedVersion: string | null;
}

export interface MarketInstallOutput {
  readonly packageId: string;
  readonly version: string;
  readonly digest: string;
  readonly keyId: string;
}

export interface MarketInvokeOutput {
  readonly invokeId: string;
  readonly result: unknown;
  readonly durationMs: number;
}

/** 主进程注入的市场端口；实现方负责许可/工作区/审批约束 */
export interface MarketToolPort {
  list(): Promise<{ readonly items: readonly MarketInstalledItem[] }>;
  install(packageId: string): Promise<MarketInstallOutput>;
  invoke(input: {
    readonly packageId: string;
    readonly commandId: string;
    /** 命令声明的文件入参路径（如 hello-world 的 file）；主进程负责快照与放行根校验 */
    readonly files?: Readonly<Record<string, string>>;
  }): Promise<MarketInvokeOutput>;
}

export const MARKET_LIST_DESCRIPTOR: ToolDescriptor = {
  name: 'market.list',
  domain: 'market',
  version: '1.0.0',
  description: '列出当前组织可见的市场条目与本地已安装状态',
  sideEffects: ['network'],
  // 自洽规则（contracts/tool-descriptor-policy）：network 副作用禁止 never；
  // 升到 policy 需配套提险到 R1（tool-bus 的 approval_without_risk 守卫不允许 R0+审批）
  risk: 'R1',
  requiresApproval: 'policy',
  requiresCheckpoint: false,
  timeoutMs: 10_000,
  maxOutputBytes: 65_536,
  pathExposure: 'none',
  concurrency: 'parallel',
  idempotent: true,
  dryRunSupported: false,
};

export const MARKET_INSTALL_DESCRIPTOR: ToolDescriptor = {
  name: 'market.install',
  domain: 'market',
  version: '1.0.0',
  description: '按 packageId 从市场安装插件包（验签后才落盘）',
  sideEffects: ['network', 'external'],
  risk: 'R2',
  requiresApproval: 'always',
  requiresCheckpoint: false,
  timeoutMs: 60_000,
  maxOutputBytes: 16_384,
  pathExposure: 'none',
  concurrency: 'exclusive',
  idempotent: true,
  dryRunSupported: false,
};

export const MARKET_INVOKE_DESCRIPTOR: ToolDescriptor = {
  name: 'market.invoke',
  domain: 'market',
  version: '1.0.0',
  description: '调用已安装插件声明的一条命令（走沙箱与文件快照审计）',
  sideEffects: ['process', 'network'],
  risk: 'R2',
  requiresApproval: 'always',
  requiresCheckpoint: false,
  timeoutMs: 60_000,
  maxOutputBytes: 65_536,
  pathExposure: 'none',
  concurrency: 'exclusive',
  idempotent: false,
  dryRunSupported: false,
};

function requirePort(context: ToolContext): MarketToolPort {
  if (context.market === undefined) {
    // 未装配市场端口时必须显式失败，禁止退化成"假装安装成功"
    throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'market_port_unavailable' });
  }
  return context.market;
}

/** 端口失败统一收敛：保留 market 侧错误码为标量，便于回合层取证 */
function toRuntimeError(error: unknown): AgentRuntimeError {
  if (error instanceof AgentRuntimeError) return error;
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code: unknown }).code)
      : 'ASTER-INTERNAL';
  return new AgentRuntimeError('ASTER-INTERNAL', {
    reason: 'market_call_failed',
    marketCode: code,
  });
}

const listTool: ToolExecutor<ToolContext> = {
  descriptor: MARKET_LIST_DESCRIPTOR,
  async execute(context) {
    try {
      const listed = await requirePort(context).list();
      return { result: { items: listed.items } };
    } catch (error: unknown) {
      throw toRuntimeError(error);
    }
  },
};

const installTool: ToolExecutor<ToolContext> = {
  descriptor: MARKET_INSTALL_DESCRIPTOR,
  async execute(context, args) {
    const packageId = readString(args, 'packageId');
    try {
      const installed = await requirePort(context).install(packageId);
      return {
        result: {
          packageId: installed.packageId,
          version: installed.version,
          digest: installed.digest,
          keyId: installed.keyId,
        },
      };
    } catch (error: unknown) {
      throw toRuntimeError(error);
    }
  },
};

const invokeTool: ToolExecutor<ToolContext> = {
  descriptor: MARKET_INVOKE_DESCRIPTOR,
  async execute(context, args) {
    const packageId = readString(args, 'packageId');
    const commandId = readString(args, 'commandId');
    // 可选文件入参：命令声明了 file 参数时由调用方给出路径；无文件命令不传
    const filePath = readOptionalString(args, 'filePath');
    try {
      const called = await requirePort(context).invoke({
        packageId,
        commandId,
        ...(filePath === undefined || filePath.trim() === '' ? {} : { files: { file: filePath } }),
      });
      return {
        result: {
          invokeId: called.invokeId,
          result: called.result,
          durationMs: called.durationMs,
        },
      };
    } catch (error: unknown) {
      throw toRuntimeError(error);
    }
  },
};

/** 市场工具固定三件套；不并入 first-batch 注册表，避免改变既有门面工具数量 */
export function createMarketTools(): readonly ToolExecutor<ToolContext>[] {
  const tools = [listTool, installTool, invokeTool];
  for (const tool of tools) assertDescriptor(tool.descriptor);
  return tools;
}

export function createMarketToolRegistry(): ToolRegistry<ToolContext> {
  const tools = createMarketTools();
  return {
    get: (name) => tools.find((tool) => tool.descriptor.name === name),
    list: () => tools,
  };
}

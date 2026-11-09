/**
 * 模型可见工具的参数 schema 表（spec/57 单一事实源的代码落点）。
 *
 * 约束：
 * - 只有在此登记 schema 的工具才会进入模型请求体的 `tools` 数组；
 *   未登记的工具即使注册在执行层，也不得对模型可见（spec/57 §4）。
 * - 写路径只有 `fs.propose_patch`：`fs.write_file` / `fs.apply_patch` 注册在执行层，
 *   但不登记 schema，且运行时拒绝直接调用（模型审阅不可绕过）。
 * - schema 必须与工具 execute 实际读取的参数一致，不允许写"看起来更丰富"的假参数。
 * - 这里只描述参数结构，不含风险/审批语义；后者取自 ToolDescriptor。
 *
 * 作者：Sam（@sam）
 */
import type { ToolDescriptor } from '../tool-bus/descriptor.js';

/** 模型请求体里的单条工具声明（OpenAI function calling 的中间形态） */
export interface ModelToolSpec {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

function objectSchema(
  properties: Record<string, unknown>,
  required: readonly string[],
): Record<string, unknown> {
  return { type: 'object', properties, required, additionalProperties: false };
}

const stringProp = (description: string): Record<string, unknown> => ({
  type: 'string',
  description,
});

/**
 * 工具名 → JSON Schema。
 * 可见集 = 回合运行时装配的工具 ∩ 本表已登记；写路径只有 fs.propose_patch 一条。
 * fs.write_file / fs.apply_patch 故意不登记：模型不得直接改盘，只能提出补丁等用户应用。
 */
const patchEditsSchema = {
  type: 'array',
  description: '结构化编辑列表（与 content 二选一）',
  items: {
    type: 'object',
    properties: {
      find: stringProp('要被替换的原文片段（必须命中）'),
      replace: stringProp('替换后的内容'),
      all: { type: 'boolean', description: '命中多处时是否全部替换，缺省 false' },
    },
    required: ['find', 'replace'],
  },
};

/** 单文件补丁参数：单走 path，批量走 files[]，两者互斥 */
const patchFileProperties = {
  path: stringProp('工作区相对路径（禁止绝对路径与 .. 逃逸）'),
  edits: patchEditsSchema,
  content: stringProp('全文替换内容（与 edits 二选一）'),
};

export const TOOL_PARAMETER_SCHEMAS: Readonly<Record<string, Record<string, unknown>>> = {
  'fs.read_file': objectSchema(
    {
      path: stringProp('工作区相对路径（禁止绝对路径与 .. 逃逸）'),
      offsetLines: { type: 'number', description: '起始行（1 起），缺省 1' },
      maxLines: { type: 'number', description: '最多返回行数，受硬上限约束' },
    },
    ['path'],
  ),
  'fs.list_dir': objectSchema(
    {
      path: stringProp('工作区相对目录，缺省 "."'),
      depth: { type: 'number', description: '遍历深度，缺省 1' },
      includeHidden: { type: 'boolean', description: '是否包含隐藏项，缺省 false' },
    },
    [],
  ),
  'fs.propose_patch': {
    type: 'object',
    properties: {
      ...patchFileProperties,
      files: {
        type: 'array',
        description: '多文件提议：每项自带 path 与 edits|content，共享同一 diff 与 checkpoint',
        items: {
          type: 'object',
          properties: patchFileProperties,
          required: ['path'],
          additionalProperties: false,
          anyOf: [{ required: ['edits'] }, { required: ['content'] }],
        },
      },
    },
    required: [],
    additionalProperties: false,
    // 单文件（path）与批量（files）二选一，不允许同时出现
    anyOf: [{ required: ['path'] }, { required: ['files'] }],
  },
  'market.list': objectSchema({}, []),
  'market.install': objectSchema(
    { packageId: stringProp('市场条目 id；必须属于当前组织可见范围') },
    ['packageId'],
  ),
  'market.invoke': objectSchema(
    {
      packageId: stringProp('已安装且已启用的插件 id'),
      commandId: stringProp('manifest.commands 中声明的命令 id'),
      params: { type: 'object', description: '普通参数（按命令 inputSchema）' },
      filePath: stringProp('命令声明的文件入参：工作区相对路径，由主进程做快照与放行校验'),
    },
    ['packageId', 'commandId'],
  ),
  // 浏览器工具：参数与 browser.ts 的 execute 实际读取项一致。
  // 地址合法性仍由宿主 preview-policy 判定，这里只声明形状。
  'browser.navigate': objectSchema(
    {
      url: stringProp(
        '要打开的 http/https 地址；file:/data:/javascript: 与本地绝对路径会被宿主拒绝',
      ),
    },
    ['url'],
  ),
  'browser.screenshot': objectSchema({}, []),
  'browser.console': objectSchema(
    {
      limit: { type: 'number', description: '最多返回的控制台条目数；宿主会再次收敛上限' },
    },
    [],
  ),
};

/**
 * 描述符 → 模型工具声明；未登记 schema 的工具返回 null（调用方必须跳过并登记到"未进入视野"清单）。
 */
export function toModelToolSpec(descriptor: ToolDescriptor): ModelToolSpec | null {
  const parameters = TOOL_PARAMETER_SCHEMAS[descriptor.name];
  if (parameters === undefined) return null;
  return { name: descriptor.name, description: descriptor.description, parameters };
}

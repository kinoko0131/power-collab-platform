/**
 * 浏览器工具（P7 二期，spec/56）：让 Agent 驱动内置预览并留下证据。
 *
 * 三条工具与三条 IPC 通道一一对应，执行体只依赖注入的 `PreviewToolPort`：
 * - browser.navigate（R2/network，每次审批）：打开 http(s) 页面；协议与主机白名单都在
 *   宿主侧判定（`preview-policy.checkPreviewEgress`），运行时不复制规则也不放宽档位；
 * - browser.screenshot（R0）：截取 guest 页面，产物是真落盘文件（带 sha256）；
 * - browser.console（R0）：读取已脱敏、已限容的控制台条目。
 *
 * navigate 之所以是 R2 + `always`：一次导航就是一次真实出网请求，属于「代码默认不出内网」
 * 的边界动作，不得由模型单方面静默触发（AGENTS §7 红线 3）；它同时是非幂等的，
 * 超时后禁止自动重放。
 *
 * 没有可预览面板时由宿主端口抛 `ASTER-PREVIEW-NO-PANEL`，工具如实失败；
 * 这里不吞错误、不返回伪造结果。
 *
 * 作者：Sam（@sam）
 */
import { AgentRuntimeError, RUNTIME_ERROR_CODES } from '../errors.js';
import { readOptionalNumber, readString } from '../fs/paths.js';
import type {
  ToolArguments,
  ToolDescriptor,
  ToolExecution,
  ToolExecutor,
} from '../tool-bus/descriptor.js';
import type { ToolContext, PreviewToolPort } from './context.js';

/** 工具执行时取会话键：优先 sessionId，缺失时退化为 taskId（会话即任务） */
function sessionKey(context: ToolContext, invocation: { readonly sessionId?: string }): string {
  return invocation.sessionId ?? context.taskId;
}

/**
 * navigate 是 Agent 唯一能直接触发外部网络请求的入口：R2 + 每次审批。
 * requiresApproval 用 `always` 而不是 `policy`：同一会话内的第二次导航同样是新的出网动作，
 * 不能因为「上次批过」而静默放行（AGENTS §7 红线 3）。
 */
const NAVIGATE_DESCRIPTOR: ToolDescriptor = {
  name: 'browser.navigate',
  domain: 'web',
  version: '1.0.0',
  description: '在内置预览面板打开 http/https 页面（需人工审批，且受出网白名单约束）',
  sideEffects: ['network'],
  risk: 'R2',
  requiresApproval: 'always',
  requiresCheckpoint: false,
  timeoutMs: 15_000,
  maxOutputBytes: 16_384,
  pathExposure: 'none',
  concurrency: 'per_session',
  // 非幂等：超时后不得自动重放（AGENTS §7 红线 8）
  idempotent: false,
  dryRunSupported: false,
};

const SCREENSHOT_DESCRIPTOR: ToolDescriptor = {
  name: 'browser.screenshot',
  domain: 'web',
  version: '1.0.0',
  description: '截取内置预览当前页面并落盘为带 sha256 的产物',
  sideEffects: ['fs.write'],
  // 自洽规则（contracts/tool-descriptor-policy）：fs.write 副作用禁止 never；
  // 截图产物确实落盘，审批口径与其余写路径一致取 policy，风险相应提到 R1
  risk: 'R1',
  requiresApproval: 'policy',
  requiresCheckpoint: false,
  timeoutMs: 20_000,
  maxOutputBytes: 16_384,
  pathExposure: 'none',
  concurrency: 'per_session',
  idempotent: false,
  dryRunSupported: false,
};

const CONSOLE_DESCRIPTOR: ToolDescriptor = {
  name: 'browser.console',
  domain: 'web',
  version: '1.0.0',
  description: '读取内置预览页面的控制台条目（已脱敏、限容）',
  sideEffects: ['none'],
  risk: 'R0',
  requiresApproval: 'never',
  requiresCheckpoint: false,
  timeoutMs: 5_000,
  maxOutputBytes: 65_536,
  pathExposure: 'none',
  concurrency: 'per_session',
  idempotent: true,
  dryRunSupported: false,
};

export const navigateTool: ToolExecutor<ToolContext> = {
  descriptor: NAVIGATE_DESCRIPTOR,
  async execute(context, args, invocation): Promise<ToolExecution> {
    const preview = requirePreview(context);
    const url = readString(args, 'url');
    const result = await withPreviewError(() =>
      preview.navigate({
        traceId: invocation.traceId,
        sessionId: sessionKey(context, invocation),
        url,
      }),
    );
    return { result: { url: result.url } };
  },
};

export const screenshotTool: ToolExecutor<ToolContext> = {
  descriptor: SCREENSHOT_DESCRIPTOR,
  async execute(context, _args, invocation): Promise<ToolExecution> {
    const preview = requirePreview(context);
    const artifact = await withPreviewError(() =>
      preview.screenshot({
        traceId: invocation.traceId,
        sessionId: sessionKey(context, invocation),
      }),
    );
    return {
      result: {
        artifactId: artifact.artifactId,
        sha256: artifact.sha256,
        bytes: artifact.bytes,
        width: artifact.width,
        height: artifact.height,
        at: artifact.at,
      },
      artifacts: [
        {
          kind: 'screenshot',
          ref: artifact.artifactId,
          bytes: artifact.bytes,
          sha256: artifact.sha256,
        },
      ],
    };
  },
};

export const consoleTool: ToolExecutor<ToolContext> = {
  descriptor: CONSOLE_DESCRIPTOR,
  async execute(context, args, invocation): Promise<ToolExecution> {
    const preview = requirePreview(context);
    // 渲染层/模型侧不能放大缓冲：上限在宿主缓冲层再次收敛
    const limit = readOptionalNumber(args, 'limit');
    const result = await withPreviewError(() =>
      preview.readConsole({
        traceId: invocation.traceId,
        sessionId: sessionKey(context, invocation),
        ...(limit === undefined ? {} : { limit }),
      }),
    );
    return {
      result: {
        entries: result.entries,
        truncated: result.truncated,
        dropped: result.dropped,
      },
    };
  },
};

export const BROWSER_TOOL_NAMES = [
  'browser.navigate',
  'browser.screenshot',
  'browser.console',
] as const;

export const BROWSER_EXECUTORS: readonly ToolExecutor<ToolContext>[] = [
  navigateTool,
  screenshotTool,
  consoleTool,
];

/** 无预览端口时明确失败，而不是让工具“成功但什么都没做” */
function requirePreview(context: ToolContext): PreviewToolPort {
  if (context.preview === undefined) {
    throw new AgentRuntimeError('ASTER-INTERNAL', { reason: 'preview_port_missing' });
  }
  return context.preview;
}

/**
 * 宿主端口抛的是契约 AppError：取回其 code 并转成运行时错误，
 * 保证 `ASTER-PREVIEW-NO-PANEL` 等码原样出现在 tool.result，而不是统一 INTERNAL。
 * 端口的拒绝原因（如 `host-not-allowlisted`）必须一并透出：出网白名单拒绝与地址非法
 * 在审计上不可混为一谈，否则排障时看不出是策略拦的还是用户输错。
 */
async function withPreviewError<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error: unknown) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && (RUNTIME_ERROR_CODES as readonly string[]).includes(code)) {
      const portReason = (error as { details?: { reason?: unknown } }).details?.reason;
      throw new AgentRuntimeError(code as AgentRuntimeError['code'], {
        reason: 'preview_port',
        ...(typeof portReason === 'string' ? { denyReason: portReason } : {}),
      });
    }
    throw error;
  }
}

export type BrowserArgs = ToolArguments;

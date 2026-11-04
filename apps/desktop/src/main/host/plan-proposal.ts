/**
 * 计划来源（spec/54 §6.1）。
 *
 * 本阶段给出确定性计划器作为缺省实现：从用户指令中抽取第一个工作区相对路径，
 * 生成一个 diff 步骤；抽取不到路径时生成一个「回应用户」的只读步骤。
 * 装配根可注入 planProposal 端口替换为模型回合 / 任务状态机产出的计划。
 *
 * 作者：Sam（@sam）
 */
export type PlanGate = 'none' | 'diff';

export interface PlanProposalStep {
  readonly title: string;
  readonly summary: string;
  readonly target: string;
  readonly gate: PlanGate;
  readonly risk: 'R0' | 'R1';
  readonly acceptance: string;
}

export interface PlanProposal {
  readonly goal: string;
  readonly riskSummary: string;
  readonly steps: readonly PlanProposalStep[];
}

export interface PlanProposalInput {
  readonly taskId: string;
  readonly sessionId: string;
  readonly instruction: string;
  readonly workspaceRoot: string | null;
}

export type PlanProposalPort = (input: PlanProposalInput) => Promise<PlanProposal>;

/** 代码类扩展名：优先识别这些文件，避免把 aster.v1.agent 这类标识符当成路径 */
const CODE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'json',
  'md',
  'yaml',
  'yml',
  'css',
  'scss',
  'html',
  'py',
  'go',
  'rs',
  'java',
  'kt',
  'swift',
  'c',
  'cc',
  'cpp',
  'h',
  'toml',
  'txt',
  'sh',
]);

const PATH_TOKEN = /(?:[A-Za-z0-9_.@-]+\/)*[A-Za-z0-9_-]+\.[A-Za-z0-9]{1,8}/g;

/** 显式 http(s) 地址：只认完整 URL，避免把普通单词误判成页面 */
const URL_TOKEN = /https?:\/\/[^\s"'<>）)]+/gi;

/** 从指令中抽取第一个可信的文件相对路径（不含 URL、协议标识） */
export function extractTargetPath(instruction: string): string | null {
  // 先剔除完整 URL：`https://example.com/app.js` 里的 `example.com/app.js`
  // 会被路径模式误命中，导致「打开页面」被错判成文件修改
  const withoutUrls = instruction.replace(URL_TOKEN, ' ');
  const matches = withoutUrls.match(PATH_TOKEN) ?? [];
  for (const raw of matches) {
    if (raw.includes('://') || raw.startsWith('http')) continue;
    const candidate = raw.replace(/^\.\//, '');
    if (candidate.length === 0 || candidate.length > 200) continue;
    const lastDot = candidate.lastIndexOf('.');
    const extension = candidate.slice(lastDot + 1).toLowerCase();
    const hasDirectory = candidate.includes('/');
    // 无目录且扩展名不在代码清单内时，大概率是版本号/协议名而非文件
    if (!hasDirectory && !CODE_EXTENSIONS.has(extension)) continue;
    return candidate;
  }
  return null;
}

/** 从指令中抽取第一个可预览的 http(s) 地址；无地址时返回 null */
export function extractPreviewUrl(instruction: string): string | null {
  const matches = instruction.match(URL_TOKEN) ?? [];
  for (const raw of matches) {
    // 句末标点不属于地址，先剥掉再交给 URL 解析
    const candidate = raw.replace(/[.,;:!?]+$/, '');
    try {
      const parsed = new URL(candidate);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname !== '') {
        return parsed.href;
      }
    } catch {
      // 非法地址交给宿主预览策略拒绝，计划阶段不补全
    }
  }
  return null;
}

export function createInstructionPlan(input: {
  readonly instruction: string;
  readonly workspaceRoot: string | null;
}): PlanProposal {
  const goal = input.instruction.trim().slice(0, 200) || '继续当前任务';
  const target = extractTargetPath(input.instruction);
  if (target === null) {
    // 打开/检查页面：只读网络动作，不产生 diff，因此沿用既有的 gate='none'
    const previewUrl = extractPreviewUrl(input.instruction);
    if (previewUrl !== null) {
      return {
        goal,
        riskSummary: 'R1：打开外部页面（只读）',
        steps: [
          {
            title: '打开/检查页面',
            summary: goal,
            target: previewUrl,
            gate: 'none',
            risk: 'R1',
            acceptance: '页面在内置预览面板打开，可读取截图与控制台结果',
          },
        ],
      };
    }
    return {
      goal,
      riskSummary: 'R0：只读/回答',
      steps: [
        {
          title: '回应用户',
          summary: goal,
          target: '',
          gate: 'none',
          risk: 'R0',
          acceptance: '给出用户可见的回答',
        },
      ],
    };
  }
  return {
    goal,
    riskSummary: 'R1：单文件修改',
    steps: [
      {
        title: `编辑 ${target}`,
        summary: goal,
        target,
        gate: 'diff',
        risk: 'R1',
        acceptance: '目标文件按指令更新，diff 可应用并可回滚',
      },
    ],
  };
}

/**
 * Skill 资产注入（spec/24 §3.3、§3.5）。
 *
 * 注入点选择「系统提示」而非「工具集」：
 * - SKILL.md 是提示资产，不含可执行命令/入口，无法映射为工具；
 * - skill 的 config 是运行参数，不是调用能力；
 * - 系统提示注入对模型适配器零改动，且天然按回合生效、可开关。
 *
 * 失败必须显式记录：单个 skill 加载失败只跳过该 skill，回合继续，
 * 失败原因随结果返回，不静默吞掉，也不把错误正文写进提示。
 *
 * 作者：Sam（@sam）
 */

/** 主进程 host 传给运行时的最小 skill 视图；不含 config 值，避免把密钥带进提示 */
export interface SkillPromptRecord {
  readonly packageId: string;
  readonly version: string;
  readonly digest: string;
  readonly body: string;
  /** 展示名；缺省用 packageId */
  readonly name?: string;
}

export interface SkillPromptLoadInput {
  readonly packageId: string;
  readonly version?: string;
}

/** 加载端口：生产由主进程 `ExtensionHost.loadSkill` 实现 */
export type SkillPromptLoader = (input: SkillPromptLoadInput) => Promise<SkillPromptRecord>;

export interface InjectedSkillRecord {
  readonly packageId: string;
  readonly version: string;
  readonly digest: string;
  readonly bytes: number;
  readonly name: string;
}

export interface SkillInjectionFailure {
  readonly packageId: string;
  readonly code: string;
  readonly reason: string;
}

export interface SkillInjectionResult {
  /** 已渲染的系统提示片段；无注入时为空串 */
  readonly section: string;
  /** 本次实际注入的 skill 元数据，用于回合级追溯 */
  readonly injected: readonly InjectedSkillRecord[];
  /** 本次加载失败但未阻断回合的 skill，用于观测 */
  readonly failures: readonly SkillInjectionFailure[];
}

function failureFor(packageId: string, error: unknown): SkillInjectionFailure {
  const record = error as { code?: unknown; message?: unknown } | null;
  // 回落到已登记的市场错误码，避免派生错误码闭集出现未登记项
  const code = typeof record?.code === 'string' ? record.code : 'ASTER-MKT-SKILL-LOAD-FAILED';
  const reason = typeof record?.message === 'string' ? record.message : String(error);
  return { packageId, code, reason: reason.slice(0, 200) };
}

/** 单个 SKILL.md 正文字节上限（约 8k token），超限拒绝注入而非截断 */
export const SKILL_BODY_BYTE_LIMIT = 32_000;
/** 一次回合内所有 skill 正文字节总量上限（约 16k token） */
export const SKILL_TOTAL_BYTE_LIMIT = 64_000;

/**
 * 按选择顺序加载并渲染 skill；去重但保留首次出现顺序。
 * 单个失败不会抛出，只进入 failures。
 * 超限的 skill 直接拒绝并记录原因，避免挤压其他上下文层。
 */
export async function buildSkillInjection(input: {
  readonly packageIds: readonly string[];
  readonly load: SkillPromptLoader;
}): Promise<SkillInjectionResult> {
  const injected: InjectedSkillRecord[] = [];
  const failures: SkillInjectionFailure[] = [];
  const blocks: string[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;

  for (const rawId of input.packageIds) {
    const packageId = rawId.trim();
    if (packageId === '' || seen.has(packageId)) continue;
    seen.add(packageId);
    try {
      const skill = await input.load({ packageId });
      if (skill.body.trim() === '') {
        failures.push({
          packageId,
          code: 'ASTER-MKT-SKILL-LOAD-FAILED',
          reason: 'SKILL.md 正文为空',
        });
        continue;
      }
      const bytes = new TextEncoder().encode(skill.body).length;
      if (bytes > SKILL_BODY_BYTE_LIMIT) {
        failures.push({
          packageId,
          code: 'ASTER-MKT-SKILL-LOAD-FAILED',
          reason: `SKILL.md 超过单条上限：${bytes} > ${SKILL_BODY_BYTE_LIMIT} 字节`,
        });
        continue;
      }
      if (totalBytes + bytes > SKILL_TOTAL_BYTE_LIMIT) {
        failures.push({
          packageId,
          code: 'ASTER-MKT-SKILL-LOAD-FAILED',
          reason: `技能注入超过总量上限：${totalBytes + bytes} > ${SKILL_TOTAL_BYTE_LIMIT} 字节`,
        });
        continue;
      }
      totalBytes += bytes;
      const name = skill.name ?? skill.packageId;
      injected.push({
        packageId: skill.packageId,
        version: skill.version,
        digest: skill.digest,
        bytes,
        name,
      });
      blocks.push(`### ${name} (${skill.packageId}@${skill.version})\n${skill.body.trim()}`);
    } catch (error) {
      failures.push(failureFor(packageId, error));
    }
  }

  return {
    section: blocks.length === 0 ? '' : ['【技能资产（由会话/用户选择）】', ...blocks].join('\n\n'),
    injected,
    failures,
  };
}

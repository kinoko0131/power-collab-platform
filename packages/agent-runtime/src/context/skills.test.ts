/**
 * Skill 注入单元测试：渲染、去重、失败不阻断。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { buildSkillInjection, type SkillPromptLoader } from './skills.js';

function loaderFor(
  records: Record<string, { body: string; name?: string; version?: string }>,
): SkillPromptLoader {
  return async (input) => {
    const record = records[input.packageId];
    if (record === undefined) {
      throw Object.assign(new Error(`未安装 ${input.packageId}`), {
        code: 'ASTER-MKT-SKILL-LOAD-FAILED',
      });
    }
    return {
      packageId: input.packageId,
      version: record.version ?? '1.0.0',
      digest: `sha256:${input.packageId.length.toString(16).padStart(64, '0')}`,
      body: record.body,
      ...(record.name === undefined ? {} : { name: record.name }),
    };
  };
}

describe('buildSkillInjection', () => {
  it('按选择顺序渲染系统提示片段，并记录注入元数据', async () => {
    const result = await buildSkillInjection({
      packageIds: ['pc.skill.a', 'pc.skill.b'],
      load: loaderFor({
        'pc.skill.a': { body: '只输出 JSON。', name: 'JSON 格式' },
        'pc.skill.b': { body: '回答使用中文。' },
      }),
    });
    expect(result.section).toContain('【技能资产（由会话/用户选择）】');
    expect(result.section.indexOf('pc.skill.a')).toBeLessThan(result.section.indexOf('pc.skill.b'));
    expect(result.section).toContain('只输出 JSON。');
    expect(result.injected).toHaveLength(2);
    expect(result.injected[0]).toMatchObject({
      packageId: 'pc.skill.a',
      version: '1.0.0',
      name: 'JSON 格式',
      bytes: new TextEncoder().encode('只输出 JSON。').length,
    });
    expect(result.failures).toEqual([]);
  });

  it('重复 packageId 只注入一次', async () => {
    const result = await buildSkillInjection({
      packageIds: ['pc.skill.a', 'pc.skill.a'],
      load: loaderFor({ 'pc.skill.a': { body: '规则 A' } }),
    });
    expect(result.injected).toHaveLength(1);
    expect(result.section.match(/### /g)).toHaveLength(1);
  });

  it('单个 skill 加载失败只记录原因，其余 skill 继续注入', async () => {
    const result = await buildSkillInjection({
      packageIds: ['pc.skill.a', 'pc.skill.missing', 'pc.skill.b'],
      load: loaderFor({
        'pc.skill.a': { body: '规则 A' },
        'pc.skill.b': { body: '规则 B' },
      }),
    });
    expect(result.injected.map((item) => item.packageId)).toEqual(['pc.skill.a', 'pc.skill.b']);
    expect(result.failures).toEqual([
      {
        packageId: 'pc.skill.missing',
        code: 'ASTER-MKT-SKILL-LOAD-FAILED',
        reason: '未安装 pc.skill.missing',
      },
    ]);
  });

  it('空正文按加载失败处理，不把空块写进系统提示', async () => {
    const result = await buildSkillInjection({
      packageIds: ['pc.skill.empty'],
      load: loaderFor({ 'pc.skill.empty': { body: '   ' } }),
    });
    expect(result.section).toBe('');
    expect(result.failures[0]).toMatchObject({
      packageId: 'pc.skill.empty',
      code: 'ASTER-MKT-SKILL-LOAD-FAILED',
    });
  });

  it('未选择任何 skill 时返回空片段', async () => {
    const result = await buildSkillInjection({
      packageIds: [],
      load: loaderFor({}),
    });
    expect(result).toEqual({ section: '', injected: [], failures: [] });
  });
});

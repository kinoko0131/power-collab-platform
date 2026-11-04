// @vitest-environment jsdom
/**
 * 会话头部技能入口的渲染与保存行为。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { createSkillPicker, type SkillPickerBridge, type SkillSaveResult } from './skill-picker.js';
import { makeState, makeTask } from '../__tests__/fixtures.js';

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function makeBridge(
  saveCalls: Array<{
    sessionId: string;
    skillPackageIds: readonly string[];
  }>,
): SkillPickerBridge {
  return {
    async listInstalled() {
      return {
        ok: true,
        items: [
          { packageId: 'pc.skill.json', name: 'JSON 输出', version: '0.1.0' },
          { packageId: 'pc.skill.zh', name: '中文规范', version: '0.2.0' },
        ],
      };
    },
    async save(input): Promise<SkillSaveResult> {
      saveCalls.push({ ...input, skillPackageIds: [...input.skillPackageIds] });
      return { ok: true };
    },
  };
}

describe('会话技能选择入口', () => {
  it('无活动任务时入口隐藏，有任务时显示并回显已选数量', () => {
    const picker = createSkillPicker({ bridge: makeBridge([]) });
    picker.update(makeState(null));
    expect(picker.element.hidden).toBe(true);

    picker.update(makeState(makeTask({ skillPackageIds: ['pc.skill.json'] })));
    expect(picker.element.hidden).toBe(false);
    const button = picker.element.querySelector<HTMLButtonElement>('.pc-chat__skillbtn');
    expect(button?.textContent).toContain('技能');
    // 角标只显示数字，不附带文案
    const badge = picker.element.querySelector<HTMLElement>('.pc-skills__badge');
    expect(badge?.textContent).toBe('1');
    expect(badge?.hidden).toBe(false);
    expect(button?.title).toBe('本会话已选择 1 个技能');

    // 空选择时角标完全隐藏
    picker.update(makeState(makeTask({ skillPackageIds: [] })));
    expect(badge?.hidden).toBe(true);
  });

  it('点击后列出已安装 skill，保存经真实桥写入并回显', async () => {
    const saveCalls: Parameters<typeof makeBridge>[0] = [];
    const notices: string[] = [];
    const task = makeTask({ skillPackageIds: ['pc.skill.json'] });
    const picker = createSkillPicker({
      bridge: makeBridge(saveCalls),
      onNotice: (text) => notices.push(text),
    });
    picker.update(makeState(task));

    const button = picker.element.querySelector<HTMLButtonElement>('.pc-chat__skillbtn');
    button?.click();
    await flush();

    const pop = picker.element.querySelector<HTMLElement>('.pc-skills__pop');
    expect(pop?.hidden).toBe(false);
    const labels = Array.from(picker.element.querySelectorAll('.pc-skills__item'));
    expect(labels).toHaveLength(2);
    const boxes = Array.from(
      picker.element.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    );
    expect(boxes[0]?.checked).toBe(true);
    expect(boxes[1]?.checked).toBe(false);

    // 渲染证据：打开后的弹层 DOM（仅在显式要求时输出，避免污染常规测试日志）
    if (process.env['SKILL_PICKER_EVIDENCE'] === '1') {
      // eslint-disable-next-line no-console -- 仅在显式证据模式下输出渲染 DOM
      console.log(`[skill-picker render]\n${pop?.outerHTML ?? ''}`);
    }

    // 改选：取消第一个、勾选第二个
    if (boxes[0] !== undefined) boxes[0].checked = false;
    if (boxes[1] !== undefined) boxes[1].checked = true;
    picker.element.querySelector<HTMLButtonElement>('.pc-skills__btn--primary')?.click();
    await flush();

    expect(saveCalls).toEqual([
      {
        sessionId: task.taskId,
        skillPackageIds: ['pc.skill.zh'],
      },
    ]);
    expect(notices).toEqual(['技能选择已保存（1 个）']);
    expect(pop?.hidden).toBe(true);
    expect(
      picker.element.querySelector<HTMLButtonElement>('.pc-chat__skillbtn')?.textContent,
    ).toContain('1');
  });

  it('取消不写 IPC，重新打开仍保持原选择', async () => {
    const saveCalls: Parameters<typeof makeBridge>[0] = [];
    const task = makeTask({ skillPackageIds: ['pc.skill.json'] });
    const picker = createSkillPicker({ bridge: makeBridge(saveCalls) });
    picker.update(makeState(task));

    picker.element.querySelector<HTMLButtonElement>('.pc-chat__skillbtn')?.click();
    await flush();
    const boxes = Array.from(
      picker.element.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    );
    if (boxes[0] !== undefined) boxes[0].checked = false;
    picker.element.querySelector<HTMLButtonElement>('.pc-skills__btn')?.click();
    await flush();
    expect(saveCalls).toHaveLength(0);

    picker.element.querySelector<HTMLButtonElement>('.pc-chat__skillbtn')?.click();
    await flush();
    const reopened = Array.from(
      picker.element.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    );
    expect(reopened[0]?.checked).toBe(true);
  });

  it('保存失败时在弹层内显示错误码，不误报成功', async () => {
    const bridge = makeBridge([]);
    const failing: SkillPickerBridge = {
      ...bridge,
      async save() {
        return { ok: false, error: { code: 'ASTER-SESSION-NOT-FOUND', message: '会话不存在' } };
      },
    };
    const picker = createSkillPicker({ bridge: failing });
    picker.update(makeState(makeTask({ skillPackageIds: [] })));
    picker.element.querySelector<HTMLButtonElement>('.pc-chat__skillbtn')?.click();
    await flush();
    picker.element.querySelector<HTMLButtonElement>('.pc-skills__btn--primary')?.click();
    await flush();
    expect(picker.element.querySelector('.pc-skills__msg')?.textContent).toContain(
      'ASTER-SESSION-NOT-FOUND',
    );
    expect(picker.element.querySelector<HTMLElement>('.pc-skills__pop')?.hidden).toBe(false);
  });
});

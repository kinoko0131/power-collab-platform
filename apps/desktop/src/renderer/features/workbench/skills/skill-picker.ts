/**
 * 会话级技能选择入口（极简版）。
 *
 * 只做三件事：读取已安装 skills、勾选后经真实 IPC 保存、把当前选择回显到按钮。
 * 保存走独立的 `session.update` 白名单通道（只写 skillPackageIds），
 * 写入落在会话索引，下一次回合由 `buildTurnContext` 读取并注入系统提示。
 *
 * 作者：Sam（@sam）
 */
import type { PreloadApi } from '@aster/contracts';
import { activeTask } from '../machine.js';
import type { WorkbenchState } from '../types.js';
import { el } from '../views/primitives.js';

export interface SkillOption {
  readonly packageId: string;
  readonly name: string;
  readonly version: string;
}

interface SkillError {
  readonly code: string;
  readonly message: string;
}

export type SkillListResult =
  | { readonly ok: true; readonly items: readonly SkillOption[] }
  | { readonly ok: false; readonly error: SkillError };

export type SkillSaveResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: SkillError };

/** 测试可注入的桥；生产默认直连 preload 的 market/session 命名空间 */
export interface SkillPickerBridge {
  listInstalled(): Promise<SkillListResult>;
  save(input: {
    readonly sessionId: string;
    readonly skillPackageIds: readonly string[];
  }): Promise<SkillSaveResult>;
}

type PreloadV1 = PreloadApi;

function createPreloadBridge(): SkillPickerBridge | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { aster?: { v1?: PreloadV1 } }).aster?.v1;
  if (api === undefined || api.market === undefined || api.session === undefined) return null;
  return {
    async listInstalled() {
      const result = await api.market.list();
      if (!result.ok) return { ok: false, error: result.error };
      const items = result.value.items
        .filter((item) => item.kind === 'skill' && item.installed)
        .map((item) => ({
          packageId: item.packageId,
          name: item.name,
          version: item.installedVersion ?? item.version,
        }));
      return { ok: true, items };
    },
    async save(input) {
      const result = await api.session.update({
        sessionId: input.sessionId,
        skillPackageIds: [...input.skillPackageIds],
      });
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    },
  };
}

export interface SkillPickerView {
  readonly element: HTMLElement;
  update(state: WorkbenchState): void;
}

export interface SkillPickerOptions {
  readonly bridge?: SkillPickerBridge;
  readonly onNotice?: (text: string) => void;
}

export function createSkillPicker(options: SkillPickerOptions = {}): SkillPickerView {
  const bridge = options.bridge ?? createPreloadBridge();

  const anchor = el('div', { className: 'pc-skills' });
  const trigger = el('button', {
    className: 'pc-chat__skillbtn',
    text: '技能',
    attrs: { type: 'button', 'aria-expanded': 'false' },
  });
  const count = el('span', { className: 'pc-skills__badge' });
  count.hidden = true;
  trigger.append(count);

  const popover = el('div', { className: 'pc-skills__pop', attrs: { role: 'dialog' } });
  popover.hidden = true;
  const popTitle = el('div', { className: 'pc-skills__title', text: '选择会话技能' });
  const list = el('div', { className: 'pc-skills__list', attrs: { role: 'group' } });
  const message = el('div', { className: 'pc-skills__msg', attrs: { role: 'status' } });
  const cancel = el('button', {
    className: 'pc-skills__btn',
    text: '取消',
    attrs: { type: 'button' },
  });
  const save = el('button', {
    className: 'pc-skills__btn pc-skills__btn--primary',
    text: '保存',
    attrs: { type: 'button' },
  });
  const foot = el('div', { className: 'pc-skills__foot' });
  foot.append(cancel, save);
  popover.append(popTitle, list, message, foot);
  anchor.append(trigger, popover);

  let sessionId: string | null = null;
  let selected = new Set<string>();
  let opened = false;
  let busy = false;
  let openToken = 0;

  function close(): void {
    opened = false;
    popover.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    message.textContent = '';
  }

  function renderCount(): void {
    // 只显示极小角标数字，不写文案；为空时完全隐藏
    count.textContent = selected.size === 0 ? '' : String(selected.size);
    count.hidden = selected.size === 0;
    trigger.title =
      selected.size === 0 ? '本会话未选择技能' : `本会话已选择 ${selected.size} 个技能`;
  }

  function renderList(items: readonly SkillOption[]): void {
    list.replaceChildren();
    if (items.length === 0) {
      list.append(
        el('div', { className: 'pc-skills__empty', text: '暂无已安装技能，请先在市场安装。' }),
      );
      return;
    }
    for (const item of items) {
      const label = el('label', { className: 'pc-skills__item' });
      const box = el('input', { attrs: { type: 'checkbox' } });
      box.checked = selected.has(item.packageId);
      // 同步默认态，便于快照/审计时看到勾选结果
      box.defaultChecked = box.checked;
      box.value = item.packageId;
      const text = el('span', { className: 'pc-skills__itemtext' });
      text.append(
        el('strong', { text: item.name }),
        el('span', { className: 'pc-skills__meta', text: `${item.packageId}@${item.version}` }),
      );
      label.append(box, text);
      list.append(label);
    }
  }

  async function open(): Promise<void> {
    if (opened) {
      close();
      return;
    }
    opened = true;
    popover.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    message.textContent = '';
    list.replaceChildren(el('div', { className: 'pc-skills__empty', text: '正在读取已安装技能…' }));
    const token = (openToken += 1);
    if (bridge === null) {
      message.textContent = '当前进程未暴露市场通道，无法读取技能。';
      return;
    }
    // 不缓存列表：每次打开都实拉 market.list，安装/卸载后的选择项立即反映最新状态
    const result = await bridge.listInstalled();
    // 面板已被关闭或切换会话时，丢弃过期结果
    if (token !== openToken || !opened) return;
    if (!result.ok) {
      list.replaceChildren();
      message.textContent = `读取失败：${result.error.code} ${result.error.message}`;
      return;
    }
    renderList(result.items);
  }

  trigger.addEventListener('click', () => {
    void open();
  });
  cancel.addEventListener('click', () => close());

  save.addEventListener('click', () => {
    if (busy) return;
    if (sessionId === null) {
      message.textContent = '当前没有可保存的会话。';
      return;
    }
    if (bridge === null) {
      message.textContent = '当前进程未暴露会话通道，无法保存。';
      return;
    }
    const boxes = Array.from(list.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
    const next = boxes.filter((box) => box.checked).map((box) => box.value);
    busy = true;
    save.setAttribute('disabled', 'true');
    message.textContent = '正在保存…';
    void bridge
      .save({ sessionId, skillPackageIds: next })
      .then((result) => {
        if (!result.ok) {
          message.textContent = `保存失败：${result.error.code} ${result.error.message}`;
          return;
        }
        selected = new Set(next);
        renderCount();
        close();
        options.onNotice?.(`技能选择已保存（${next.length} 个）`);
      })
      .finally(() => {
        busy = false;
        save.removeAttribute('disabled');
      });
  });

  return {
    element: anchor,
    update(state: WorkbenchState) {
      const task = activeTask(state);
      if (task === null) {
        anchor.hidden = true;
        close();
        return;
      }
      anchor.hidden = false;
      const fromTask = new Set(task.skillPackageIds ?? []);
      if (sessionId !== task.taskId) {
        sessionId = task.taskId;
        selected = fromTask;
        close();
      } else if (!opened) {
        // 弹层关闭时以任务数据为准；打开期间不覆盖用户尚未保存的勾选
        selected = fromTask;
      }
      renderCount();
    },
  };
}

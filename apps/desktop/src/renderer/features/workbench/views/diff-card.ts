/**
 * 对话内变更卡片：跟随消息流展示文件、行数统计与可展开差异。
 *
 * 只有拿到真实 diffId/checkpointId 才渲染应用/回滚按钮；宿主尚未推送
 * diff 事件时只展示只读预览，避免出现“没有上下文的成功按钮”。
 *
 * 作者：Sam（@sam）
 */
import { t } from '../i18n.js';
import type { DiffFile, GatewayResult, TaskView } from '../types.js';
import { button, el, icon } from './primitives.js';

/** 卡片动作状态机：由网关结果驱动，失败停留可见态而非回退成成功 */
export type DiffCardStatus = 'idle' | 'applying' | 'applied' | 'reverting' | 'reverted' | 'failed';

export type DiffCardAction =
  | 'apply'
  | 'apply.ok'
  | 'apply.fail'
  | 'revert'
  | 'revert.ok'
  | 'revert.fail';

/** 纯状态转移，便于单测覆盖全部分支 */
export function nextDiffStatus(status: DiffCardStatus, action: DiffCardAction): DiffCardStatus {
  switch (action) {
    case 'apply':
      return status === 'applying' ? status : 'applying';
    case 'apply.ok':
      return 'applied';
    case 'apply.fail':
      return 'failed';
    case 'revert':
      return status === 'reverting' ? status : 'reverting';
    case 'revert.ok':
      return 'reverted';
    case 'revert.fail':
      return 'failed';
  }
}

/** 根据任务上的真实时间戳得到初始状态（无本地伪造） */
export function initialDiffStatus(task: TaskView): DiffCardStatus {
  if (task.diffRevertedAt !== null) return 'reverted';
  if (task.diffAppliedAt !== null) return 'applied';
  return 'idle';
}

export interface DiffCardHandlers {
  readonly onApply?: (() => Promise<GatewayResult<null>>) | undefined;
  readonly onRevert?: (() => Promise<GatewayResult<null>>) | undefined;
}

export interface DiffCardView {
  readonly element: HTMLElement;
  update(task: TaskView): void;
}

const ADD_CLASS = 'pc-diff__line--add';
const DEL_CLASS = 'pc-diff__line--del';

function line(text: string, className: string): HTMLElement {
  return el('span', { className: `pc-diff__line ${className}`, text });
}

function codeBlock(lines: readonly HTMLElement[]): HTMLElement {
  const block = el('pre', { className: 'pc-diff__code' });
  block.append(...lines);
  return block;
}

function hunkLines(file: DiffFile): HTMLElement[] {
  return file.hunks.flatMap((hunk) => [
    el('span', { className: 'pc-diff__line pc-diff__line--header', text: hunk.header }),
    ...hunk.lines.map((item) =>
      // 行首保留统一差异前缀：色觉障碍用户不依赖底色也能读出增删
      line(
        `${item.kind === 'add' ? '+' : item.kind === 'del' ? '-' : ' '}${item.text}`,
        item.kind === 'add'
          ? ADD_CLASS
          : item.kind === 'del'
            ? DEL_CLASS
            : 'pc-diff__line--context',
      ),
    ),
  ]);
}

/**
 * 统一差异文本：只按首字符着色，不重新计算 hunk 边界。
 * 宿主没给 unified 时不渲染行内容，只保留文件统计。
 */
function unifiedLines(text: string): HTMLElement[] {
  return text
    .split('\n')
    .filter((row) => row.length > 0)
    .map((row) => {
      if (row.startsWith('@@')) {
        return el('span', { className: 'pc-diff__line pc-diff__line--header', text: row });
      }
      // 前缀原样保留（+ / - / 空格），不只靠背景色区分
      if (row.startsWith('+')) return line(row, ADD_CLASS);
      if (row.startsWith('-')) return line(row, DEL_CLASS);
      return line(row.startsWith(' ') ? row : ` ${row}`, 'pc-diff__line--context');
    });
}

export function createDiffCard(handlers: DiffCardHandlers): DiffCardView {
  const element = el('section', { className: 'pc-diff' });
  element.hidden = true;
  let status: DiffCardStatus = 'idle';
  let error: string | null = null;
  let selected = 0;
  let current: TaskView | null = null;

  function totals(files: readonly DiffFile[]): { additions: number; deletions: number } {
    return files.reduce(
      (sum, file) => ({
        additions: sum.additions + file.additions,
        deletions: sum.deletions + file.deletions,
      }),
      { additions: 0, deletions: 0 },
    );
  }

  function statusText(): string | null {
    switch (status) {
      case 'applying':
        return t('diff.applying');
      case 'applied':
        return t('diff.applied');
      case 'reverting':
        return t('diff.reverting');
      case 'reverted':
        return t('diff.reverted');
      case 'failed':
        return t('diff.failed');
      case 'idle':
        return null;
    }
  }

  function fileBlock(
    path: string,
    additions: number,
    deletions: number,
    body: readonly HTMLElement[],
  ): HTMLElement {
    const block = el('div', { className: 'pc-diff__file' });
    const head = el('div', { className: 'pc-diff__file-head' });
    head.append(
      icon('file', 'pc-icon pc-icon--tiny'),
      el('span', { className: 'pc-diff__path', text: path }),
      el('span', {
        className: 'pc-diff__count',
        text: `+${String(additions)} −${String(deletions)}`,
      }),
    );
    block.append(head);
    if (body.length > 0) {
      const details = el('details', { className: 'pc-diff__details' });
      const summary = el('summary', { className: 'pc-diff__summary', text: t('diff.expand') });
      details.append(summary, codeBlock(body));
      block.append(details);
    }
    return block;
  }

  function render(task: TaskView): void {
    element.replaceChildren();
    const proposal = task.diff;
    const preview = task.diffPreview ?? null;
    const files = proposal?.files ?? [];
    const hasProposal = proposal !== null;
    // 真实可操作上下文：完整提案或宿主推送的 diffId/checkpointId
    const hasContext = hasProposal || (task.diffRef !== null && task.diffRef !== undefined);

    if (!hasContext && (preview === null || preview.length === 0)) {
      element.hidden = true;
      element.removeAttribute('data-status');
      return;
    }
    element.hidden = false;
    element.dataset['status'] = status;

    const header = el('div', { className: 'pc-diff__head' });
    header.append(icon('diff', 'pc-icon pc-icon--tiny'));
    const count = hasProposal ? files.length : (preview?.length ?? 0);
    header.append(
      el('span', {
        className: 'pc-diff__title',
        text: `${t('diff.title')} · ${t('diff.files', { count })}`,
      }),
    );
    const sum = hasProposal
      ? totals(files)
      : (preview ?? []).reduce(
          (total, file) => ({
            additions: total.additions + file.additions,
            deletions: total.deletions + file.deletions,
          }),
          { additions: 0, deletions: 0 },
        );
    header.append(
      el('span', {
        className: 'pc-diff__totals',
        text: `+${String(sum.additions)} −${String(sum.deletions)}`,
      }),
    );
    const label = statusText();
    if (label !== null) header.append(el('span', { className: 'pc-diff__status', text: label }));
    element.append(header);

    // 多文件才渲染标签条；单文件直接展示，避免“单 tab 标签条”冗余
    if (hasProposal && files.length > 1) {
      const tabs = el('div', { className: 'pc-diff__tabs', attrs: { role: 'tablist' } });
      files.forEach((file, index) => {
        const tab = button(file.path, {
          size: 'sm',
          variant: index === selected ? 'secondary' : 'text',
          className: 'pc-diff__tab',
          onClick: () => {
            selected = index;
            render(task);
          },
        });
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-selected', index === selected ? 'true' : 'false');
        tabs.append(tab);
      });
      element.append(tabs);
    }

    if (hasProposal) {
      const safe = Math.min(selected, files.length - 1);
      const file = files[safe];
      if (file !== undefined) {
        element.append(
          fileBlock(file.path, file.additions, file.deletions, file.binary ? [] : hunkLines(file)),
        );
      }
    } else if (preview !== null) {
      // 预览无完整 hunk：按宿主给出的统计平铺，有 unified 才展开行内容
      for (const file of preview) {
        element.append(
          fileBlock(
            file.path,
            file.additions,
            file.deletions,
            file.unified === undefined ? [] : unifiedLines(file.unified),
          ),
        );
      }
    }

    if (status === 'failed' && error !== null) {
      element.append(el('p', { className: 'pc-diff__error', text: error }));
    }

    const actions = el('div', { className: 'pc-diff__actions' });
    const busy = status === 'applying' || status === 'reverting';
    const apply = handlers.onApply;
    const revert = handlers.onRevert;
    // 没有真实 ID 时绝不显示按钮，只保留只读说明
    if (hasContext && apply !== undefined && task.diffAppliedAt === null) {
      actions.append(
        button(status === 'applying' ? t('diff.applying') : t('diff.apply'), {
          size: 'sm',
          variant: 'primary',
          disabled: busy,
          onClick: () => void run('apply'),
        }),
      );
    }
    if (hasContext && revert !== undefined && task.diffAppliedAt !== null) {
      actions.append(
        button(status === 'reverting' ? t('diff.reverting') : t('diff.revert'), {
          size: 'sm',
          variant: 'secondary',
          disabled: busy,
          onClick: () => void run('revert'),
        }),
      );
    }
    if (!hasContext) {
      // 无真实上下文：明确说明不可操作，不给出任何按钮
      actions.append(el('span', { className: 'pc-diff__note', text: t('diff.previewOnly') }));
    }
    if (actions.childElementCount > 0) element.append(actions);
  }

  async function run(kind: 'apply' | 'revert'): Promise<void> {
    const handler = kind === 'apply' ? handlers.onApply : handlers.onRevert;
    if (handler === undefined) return;
    status = nextDiffStatus(status, kind);
    error = null;
    if (current !== null) render(current);
    const result = await handler();
    if (result.ok) {
      status = nextDiffStatus(status, kind === 'apply' ? 'apply.ok' : 'revert.ok');
    } else {
      status = nextDiffStatus(status, kind === 'apply' ? 'apply.fail' : 'revert.fail');
      error = result.error.message;
    }
    if (current !== null) render(current);
  }

  return {
    element,
    update(task) {
      current = task;
      if (selected >= (task.diff?.files.length ?? 1)) selected = 0;
      if (status !== 'applying' && status !== 'reverting' && status !== 'failed') {
        status = initialDiffStatus(task);
      }
      if (status !== 'failed') error = null;
      render(task);
    },
  };
}

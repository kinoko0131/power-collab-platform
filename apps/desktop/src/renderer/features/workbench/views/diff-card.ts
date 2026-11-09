/**
 * 对话内变更卡片：跟随消息流展示文件、行数统计与可展开差异。
 *
 * 只有拿到真实 diffId/checkpointId 才渲染应用/回滚按钮；宿主尚未推送
 * diff 事件时只展示只读预览，避免出现“没有上下文的成功按钮”。
 * 有逐 hunk 数据时，每个 hunk 可单独接受/拒绝；拒绝项在落盘时不写入，
 * 整体「应用变更」保留为“接受全部未拒绝的 hunk”。
 *
 * 作者：Sam（@sam）
 */
import { t } from '../i18n.js';
import type { DiffHunk, GatewayResult, HunkDecision, TaskView } from '../types.js';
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
  /** 逐 hunk 表态：只在卡片拿得到真实 hunkId 时可用 */
  readonly onHunkDecision?:
    | ((hunkId: string, decision: Exclude<HunkDecision, 'pending'>) => void)
    | undefined;
}

export interface DiffCardView {
  readonly element: HTMLElement;
  update(task: TaskView): void;
}

/** 卡片统一消费形态：完整提案与预览都折叠成同一份文件视图 */
interface CardFile {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
  readonly binary: boolean;
  readonly hunks?: readonly DiffHunk[];
  readonly unified?: string;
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

function lineOf(item: DiffHunk['lines'][number]): HTMLElement {
  // 行首保留统一差异前缀：色觉障碍用户不依赖底色也能读出增删
  return line(
    `${item.kind === 'add' ? '+' : item.kind === 'del' ? '-' : ' '}${item.text}`,
    item.kind === 'add' ? ADD_CLASS : item.kind === 'del' ? DEL_CLASS : 'pc-diff__line--context',
  );
}

/** 单个 hunk：头行 + 接受/拒绝按钮 + 行内容；拒绝后保留内容但标注状态 */
function hunkBlock(hunk: DiffHunk, onDecision: DiffCardHandlers['onHunkDecision']): HTMLElement {
  const wrap = el('div', {
    className: `pc-diff__hunk${hunk.decision === 'rejected' ? ' pc-diff__hunk--rejected' : ''}`,
  });
  const head = el('div', { className: 'pc-diff__hunk-head' });
  head.append(el('span', { className: 'pc-diff__line pc-diff__line--header', text: hunk.header }));
  if (onDecision !== undefined) {
    const accept = button(t('diff.hunk.accept'), {
      size: 'sm',
      variant: hunk.decision === 'accepted' ? 'secondary' : 'text',
      className: 'pc-diff__hunk-action',
      onClick: () => onDecision(hunk.hunkId, 'accepted'),
    });
    accept.setAttribute('aria-pressed', hunk.decision === 'accepted' ? 'true' : 'false');
    const reject = button(t('diff.hunk.reject'), {
      size: 'sm',
      variant: hunk.decision === 'rejected' ? 'secondary' : 'text',
      className: 'pc-diff__hunk-action',
      onClick: () => onDecision(hunk.hunkId, 'rejected'),
    });
    reject.setAttribute('aria-pressed', hunk.decision === 'rejected' ? 'true' : 'false');
    head.append(accept, reject);
  }
  wrap.append(head, codeBlock(hunk.lines.map(lineOf)));
  return wrap;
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

/** 提案与预览折叠成同一份文件视图：有 hunk 用 hunk，否则回退到 unified */
function cardFiles(task: TaskView): CardFile[] {
  if (task.diff !== null) {
    return task.diff.files.map((file) => ({
      path: file.path,
      additions: file.additions,
      deletions: file.deletions,
      binary: file.binary,
      hunks: file.hunks,
    }));
  }
  return (task.diffPreview ?? []).map((file) => ({
    path: file.path,
    additions: file.additions,
    deletions: file.deletions,
    binary: false,
    ...(file.hunks === undefined ? {} : { hunks: file.hunks }),
    ...(file.unified === undefined ? {} : { unified: file.unified }),
  }));
}

export function createDiffCard(handlers: DiffCardHandlers): DiffCardView {
  const element = el('section', { className: 'pc-diff' });
  element.hidden = true;
  let status: DiffCardStatus = 'idle';
  let error: string | null = null;
  let selected = 0;
  let current: TaskView | null = null;

  function totals(files: readonly CardFile[]): { additions: number; deletions: number } {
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

  function fileBlock(file: CardFile, body: readonly HTMLElement[]): HTMLElement {
    const block = el('div', { className: 'pc-diff__file' });
    const head = el('div', { className: 'pc-diff__file-head' });
    head.append(
      icon('file', 'pc-icon pc-icon--tiny'),
      el('span', { className: 'pc-diff__path', text: file.path }),
      el('span', {
        className: 'pc-diff__count',
        text: `+${String(file.additions)} −${String(file.deletions)}`,
      }),
    );
    block.append(head);
    if (body.length > 0) {
      const details = el('details', { className: 'pc-diff__details' });
      const summary = el('summary', { className: 'pc-diff__summary', text: t('diff.expand') });
      details.append(summary, ...body);
      block.append(details);
    }
    return block;
  }

  function bodyOf(file: CardFile, decisionsEnabled: boolean): HTMLElement[] {
    if (file.binary) return [];
    if (file.hunks !== undefined && file.hunks.length > 0) {
      const onDecision = decisionsEnabled ? handlers.onHunkDecision : undefined;
      return file.hunks.map((hunk) => hunkBlock(hunk, onDecision));
    }
    return file.unified === undefined ? [] : [codeBlock(unifiedLines(file.unified))];
  }

  function render(task: TaskView): void {
    element.replaceChildren();
    const files = cardFiles(task);
    const hasProposal = task.diff !== null;
    // 真实可操作上下文：完整提案或宿主推送的 diffId/checkpointId
    const hasContext = hasProposal || (task.diffRef !== null && task.diffRef !== undefined);

    if (!hasContext && files.length === 0) {
      element.hidden = true;
      element.removeAttribute('data-status');
      return;
    }
    element.hidden = false;
    element.dataset['status'] = status;

    const header = el('div', { className: 'pc-diff__head' });
    header.append(icon('diff', 'pc-icon pc-icon--tiny'));
    header.append(
      el('span', {
        className: 'pc-diff__title',
        text: `${t('diff.title')} · ${t('diff.files', { count: files.length })}`,
      }),
    );
    const sum = totals(files);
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
    if (files.length > 1) {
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

    const safe = Math.min(selected, files.length - 1);
    const file = files[safe];
    // 已应用/回滚后不再允许改 hunk 决策：避免出现“改了决策但没落盘”的假状态
    const decisionsEnabled =
      task.diffAppliedAt === null &&
      task.diffRevertedAt === null &&
      status !== 'applying' &&
      status !== 'reverting';
    if (file !== undefined) {
      element.append(fileBlock(file, bodyOf(file, decisionsEnabled)));
    }

    if (status === 'failed' && error !== null) {
      element.append(el('p', { className: 'pc-diff__error', text: error }));
    }

    const actions = el('div', { className: 'pc-diff__actions' });
    const busy = status === 'applying' || status === 'reverting';
    const apply = handlers.onApply;
    const revert = handlers.onRevert;
    const rejected = files.reduce(
      (count, item) =>
        count + (item.hunks ?? []).filter((hunk) => hunk.decision === 'rejected').length,
      0,
    );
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
    // 拒绝项不落盘：在整体按钮旁给出可见事实，避免“应用后才发现少写”
    if (rejected > 0 && task.diffAppliedAt === null) {
      actions.append(
        el('span', {
          className: 'pc-diff__note',
          text: t('diff.hunk.rejectedCount', { count: rejected }),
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
      if (selected >= (task.diff?.files.length ?? task.diffPreview?.length ?? 1)) selected = 0;
      if (status !== 'applying' && status !== 'reverting' && status !== 'failed') {
        status = initialDiffStatus(task);
      }
      if (status !== 'failed') error = null;
      render(task);
    },
  };
}

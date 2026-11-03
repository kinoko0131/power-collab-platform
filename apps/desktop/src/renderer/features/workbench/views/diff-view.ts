/**
 * PG-DIFF：文件变更列表 + 逐文件 diff + 应用/回退。
 * 应用前必须有 checkpointId（spec/12 回退点语义）；缺失时按钮禁用并给出原因，
 * 不在渲染层直接写文件，也不把「已应用」写成本地乐观成功。
 *
 * 作者：Sam（@sam）
 */
import { t } from '../i18n.js';
import type { DiffFile, DiffProposal, TaskView } from '../types.js';
import { button, el, formatTime, icon } from './primitives.js';

export interface DiffViewHandlers {
  readonly onHunk: (hunkId: string, decision: 'accepted' | 'rejected') => void;
  readonly onApply: () => void;
  readonly onRevert: () => void;
}

export interface DiffView {
  readonly element: HTMLElement;
  update(task: TaskView | null, now: number): void;
}

export function createDiffView(handlers: DiffViewHandlers): DiffView {
  const element = el('section', {
    className: 'pc-diff',
    attrs: { 'aria-label': t('diff.title'), tabindex: '0' },
  });
  const header = el('header', { className: 'pc-pagehead' });
  const titles = el('div', {});
  titles.append(
    el('h1', { className: 'pc-pagehead__title', text: t('diff.title') }),
    el('p', { className: 'pc-pagehead__sub', text: t('diff.subtitle') }),
  );
  const actions = el('div', { className: 'pc-pagehead__actions' });
  const revert = button(t('diff.revert'), { variant: 'secondary', onClick: handlers.onRevert });
  const apply = button(t('diff.apply'), { variant: 'primary', onClick: handlers.onApply });
  actions.append(revert, apply);
  header.append(titles, actions);

  const status = el('div', { className: 'pc-diff__status', attrs: { role: 'status' } });
  const checkpoint = el('div', { className: 'pc-diff__checkpoint' });
  const body = el('div', { className: 'pc-diff__body' });
  const filePane = el('nav', {
    className: 'pc-diff__files',
    attrs: { 'aria-label': t('diff.files') },
  });
  const diffPane = el('section', {
    className: 'pc-diff__pane',
    attrs: { 'aria-label': 'diff 内容' },
  });
  const empty = el('div', { className: 'pc-diff__empty' });
  empty.append(el('h2', { text: t('diff.title') }), el('p', { text: t('diff.empty') }));
  body.append(empty, filePane, diffPane);
  element.append(header, status, checkpoint, body);

  let activePath: string | null = null;
  let renderedDiffId: string | null = null;
  let latest: { diff: DiffProposal; task: TaskView } | null = null;

  function paintFiles(): void {
    filePane.replaceChildren();
    if (latest === null) return;
    const list = el('ul', { className: 'pc-filelist' });
    for (const file of latest.diff.files) {
      const row = el('li', {});
      const active = file.path === activePath;
      const node = el('button', {
        className: `pc-file${active ? ' pc-file--active' : ''}`,
        attrs: { type: 'button', 'aria-pressed': String(active) },
      });
      const statusLetter = file.status === 'added' ? 'A' : file.status === 'deleted' ? 'D' : 'M';
      node.append(
        el('span', {
          className: `pc-file__status pc-file__status--${file.status}`,
          text: statusLetter,
        }),
        el('span', { className: 'pc-file__path', text: file.path }),
        el('span', {
          className: 'pc-file__stat',
          text: `+${String(file.additions)} -${String(file.deletions)}`,
        }),
      );
      node.addEventListener('click', () => {
        activePath = file.path;
        paintFiles();
        paintDiff();
      });
      row.appendChild(node);
      list.appendChild(row);
    }
    filePane.appendChild(list);
  }

  function paintDiff(): void {
    diffPane.replaceChildren();
    if (latest === null) return;
    const file = latest.diff.files.find((item) => item.path === activePath) ?? null;
    renderFileDiff(diffPane, file, handlers);
  }

  element.addEventListener('keydown', (event) => {
    if (event.metaKey && event.key === 'Enter' && !apply.disabled) {
      event.preventDefault();
      handlers.onApply();
    }
  });

  return {
    element,
    update(task: TaskView | null, now: number): void {
      const diff = task?.diff ?? null;
      const applied = task?.diffAppliedAt ?? null;
      const reverted = task?.diffRevertedAt ?? null;
      const hasDiff = diff !== null && task !== null;
      empty.hidden = hasDiff;
      filePane.hidden = !hasDiff;
      diffPane.hidden = !hasDiff;
      status.hidden = !hasDiff;
      checkpoint.hidden = !hasDiff;
      apply.disabled =
        diff === null || applied !== null || reverted !== null || diff.checkpointId.length === 0;
      revert.disabled = diff === null || applied === null;
      apply.title =
        diff === null || diff.checkpointId.length === 0 ? t('diff.apply.blocked') : t('diff.key');
      if (diff === null || task === null) {
        latest = null;
        filePane.replaceChildren();
        diffPane.replaceChildren();
        status.replaceChildren();
        checkpoint.replaceChildren();
        return;
      }
      if (renderedDiffId !== diff.diffId) {
        renderedDiffId = diff.diffId;
        activePath = diff.files[0]?.path ?? null;
      }
      if (activePath !== null && !diff.files.some((file) => file.path === activePath)) {
        activePath = diff.files[0]?.path ?? null;
      }
      latest = { diff, task };
      renderStatus(status, diff, applied, reverted, now);
      renderCheckpoint(checkpoint, diff);
      paintFiles();
      paintDiff();
    },
  };
}

function renderStatus(
  slot: HTMLElement,
  diff: DiffProposal,
  applied: number | null,
  reverted: number | null,
  now: number,
): void {
  slot.replaceChildren();
  if (applied !== null) {
    slot.append(
      el('span', { className: 'pc-badge pc-badge--ok', text: t('diff.applied') }),
      el('span', { text: `${formatTime(applied)} · checkpoint ${diff.checkpointId}` }),
    );
    return;
  }
  if (reverted !== null) {
    slot.append(
      el('span', { className: 'pc-badge pc-badge--warn', text: t('diff.reverted') }),
      el('span', { text: `${formatTime(reverted)} · checkpoint ${diff.checkpointId}` }),
    );
    return;
  }
  const files = diff.files.length;
  const additions = diff.files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = diff.files.reduce((sum, file) => sum + file.deletions, 0);
  slot.append(
    el('span', { className: 'pc-badge pc-badge--gate', text: '待审阅' }),
    el('span', { text: `${String(files)} 个文件 · +${String(additions)} / -${String(deletions)}` }),
    el('span', { className: 'pc-diff__hint', text: t('diff.key') }),
    el('span', { className: 'pc-sr-only', text: `生成于 ${formatTime(now)}` }),
  );
}

function renderCheckpoint(slot: HTMLElement, diff: DiffProposal): void {
  slot.replaceChildren(
    icon('file'),
    el('span', { className: 'pc-diff__cp-label', text: t('diff.checkpoint') }),
    el('code', { text: diff.checkpointId }),
    el('span', { className: 'pc-diff__cp-note', text: '应用为原子操作；回退以此回退点为锚。' }),
  );
}

function renderFileDiff(
  slot: HTMLElement,
  file: DiffFile | null,
  handlers: DiffViewHandlers,
): void {
  slot.replaceChildren();
  if (file === null) {
    slot.appendChild(el('p', { className: 'pc-diff__empty', text: t('diff.empty') }));
    return;
  }
  const head = el('div', { className: 'pc-diffpane__head' });
  head.append(
    el('span', { className: 'pc-diffpane__path', text: file.path }),
    el('span', {
      className: 'pc-diffpane__stat',
      text: `${t(`diff.${file.status}`)} · +${String(file.additions)} -${String(file.deletions)}`,
    }),
  );
  slot.appendChild(head);
  if (file.binary) {
    slot.appendChild(el('p', { className: 'pc-diffpane__binary', text: t('diff.binary') }));
    return;
  }
  for (const hunk of file.hunks) {
    slot.appendChild(renderHunk(hunk, handlers));
  }
}

function renderHunk(hunk: DiffFile['hunks'][number], handlers: DiffViewHandlers): HTMLElement {
  const hunkBox = el('div', { className: 'pc-hunk' });
  const bar = el('div', { className: 'pc-hunk__bar' });
  bar.append(
    el('code', { className: 'pc-hunk__header', text: hunk.header }),
    el('span', {
      className: `pc-badge pc-badge--hunk pc-badge--hunk-${hunk.decision}`,
      text: t(`diff.hunk.${hunk.decision}`),
    }),
  );
  const accept = el('button', {
    className: 'pc-btn pc-btn--tiny pc-btn--ghost',
    text: t('diff.hunk.accept'),
    attrs: { type: 'button', 'aria-pressed': String(hunk.decision === 'accepted') },
  });
  const reject = el('button', {
    className: 'pc-btn pc-btn--tiny pc-btn--ghost',
    text: t('diff.hunk.reject'),
    attrs: { type: 'button', 'aria-pressed': String(hunk.decision === 'rejected') },
  });
  accept.addEventListener('click', () => handlers.onHunk(hunk.hunkId, 'accepted'));
  reject.addEventListener('click', () => handlers.onHunk(hunk.hunkId, 'rejected'));
  bar.append(accept, reject);
  hunkBox.appendChild(bar);
  const lines = el('div', { className: 'pc-hunk__lines' });
  for (const line of hunk.lines) {
    const row = el('div', { className: `pc-diffline pc-diffline--${line.kind}` });
    row.append(
      el('span', {
        className: 'pc-diffline__num',
        text: line.oldLine === null ? '' : String(line.oldLine),
      }),
      el('span', {
        className: 'pc-diffline__num',
        text: line.newLine === null ? '' : String(line.newLine),
      }),
      el('span', {
        className: 'pc-diffline__sign',
        text: line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ',
      }),
      el('span', { className: 'pc-diffline__text', text: line.text }),
    );
    lines.appendChild(row);
  }
  hunkBox.appendChild(lines);
  return hunkBox;
}

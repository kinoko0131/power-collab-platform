/**
 * 自动化页面：列表 / 空态模板 / 编辑表单 / 运行历史。
 *
 * 只渲染宿主回包，不合成时间与状态：未运行显示「未运行」，时间一律按机器
 * 本地时区展示（存储是 ISO UTC）。白底 + 品牌蓝点缀，不出现额度/暂停类概念。
 *
 * 作者：Sam（@sam）
 */
import type {
  AutomationDraft,
  AutomationGate,
  AutomationRun,
  AutomationTrigger,
  AutomationView,
} from '@aster/contracts';
import { t } from '../i18n.js';
import { button, el, icon, skeleton } from '../views/primitives.js';
import type { AutomationBridge } from './automation-bridge.js';

export interface AutomationPanelView {
  readonly element: HTMLElement;
  update(): void;
}

interface PanelState {
  phase: 'idle' | 'loading' | 'ready' | 'error';
  items: AutomationView[];
  gate: AutomationGate | null;
  degraded: boolean;
  error: string | null;
  runningId: string | null;
}

const TEMPLATES: readonly {
  title: string;
  prompt: string;
  trigger: AutomationTrigger;
}[] = [
  {
    title: '每日工作摘要',
    prompt: '汇总今天的工作进展：完成了什么、还差什么、明天先做什么。用要点列出。',
    trigger: { kind: 'daily', at: '09:00' },
  },
  {
    title: '每周风险清单',
    prompt: '列出本周可能影响交付的风险，按影响程度排序，每条给出一个应对动作。',
    trigger: { kind: 'daily', at: '17:30' },
  },
  {
    title: '每小时巡检提醒',
    prompt: '用三行话提醒我检查当前任务的阻塞点，并给出下一步最该做的一件事。',
    trigger: { kind: 'interval', everyMinutes: 60 },
  },
];

function triggerLabel(trigger: AutomationTrigger): string {
  if (trigger.kind === 'manual') return t('automation.trigger.manual');
  if (trigger.kind === 'daily') return t('automation.trigger.daily', { at: trigger.at });
  return t('automation.trigger.interval', { minutes: trigger.everyMinutes });
}

/** ISO（UTC）→ 机器本地时区，避免 UTC 与本地时间混排 */
function localTime(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function statusLabel(status: AutomationRun['status']): string {
  switch (status) {
    case 'succeeded':
      return t('automation.status.succeeded');
    case 'failed':
      return t('automation.status.failed');
    case 'running':
      return t('automation.status.running');
    case 'interrupted':
      return t('automation.status.interrupted');
    case 'skipped':
      return t('automation.status.skipped');
  }
}

function errorText(message: string): string {
  return message.length > 0 ? message : t('automation.error.generic');
}

export function createAutomationView(bridge: AutomationBridge | null): AutomationPanelView {
  const element = el('section', {
    className: 'pc-panel pc-automation',
    attrs: { 'aria-label': t('panel.automations.title') },
  });
  const head = el('header', { className: 'pc-panel__head pc-automation__head' });
  const body = el('div', { className: 'pc-panel__body' });
  element.append(head, body);

  const state: PanelState = {
    phase: 'idle',
    items: [],
    gate: null,
    degraded: false,
    error: null,
    runningId: null,
  };
  let loaded = false;
  let overlay: HTMLElement | null = null;

  const setState = (patch: Partial<PanelState>): void => {
    Object.assign(state, patch);
    render();
  };

  const closeOverlay = (): void => {
    overlay?.remove();
    overlay = null;
  };

  const openOverlay = (panel: HTMLElement, labelledBy: string): void => {
    closeOverlay();
    const backdrop = el('div', { className: 'pc-automation__backdrop' });
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', labelledBy);
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) closeOverlay();
    });
    backdrop.append(panel);
    element.append(backdrop);
    overlay = backdrop;
    const first = panel.querySelector<HTMLElement>('input, textarea, button');
    first?.focus();
  };

  const refresh = async (): Promise<void> => {
    if (bridge === null) {
      setState({ phase: 'error', error: t('automation.error.unavailable') });
      return;
    }
    if (state.items.length === 0) setState({ phase: 'loading' });
    const result = await bridge.list();
    if (!result.ok) {
      setState({ phase: 'error', error: errorText(result.error.message) });
      return;
    }
    setState({
      phase: 'ready',
      items: result.value.automations,
      gate: result.value.gate,
      degraded: result.value.storeDegraded,
      error: null,
    });
  };

  const saveDraft = async (draft: AutomationDraft, id: string | null): Promise<void> => {
    if (bridge === null) return;
    const result =
      id === null
        ? await bridge.apply({ op: 'create', draft })
        : await bridge.apply({ op: 'update', id, draft });
    if (!result.ok) {
      setState({ phase: 'error', error: errorText(result.error.message) });
      return;
    }
    closeOverlay();
    await refresh();
  };

  const removeAutomation = async (item: AutomationView): Promise<void> => {
    if (bridge === null) return;
    if (!window.confirm(t('automation.remove.confirm', { name: item.name }))) return;
    const result = await bridge.apply({ op: 'remove', id: item.id });
    if (!result.ok) {
      setState({ error: errorText(result.error.message) });
      return;
    }
    await refresh();
  };

  const toggleAutomation = async (item: AutomationView, enabled: boolean): Promise<void> => {
    if (bridge === null) return;
    const draft: AutomationDraft = {
      name: item.name,
      prompt: item.prompt,
      trigger: item.trigger,
      enabled,
    };
    const result = await bridge.apply({ op: 'update', id: item.id, draft });
    if (!result.ok) {
      setState({ error: errorText(result.error.message) });
      return;
    }
    await refresh();
  };

  const runNow = async (item: AutomationView): Promise<void> => {
    if (bridge === null || state.runningId !== null) return;
    setState({ runningId: item.id, error: null });
    const result = await bridge.run({ automationId: item.id });
    if (!result.ok) {
      setState({ runningId: null, error: errorText(result.error.message) });
      return;
    }
    setState({ runningId: null });
    await refresh();
  };

  const openHistory = async (item: AutomationView): Promise<void> => {
    if (bridge === null) return;
    const result = await bridge.runs({ automationId: item.id, limit: 20 });
    if (!result.ok) {
      setState({ error: errorText(result.error.message) });
      return;
    }
    const panel = el('div', { className: 'pc-automation__dialog pc-automation__dialog--wide' });
    const title = el('h2', {
      className: 'pc-automation__dialog-title',
      text: t('automation.history.title'),
      attrs: { id: 'pc-automation-history-title' },
    });
    const close = button(t('common.close'), {
      variant: 'ghost',
      size: 'sm',
      onClick: closeOverlay,
    });
    const headRow = el('div', { className: 'pc-automation__dialog-head' });
    headRow.append(title, close);
    const list = el('div', { className: 'pc-automation__runs' });
    if (result.value.runs.length === 0) {
      list.append(
        el('p', { className: 'pc-automation__empty', text: t('automation.history.empty') }),
      );
    }
    for (const run of result.value.runs) {
      list.append(renderRun(run));
    }
    panel.append(headRow, list);
    openOverlay(panel, 'pc-automation-history-title');
  };

  const renderRun = (run: AutomationRun): HTMLElement => {
    const row = el('article', { className: 'pc-automation__run' });
    const headRow = el('div', { className: 'pc-automation__run-head' });
    const stamp = el('span', {
      className: 'pc-automation__run-time',
      text: localTime(run.status === 'running' ? run.startedAt : (run.finishedAt ?? run.startedAt)),
    });
    const status = el('span', {
      className: `pc-automation__status pc-automation__status--${run.status}`,
      text: statusLabel(run.status),
    });
    headRow.append(stamp, status);
    if (run.errorCode !== null) {
      headRow.append(el('span', { className: 'pc-automation__run-code', text: run.errorCode }));
    }
    if (run.skipReason === 'missed') {
      headRow.append(
        el('span', {
          className: 'pc-automation__run-code',
          text: t('automation.history.missed', { count: run.missedCount ?? 1 }),
        }),
      );
    }
    row.append(headRow);
    if (run.text !== null) {
      const details = el('details', { className: 'pc-automation__result' });
      details.append(
        el('summary', { text: t('automation.history.expand') }),
        el('pre', { className: 'pc-automation__text', text: run.text }),
      );
      const copy = button(t('automation.history.copy'), {
        variant: 'ghost',
        size: 'sm',
        onClick: () => {
          void navigator.clipboard?.writeText(run.text ?? '').then(() => {
            copy.textContent = t('automation.history.copied');
          });
        },
      });
      if (run.truncated) {
        copy.before(
          el('span', {
            className: 'pc-automation__run-code',
            text: t('automation.history.truncated'),
          }),
        );
      }
      details.append(copy);
      row.append(details);
    }
    return row;
  };

  const openEditor = (item: AutomationView | null, preset?: AutomationDraft): void => {
    const draft: AutomationDraft =
      preset ??
      (item === null
        ? { name: '', prompt: '', trigger: { kind: 'manual' }, enabled: true }
        : {
            name: item.name,
            prompt: item.prompt,
            trigger: item.trigger,
            enabled: item.enabled,
          });
    const panel = el('form', { className: 'pc-automation__dialog' });
    panel.setAttribute('novalidate', '');

    const title = el('h2', {
      className: 'pc-automation__dialog-title',
      text: item === null ? t('automation.editor.create') : t('automation.editor.edit'),
      attrs: { id: 'pc-automation-editor-title' },
    });
    const nameInput = el('input', {
      className: 'pc-automation__input',
      attrs: {
        id: 'pc-automation-name',
        maxlength: '64',
        placeholder: t('automation.editor.name'),
      },
    });
    nameInput.value = draft.name;
    const promptInput = el('textarea', {
      className: 'pc-automation__input pc-automation__input--area',
      attrs: { id: 'pc-automation-prompt', rows: '5', placeholder: t('automation.editor.prompt') },
    });
    promptInput.value = draft.prompt;

    const kindSelect = el('select', { className: 'pc-automation__input' }) as HTMLSelectElement;
    const kinds: readonly { value: AutomationTrigger['kind']; label: string }[] = [
      { value: 'manual', label: t('automation.trigger.manual') },
      { value: 'daily', label: t('automation.trigger.dailyLabel') },
      { value: 'interval', label: t('automation.trigger.intervalLabel') },
    ];
    for (const kind of kinds) {
      const option = el('option', { text: kind.label });
      option.value = kind.value;
      kindSelect.append(option);
    }
    kindSelect.value = draft.trigger.kind;

    const timeInput = el('input', {
      className: 'pc-automation__input pc-automation__input--time',
      attrs: { type: 'time' },
    }) as HTMLInputElement;
    timeInput.value = draft.trigger.kind === 'daily' ? draft.trigger.at : '09:00';
    const minutesInput = el('input', {
      className: 'pc-automation__input pc-automation__input--time',
      attrs: { type: 'number', min: '5', max: '1440', step: '5' },
    }) as HTMLInputElement;
    minutesInput.value =
      draft.trigger.kind === 'interval' ? String(draft.trigger.everyMinutes) : '60';

    const timeField = el('label', { className: 'pc-automation__field' });
    timeField.append(el('span', { text: t('automation.editor.time') }), timeInput);
    const minutesField = el('label', { className: 'pc-automation__field' });
    minutesField.append(el('span', { text: t('automation.editor.minutes') }), minutesInput);

    const syncKind = (): void => {
      timeField.hidden = kindSelect.value !== 'daily';
      minutesField.hidden = kindSelect.value !== 'interval';
    };
    kindSelect.addEventListener('change', syncKind);
    syncKind();

    const enabledInput = el('input', { attrs: { type: 'checkbox' } }) as HTMLInputElement;
    enabledInput.checked = draft.enabled;
    const enabledField = el('label', { className: 'pc-automation__check' });
    enabledField.append(enabledInput, el('span', { text: t('automation.editor.enabled') }));

    const hint = el('p', { className: 'pc-automation__hint' });
    const footer = el('div', { className: 'pc-automation__dialog-foot' });
    const cancel = button(t('common.cancel'), { variant: 'ghost', onClick: closeOverlay });
    const save = button(item === null ? t('automation.editor.create') : t('common.save'), {
      variant: 'primary',
    });
    save.addEventListener('click', () => {
      const name = nameInput.value.trim();
      const prompt = promptInput.value.trim();
      if (name.length === 0 || prompt.length === 0) {
        hint.textContent = t('automation.editor.required');
        return;
      }
      let trigger: AutomationTrigger = { kind: 'manual' };
      if (kindSelect.value === 'daily') {
        trigger = { kind: 'daily', at: timeInput.value === '' ? '09:00' : timeInput.value };
      } else if (kindSelect.value === 'interval') {
        const minutes = Number(minutesInput.value);
        if (!Number.isInteger(minutes) || minutes < 5 || minutes > 1440) {
          hint.textContent = t('automation.editor.intervalRange');
          return;
        }
        trigger = { kind: 'interval', everyMinutes: minutes };
      }
      void saveDraft({ name, prompt, trigger, enabled: enabledInput.checked }, item?.id ?? null);
    });
    footer.append(cancel, save);

    const headRow = el('div', { className: 'pc-automation__dialog-head' });
    headRow.append(
      title,
      button(t('common.close'), { variant: 'ghost', size: 'sm', onClick: closeOverlay }),
    );

    // 字段按「名称 → 提示词 → 触发 → 启用 → 提示 → 操作」排列，不额外堆说明
    const nameField = el('label', { className: 'pc-automation__field' });
    nameField.append(el('span', { text: t('automation.editor.nameLabel') }), nameInput);
    const promptField = el('label', { className: 'pc-automation__field' });
    promptField.append(el('span', { text: t('automation.editor.promptLabel') }), promptInput);
    const kindField = el('label', { className: 'pc-automation__field' });
    kindField.append(el('span', { text: t('automation.editor.trigger') }), kindSelect);
    panel.append(
      headRow,
      nameField,
      promptField,
      kindField,
      timeField,
      minutesField,
      enabledField,
      hint,
      footer,
    );
    panel.addEventListener('submit', (event) => event.preventDefault());
    openOverlay(panel, 'pc-automation-editor-title');
  };

  const renderTemplate = (template: (typeof TEMPLATES)[number]): HTMLElement => {
    const card = el('button', {
      className: 'pc-automation__template',
      attrs: { type: 'button' },
    });
    card.append(
      icon('bolt', 'pc-icon'),
      el('strong', { text: template.title }),
      el('span', { text: triggerLabel(template.trigger) }),
    );
    card.addEventListener('click', () => {
      // 模板点即预填名称与提示词，仍需用户确认保存
      openEditor(null, {
        name: template.title,
        prompt: template.prompt,
        trigger: template.trigger,
        enabled: true,
      });
    });
    return card;
  };

  const renderList = (): HTMLElement => {
    const list = el('div', { className: 'pc-automation__list' });
    for (const item of state.items) {
      const row = el('article', { className: 'pc-automation__row' });
      const main = el('div', { className: 'pc-automation__main' });
      const title = el('div', { className: 'pc-automation__title', text: item.name });
      const meta = el('div', { className: 'pc-automation__meta' });
      meta.append(el('span', { text: triggerLabel(item.trigger) }));
      if (item.lastRun === null) {
        meta.append(el('span', { text: t('automation.last.none') }));
      } else {
        meta.append(
          el('span', {
            text: t('automation.last.at', { time: localTime(item.lastRun.at) }),
          }),
          el('span', {
            className: `pc-automation__status pc-automation__status--${item.lastRun.status}`,
            text: statusLabel(item.lastRun.status),
          }),
        );
      }
      main.append(title, meta);

      const toggle = el('input', {
        attrs: { type: 'checkbox', 'aria-label': t('automation.toggle') },
      });
      (toggle as HTMLInputElement).checked = item.enabled;
      toggle.addEventListener('change', () => {
        void toggleAutomation(item, (toggle as HTMLInputElement).checked);
      });
      const toggleWrap = el('label', { className: 'pc-switch' });
      toggleWrap.append(
        toggle,
        el('span', { className: 'pc-switch__track', attrs: { 'aria-hidden': 'true' } }),
      );

      const actions = el('div', { className: 'pc-automation__actions' });
      const running = state.runningId === item.id;
      actions.append(
        button(running ? t('automation.action.running') : t('automation.action.run'), {
          variant: 'secondary',
          size: 'sm',
          disabled: running || state.runningId !== null || !item.enabled,
          onClick: () => void runNow(item),
        }),
        button(t('automation.action.edit'), {
          variant: 'ghost',
          size: 'sm',
          onClick: () => openEditor(item),
        }),
        button(t('automation.action.history'), {
          variant: 'ghost',
          size: 'sm',
          onClick: () => void openHistory(item),
        }),
        button(t('automation.action.remove'), {
          variant: 'ghost',
          size: 'sm',
          onClick: () => void removeAutomation(item),
        }),
      );

      row.append(main, toggleWrap, actions);
      list.append(row);
    }
    return list;
  };

  const renderEmpty = (): HTMLElement => {
    const wrap = el('div', { className: 'pc-automation__empty-state' });
    wrap.append(el('p', { className: 'pc-automation__empty', text: t('automation.empty') }));
    const grid = el('div', { className: 'pc-automation__templates' });
    for (const template of TEMPLATES) grid.append(renderTemplate(template));
    wrap.append(grid);
    return wrap;
  };

  function render(): void {
    head.replaceChildren();
    head.append(
      el('h1', { className: 'pc-panel__title', text: t('panel.automations.title') }),
      el('div', { className: 'pc-automation__head-actions' }),
    );
    const actions = head.querySelector('.pc-automation__head-actions');
    actions?.append(
      button(t('common.refresh'), {
        variant: 'ghost',
        size: 'sm',
        onClick: () => void refresh(),
      }),
      button(t('automation.new'), { variant: 'primary', onClick: () => openEditor(null) }),
    );

    body.replaceChildren();
    if (state.degraded) {
      body.append(el('p', { className: 'pc-automation__notice', text: t('automation.degraded') }));
    }
    if (state.phase === 'idle' || state.phase === 'loading') {
      body.append(skeleton(4));
      return;
    }
    if (state.phase === 'error') {
      const box = el('div', { className: 'pc-automation__notice pc-automation__notice--error' });
      box.append(el('span', { text: state.error ?? t('automation.error.generic') }));
      box.append(
        button(t('common.refresh'), {
          variant: 'ghost',
          size: 'sm',
          onClick: () => void refresh(),
        }),
      );
      body.append(box);
      return;
    }
    if (state.gate !== null && !state.gate.allowed) {
      const box = el('div', { className: 'pc-automation__notice' });
      box.append(
        el('span', {
          text:
            state.gate.reason === 'unauthenticated'
              ? t('automation.gate.unauthenticated')
              : t('automation.gate.license'),
        }),
      );
      body.append(box);
      return;
    }
    if (state.items.length === 0) {
      body.append(renderEmpty());
      return;
    }
    body.append(renderList());
    if (state.error !== null) {
      body.append(el('p', { className: 'pc-automation__notice pc-automation__notice--error' }));
      const notice = body.querySelector('.pc-automation__notice--error');
      if (notice !== null) notice.textContent = state.error;
    }
  }

  return {
    element,
    update() {
      if (!loaded) {
        loaded = true;
        void refresh();
      }
    },
  };
}

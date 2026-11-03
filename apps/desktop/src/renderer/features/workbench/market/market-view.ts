/**
 * 插件市场视图：列表 + 选中项的详情区。
 *
 * 层级约定：页面只一个标题；列表行只两层文本（名称 + 一句用途），
 * 状态与许可用小标记表达；按钮下不写解释句，说明进 title / aria-description。
 * 所有数据来自控制器回包，这里不合成任何条目。
 *
 * 作者：Sam（@sam）
 */
import { t } from '../i18n.js';
import { button, el, icon, skeleton } from '../views/primitives.js';
import {
  failureText,
  licenseLabel,
  selectedItem,
  type MarketItem,
  type MarketState,
} from './market-model.js';

export interface MarketViewHandlers {
  readonly onRefresh: () => void;
  readonly onSelect: (packageId: string) => void;
  readonly onInstall: (packageId: string) => void;
  readonly onInvoke: (packageId: string, commandId: string, filePath: string) => void;
}

export interface MarketViewElement {
  readonly element: HTMLElement;
  update(state: MarketState): void;
}

export function createMarketView(handlers: MarketViewHandlers): MarketViewElement {
  const element = el('section', {
    className: 'pc-market',
    attrs: { 'aria-label': t('market.title') },
  });
  const head = el('header', { className: 'pc-pagehead' });
  head.append(el('h1', { className: 'pc-pagehead__title', text: t('market.title') }));

  const refresh = el('button', {
    className: 'pc-btn pc-btn--ghost pc-btn--icon',
    attrs: {
      type: 'button',
      'aria-label': t('market.refresh'),
      title: t('market.refresh'),
    },
  });
  refresh.append(icon('refresh'));
  refresh.addEventListener('click', () => handlers.onRefresh());
  const actions = el('div', { className: 'pc-pagehead__actions' });
  actions.append(refresh);
  head.append(actions);

  const body = el('div', { className: 'pc-market__body' });
  element.append(head, body);

  // 表单值属于视图：状态刷新（安装/调用回包）时不清空用户输入
  let formPackageId: string | null = null;
  let commandId = '';
  let filePath = '';

  function update(state: MarketState): void {
    refresh.disabled = state.phase === 'loading';
    body.replaceChildren();

    if (state.phase === 'loading' && state.items.length === 0) {
      body.append(skeleton(3, t('market.loading')));
      return;
    }

    if (state.phase === 'error' && state.error !== null) {
      body.append(emptyBlock(failureText(state.error), () => handlers.onRefresh()));
      return;
    }

    if (state.channelAvailable === false) {
      body.append(emptyBlock(t('market.unavailable'), () => handlers.onRefresh()));
      return;
    }

    if (state.items.length === 0) {
      body.append(emptyBlock(t('market.empty'), () => handlers.onRefresh()));
      return;
    }

    const layout = el('div', { className: 'pc-market__layout' });
    const list = el('div', { className: 'pc-market__list' });
    for (const item of state.items) {
      list.append(row(item, state, () => handlers.onSelect(item.packageId)));
    }

    const detail = el('section', { className: 'pc-market__detail' });
    const current = selectedItem(state);
    if (current !== null) detail.append(...detailNodes(current, state));
    detail.hidden = current === null;

    layout.append(list, detail);
    body.append(layout);
  }

  function row(item: MarketItem, state: MarketState, onSelect: () => void): HTMLElement {
    const node = el('button', {
      className: `pc-market__row${item.packageId === state.selectedId ? ' is-selected' : ''}`,
      attrs: { type: 'button' },
    });
    const main = el('span', { className: 'pc-market__rowmain' });
    main.append(el('strong', { text: item.name }), el('span', { text: item.summary }));

    const tags = el('span', { className: 'pc-market__tags' });
    const license = licenseLabel(item.requiredLicense);
    if (license !== null) tags.append(tag(license));
    if (item.installed) tags.append(tag(t('market.installed'), 'installed'));
    node.append(main, tags);
    node.addEventListener('click', onSelect);
    return node;
  }

  function tag(text: string, kind = 'license'): HTMLElement {
    return el('span', { className: `pc-market__tag pc-market__tag--${kind}`, text });
  }

  function detailNodes(item: MarketItem, state: MarketState): HTMLElement[] {
    const nodes: HTMLElement[] = [el('h2', { className: 'pc-market__name', text: item.name })];

    const facts = el('dl', { className: 'pc-market__facts' });
    appendFact(facts, t('market.version'), item.version);
    // 已安装版本与市场版本一致时不重复；只有落后/超前才值得占一行
    if (
      item.installed &&
      item.installedVersion !== null &&
      item.installedVersion !== item.version
    ) {
      appendFact(facts, t('market.installedVersion'), item.installedVersion);
    }
    const license = licenseLabel(item.requiredLicense);
    if (license !== null) appendFact(facts, t('market.license'), license);
    nodes.push(facts);

    const installError = state.installErrors[item.packageId];
    if (!item.installed) {
      const installing = state.installingId === item.packageId;
      const install = button(installing ? t('market.installing') : t('market.install'), {
        variant: 'primary',
        disabled: installing,
        onClick: () => handlers.onInstall(item.packageId),
      });
      nodes.push(install);
      if (installError !== undefined) nodes.push(errorLine(failureText(installError)));
      return nodes;
    }

    const commands = item.commands ?? [];
    if (commands.length === 0) return nodes;

    if (formPackageId !== item.packageId) {
      formPackageId = item.packageId;
      commandId = commands[0]?.id ?? '';
      filePath = '';
    }

    const form = el('div', { className: 'pc-market__form' });
    const commandField = field('pc-market-command', t('market.command'));
    const select = el('select', {
      className: 'pc-input',
      attrs: { id: 'pc-market-command' },
    });
    for (const command of commands) {
      const option = el('option', { text: command.title, attrs: { value: command.id } });
      option.selected = command.id === commandId;
      select.append(option);
    }
    select.addEventListener('change', () => {
      commandId = select.value;
    });
    commandField.append(select);

    const fileField = field('pc-market-file', t('market.file'));
    const input = el('input', {
      className: 'pc-input',
      attrs: {
        id: 'pc-market-file',
        type: 'text',
        spellcheck: 'false',
        placeholder: t('market.filePlaceholder'),
      },
    });
    input.value = filePath;
    input.addEventListener('input', () => {
      filePath = input.value;
    });
    fileField.append(input);

    form.append(commandField, fileField);
    nodes.push(form);

    nodes.push(
      button(state.invoking ? t('market.invoking') : t('market.invoke'), {
        variant: 'primary',
        disabled: state.invoking,
        onClick: () => handlers.onInvoke(item.packageId, commandId, filePath),
      }),
    );

    if (state.invokeError !== null) nodes.push(errorLine(failureText(state.invokeError)));

    if (state.run !== null && state.run.packageId === item.packageId) {
      nodes.push(resultBlock(state));
    }
    return nodes;
  }

  return { element, update };
}

function emptyBlock(text: string, onRetry: () => void): HTMLElement {
  const wrap = el('div', { className: 'pc-market__empty' });
  wrap.append(el('p', { text }), button(t('market.retry'), { size: 'sm', onClick: onRetry }));
  return wrap;
}

function errorLine(text: string): HTMLElement {
  return el('p', { className: 'pc-market__error', text });
}

function field(id: string, label: string): HTMLElement {
  const wrap = el('div', { className: 'pc-market__field' });
  wrap.append(el('label', { className: 'pc-market__label', text: label, attrs: { for: id } }));
  return wrap;
}

function appendFact(list: HTMLElement, label: string, value: string): void {
  list.append(el('dt', { text: label }), el('dd', { text: value }));
}

function resultBlock(state: MarketState): HTMLElement {
  const run = state.run;
  if (run === null) return el('div');
  const wrap = el('div', { className: 'pc-market__result' });
  const facts = el('dl', { className: 'pc-market__facts' });
  appendFact(facts, t('market.invokeId'), run.output.invokeId);
  appendFact(facts, t('market.duration'), `${String(run.output.durationMs)} ms`);
  if (run.output.snapshot !== null) {
    appendFact(facts, 'sha256', run.output.snapshot.sha256);
  }
  const result = el('pre', {
    className: 'pc-market__json',
    text: JSON.stringify(run.output.result, null, 2),
  });
  wrap.append(
    el('h3', { className: 'pc-market__subtitle', text: t('market.result') }),
    facts,
    result,
  );
  return wrap;
}

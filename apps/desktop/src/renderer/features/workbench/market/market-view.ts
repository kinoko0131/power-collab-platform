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
  hasUpdate,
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
  readonly onCloseDetail: () => void;
  readonly onRetryDetail: () => void;
  /** 卸载分两步：第一次只进确认态，确认后才真调 market.uninstall */
  readonly onRequestUninstall: (packageId: string) => void;
  readonly onConfirmUninstall: (packageId: string) => void;
  readonly onCancelUninstall: () => void;
  readonly onUpdate: (packageId: string) => void;
  readonly onToggleEnabled: (packageId: string, enabled: boolean) => void;
}

export interface MarketViewElement {
  readonly element: HTMLElement;
  update(state: MarketState): void;
}

/** 资产类型筛选；`all` 只作为视图值，不写回契约 */
type MarketFilter = 'all' | MarketItem['kind'];

const FILTERS: readonly MarketFilter[] = ['all', 'plugin', 'skill', 'template'];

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

  // 筛选同样属于视图：切换搜索/类型/已安装只重排列表，不触发任何通道
  let query = '';
  let kind: MarketFilter = 'all';
  let installedOnly = false;
  let currentState: MarketState | null = null;
  let listNode: HTMLElement | null = null;
  let detailNode: HTMLElement | null = null;
  let searchInput: HTMLInputElement | null = null;
  let installedBox: HTMLInputElement | null = null;
  let kindButtons: Array<{ readonly value: MarketFilter; readonly node: HTMLButtonElement }> = [];

  function update(state: MarketState): void {
    currentState = state;
    refresh.disabled = state.phase === 'loading';
    // 类型页签只展示当前数据里真实存在的类型，避免出现永远为空的分类
    if (kind !== 'all' && !state.items.some((item) => item.kind === kind)) kind = 'all';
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

    const toolbar = buildToolbar();

    const layout = el('div', { className: 'pc-market__layout' });
    const list = el('div', { className: 'pc-market__list' });
    listNode = list;

    const detail = el('aside', { className: 'pc-market__detail pc-market__drawer' });
    detailNode = detail;
    const current = selectedItem(state);
    if (current !== null) detail.append(...detailNodes(current, state));
    detail.hidden = current === null;

    layout.append(list, detail);
    body.append(toolbar, layout);
    renderList();
  }

  /** 只重建列表与详情可见性：输入框在列表外，敲字不会丢焦点 */
  function renderList(): void {
    if (listNode === null) return;
    listNode.replaceChildren();
    const items = filterItems(currentState?.items ?? []);
    if (items.length === 0) {
      listNode.append(noMatchBlock());
    } else {
      for (const item of items) {
        const selectedId = currentState?.selectedId ?? null;
        listNode.append(row(item, selectedId, () => handlers.onSelect(item.packageId)));
      }
    }
    // 选中项被筛掉时隐藏详情，避免出现"列表里找不到、右侧还挂着"的错位
    if (detailNode !== null) {
      detailNode.hidden =
        currentState === null ||
        currentState.selectedId === null ||
        !items.some((item) => item.packageId === currentState?.selectedId);
    }
  }

  function filterItems(items: readonly MarketItem[]): MarketItem[] {
    const needle = query.trim().toLowerCase();
    return items.filter((item) => {
      if (kind !== 'all' && item.kind !== kind) return false;
      if (installedOnly && !item.installed) return false;
      if (needle.length === 0) return true;
      return (
        item.name.toLowerCase().includes(needle) ||
        item.summary.toLowerCase().includes(needle) ||
        item.packageId.toLowerCase().includes(needle)
      );
    });
  }

  function buildToolbar(): HTMLElement {
    const wrap = el('div', { className: 'pc-market__toolbar' });

    const search = el('label', { className: 'pc-market__search' });
    search.append(icon('search'));
    const input = el('input', {
      className: 'pc-market__searchinput',
      attrs: {
        type: 'search',
        placeholder: t('market.search'),
        'aria-label': t('market.search'),
        spellcheck: 'false',
      },
    });
    input.value = query;
    input.addEventListener('input', () => {
      query = input.value;
      renderList();
    });
    search.append(input);
    searchInput = input;

    const kinds = el('div', {
      className: 'pc-market__kinds',
      attrs: { role: 'group', 'aria-label': t('market.filterLabel') },
    });
    kindButtons = availableFilters().map((value) => {
      const node = el('button', {
        className: 'pc-market__kind',
        attrs: { type: 'button' },
        text: t(`market.kind.${value}`),
      });
      node.addEventListener('click', () => {
        kind = value;
        syncKindButtons();
        renderList();
      });
      kinds.append(node);
      return { value, node };
    });
    syncKindButtons();

    const only = el('label', { className: 'pc-market__only' });
    const box = el('input', { attrs: { type: 'checkbox' } });
    box.checked = installedOnly;
    box.addEventListener('change', () => {
      installedOnly = box.checked;
      renderList();
    });
    installedBox = box;
    only.append(box, el('span', { text: t('market.installedOnly') }));

    wrap.append(search, kinds, only);
    return wrap;
  }

  function availableFilters(): MarketFilter[] {
    const present = new Set((currentState?.items ?? []).map((item) => item.kind));
    return FILTERS.filter((value) => value === 'all' || present.has(value as MarketItem['kind']));
  }

  function syncKindButtons(): void {
    for (const { value, node } of kindButtons) {
      node.setAttribute('aria-pressed', value === kind ? 'true' : 'false');
    }
  }

  function resetFilters(): void {
    query = '';
    kind = 'all';
    installedOnly = false;
    if (searchInput !== null) searchInput.value = '';
    if (installedBox !== null) installedBox.checked = false;
    syncKindButtons();
    renderList();
  }

  function noMatchBlock(): HTMLElement {
    const wrap = el('div', { className: 'pc-market__empty' });
    wrap.append(
      el('p', { text: t('market.noMatch') }),
      button(t('market.clearFilters'), { size: 'sm', onClick: resetFilters }),
    );
    return wrap;
  }

  function row(item: MarketItem, selectedId: string | null, onSelect: () => void): HTMLElement {
    const node = el('button', {
      className: `pc-market__row${item.packageId === selectedId ? ' is-selected' : ''}`,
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
    const nodes: HTMLElement[] = [];

    const head = el('div', { className: 'pc-market__drawerhead' });
    head.append(el('h2', { className: 'pc-market__name', text: item.name }));
    const close = button('', {
      variant: 'ghost',
      iconOnly: true,
      ariaLabel: t('market.closeDetail'),
      title: t('market.closeDetail'),
      className: 'pc-market__close',
      onClick: () => handlers.onCloseDetail(),
    });
    close.append(icon('close'));
    head.append(close);
    nodes.push(head);

    // 基础事实只读列表回包；更细的清单字段全部来自 market.detail
    const detail =
      state.detail !== null && state.detail.packageId === item.packageId ? state.detail : null;
    const facts = el('dl', { className: 'pc-market__facts' });
    appendFact(facts, t('market.version'), item.version);
    if (
      item.installed &&
      item.installedVersion !== null &&
      item.installedVersion !== item.version
    ) {
      appendFact(facts, t('market.installedVersion'), item.installedVersion);
    }
    const license = licenseLabel(item.requiredLicense);
    if (license !== null) appendFact(facts, t('market.license'), license);
    if (detail !== null) {
      if (detail.publisher !== null) appendFact(facts, t('market.publisher'), detail.publisher);
      appendFact(
        facts,
        t('market.source'),
        detail.source === 'local' ? t('market.source.local') : t('market.source.gateway'),
      );
      if (detail.digest !== null) appendFact(facts, t('market.digest'), detail.digest);
      if (detail.keyId !== null) appendFact(facts, t('market.keyId'), detail.keyId);
      appendFact(
        facts,
        t('market.permissions'),
        detail.permissions.length === 0
          ? t('market.permissionNone')
          : detail.permissions.join(' · '),
      );
    }
    nodes.push(facts);

    if (state.detailLoading) {
      nodes.push(skeleton(2, t('market.detailLoading')));
      return nodes;
    }
    if (state.detailError !== null) {
      nodes.push(errorLine(failureText(state.detailError)));
      nodes.push(
        button(t('market.retry'), { size: 'sm', onClick: () => handlers.onRetryDetail() }),
      );
      return nodes;
    }
    if (detail === null && state.capabilities.detail) {
      nodes.push(el('p', { className: 'pc-market__muted', text: t('market.detailUnavailable') }));
      return nodes;
    }

    const installError = state.installErrors[item.packageId];
    if (!item.installed) {
      const installing = state.installingId === item.packageId;
      nodes.push(
        button(installing ? t('market.installing') : t('market.install'), {
          variant: 'primary',
          disabled: installing,
          onClick: () => handlers.onInstall(item.packageId),
        }),
        el('p', { className: 'pc-market__muted', text: t('market.notInstalledHint') }),
      );
      if (installError !== undefined) nodes.push(errorLine(failureText(installError)));
      return nodes;
    }

    if (detail === null) return nodes;

    const busy = state.busy;
    const busyHere = busy !== null && busy.packageId === item.packageId;
    const management = el('div', { className: 'pc-market__manage' });

    // 启停开关：状态值只取 market.detail.enabled，不根据列表猜测
    if (state.capabilities.setEnabled) {
      const next = !detail.enabled;
      management.append(
        button(
          next
            ? busyHere && busy?.action === 'toggle'
              ? t('market.enabling')
              : t('market.enable')
            : t('market.disable'),
          {
            size: 'sm',
            className: 'pc-market__toggle',
            disabled: busy !== null,
            ariaLabel: next ? t('market.enable') : t('market.disable'),
            onClick: () => handlers.onToggleEnabled(item.packageId, next),
          },
        ),
      );
    }

    // 有新版才出更新按钮；版本比较只看列表回包的两个版本字段
    if (state.capabilities.update && hasUpdate(item)) {
      management.append(
        button(busyHere && busy?.action === 'update' ? t('market.updating') : t('market.update'), {
          size: 'sm',
          variant: 'primary',
          disabled: busy !== null,
          onClick: () => handlers.onUpdate(item.packageId),
        }),
      );
    }

    // 卸载：通道存在且详情确认已安装时才可用；执行前必须二次确认
    if (state.capabilities.uninstall) {
      management.append(
        button(
          busyHere && busy?.action === 'uninstall'
            ? t('market.uninstalling')
            : t('market.uninstall'),
          {
            size: 'sm',
            className: 'pc-market__danger',
            disabled: busy !== null,
            ...(busy === null ? {} : { title: t('market.busyHint') }),
            onClick: () => handlers.onRequestUninstall(item.packageId),
          },
        ),
      );
    }
    if (
      state.capabilities.setEnabled ||
      state.capabilities.update ||
      state.capabilities.uninstall
    ) {
      nodes.push(management);
    }

    if (state.confirmUninstallId === item.packageId) {
      const confirm = el('div', { className: 'pc-market__confirm' });
      confirm.append(el('p', { text: t('market.uninstallConfirm') }));
      const row = el('div', { className: 'pc-market__confirmrow' });
      row.append(
        button(t('market.uninstallConfirmButton'), {
          size: 'sm',
          className: 'pc-market__danger',
          onClick: () => handlers.onConfirmUninstall(item.packageId),
        }),
        button(t('market.uninstallCancel'), {
          size: 'sm',
          variant: 'ghost',
          onClick: () => handlers.onCancelUninstall(),
        }),
      );
      confirm.append(row);
      nodes.push(confirm);
    }

    if (state.actionError !== null) nodes.push(errorLine(failureText(state.actionError)));
    if (!detail.enabled) {
      nodes.push(el('p', { className: 'pc-market__muted', text: t('market.disabledNotice') }));
    }

    const commands = detail.commands.filter((command) => command.visible);
    if (commands.length === 0) {
      nodes.push(el('p', { className: 'pc-market__muted', text: t('market.noCommands') }));
      return nodes;
    }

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
        disabled: state.invoking || !detail.enabled,
        ...(!detail.enabled ? { title: t('market.disabledNotice') } : {}),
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

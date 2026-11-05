/**
 * 应用外壳：左侧栏 + 主区。没有顶栏，只有发丝线与留白。
 * 键盘：⌘N 新建、⌘K 命令面板、⌘, 设置、⌘Enter 发送、Esc 关闭浮层。
 * 作者：Sam（@sam）
 */
import { t } from '../i18n.js';
import type { WorkbenchController } from '../controller.js';
import { MarketController } from '../market/market-controller.js';
import { readMarketBridge } from '../market/market-bridge.js';
import { createMarketView } from '../market/market-view.js';
import type { WorkbenchState } from '../types.js';
import type { WorkspaceFilesController } from '../workspace-files-controller.js';
import type { AccountView as AccountData } from '@aster/contracts';
import { createAccountView } from './account-view.js';
import type { PageHandlers } from './handlers.js';
import { createPalette } from './palette.js';
import { createAutomationView } from '../automation/automation-view.js';
import { readAutomationBridge } from '../automation/automation-bridge.js';
import { createPanelPage, createWorkbenchPage, type PanelView } from './pages.js';
import { el } from './primitives.js';
import { createSidebar } from './sidebar.js';
import type { ProbeResult, SettingsForm, SettingsView, UiPreferences } from './settings-view.js';
import { createSettingsView } from './settings-view.js';

export interface AppShellOptions {
  readonly controller: WorkbenchController;
  readonly settings: {
    readonly form: SettingsForm;
    readonly preferences: UiPreferences;
    readonly onPreferences: (preferences: UiPreferences) => void;
    /** 模型页端口：预置清单切换与自定义模型增删改，全部真实通道 */
    readonly model: {
      readonly catalog: () => Promise<
        import('../types.js').GatewayResult<
          readonly import('../settings-client.js').ModelCatalogItem[]
        >
      >;
      /** 许可来源：与账号页同一次 account.load，避免两套判定 */
      readonly licenses: () => Promise<
        import('../types.js').GatewayResult<import('@aster/contracts').AccountView>
      >;
      readonly save: (
        payload: import('../settings-client.js').CustomModelPayload,
      ) => Promise<import('../types.js').GatewayResult<import('@aster/contracts').ModelSaveResult>>;
      readonly remove: (
        endpointId: string,
      ) => Promise<
        import('../types.js').GatewayResult<import('@aster/contracts').ModelRemoveResult>
      >;
      readonly probe: (endpointId: string) => Promise<ProbeResult>;
      readonly select: (
        endpointId: string,
      ) => Promise<import('../types.js').GatewayResult<{ readonly keyRef: string | null }>>;
    };
  };
  /** 关于页：宿主版本号 */
  readonly version: () => Promise<
    import('../types.js').GatewayResult<{ readonly version: string }>
  >;
  readonly initialSettingsError: string | null;
  /** 「申请接入」提示；不提供时使用内置说明 */
  readonly onRequestAccess?: () => void;
  /** 账户页只读数据与退出入口 */
  readonly account: {
    readonly load: () => Promise<import('../types.js').GatewayResult<AccountData>>;
    readonly logout: () => Promise<import('../types.js').GatewayResult<{ ok: true }>>;
    readonly onLoggedOut: () => void;
  };
  /** 设置页「检查更新」入口；返回结果文案，不提供时不渲染该卡片 */
  readonly onCheckUpdate?: () => Promise<string | null>;
  /** 文件树/编辑器控制器；未提供时不渲染文件区 */
  readonly files?: WorkspaceFilesController;
}

export interface AppShell {
  readonly element: HTMLElement;
  readonly settingsView: SettingsView;
  readonly workbench: ReturnType<typeof createWorkbenchPage>;
  update(state: WorkbenchState): void;
  focusActiveInput(): void;
}

/**
 * 文档级 pointerdown：点在下拉/选择器之外时关闭菜单。
 * 导出以便回归用例复用同一监听逻辑；菜单已关闭时控制器不得提交状态，
 * 否则鼠标按下会重建外壳，按钮在 mousedown 与 click 之间被替换。
 *
 * 作者：Sam（@sam）
 */
export function bindMenuDismissal(
  controller: WorkbenchController,
  target: Document = document,
): () => void {
  const listener = (event: Event): void => {
    const node = event.target;
    if (!(node instanceof Element)) return;
    if (node.closest('.pc-picker') !== null || node.closest('.pc-projects') !== null) return;
    controller.closeMenu();
  };
  target.addEventListener('pointerdown', listener);
  return () => target.removeEventListener('pointerdown', listener);
}

export function createAppShell(options: AppShellOptions): AppShell {
  const controller = options.controller;
  const element = el('div', { className: 'pc-app' });
  const skip = el('a', { className: 'pc-skip', text: t('skip.link'), attrs: { href: '#pc-main' } });

  let restoreFocus: HTMLElement | null = null;

  const openPalette = (): void => {
    const active = document.activeElement;
    restoreFocus = active instanceof HTMLElement ? active : null;
    controller.openPalette();
  };

  const sidebar = createSidebar({
    onPage: (page) => controller.setPage(page),
    onNewTask: () => {
      void controller.newTask();
      setTimeout(() => focusActiveInput(), 0);
    },
    onPickProject: () => {
      void controller.pickWorkspace();
    },
    onToggleFilter: () => controller.toggleMenu('projectFilter'),
    onFilter: (value) => controller.filterProjects(value),
    onRefresh: () => void controller.refreshProjects(),
    onCollapse: (collapsed) => controller.setProjectsCollapsed(collapsed),
    // 用户点击最近项目时同样走目录信任确认；启动时的自动选中不弹窗
    onSelectProject: (projectId) => void controller.selectProject(projectId, true),
    onToggleProject: (projectId) => void controller.toggleProject(projectId),
    onSelectSession: (taskId) => void controller.selectSession(taskId),
    onPalette: openPalette,
  });

  const palette = createPalette({
    onClose: () => {
      controller.closePalette();
      restoreFocus?.focus({ preventScroll: true });
      restoreFocus = null;
    },
    onRun: (id) => {
      restoreFocus = null;
      void controller.runPaletteAction(id).then(() => {
        if (id === 'new-task') setTimeout(() => focusActiveInput(), 0);
      });
    },
  });

  // 先取出引用再判空：闭包内无法保留对 options.files 的收窄，非空断言会把"未接线"伪装成可用
  const filesController = options.files;
  const handlers: PageHandlers = {
    onDraft: (value) => controller.setDraft(value),
    onSend: (fileRefs) => void controller.send(fileRefs),
    ...(filesController === undefined
      ? {}
      : { mentionQuery: (prefix: string) => filesController.queryMentions(prefix) }),
    onStop: () => void controller.stop(),
    onModel: (modelId) => controller.setModel(modelId),
    onMenu: (menu) => controller.toggleMenu(menu),
    onQuick: (prompt) => {
      controller.setDraft(prompt);
      controller.setPage('workbench');
      setTimeout(() => focusActiveInput(), 0);
    },
    onNotice: (message) => controller.notify(message),
    onApprovePlan: () => void controller.approvePlan(),
    onRejectPlan: () => void controller.rejectPlan(),
    onApplyDiff: () => controller.applyDiff(),
    onRevertDiff: () => controller.revertDiff(),
    onHunkDecision: (hunkId, decision) => controller.setHunkDecision(hunkId, decision),
    onAllowOnce: () => void controller.allowOnce(),
    onAllowTask: () => void controller.allowTask(),
    onDeny: () => void controller.deny(),
    onRevokePreauth: () => controller.revokePreauth(),
    onOpenArtifact: (artifactId) => controller.openPreviewArtifact(artifactId),
    onRetry: () => {
      controller.dismissFeedback();
      void controller.refreshProjects();
    },
    onRebindProject: () => void controller.rebindProject(),
    onTrustWorkspace: () => void controller.grantWorkspaceAccess(),
    onPickProject: () => void controller.pickWorkspace(),
    hasRebindTarget: () => controller.hasRebindTarget(),
    onPage: (page) => controller.setPage(page),
    // P1 终端：只有网关真的接到终端通道才暴露入口，否则整块不渲染
    ...(controller.terminalAvailable
      ? {
          onRunTerminal: (command: string) => controller.runTerminal(command),
          onCancelTerminal: (terminalId: string) => controller.cancelTerminal(terminalId),
        }
      : {}),
  };

  const workbench = createWorkbenchPage(
    handlers,
    options.files === undefined ? {} : { files: options.files },
  );
  // 插件市场走真实通道；先建控制器，设置页的能力状态要读它的真实快照
  const marketController = new MarketController(readMarketBridge());
  const settingsView = createSettingsView(
    {
      onBack: () => {
        controller.setPage('workbench');
        setTimeout(() => focusActiveInput(), 0);
      },
      onPreferences: options.settings.onPreferences,
      capabilities: () => {
        const market = marketController.getState();
        if (!market.channelAvailable) {
          return { available: false, pluginsInstalled: 0, skillsInstalled: 0 };
        }
        return {
          available: true,
          pluginsInstalled: market.items.filter((item) => item.kind === 'plugin' && item.installed)
            .length,
          skillsInstalled: market.items.filter((item) => item.kind === 'skill' && item.installed)
            .length,
        };
      },
      onOpenMarket: () => handlers.onPage('plugins'),
      onRequestAccess:
        options.onRequestAccess ?? (() => controller.notify(t('settings.requestAccess'))),
      account: {
        load: options.account.load,
        onLogout: options.account.logout,
        onLoggedOut: options.account.onLoggedOut,
      },
      model: options.settings.model,
      version: options.version,
      ...(options.onCheckUpdate === undefined ? {} : { onCheckUpdate: options.onCheckUpdate }),
    },
    options.settings.form,
    options.settings.preferences,
  );
  const panelHandlers = {
    onTemplate: (prompt: string) => handlers.onQuick(prompt),
    onSettings: () => handlers.onPage('settings'),
    onRefresh: () => void controller.refreshProjects(),
    onSelectSession: (taskId: string) => void controller.selectSession(taskId),
  };
  const accountView = createAccountView({
    load: options.account.load,
    onLogout: options.account.logout,
    onLoggedOut: options.account.onLoggedOut,
  });
  const marketView = createMarketView({
    onRefresh: () => void marketController.load(),
    onSelect: (packageId) => marketController.select(packageId),
    onInstall: (packageId) => void marketController.install(packageId),
    onInvoke: (packageId, commandId, filePath) => {
      void marketController.invoke(packageId, commandId, filePath);
    },
    onCloseDetail: () => marketController.closeDetail(),
    onRetryDetail: () => marketController.retryDetail(),
    // 卸载二次确认：第一次只进确认态，确认后才真正调通道
    onRequestUninstall: (packageId) => marketController.requestUninstall(packageId),
    onConfirmUninstall: (packageId) => void marketController.confirmUninstall(packageId),
    onCancelUninstall: () => marketController.cancelUninstall(),
    onUpdate: (packageId) => void marketController.update(packageId),
    onToggleEnabled: (packageId, enabled) => {
      void marketController.setEnabled(packageId, enabled);
    },
  });
  marketController.subscribe((marketState) => {
    marketView.update(marketState);
    settingsView.refreshCapabilities();
  });
  marketView.update(marketController.getState());
  let marketLoaded = false;

  // 自动化页独立目录，只在这里替换既有面板装配，不改导航结构
  const automationPanel = createAutomationView(readAutomationBridge());
  const templatePanel = createPanelPage('templates', panelHandlers);
  const panels: Record<'automations' | 'templates', PanelView> = {
    automations: automationPanel,
    templates: templatePanel,
  };

  const main = el('div', { className: 'pc-app__main', attrs: { id: 'pc-main' } });
  main.append(
    workbench.element,
    settingsView.element,
    accountView.element,
    marketView.element,
    automationPanel.element,
    templatePanel.element,
  );

  const toast = el('div', {
    className: 'pc-toast',
    attrs: { role: 'status', 'aria-live': 'polite' },
  });
  toast.hidden = true;

  element.append(skip, sidebar.element, main, palette.element, toast);

  function focusActiveInput(): void {
    const page = controller.getState().page;
    if (page === 'workbench' || page === 'chat') workbench.focus();
  }

  document.addEventListener('keydown', (event) => {
    const meta = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (meta && key === 'k') {
      event.preventDefault();
      if (controller.getState().paletteOpen) controller.closePalette();
      else openPalette();
      return;
    }
    if (meta && event.key === ',') {
      event.preventDefault();
      controller.setPage('settings');
      return;
    }
    if (meta && key === 'n') {
      event.preventDefault();
      void controller.newTask();
      setTimeout(() => focusActiveInput(), 0);
      return;
    }
    if (meta && event.key === 'Enter') {
      const page = controller.getState().page;
      if (page !== 'workbench' && page !== 'chat') return;
      event.preventDefault();
      void controller.send();
      return;
    }
    if (event.key === 'Escape') {
      if (controller.getState().paletteOpen) {
        controller.closePalette();
        restoreFocus?.focus({ preventScroll: true });
        restoreFocus = null;
      } else {
        controller.dismissFeedback();
      }
    }
  });

  bindMenuDismissal(controller);

  if (options.initialSettingsError !== null) {
    settingsView.update({ toast: null, error: options.initialSettingsError });
  }

  // 账户姓名只读一次并与账户页共享同一份结果，不新增通道
  void options.account.load().then((result) => {
    if (result.ok) sidebar.setAccount(result.value.name);
  });

  let lastPanelKey = '';
  let paletteWasOpen = false;

  return {
    element,
    settingsView,
    workbench,
    update(state: WorkbenchState): void {
      sidebar.update(state);

      const showWorkbench = state.page === 'workbench' || state.page === 'chat';
      workbench.element.hidden = !showWorkbench;
      settingsView.element.hidden = state.page !== 'settings';
      accountView.element.hidden = state.page !== 'account';
      marketView.element.hidden = state.page !== 'plugins';
      for (const [page, panel] of Object.entries(panels)) {
        panel.element.hidden = state.page !== page;
      }

      // 首次进入市场页或设置页才拉取（设置页要展示真实安装数）；之后由刷新按钮与回包驱动
      if ((state.page === 'plugins' || state.page === 'settings') && !marketLoaded) {
        marketLoaded = true;
        void marketController.load();
      }

      if (showWorkbench) workbench.update(state);
      if (state.page === 'settings') {
        settingsView.update({ toast: state.toast, error: state.error?.message ?? null });
      }
      if (state.page === 'account') {
        accountView.update({ toast: state.toast, error: state.error?.message ?? null });
      }
      const panelKey = `${state.page}|${String(state.sessions.length)}|${String(state.tasks.length)}`;
      if (
        (state.page === 'automations' || state.page === 'templates') &&
        panelKey !== lastPanelKey
      ) {
        lastPanelKey = panelKey;
        panels[state.page].update(state);
      }

      palette.update(state.paletteOpen);
      if (state.paletteOpen && !paletteWasOpen) palette.focus();
      paletteWasOpen = state.paletteOpen;

      toast.hidden = state.toast === null;
      toast.textContent = state.toast ?? '';

      const prefs = state.preferences;
      const root = document.documentElement;
      if (root.dataset['theme'] !== prefs.theme) root.dataset['theme'] = prefs.theme;
      if (root.dataset['pcMotion'] !== prefs.motion) root.dataset['pcMotion'] = prefs.motion;
    },
    focusActiveInput,
  };
}

export function loadPreferences(): UiPreferences {
  try {
    const raw = localStorage.getItem('aster.ui.preferences');
    if (raw === null) return { plugins: true, skills: true, theme: 'light', motion: 'full' };
    const parsed = JSON.parse(raw) as Partial<UiPreferences>;
    return {
      plugins: parsed.plugins ?? true,
      skills: parsed.skills ?? true,
      theme: parsed.theme === 'dark' ? 'dark' : 'light',
      motion: parsed.motion === 'reduced' ? 'reduced' : 'full',
    };
  } catch {
    return { plugins: true, skills: true, theme: 'light', motion: 'full' };
  }
}

export function applyPreferences(preferences: UiPreferences): void {
  const root = document.documentElement;
  root.dataset['theme'] = preferences.theme;
  root.dataset['pcMotion'] = preferences.motion;
  try {
    localStorage.setItem('aster.ui.preferences', JSON.stringify(preferences));
  } catch {
    // 隐私模式下只保留会话内偏好
  }
}

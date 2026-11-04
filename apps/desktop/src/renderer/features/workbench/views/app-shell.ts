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
import { activeTask } from '../machine.js';
import type { WorkbenchState } from '../types.js';
import type { AccountView as AccountData } from '@aster/contracts';
import { createAccountView } from './account-view.js';
import { createDiffView } from './diff-view.js';
import type { PageHandlers } from './handlers.js';
import { createPalette } from './palette.js';
import { createPanelPage, createWorkbenchPage, type PanelView } from './pages.js';
import { el } from './primitives.js';
import { createSidebar } from './sidebar.js';
import type { ProbeResult, SettingsForm, SettingsView, UiPreferences } from './settings-view.js';
import { createSettingsView } from './settings-view.js';
import { createTerminalView } from './terminal-view.js';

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
}

export interface AppShell {
  readonly element: HTMLElement;
  readonly settingsView: SettingsView;
  readonly workbench: ReturnType<typeof createWorkbenchPage>;
  update(state: WorkbenchState): void;
  focusActiveInput(): void;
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
    onBack: () => {
      controller.setPage('workbench');
      setTimeout(() => focusActiveInput(), 0);
    },
    onPickProject: () => {
      void controller.pickWorkspace();
    },
    onToggleFilter: () => controller.toggleMenu('projectFilter'),
    onFilter: (value) => controller.filterProjects(value),
    onRefresh: () => void controller.refreshProjects(),
    onCollapse: (collapsed) => controller.setProjectsCollapsed(collapsed),
    onSelectProject: (projectId) => void controller.selectProject(projectId),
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

  const handlers: PageHandlers = {
    onDraft: (value) => controller.setDraft(value),
    onSend: () => void controller.send(),
    onStop: () => void controller.stop(),
    onAttach: (files) => controller.addAttachments(files),
    onRemoveAttachment: (id) => controller.removeAttachment(id),
    onPermission: (mode) => controller.setPermission(mode),
    onModel: (modelId) => controller.setModel(modelId),
    onMenu: (menu) => controller.toggleMenu(menu),
    onWorkspace: () => void controller.pickWorkspace(),
    onQuick: (prompt) => {
      controller.setDraft(prompt);
      controller.setPage('workbench');
      setTimeout(() => focusActiveInput(), 0);
    },
    onNotice: (message) => controller.notify(message),
    onApprovePlan: () => void controller.approvePlan(),
    onRejectPlan: () => void controller.rejectPlan(),
    onAllowOnce: () => void controller.allowOnce(),
    onAllowTask: () => void controller.allowTask(),
    onDeny: () => void controller.deny(),
    onRevokePreauth: () => controller.revokePreauth(),
    onApplyDiff: () => void controller.applyDiff(),
    onRevertDiff: () => void controller.revertDiff(),
    onHunk: (hunkId, decision) => controller.setHunkDecision(hunkId, decision),
    onCancelTerminal: () => void controller.cancelTerminal(),
    onRetry: () => {
      controller.dismissFeedback();
      void controller.refreshProjects();
    },
    onPage: (page) => controller.setPage(page),
  };

  const workbench = createWorkbenchPage(handlers);
  const diff = createDiffView({
    onHunk: handlers.onHunk,
    onApply: handlers.onApplyDiff,
    onRevert: handlers.onRevertDiff,
  });
  const terminal = createTerminalView({ onCancel: handlers.onCancelTerminal });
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
  });
  marketController.subscribe((marketState) => {
    marketView.update(marketState);
    settingsView.refreshCapabilities();
  });
  marketView.update(marketController.getState());
  let marketLoaded = false;

  const automationPanel = createPanelPage('automations', panelHandlers);
  const templatePanel = createPanelPage('templates', panelHandlers);
  const artifactPanel = createPanelPage('artifacts', panelHandlers);
  const panels: Record<'automations' | 'templates' | 'artifacts', PanelView> = {
    automations: automationPanel,
    templates: templatePanel,
    artifacts: artifactPanel,
  };

  const main = el('div', { className: 'pc-app__main', attrs: { id: 'pc-main' } });
  main.append(
    workbench.element,
    diff.element,
    terminal.element,
    settingsView.element,
    accountView.element,
    marketView.element,
    automationPanel.element,
    templatePanel.element,
    artifactPanel.element,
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
    if (meta && event.shiftKey && key === 'd') {
      event.preventDefault();
      controller.setPage('diff');
      return;
    }
    if (meta && event.key === '.') {
      event.preventDefault();
      void controller.cancelTerminal();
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

  document.addEventListener('pointerdown', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('.pc-picker') !== null || target.closest('.pc-projects') !== null) return;
    controller.closeMenu();
  });

  if (options.initialSettingsError !== null) {
    settingsView.update({ toast: null, error: options.initialSettingsError });
  }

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
      diff.element.hidden = state.page !== 'diff';
      terminal.element.hidden = state.page !== 'terminal';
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
      const task = activeTask(state);
      if (state.page === 'diff') diff.update(task, state.now);
      if (state.page === 'terminal') terminal.update(task, state.now);
      if (state.page === 'settings') {
        settingsView.update({ toast: state.toast, error: state.error?.message ?? null });
      }
      if (state.page === 'account') {
        accountView.update({ toast: state.toast, error: state.error?.message ?? null });
      }
      const panelKey = `${state.page}|${String(state.sessions.length)}|${String(state.tasks.length)}`;
      if (state.page in panels && panelKey !== lastPanelKey) {
        lastPanelKey = panelKey;
        const page = state.page as 'automations' | 'templates' | 'artifacts';
        panels[page].update(state);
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

/**
 * 内置浏览器预览面板（P7 一期）。
 *
 * 只做「用户能看见的部分」：地址栏、前进/后退/刷新、加载失败提示、随会话切换、可关闭。
 * 预览内容由宿主 `<webview>` 承载（guest 的安全开关与协议白名单在主进程强制，见
 * `main/preview-policy.ts`）；渲染层只负责界面，不持有任何宿主能力。
 *
 * 出网判定全部留在主进程：首屏 `src` 与页面自取的子资源都由分区级请求闸门
 * （`main/preview-service.ts` 的 `armPreviewRequestEgressGate`，复用 `checkPreviewEgress`）
 * 在真正发出请求之前拦截；本面板只做输入形态预校验与失败提示，不自行判定主机能否出网。
 *
 * 二期（Agent 打开页面/截图/取控制台）由主进程 `preview.*` 通道驱动，面板本身不新增
 * 按钮；这里只需把当前会话 id 标到 `<webview>` 上，宿主据此把 guest 登记到会话。
 *
 * 作者：Sam（@sam）
 */
import { t } from '../i18n.js';
import type { WorkbenchState } from '../types.js';
import { activeTask } from '../machine.js';
import { button, el, icon } from './primitives.js';

/**
 * 必须与主进程 `PREVIEW_PARTITION` 同名：主进程在 `will-attach-webview` 里还会再固定一次。
 * 漂移只影响会话隔离强度，不影响可用性；权威值以主进程为准。
 */
export const PREVIEW_PARTITION_ATTR = 'aster-preview';

export interface PreviewPanelHandlers {
  readonly onClose: () => void;
  readonly onOpenChange: (open: boolean) => void;
}

/** `<webview>` 在渲染层没有官方 DOM 类型（tsconfig.renderer 的 types 为空），此处只声明用到的成员 */
interface PreviewWebviewElement extends HTMLElement {
  src: string;
  getURL(): string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
}

interface DidFailLoadEvent extends Event {
  readonly errorCode: number;
  readonly errorDescription: string;
  readonly isMainFrame: boolean;
}

interface DidNavigateEvent extends Event {
  readonly url: string;
}

export interface PreviewPanelView {
  readonly element: HTMLElement;
  update(state: WorkbenchState): void;
  setOpen(open: boolean): void;
  isOpen(): boolean;
}

interface SessionPreview {
  open: boolean;
  url: string;
}

export function createPreviewPanel(handlers: PreviewPanelHandlers): PreviewPanelView {
  const element = el('aside', {
    className: 'pc-preview',
    attrs: { 'aria-label': t('preview.title') },
  });
  element.hidden = true;

  const head = el('div', { className: 'pc-preview__head' });
  head.append(el('h2', { className: 'pc-preview__title', text: t('preview.title') }));
  const close = el('button', {
    className: 'pc-iconbtn',
    attrs: { type: 'button', 'aria-label': t('preview.close'), title: t('preview.close') },
  });
  close.append(icon('close', 'pc-icon pc-icon--tiny'));
  head.append(close);

  // 工具栏：后退/前进/刷新 + 地址输入 + 打开
  const back = navButton('back', t('preview.back'));
  const forward = navButton('arrow-right', t('preview.forward'));
  const reload = navButton('refresh', t('preview.reload'));
  const address = el('input', {
    className: 'pc-preview__input',
    attrs: {
      type: 'text',
      inputmode: 'url',
      placeholder: t('preview.placeholder'),
      'aria-label': t('preview.url'),
      spellcheck: 'false',
      autocomplete: 'off',
    },
  });
  const go = button(t('preview.go'), { variant: 'secondary', size: 'sm', onClick: () => submit() });
  const toolbar = el('div', { className: 'pc-preview__toolbar' });
  toolbar.append(back, forward, reload, address, go);

  const notice = el('div', {
    className: 'pc-preview__notice',
    attrs: { role: 'alert' },
  });
  notice.hidden = true;

  const stage = el('div', { className: 'pc-preview__stage' });

  element.append(head, toolbar, notice, stage);

  /** 每个会话（task）各自记住是否打开与上次地址，切换会话时整体换回 */
  const sessions = new Map<string, SessionPreview>();
  let activeSessionId: string | null = null;
  let open = false;
  let currentUrl = '';

  let view: PreviewWebviewElement | null = null;
  let viewReady = false;

  close.addEventListener('click', () => setOpen(false));
  back.addEventListener('click', () => safeCall((v) => v.canGoBack() && v.goBack()));
  forward.addEventListener('click', () => safeCall((v) => v.canGoForward() && v.goForward()));
  reload.addEventListener('click', () => {
    hideNotice();
    safeCall((v) => v.reload());
  });
  address.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submit();
    }
  });

  function navButton(name: Parameters<typeof icon>[0], label: string): HTMLButtonElement {
    const node = el('button', {
      className: 'pc-iconbtn',
      attrs: { type: 'button', 'aria-label': label, title: label },
    });
    node.append(icon(name, 'pc-icon pc-icon--tiny'));
    return node;
  }

  function submit(): void {
    const result = normalize(address.value);
    if (result === null) {
      showNotice(t('preview.invalid'));
      return;
    }
    hideNotice();
    address.value = result;
    navigate(result);
  }

  /**
   * 渲染层的输入预校验：只放行 http(s) 与 host 形态输入。
   * 这是给用户的即时反馈；权威判定在主进程（协议 = `normalizePreviewUrl`，
   * 主机能否出网 = 分区请求闸门 `armPreviewRequestEgressGate`），渲染层结论不作数。
   */
  function normalize(raw: string): string | null {
    const input = raw.trim();
    if (input === '') return null;
    if (input.startsWith('/') || /^[a-z]:[\\/]/i.test(input) || input.startsWith('\\')) return null;
    if (/^https?:\/\//i.test(input)) return input;
    if (/^(file|data|javascript|vbscript|blob|about|ftp|ws|wss|mailto|tel|chrome):/i.test(input)) {
      return null;
    }
    if (!/^[a-z0-9][a-z0-9.-]*(:\d{1,5})?([/?#][^\s]*)?$/i.test(input)) return null;
    return `http://${input}`;
  }

  function navigate(url: string): void {
    currentUrl = url;
    persist();
    ensureView(url);
  }

  function ensureView(url: string): void {
    if (view !== null) {
      if (view.src !== url) view.src = url;
      return;
    }
    // <webview> 必须先挂到 DOM 再设 src，否则 guest 不会创建
    const created = document.createElement(
      'webview' as unknown as keyof HTMLElementTagNameMap,
    ) as PreviewWebviewElement;
    created.className = 'pc-preview__view';
    created.setAttribute('partition', PREVIEW_PARTITION_ATTR);
    // 宿主在 will-attach-webview 读取该属性并登记 guest；缺失时走单面板回退。
    // id 使用同一会话键：Electron 可能丢弃自定义属性，但规范属性 id 一定在 params 里。
    if (activeSessionId !== null) {
      created.setAttribute('data-session-id', activeSessionId);
      created.setAttribute('id', `aster-preview-${activeSessionId}`);
    }
    created.src = url;
    created.addEventListener('did-start-loading', () => {
      element.dataset['loading'] = '1';
    });
    created.addEventListener('did-stop-loading', () => {
      delete element.dataset['loading'];
      if (viewReady) address.value = created.getURL();
      syncNavButtons();
    });
    created.addEventListener('did-navigate', ((event: DidNavigateEvent) => {
      address.value = event.url;
      currentUrl = event.url;
      persist();
      hideNotice();
      syncNavButtons();
    }) as EventListener);
    created.addEventListener('did-fail-load', ((event: DidFailLoadEvent) => {
      // 子帧失败不打扰用户；只看主帧
      if (!event.isMainFrame) return;
      showNotice(
        t('preview.failed', { code: String(event.errorCode), reason: event.errorDescription }),
      );
    }) as EventListener);
    created.addEventListener('dom-ready', () => {
      viewReady = true;
      syncNavButtons();
    });

    view = created;
    viewReady = false;
    stage.append(created);
    stage.hidden = false;
    syncNavButtons();
  }

  function safeCall(action: (target: PreviewWebviewElement) => void): void {
    if (view === null || !viewReady) return;
    try {
      action(view);
    } catch {
      // guest 尚未就绪或已被销毁：忽略，界面由 did-fail-load / dom-ready 驱动
    }
  }

  function syncNavButtons(): void {
    if (view === null || !viewReady) {
      back.disabled = true;
      forward.disabled = true;
      return;
    }
    try {
      back.disabled = !view.canGoBack();
      forward.disabled = !view.canGoForward();
    } catch {
      back.disabled = true;
      forward.disabled = true;
    }
  }

  function showNotice(message: string): void {
    notice.textContent = message;
    notice.hidden = false;
  }

  function hideNotice(): void {
    notice.hidden = true;
  }

  function persist(): void {
    if (activeSessionId === null) return;
    sessions.set(activeSessionId, { open, url: currentUrl });
  }

  function setOpen(next: boolean): void {
    open = next;
    element.hidden = !next;
    if (!next) {
      hideNotice();
      stage.hidden = true;
    } else if (currentUrl !== '') {
      ensureView(currentUrl);
    }
    persist();
    handlers.onOpenChange(next);
    if (next) address.focus({ preventScroll: true });
  }

  function switchSession(sessionId: string | null): void {
    if (sessionId === activeSessionId) return;
    persist();
    activeSessionId = sessionId;
    const saved = sessionId === null ? undefined : sessions.get(sessionId);
    const nextUrl = saved?.url ?? '';
    const nextOpen = saved?.open ?? false;
    currentUrl = nextUrl;
    address.value = nextUrl;
    hideNotice();
    // 会话切换后旧页面不再属于当前上下文：先清空再按需重建
    if (view !== null) {
      view.remove();
      view = null;
      viewReady = false;
    }
    stage.hidden = true;
    open = nextOpen;
    element.hidden = !nextOpen;
    handlers.onOpenChange(nextOpen);
    if (nextOpen && nextUrl !== '') ensureView(nextUrl);
  }

  return {
    element,
    update(state: WorkbenchState) {
      const task = activeTask(state);
      // 没有会话就没有预览：面板整块不出现，也不保留空壳
      if (task === null) {
        switchSession(null);
        element.hidden = true;
        return;
      }
      switchSession(task.taskId);
      element.hidden = !open;
    },
    setOpen,
    isOpen: () => open,
  };
}

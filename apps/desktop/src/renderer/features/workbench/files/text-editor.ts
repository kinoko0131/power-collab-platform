/**
 * 轻量文本编辑器挂载层（无 Monaco 依赖）。
 *
 * `editor-view` 每次渲染都会重建 host，因此这里按 path 缓存编辑器 DOM：
 * 状态变更时只做「重新挂载 + 内容同步」，保证输入焦点与光标不丢。
 * 行号与语法高亮是纯叠加层（gutter + 透明 textarea + 高亮 pre），
 * 高亮失败自动降级为纯文本，不影响输入/保存。
 *
 * 作者：Sam（@sam）
 */
import { detectHighlightLanguage, highlightSource, lineNumbersFor } from './syntax-highlight.js';

export interface TextEditorHandle {
  readonly element: HTMLElement;
  readonly path: string;
  sync(content: string, readOnly: boolean): void;
}

export interface TextEditorOptions {
  readonly path: string;
  readonly content: string;
  readonly readOnly: boolean;
  readonly onChange: (content: string) => void;
  readonly onSave: () => void;
}

interface CachedHandle extends TextEditorHandle {
  readonly textarea: HTMLTextAreaElement;
  readonly gutter: HTMLElement;
  readonly highlight: HTMLElement;
}

const handles = new Map<string, CachedHandle>();

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/** token → 高亮 DOM 片段；pure 文本 token 不再包 span，减少节点数 */
function renderHighlight(source: string, language: string): string {
  return highlightSource(source, language)
    .map((token) =>
      token.kind === 'plain'
        ? escapeHtml(token.text)
        : `<span class="pn-token pn-token--${token.kind}">${escapeHtml(token.text)}</span>`,
    )
    .join('');
}

function createHandle(options: TextEditorOptions): CachedHandle {
  const wrapper = document.createElement('div');
  wrapper.className = 'pn-editor__surface';

  const gutter = document.createElement('div');
  gutter.className = 'pn-editor__gutter';
  gutter.setAttribute('aria-hidden', 'true');

  const highlight = document.createElement('pre');
  highlight.className = 'pn-editor__highlight';
  highlight.setAttribute('aria-hidden', 'true');

  const element = document.createElement('textarea');
  element.className = 'pn-editor__textarea';
  element.spellcheck = false;
  element.autocapitalize = 'off';
  element.wrap = 'off';
  element.setAttribute('aria-label', options.path);
  element.value = options.content;

  const language = detectHighlightLanguage(options.path);

  const paint = (content: string): void => {
    const lines = lineNumbersFor(content);
    gutter.textContent = lines.join('\n');
    try {
      // 末尾补一个换行，使 pre 与 textarea 的可滚动高度一致
      highlight.innerHTML = `${renderHighlight(content, language)}\n`;
    } catch {
      // 高亮失败降级为纯文本（转义后仍安全）
      highlight.textContent = content;
    }
  };
  paint(options.content);

  element.addEventListener('input', () => {
    paint(element.value);
    options.onChange(element.value);
  });
  element.addEventListener('scroll', () => {
    highlight.scrollTop = element.scrollTop;
    highlight.scrollLeft = element.scrollLeft;
    gutter.scrollTop = element.scrollTop;
  });
  element.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      options.onSave();
    }
  });

  wrapper.append(gutter, highlight, element);

  return {
    element: wrapper,
    path: options.path,
    textarea: element,
    gutter,
    highlight,
    sync(content, readOnly) {
      if (element.value !== content) {
        const selectionStart = element.selectionStart;
        element.value = content;
        element.selectionStart = Math.min(selectionStart, content.length);
        paint(content);
      }
      element.readOnly = readOnly;
      wrapper.classList.toggle('pn-editor__surface--readonly', readOnly);
    },
  };
}

export function mountTextEditor(
  host: HTMLElement,
  options: TextEditorOptions,
): TextEditorHandle {
  let handle = handles.get(options.path);
  if (handle === undefined) {
    handle = createHandle(options);
    handles.set(options.path, handle);
  }
  handle.sync(options.content, options.readOnly);
  host.append(handle.element);
  return handle;
}

/** 关闭标签后释放对应的 DOM，避免长会话堆积 */
export function releaseTextEditor(path: string): void {
  const handle = handles.get(path);
  if (handle === undefined) return;
  handle.element.remove();
  handles.delete(path);
}

/** 外部内容变化（冲突后重新加载）时同步已挂载的缓冲区 */
export function syncTextEditor(path: string, content: string, readOnly: boolean): void {
  handles.get(path)?.sync(content, readOnly);
}

export function clearTextEditors(): void {
  for (const handle of handles.values()) handle.element.remove();
  handles.clear();
}

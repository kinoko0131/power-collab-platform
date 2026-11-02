/**
 * Monaco 适配层（PBC-WKS-06）。
 *
 * 只用结构化接口约束 Monaco 的最小能力，不直接依赖 monaco-editor 包，
 * 便于在没有打包器/浏览器环境的单测中替换为假实现。
 *
 * 作者：Sam（@sam）
 */
import type { EditorPolicy, EditorReadOnlyReason } from './editor-session.js';

export interface MonacoDisposable {
  dispose(): void;
}

export interface MonacoModel {
  getValue(): string;
  setValue(value: string): void;
}

export interface MonacoEditorOptions {
  readOnly?: boolean;
  readOnlyMessage?: { value: string };
}

export interface MonacoEditor {
  getModel(): MonacoModel | null;
  updateOptions(options: MonacoEditorOptions): void;
  onDidChangeModelContent?(listener: () => void): MonacoDisposable;
}

export type ReadOnlyMessageMap = Readonly<Partial<Record<EditorReadOnlyReason, string>>>;

/**
 * 生成只读提示文案：文案由调用方注入（i18n 资源），这里不硬编码用户可见文本。
 * 多个原因用中文分号连接，顺序与策略顺序一致。
 */
export function formatReadOnlyMessage(
  policy: EditorPolicy,
  messages: ReadOnlyMessageMap,
): string {
  const parts = policy.reasons.map((reason) => messages[reason] ?? reason);
  return parts.join('；');
}

export function applyEditorPolicy(
  editor: MonacoEditor,
  policy: EditorPolicy,
  messages: ReadOnlyMessageMap,
): void {
  if (!policy.readOnly) {
    editor.updateOptions({ readOnly: false });
    return;
  }
  editor.updateOptions({
    readOnly: true,
    readOnlyMessage: { value: formatReadOnlyMessage(policy, messages) },
  });
}

/** 仅在内容不同时写入，避免打断用户光标与撤销栈 */
export function setEditorContent(editor: MonacoEditor, content: string): void {
  const model = editor.getModel();
  if (model === null || model.getValue() === content) {
    return;
  }
  model.setValue(content);
}

export interface MonacoBindingOptions {
  readonly editor: MonacoEditor;
  readonly language: string;
  readonly onContentChanged: (content: string) => void;
  /** 注入 Monaco 的全局 setModelLanguage；未注入时跳过语言设置 */
  readonly setModelLanguage?: (model: MonacoModel, languageId: string) => void;
}

/**
 * 绑定内容变更回调。返回的 dispose 必须由 UI 在标签页关闭时调用，
 * 否则 Monaco 的监听会泄漏到已销毁的会话。
 */
export function bindMonacoEditor(options: MonacoBindingOptions): MonacoDisposable {
  const model = options.editor.getModel();
  if (model !== null && options.setModelLanguage !== undefined) {
    options.setModelLanguage(model, options.language);
  }
  if (options.editor.onDidChangeModelContent === undefined) {
    return { dispose() {} };
  }
  const subscription = options.editor.onDidChangeModelContent(() => {
    const current = options.editor.getModel();
    options.onContentChanged(current?.getValue() ?? '');
  });
  return subscription;
}

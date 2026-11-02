/**
 * Monaco 适配测试：只读提示、避免重复 setValue、内容订阅与语言设置。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { buildEditorPolicy, type EditorOpenFile } from './editor-session.js';
import {
  applyEditorPolicy,
  bindMonacoEditor,
  formatReadOnlyMessage,
  setEditorContent,
  type MonacoEditor,
  type MonacoEditorOptions,
} from './monaco-adapter.js';

function createFakeEditor(initial = 'v1'): {
  editor: MonacoEditor;
  options: MonacoEditorOptions[];
  setValueCalls: string[];
  emitChange: () => void;
} {
  const listeners: Array<() => void> = [];
  const options: MonacoEditorOptions[] = [];
  const setValueCalls: string[] = [];
  let value = initial;
  const editor: MonacoEditor = {
    getModel: () => ({
      getValue: () => value,
      setValue: (next) => {
        value = next;
        setValueCalls.push(next);
      },
    }),
    updateOptions: (next) => {
      options.push(next);
    },
    onDidChangeModelContent: (listener) => {
      listeners.push(listener);
      return {
        dispose: () => {
          const index = listeners.indexOf(listener);
          if (index >= 0) {
            listeners.splice(index, 1);
          }
        },
      };
    },
  };
  return {
    editor,
    options,
    setValueCalls,
    emitChange: () => {
      value = `${value}+`;
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

function openFile(overrides: Partial<EditorOpenFile> = {}): EditorOpenFile {
  return {
    path: 'a.ts',
    content: 'v1',
    sha256: 'sha',
    encoding: 'utf-8',
    sizeBytes: 2,
    readOnly: false,
    readOnlyReasons: [],
    warnings: [],
    ...overrides,
  };
}

describe('applyEditorPolicy', () => {
  it('可编辑时解除只读', () => {
    const fake = createFakeEditor();
    const policy = buildEditorPolicy({ file: openFile(), workspaceReadOnly: false });
    applyEditorPolicy(fake.editor, policy, {});
    expect(fake.options).toEqual([{ readOnly: false }]);
  });

  it('只读时写入 i18n 文案并保留未翻译原因的码值', () => {
    const fake = createFakeEditor();
    const policy = buildEditorPolicy({
      file: openFile({ readOnly: true, readOnlyReasons: ['too-large', 'encoding-unknown'] }),
      workspaceReadOnly: true,
    });
    applyEditorPolicy(fake.editor, policy, { 'file-too-large': '文件过大，仅可预览' });
    expect(fake.options[0]?.readOnly).toBe(true);
    expect(fake.options[0]?.readOnlyMessage?.value).toBe(
      '文件过大，仅可预览；encoding-unknown；workspace-read-only',
    );
  });

  it('formatReadOnlyMessage 无原因时返回空串', () => {
    const policy = buildEditorPolicy({ file: openFile(), workspaceReadOnly: false });
    expect(formatReadOnlyMessage(policy, {})).toBe('');
  });
});

describe('setEditorContent', () => {
  it('内容相同不打断编辑器状态', () => {
    const fake = createFakeEditor('same');
    setEditorContent(fake.editor, 'same');
    expect(fake.setValueCalls).toEqual([]);
    setEditorContent(fake.editor, 'next');
    expect(fake.setValueCalls).toEqual(['next']);
  });
});

describe('bindMonacoEditor', () => {
  it('内容变化回调携带最新值，dispose 后不再触发', () => {
    const fake = createFakeEditor();
    const received: string[] = [];
    const languages: string[] = [];
    const binding = bindMonacoEditor({
      editor: fake.editor,
      language: 'typescript',
      onContentChanged: (content) => received.push(content),
      setModelLanguage: (_model, language) => languages.push(language),
    });
    expect(languages).toEqual(['typescript']);
    fake.emitChange();
    expect(received).toEqual(['v1+']);
    binding.dispose();
    fake.emitChange();
    expect(received).toEqual(['v1+']);
  });
});

/**
 * 语言识别（PBC-WKS-06）。
 *
 * 只做「路径 → Monaco languageId」的确定性映射；未知扩展名回退 plaintext，
 * 不做内容嗅探，避免每次打开都付出额外解析成本。
 *
 * 作者：Sam（@sam）
 */
import path from 'node:path';

const EXTENSION_LANGUAGE: Readonly<Record<string, string>> = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.json': 'json',
  '.jsonc': 'json',
  '.md': 'markdown',
  '.mdx': 'markdown',
  '.css': 'css',
  '.scss': 'scss',
  '.less': 'less',
  '.html': 'html',
  '.htm': 'html',
  '.xml': 'xml',
  '.svg': 'xml',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.toml': 'ini',
  '.ini': 'ini',
  '.sql': 'sql',
  '.sh': 'shell',
  '.bash': 'shell',
  '.zsh': 'shell',
  '.fish': 'shell',
  '.py': 'python',
  '.rb': 'ruby',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.c': 'c',
  '.h': 'c',
  '.cc': 'cpp',
  '.cpp': 'cpp',
  '.hpp': 'cpp',
  '.cs': 'csharp',
  '.php': 'php',
  '.swift': 'swift',
  '.lua': 'lua',
  '.dart': 'dart',
  '.proto': 'proto',
};

const BASENAME_LANGUAGE: Readonly<Record<string, string>> = {
  dockerfile: 'dockerfile',
  makefile: 'make',
  '.gitignore': 'plaintext',
  '.npmrc': 'ini',
  '.editorconfig': 'ini',
};

/** 返回 Monaco languageId；大小写不敏感，未知类型回退 plaintext */
export function languageForPath(filePath: string): string {
  const base = path.basename(filePath).toLowerCase();
  const byName = BASENAME_LANGUAGE[base];
  if (byName !== undefined) {
    return byName;
  }
  // `.d.ts` 需要优先于单段扩展名
  if (base.endsWith('.d.ts')) {
    return 'typescript';
  }
  const extension = path.extname(base);
  return EXTENSION_LANGUAGE[extension] ?? 'plaintext';
}

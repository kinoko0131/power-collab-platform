/**
 * install-residual 判定内核（被 scripts/gates/install-residual.mjs 使用）。
 *
 * 拆出去的唯一理由是 AGENTS.md §4.4 的单文件规模上限：这里只放与 CLI 无关的纯判定，
 * 便于自测直接调用（不经 stdout，不产生第二份 JSON）。
 * 判定次序（顺序即语义，不可调换）：
 *   1) 命中 installDirs → 残留（安装目录本体永不放行）；
 *   2) 命中 whitelist（userData/logs/cache）→ 放行并记账；
 *   3) 其余 → 残留。
 * 作者：Sam（@sam）
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

/** E0 原文只承认三类：用户数据 / 日志 / 缓存；出现第四类即白名单被私自放宽 */
export const CATEGORIES = new Set(['userData', 'logs', 'cache']);

/** 极简 glob → RegExp：只支持 ** （跨目录）与 * （单段内），够用且可审计 */
export function globToRegExp(glob, caseInsensitive) {
  let body = '';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index] ?? '';
    if (char === '*') {
      if (glob[index + 1] === '*') {
        index += 1;
        if (glob[index + 1] === '/') index += 1; // 「**/」自身吃掉分隔符，允许匹配零层目录
        body += '.*';
      } else {
        body += '[^/]*';
      }
    } else if (char === '?') {
      body += '[^/]';
    } else {
      body += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${body}$`, caseInsensitive ? 'i' : '');
}

/** 一条 pattern 是否覆盖给定（已归一化的）路径；目录本身与其子孙都算命中 */
export function patternMatches(pattern, normalized, caseInsensitive) {
  const regex = globToRegExp(pattern, caseInsensitive);
  // 快照里既可能是目录本身（…/电力协作平台.app），也可能是其后代，两种都要算命中
  return regex.test(normalized) || regex.test(`${normalized}/`);
}

function anyPatternMatches(entries, normalized, caseInsensitive) {
  for (const entry of entries) {
    for (const pattern of entry.patterns ?? []) {
      if (patternMatches(pattern, normalized, caseInsensitive)) return entry;
    }
  }
  return null;
}

/** 载入并校验白名单：category 只允许 E0 的三值，平台必须显式登记（fail-closed） */
export function loadWhitelist(file, platform) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    return { error: `白名单读取失败：${file}：${error.message}` };
  }
  const config = parsed.platforms?.[platform];
  if (config === undefined) {
    return {
      error: `白名单未登记平台 ${platform}（仅支持 ${Object.keys(parsed.platforms ?? {}).join(', ')}）`,
    };
  }
  for (const entry of config.whitelist ?? []) {
    if (!CATEGORIES.has(entry.category)) {
      return {
        error: `白名单条目 ${entry.id} 的 category 非法：${entry.category}（仅允许 userData/logs/cache）`,
      };
    }
  }
  return { value: { platform, ...config }, file };
}

/**
 * token 表来自白名单文件（数据而非代码）：`<home>` 占位符按快照主目录展开，
 * 快照自带的 env 映射（真机抓取时写入）优先级更高，便于在另一台机器上重放清单。
 */
export function buildTokenMap(config, platform, home, snapshotEnv) {
  const unifiedHome = typeof home === 'string' ? home.trim().replace(/\\/g, '/') : '';
  const env = snapshotEnv ?? {};
  const map = new Map();
  if (platform !== 'win32') {
    if (unifiedHome.length > 0) map.set(config.homeToken ?? '~', unifiedHome);
    return map;
  }
  const derived = { '%USERPROFILE%': '<home>', ...(config.tokens ?? {}) };
  for (const [token, template] of Object.entries(derived)) {
    const fromEnv = env[token];
    const value = typeof fromEnv === 'string' && fromEnv.length > 0 ? fromEnv : String(template);
    const expanded = value.replace(/\\/g, '/').replaceAll('<home>', unifiedHome);
    if (expanded.length > 0 && !expanded.includes('<home>')) map.set(token, expanded);
  }
  return map;
}

/** 把 text 中所有 needle 出现处替换为 token（可选大小写不敏感），不用正则以免路径里的特殊字符出问题 */
function replaceAll(text, needle, token, caseInsensitive) {
  const haystack = caseInsensitive ? text.toLowerCase() : text;
  const target = caseInsensitive ? needle.toLowerCase() : needle;
  if (target.length === 0) return text;
  const out = [];
  let cursor = 0;
  let found = haystack.indexOf(target, cursor);
  while (found !== -1) {
    out.push(text.slice(cursor, found), token);
    cursor = found + target.length;
    found = haystack.indexOf(target, cursor);
  }
  out.push(text.slice(cursor));
  return out.join('');
}

export function normalizePath(rawPath, platform, tokens) {
  // Windows 清单里混用 \ 与 /，先统一成 / 再与 token 比对
  const unified = rawPath.trim().replace(/\\/g, '/');
  const caseInsensitive = platform === 'win32';
  // 长的真实路径先替换，避免 %LOCALAPPDATA% 被 %USERPROFILE% 抢先截断
  const ordered = [...tokens.entries()]
    .map(([token, value]) => [token, value.replace(/\\/g, '/')])
    .filter(([, value]) => value.length > 0)
    .sort((a, b) => b[1].length - a[1].length);
  let result = unified;
  for (const [token, value] of ordered) {
    result = replaceAll(result, value, token, caseInsensitive);
  }
  return result;
}

/** 读快照：JSON（entries/paths）或纯文本清单 */
export function readSnapshot(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    return { error: `快照读取失败：${file}：${error.message}` };
  }
  if (path.extname(file).toLowerCase() === '.json') {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      return { error: `快照不是合法 JSON：${file}：${error.message}` };
    }
    const raw = parsed.entries ?? parsed.paths ?? parsed;
    if (!Array.isArray(raw)) return { error: `快照缺 entries/paths 数组：${file}` };
    return {
      value: {
        platform: parsed.platform,
        home: parsed.home,
        env: parsed.env,
        entries: raw.map((item) =>
          typeof item === 'string' ? { path: item } : { path: item.path, sha256: item.sha256 },
        ),
      },
    };
  }
  const entries = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line) => ({ path: line }));
  return { value: { entries } };
}

function indexByPath(entries, platform, tokens) {
  const index = new Map();
  for (const entry of entries) {
    if (typeof entry.path !== 'string' || entry.path.length === 0) continue;
    index.set(normalizePath(entry.path, platform, tokens), entry);
  }
  return index;
}

/** 核心判定：卸载后快照里"新出现或被改动"的条目，逐条对照安装目录与白名单 */
export function diffSnapshots(before, after, config, platform) {
  const caseInsensitive = config.caseInsensitive === true;
  const tokens = buildTokenMap(
    config,
    platform,
    before.home ?? after.home,
    after.env ?? before.env,
  );
  const beforeIndex = indexByPath(before.entries, platform, tokens);
  const afterIndex = indexByPath(after.entries, platform, tokens);

  const residue = [];
  const whitelistedHits = [];
  const removed = [];

  for (const [normalized, entry] of afterIndex) {
    const previous = beforeIndex.get(normalized);
    // 无哈希可比时视为未变化；只有两侧都带 sha256 才可能判 modified
    if (previous !== undefined) {
      const comparable = entry.sha256 !== undefined && previous.sha256 !== undefined;
      if (!comparable || previous.sha256 === entry.sha256) continue;
    }
    const modified = previous !== undefined;

    const installHit = anyPatternMatches(config.installDirs ?? [], normalized, caseInsensitive);
    if (installHit !== null) {
      residue.push({
        path: entry.path,
        normalized,
        reason: modified ? 'modified' : 'added',
        rule: installHit.id,
        why: '安装目录本体不参与白名单放行',
      });
      continue;
    }
    const allowHit = anyPatternMatches(config.whitelist ?? [], normalized, caseInsensitive);
    if (allowHit !== null) {
      whitelistedHits.push({
        path: entry.path,
        normalized,
        id: allowHit.id,
        category: allowHit.category,
      });
      continue;
    }
    residue.push({
      path: entry.path,
      normalized,
      reason: modified ? 'modified' : 'added',
      rule: 'outsideWhitelist',
      why: '不在 userData/logs/cache 白名单内，属卸载残留',
    });
  }

  for (const normalized of beforeIndex.keys()) {
    if (!afterIndex.has(normalized)) removed.push(normalized);
  }

  return { residue, whitelistedHits, removed, tokens: Object.fromEntries(tokens) };
}

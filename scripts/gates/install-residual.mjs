#!/usr/bin/env node
/**
 * gate:install-residual —— E0「能安装」卸载残留 diff（spec/51 §4.3 E0 / §2 C-8）
 *
 * 用途：把"卸载后除白名单（用户数据/日志/缓存）外残留 diff 为空"变成机器判定。
 *      输入两份文件清单快照（安装前 / 卸载后），输出白名单之外的残留条目。
 *      白名单是数据不是散文：apps/desktop/config/install-residual-whitelist.json。
 *      安装目录本体（.app bundle / NSIS 安装目录）永远不参与放行——命中即残留。
 *
 * 参数：--before <snapshot>      安装前的文件清单快照
 *       --after <snapshot>       卸载后的文件清单快照
 *       --whitelist <json>       覆盖默认白名单路径
 *       --platform <darwin|win32> 覆盖平台（默认取快照内的 platform，再默认取当前系统）
 *       --home <dir>             覆盖用户主目录（用于把绝对路径归一化成 token）
 *       --self-test              在系统临时目录构造夹具，验证放行与判残留两条路径
 *       --help
 * 快照格式：JSON {platform?, home?, env?, entries:[{path,sha256?,size?}] | paths:[string]}
 *          或纯文本（一行一个路径，# 开头为注释）
 * 输出：stdout 仅一份 JSON {ok, mode, platform, summary, residue, whitelistedHits, removed, manualChecks}
 *      人类可读诊断写 stderr。
 * 退出码：0 白名单外残留为空；1 存在残留；2 参数/白名单/快照错误（含平台未登记，fail-closed）。
 *
 * 边界：本脚本只看文件系统。注册表项与钥匙串条目不是文件，由白名单里的 manualChecks
 *      交人工核对——不假装能覆盖，也不静默跳过。
 *      判定内核在 scripts/gates/install-residual-core.mjs——拆分只为满足 AGENTS.md §4.4
 *      的单文件行数上限，不是为将来预留的抽象层。
 *
 * 作者：Sam（@sam）
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { diffSnapshots, loadWhitelist, readSnapshot } from './install-residual-core.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_WHITELIST = path.join(ROOT, 'apps/desktop/config/install-residual-whitelist.json');

const USAGE = `用法：node scripts/gates/install-residual.mjs --before <快照> --after <快照> [选项]

  --whitelist <json>   白名单文件（默认 apps/desktop/config/install-residual-whitelist.json）
  --platform <id>      darwin | win32（默认取快照 platform，再默认取当前系统）
  --home <dir>         归一化用的用户主目录
  --self-test          临时目录夹具自测（CI 里以 pnpm gate:install-residual 执行的就是这一条）
  --help               打印本用法

退出码：0 无残留 / 1 有残留 / 2 参数或数据错误。`;

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function diag(message) {
  process.stderr.write(`[install-residual] ${message}\n`);
}

/** 参数守卫：--before/--after 必须成对出现（自测里直接断言，不产生 stdout 噪音） */
function missingArgs(argv) {
  const valueOf = (name) => {
    const index = argv.indexOf(name);
    return index === -1 ? undefined : argv[index + 1];
  };
  return valueOf('--before') !== undefined && valueOf('--after') !== undefined
    ? ''
    : '必须同时提供 --before 与 --after';
}

function runDiff(argv) {
  const readArg = (name) => {
    const index = argv.indexOf(name);
    return index === -1 ? undefined : argv[index + 1];
  };
  const argumentError = missingArgs(argv);
  if (argumentError.length > 0) {
    return failWith(`${argumentError}\n${USAGE}`);
  }
  const beforeFile = readArg('--before');
  const afterFile = readArg('--after');
  const whitelistFile = readArg('--whitelist') ?? DEFAULT_WHITELIST;
  const before = readSnapshot(path.resolve(beforeFile));
  const after = readSnapshot(path.resolve(afterFile));
  if (before.error !== undefined) return failWith(before.error);
  if (after.error !== undefined) return failWith(after.error);

  const platform =
    readArg('--platform') ?? after.value.platform ?? before.value.platform ?? process.platform;
  const loaded = loadWhitelist(path.resolve(whitelistFile), platform);
  if (loaded.error !== undefined) return failWith(loaded.error);

  const config = loaded.value;
  const home =
    readArg('--home') ??
    after.value.home ??
    before.value.home ??
    (platform === 'win32' ? undefined : process.env.HOME);
  if (typeof home !== 'string' || home.length === 0) {
    return failWith(`无法确定用户主目录：请用 --home 或快照里的 home 提供（平台 ${platform}）`);
  }
  before.value.home = before.value.home ?? home;
  after.value.home = after.value.home ?? home;

  const result = diffSnapshots(before.value, after.value, config, platform);
  const ok = result.residue.length === 0;
  emit({
    ok,
    mode: 'diff',
    platform,
    whitelist: loaded.file,
    inputs: { before: beforeFile, after: afterFile },
    tokens: result.tokens,
    summary: {
      before: before.value.entries.length,
      after: after.value.entries.length,
      whitelisted: result.whitelistedHits.length,
      removed: result.removed.length,
      residue: result.residue.length,
    },
    residue: result.residue,
    whitelistedHits: result.whitelistedHits,
    manualChecks: config.manualChecks ?? [],
  });
  const manualCount = (config.manualChecks ?? []).length;
  diag(
    ok
      ? `白名单外残留 0 条（放行 ${result.whitelistedHits.length} 条）；另有 ${manualCount} 项非文件残留需人工核对`
      : `发现 ${result.residue.length} 条白名单外残留 —— E0 判 FAIL`,
  );
  return ok ? 0 : 1;
}

function failWith(message) {
  diag(message);
  emit({ ok: false, error: message, residue: [] });
  return 2;
}

/** 自测：干净 / 安装目录残留 / 白名单放行 / 白名单外新增 / Windows 三条 / 改写判定 / 未登记平台 / 缺参 / 缺快照，共 10 条判定 */
function selfTest() {
  const work = mkdtempSync(path.join(tmpdir(), 'install-residual-self-test-'));
  const cases = [];
  const record = (name, pass, detail) => cases.push({ name, pass, detail });
  try {
    const write = (name, payload) => {
      const file = path.join(work, name);
      writeFileSync(file, typeof payload === 'string' ? payload : JSON.stringify(payload));
      return file;
    };
    const clean = [
      '/Applications/其他.app/Contents/Info.plist',
      '~/Library/Application Support/com.example/token',
    ];
    const dirty = [
      ...clean,
      '/Applications/电力协作平台.app/Contents/Resources/leftover.bin',
      '~/Library/Application Support/电力协作平台/auth/session.json',
      '~/Library/LaunchAgents/com.powercollab.desktop.plist',
    ];
    write('before.json', { platform: 'darwin', home: '/Users/tester', paths: clean });
    write('after.json', { platform: 'darwin', home: '/Users/tester', paths: dirty });
    write('after-clean.json', { platform: 'darwin', home: '/Users/tester', paths: clean });
    const winBefore = write('win-before.json', {
      platform: 'win32',
      home: 'C:/Users/tester',
      paths: ['C:/Users/tester/AppData/Roaming/com.example/x'],
    });
    const winAfter = write('win-after.json', {
      platform: 'win32',
      home: 'C:/Users/tester',
      paths: [
        'C:/Users/tester/AppData/Roaming/电力协作平台/auth/session.json',
        'C:/Users/tester/AppData/Local/电力协作平台/Cache/data_1',
        'C:/Users/tester/AppData/Local/Temp/电力协作平台/tmp.bin',
        'C:/Users/tester/AppData/Local/Programs/电力协作平台/Uninstall 电力协作平台.exe',
        'C:/Users/tester/Desktop/电力协作平台.lnk',
      ],
    });

    const diffOf = (before, after, platform) => {
      const b = readSnapshot(path.join(work, before)).value;
      const a = readSnapshot(path.join(work, after)).value;
      const loaded = loadWhitelist(DEFAULT_WHITELIST, platform);
      if (loaded.error !== undefined) return { error: loaded.error };
      return diffSnapshots(b, a, loaded.value, platform);
    };

    const r1 = diffOf('before.json', 'after-clean.json', 'darwin');
    record('干净机：安装前后无差异 → 残留为空', r1.residue?.length === 0, `${r1.residue?.length}`);

    const r2 = diffOf('before.json', 'after.json', 'darwin');
    record(
      '安装目录内野文件 → 必须报残留',
      (r2.residue ?? []).some((item) => item.rule === 'app-bundle Applications'),
      JSON.stringify((r2.residue ?? []).map((item) => item.rule)),
    );
    record(
      'userData 白名单命中 → 不得报残留',
      (r2.whitelistedHits ?? []).some((item) => item.id === 'userData') &&
        !(r2.residue ?? []).some((item) =>
          item.normalized.includes('Application Support/电力协作平台'),
        ),
      `${(r2.whitelistedHits ?? []).length} 放行 / ${(r2.residue ?? []).length} 残留`,
    );
    record(
      'LaunchAgents 不在白名单 → 必须报残留',
      (r2.residue ?? []).some((item) => item.normalized.includes('LaunchAgents')),
      '',
    );

    const r3 = diffOf(path.basename(winBefore), path.basename(winAfter), 'win32');
    record(
      'Windows per-user 安装目录残留 → 必须报出',
      (r3.residue ?? []).some((item) => item.rule === 'nsis-per-user'),
      JSON.stringify((r3.residue ?? []).map((item) => item.rule)),
    );
    record(
      'Windows userData/cache/temp 放行，桌面快捷方式不放行',
      (r3.whitelistedHits ?? []).length === 3 &&
        (r3.residue ?? []).some((item) => item.normalized.includes('Desktop')),
      `${(r3.whitelistedHits ?? []).length} 放行 / ${(r3.residue ?? []).length} 残留`,
    );

    // 带哈希的夹具：卸载后仍被改动、且不在白名单里的条目必须按 modified 报出
    const modBefore = write('mod-before.json', {
      platform: 'darwin',
      home: '/Users/tester',
      entries: [
        { path: '/Applications/电力协作平台.app/Contents/Resources/a.bin', sha256: 'aaa' },
        { path: '~/Library/Application Support/电力协作平台/auth/s.json', sha256: 'bbb' },
        { path: '~/Library/LaunchAgents/com.powercollab.desktop.plist', sha256: 'ccc' },
      ],
    });
    const modAfter = write('mod-after.json', {
      platform: 'darwin',
      home: '/Users/tester',
      entries: [
        { path: '/Applications/电力协作平台.app/Contents/Resources/a.bin', sha256: 'zzz' },
        { path: '~/Library/Application Support/电力协作平台/auth/s.json', sha256: 'zzz' },
        { path: '~/Library/LaunchAgents/com.powercollab.desktop.plist', sha256: 'zzz' },
      ],
    });
    const r4 = diffOf(path.basename(modBefore), path.basename(modAfter), 'darwin');
    record(
      '白名单外文件被改写 → 以 modified 报残留；userData 改写只放行',
      (r4.residue ?? []).length === 2 &&
        (r4.residue ?? []).every((item) => item.reason === 'modified') &&
        (r4.whitelistedHits ?? []).some((item) => item.id === 'userData'),
      JSON.stringify((r4.residue ?? []).map((item) => `${item.reason}:${item.rule}`)),
    );

    const badPlatform = loadWhitelist(DEFAULT_WHITELIST, 'linux');
    record('未登记平台 fail-closed', badPlatform.error !== undefined, badPlatform.error ?? '');
    record(
      '缺 --after 时报错、成对时放行',
      missingArgs(['--before', 'x.json']).length > 0 &&
        missingArgs(['--before', 'x.json', '--after', 'y.json']).length === 0,
      '',
    );
    record(
      '快照文件不存在 → 读取即报错（fail-closed）',
      readSnapshot(path.join(work, 'nope.txt')).error !== undefined,
      '',
    );

    const ok = cases.every((item) => item.pass === true);
    return { ok, mode: 'self-test', whitelist: DEFAULT_WHITELIST, cases };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const argv = process.argv.slice(2);

if (argv.includes('--help') || argv.includes('-h')) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(0);
}

if (argv.includes('--self-test')) {
  if (argv.length > 1) {
    diag('--self-test 不接受其他参数');
    process.exit(2);
  }
  const result = selfTest();
  emit(result);
  diag(`自测 ${result.ok ? 'PASS' : 'FAIL'}（${result.cases.length} 条判定）`);
  process.exit(result.ok ? 0 : 1);
}

process.exit(runDiff(argv));

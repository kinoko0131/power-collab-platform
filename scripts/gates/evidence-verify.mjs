#!/usr/bin/env node
/**
 * gate:evidence-verify —— 证据包结构与哈希校验门禁
 *
 * 规范依据：docs/spec/33 §5.1（report.json JSON Schema）、§5.2（自哈希与签名）
 * 用途：对手写实现的结构化子集校验（不引入 ajv）+ 哈希复算 + 签名身份独立性检查。
 * 参数：
 *   <path/to/report.json>   校验指定证据包（相对路径按 cwd 解析）
 *   --self-test             在系统临时目录构造合法/被篡改证据包，验证正反两类判定
 *   --help                  打印用法并退出 0
 * 输出：stdout 仅一份 JSON：
 *   校验模式：{ ok, errors:[...], warnings:[...], checked:{ artifacts, gates, cases } }
 *   自测模式：{ ok, mode:"self-test", positive:{...}, negative:{...} }
 * 退出码：0 校验通过 / 自测两类均符合预期；1 校验失败 / 自测不符合预期；2 参数或环境错误。
 *
 * 校验要点：
 *   1. 顶层必填 17 项、schemaVersion=1.0、status 枚举且禁止实现方写 GREEN；
 *   2. runId 形如 20261103T...Z-857dc07；cases/gates 至少 1 条且必填字段齐全；result=pass 的 gate 必须 exitCode=0；
 *   3. coverage 含 lines/branches/thresholds/pass，且 lines/branches 有 covered/total/pct；
 *   4. artifacts[].sha256、gates[].logSha256 与磁盘文件一致（路径相对 report.json 所在目录）；
 *      hashes.testsLockSha256 对齐仓库根 tests.lock.json；hashes.bundleSelfSha256 对齐同目录 hashes.json；
 *   5. signoff.implementer.id 与 acceptance.id 必须不同；acceptance 仅 GREEN/ACCEPTING 必须存在，
 *      其余状态置 null（不得伪造验收签名，记 warning）。
 *   6. reqs 为空属 schema 与 M0 任务体系的已知冲突（spec/33 E-01）：需显式 --allow-empty-reqs
 *      且 amendments 含 REQ-EXEMPT 记录，否则仍判失败。
 *
 * 作者：Sam（@sam）
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** 仅当显式传入且 amendments 内有 REQ-EXEMPT 记录时，才允许 reqs 为空（M0 任务无 F 编号） */
const ALLOW_EMPTY_REQS = process.argv.includes('--allow-empty-reqs');
const USAGE = `用法：node scripts/gates/evidence-verify.mjs <path/to/report.json> [--allow-empty-reqs]
       node scripts/gates/evidence-verify.mjs --self-test

参数：
  <path>              证据包 report.json 路径；其它文件路径按该文件所在目录解析
  --allow-empty-reqs  允许 reqs 为空，但必须同时存在含 REQ-EXEMPT 的 amendments 记录
  --self-test         在系统临时目录构造证据包，验证“合法通过 + 篡改失败”两类判定
  --help              打印本用法并退出 0

输出：{ ok, errors, warnings, checked:{ artifacts, gates, cases } }
退出码：0 通过；1 不通过；2 参数或环境错误。`;

const REQUIRED_TOP_LEVEL = [
  'schemaVersion',
  'taskId',
  'runId',
  'milestone',
  'status',
  'reqs',
  'claim',
  'implementer',
  'git',
  'env',
  'changedFiles',
  'gates',
  'cases',
  'coverage',
  'artifacts',
  'hashes',
  'signoff',
];

const STATUS_ENUM = [
  'BLOCKED',
  'RED',
  'PENDING-ACCEPTANCE',
  'ACCEPTING',
  'PENDING-FIX',
  'PENDING-REVIEW',
  'GREEN',
];
const CASE_REQUIRED = ['tcId', 'gate', 'status', 'durationMs', 'assertionCount'];
const GATE_REQUIRED = [
  'id',
  'command',
  'cwd',
  'startedAt',
  'durationMs',
  'timeoutMs',
  'exitCode',
  'result',
  'logPath',
  'logSha256',
];
const ARTIFACT_REQUIRED = ['type', 'path', 'sha256', 'bytes'];
const IMPLEMENTER_REQUIRED = ['id', 'at', 'sig'];
const ACCEPTANCE_REQUIRED = ['id', 'at', 'sig', 'verdict', 'contextIsolation', 'recordPath'];
const RUN_ID_PATTERN = /^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{7,}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const TC_ID_PATTERN = /^TC-[A-Z]{3,4}-[0-9]{2}-[A-Z]$/;

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

/** 解析证据包内相对路径（相对 report.json 所在目录），绝对路径原样使用 */
function resolveBundlePath(bundleDir, relativePath) {
  return path.isAbsolute(relativePath) ? relativePath : path.resolve(bundleDir, relativePath);
}

/** 复算并比对哈希，返回差异描述或 null */
function compareHash(filePath, expected, label, errors) {
  if (!existsSync(filePath)) {
    errors.push(`${label} 指向的文件不存在：${filePath}`);
    return;
  }
  if (statSync(filePath).isDirectory()) {
    errors.push(`${label} 必须是文件而不是目录：${filePath}`);
    return;
  }
  const actual = sha256File(filePath);
  if (actual !== expected) {
    errors.push(`${label} 哈希不一致：期望 ${expected}，实际 ${actual}（${filePath}）`);
  }
}

function checkRequiredFields(object, fields, label, errors) {
  for (const field of fields) {
    if (!(field in object) || object[field] === undefined || object[field] === null) {
      errors.push(`${label}.${field} 缺失（schema 必填）`);
    }
  }
}

function checkCases(cases, errors, warnings, checked) {
  if (!Array.isArray(cases) || cases.length === 0) {
    errors.push('cases 必须至少包含 1 条用例（schema minItems: 1）');
    return;
  }
  checked.cases = cases.length;
  cases.forEach((testCase, index) => {
    const label = `cases[${index}]`;
    if (!isObject(testCase)) {
      errors.push(`${label} 必须是对象`);
      return;
    }
    checkRequiredFields(testCase, CASE_REQUIRED, label, errors);
    if (
      typeof testCase.durationMs !== 'number' ||
      !Number.isFinite(testCase.durationMs) ||
      testCase.durationMs < 0
    ) {
      errors.push(`${label}.durationMs 必须是非负数`);
    }
    if (
      typeof testCase.assertionCount !== 'number' ||
      !Number.isInteger(testCase.assertionCount) ||
      testCase.assertionCount < 0
    ) {
      errors.push(`${label}.assertionCount 必须是非负整数`);
    }
    if (!['G1', 'G2', 'G3', 'G4'].includes(testCase.gate)) {
      warnings.push(`${label}.gate 不在枚举 G1–G4 内：${JSON.stringify(testCase.gate)}`);
    }
    if (!['pass', 'fail', 'blocked', 'skipped-illegal'].includes(testCase.status)) {
      warnings.push(`${label}.status 不在 schema 枚举内：${JSON.stringify(testCase.status)}`);
    }
    if (typeof testCase.tcId === 'string' && !TC_ID_PATTERN.test(testCase.tcId)) {
      warnings.push(`${label}.tcId 不符合 TC-XXX-NN-X 形态：${testCase.tcId}`);
    }
  });
}

function checkGates(gates, errors, warnings, checked) {
  if (!Array.isArray(gates) || gates.length === 0) {
    errors.push('gates 必须至少包含 1 条门禁记录（schema minItems: 1）');
    return;
  }
  checked.gates = gates.length;
  gates.forEach((gate, index) => {
    const label = `gates[${index}]`;
    if (!isObject(gate)) {
      errors.push(`${label} 必须是对象`);
      return;
    }
    checkRequiredFields(gate, GATE_REQUIRED, label, errors);
    if (typeof gate.exitCode !== 'number' || !Number.isInteger(gate.exitCode)) {
      errors.push(`${label}.exitCode 必须是整数`);
    } else if (gate.result === 'pass' && gate.exitCode !== 0) {
      // 通过却非 0 退出码属证据造假，必须阻断
      errors.push(`${label} result=pass 但 exitCode=${gate.exitCode}（通过记录必须为 0）`);
    }
    if (!['pass', 'fail', 'blocked', 'not-run'].includes(gate.result)) {
      warnings.push(`${label}.result 不在 schema 枚举内：${JSON.stringify(gate.result)}`);
    }
    if (['fail', 'blocked'].includes(gate.result) && !gate.failureClass) {
      warnings.push(`${label} result=${gate.result} 缺少 failureClass（schema 条件必填）`);
    }
    if (typeof gate.logSha256 === 'string' && !SHA256_PATTERN.test(gate.logSha256)) {
      errors.push(`${label}.logSha256 不是 64 位小写十六进制`);
    }
  });
}

function checkCoverage(coverage, errors, warnings) {
  if (!isObject(coverage)) {
    errors.push('coverage 必须是对象');
    return;
  }
  for (const field of ['lines', 'branches', 'thresholds', 'pass']) {
    if (!(field in coverage) || coverage[field] === undefined || coverage[field] === null) {
      errors.push(`coverage.${field} 缺失（schema 必填）`);
    }
  }
  if (typeof coverage.pass !== 'boolean') errors.push('coverage.pass 必须是布尔值');
  if (!isNonEmptyString(coverage.scope)) warnings.push('coverage.scope 缺失或为空（schema 必填）');

  for (const ratioName of ['lines', 'branches']) {
    const ratio = coverage[ratioName];
    if (!isObject(ratio)) {
      errors.push(`coverage.${ratioName} 必须是含 covered/total/pct 的对象`);
      continue;
    }
    for (const field of ['covered', 'total', 'pct']) {
      if (!(field in ratio) || ratio[field] === undefined || ratio[field] === null) {
        errors.push(`coverage.${ratioName}.${field} 缺失`);
      }
    }
    if (!Number.isInteger(ratio.covered) || ratio.covered < 0) {
      errors.push(`coverage.${ratioName}.covered 必须是非负整数`);
    }
    if (!Number.isInteger(ratio.total) || ratio.total < 0) {
      errors.push(`coverage.${ratioName}.total 必须是非负整数`);
    }
    if (typeof ratio.pct !== 'number' || ratio.pct < 0 || ratio.pct > 100) {
      errors.push(`coverage.${ratioName}.pct 必须是 0–100 的数值`);
    }
  }

  if (isObject(coverage.thresholds)) {
    for (const field of ['lines', 'branches', 'diffLines']) {
      if (typeof coverage.thresholds[field] !== 'number') {
        warnings.push(`coverage.thresholds.${field} 缺失或非数值（schema 必填）`);
      }
    }
  } else {
    errors.push('coverage.thresholds 必须是对象');
  }
}

function checkChangedFiles(changedFiles, errors, warnings) {
  if (!Array.isArray(changedFiles)) {
    errors.push('changedFiles 必须是数组');
    return;
  }
  if (changedFiles.length === 0) {
    warnings.push('changedFiles 为空（schema minItems: 1）');
  }
  changedFiles.forEach((file, index) => {
    if (!isObject(file)) {
      errors.push(`changedFiles[${index}] 必须是对象`);
      return;
    }
    checkRequiredFields(
      file,
      ['path', 'changeType', 'sha256', 'additions', 'deletions', 'inClaimScope'],
      `changedFiles[${index}]`,
      errors,
    );
    if (typeof file.sha256 === 'string' && !SHA256_PATTERN.test(file.sha256)) {
      warnings.push(`changedFiles[${index}].sha256 不是 64 位小写十六进制`);
    }
  });
}

function checkSignoff(report, errors, warnings) {
  const signoff = report.signoff;
  if (!isObject(signoff)) {
    errors.push('signoff 必须是对象');
    return;
  }
  const implementer = signoff.implementer;
  if (!isObject(implementer)) {
    errors.push('signoff.implementer 必须是对象');
  } else {
    checkRequiredFields(implementer, IMPLEMENTER_REQUIRED, 'signoff.implementer', errors);
    if (typeof implementer.id === 'string' && implementer.id.length < 3) {
      errors.push('signoff.implementer.id 长度必须 ≥3');
    }
  }

  const acceptance = signoff.acceptance;
  // 只有 GREEN/ACCEPTING 阶段才可能已有验收签名；实现方处于 PENDING-ACCEPTANCE 时
  // 不得伪造 acceptance 占位（B-04 已判不合格），因此允许为 null，仅记 warning。
  const acceptanceRequired = report.status === 'GREEN' || report.status === 'ACCEPTING';
  if (acceptance === undefined || acceptance === null) {
    if (acceptanceRequired) {
      errors.push(`status=${report.status} 时必须提供 signoff.acceptance（schema 必填）`);
    } else {
      warnings.push(
        `signoff.acceptance 为 null：status=${report.status} 尚未验收，按 spec/33 §5.2 不得伪造验收签名`,
      );
    }
  } else if (!isObject(acceptance)) {
    errors.push('signoff.acceptance 必须是对象');
  } else {
    checkRequiredFields(acceptance, ACCEPTANCE_REQUIRED, 'signoff.acceptance', errors);
    if (typeof acceptance.id === 'string' && acceptance.id.length < 3) {
      errors.push('signoff.acceptance.id 长度必须 ≥3');
    }
    if (acceptance.contextIsolation !== true) {
      errors.push('signoff.acceptance.contextIsolation 必须为 true（验收方上下文隔离）');
    }
    if (!['approved', 'conditional', 'rejected'].includes(acceptance.verdict)) {
      warnings.push(
        `signoff.acceptance.verdict 不在 schema 枚举内：${JSON.stringify(acceptance.verdict)}`,
      );
    }
    if (
      typeof acceptance.recordPath === 'string' &&
      !acceptance.recordPath.startsWith('docs/acceptance/')
    ) {
      warnings.push(
        `signoff.acceptance.recordPath 必须以 docs/acceptance/ 开头：${acceptance.recordPath}`,
      );
    }
  }

  // 同一身份既实现又验收 = 自签，整包作废
  if (
    isObject(implementer) &&
    isObject(acceptance) &&
    isNonEmptyString(implementer.id) &&
    isNonEmptyString(acceptance.id)
  ) {
    if (implementer.id === acceptance.id) {
      errors.push(
        `signoff.implementer.id 与 signoff.acceptance.id 相同（${implementer.id}）：视为自签，整包作废`,
      );
    }
  }
}

function checkHashes(report, bundleDir, repoRoot, errors) {
  const hashes = report.hashes;
  if (!isObject(hashes)) {
    errors.push('hashes 必须是对象');
    return;
  }
  checkRequiredFields(hashes, ['testsLockSha256', 'bundleSelfSha256'], 'hashes', errors);
  for (const field of ['testsLockSha256', 'bundleSelfSha256']) {
    if (typeof hashes[field] === 'string' && !SHA256_PATTERN.test(hashes[field])) {
      errors.push(`hashes.${field} 不是 64 位小写十六进制`);
    }
  }

  const testsLockPath = path.join(repoRoot, 'tests.lock.json');
  if (!existsSync(testsLockPath)) {
    errors.push(`仓库根 tests.lock.json 不存在，无法校验 hashes.testsLockSha256：${testsLockPath}`);
  } else if (isNonEmptyString(hashes.testsLockSha256)) {
    compareHash(testsLockPath, hashes.testsLockSha256, 'hashes.testsLockSha256', errors);
  }

  const selfHashPath = path.join(bundleDir, 'hashes.json');
  if (!existsSync(selfHashPath)) {
    errors.push(`同目录 hashes.json 不存在，无法校验 hashes.bundleSelfSha256：${selfHashPath}`);
  } else if (isNonEmptyString(hashes.bundleSelfSha256)) {
    compareHash(selfHashPath, hashes.bundleSelfSha256, 'hashes.bundleSelfSha256', errors);
  }
}

function checkArtifacts(report, bundleDir, errors, warnings, checked) {
  if (!Array.isArray(report.artifacts)) {
    errors.push('artifacts 必须是数组');
    return;
  }
  checked.artifacts = report.artifacts.length;
  report.artifacts.forEach((artifact, index) => {
    const label = `artifacts[${index}]`;
    if (!isObject(artifact)) {
      errors.push(`${label} 必须是对象`);
      return;
    }
    checkRequiredFields(artifact, ARTIFACT_REQUIRED, label, errors);
    if (typeof artifact.sha256 === 'string' && !SHA256_PATTERN.test(artifact.sha256)) {
      errors.push(`${label}.sha256 不是 64 位小写十六进制`);
    }
    if (!isNonEmptyString(artifact.path)) return;
    if (!isNonEmptyString(artifact.sha256)) return;
    compareHash(
      resolveBundlePath(bundleDir, artifact.path),
      artifact.sha256,
      `${label}.sha256`,
      errors,
    );
  });
}

function checkGateLogs(report, bundleDir, errors) {
  if (!Array.isArray(report.gates)) return;
  report.gates.forEach((gate, index) => {
    if (!isObject(gate)) return;
    if (!isNonEmptyString(gate.logPath) || !isNonEmptyString(gate.logSha256)) return;
    compareHash(
      resolveBundlePath(bundleDir, gate.logPath),
      gate.logSha256,
      `gates[${index}].logSha256`,
      errors,
    );
  });
}

/** 核心校验：返回 { ok, errors, warnings, checked }，不直接退出进程，便于自测复用 */
function verifyBundle(reportPath, repoRoot) {
  const errors = [];
  const warnings = [];
  const checked = { artifacts: 0, gates: 0, cases: 0 };

  let report;
  try {
    report = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch (error) {
    errors.push(`report.json 无法读取或不是合法 JSON：${error.message}`);
    return { ok: false, errors, warnings, checked };
  }
  if (!isObject(report)) {
    errors.push('report.json 顶层必须是对象');
    return { ok: false, errors, warnings, checked };
  }

  const bundleDir = path.dirname(path.resolve(reportPath));

  for (const field of REQUIRED_TOP_LEVEL) {
    if (!(field in report) || report[field] === undefined || report[field] === null) {
      errors.push(`顶层字段 ${field} 缺失（schema 必填）`);
    }
  }

  if (report.schemaVersion !== '1.0') {
    errors.push(`schemaVersion 必须为 "1.0"（实际：${JSON.stringify(report.schemaVersion)}）`);
  }
  if (typeof report.runId !== 'string' || !RUN_ID_PATTERN.test(report.runId)) {
    errors.push(`runId 必须形如 20261103T...Z-857dc07（实际：${JSON.stringify(report.runId)}）`);
  }
  if (!STATUS_ENUM.includes(report.status)) {
    errors.push(`status 不在 schema 枚举内：${JSON.stringify(report.status)}`);
  }
  if (report.status === 'GREEN') {
    // 脚本不判断签名者身份，但实现方自写 GREEN 必须阻断
    errors.push(
      'status=GREEN 不允许实现方写入：GREEN 只能由 acceptance-agent 在 verdict=approved 后签署（spec/33 §5.1/§5.2）',
    );
  }
  if (!Array.isArray(report.reqs) || report.reqs.length === 0) {
    // schema 要求 reqs≥1 且必须是 F-编号，但 M0 发布工程任务没有对应 F 需求（spec/33 E-01 已记录该冲突）。
    // 显式 --allow-empty-reqs 时才降级为 warning，且要求 amendments 内有豁免记录，避免默认放宽。
    const hasReqExemption =
      Array.isArray(report.amendments) &&
      report.amendments.some((item) => isObject(item) && /REQ-EXEMPT/.test(item.reason ?? ''));
    if (ALLOW_EMPTY_REQS && hasReqExemption) {
      warnings.push('reqs 为空：按 REQ-EXEMPT 豁免记录放行（M0 无对应 F 编号）');
    } else {
      errors.push('reqs 必须至少包含 1 个 F 编号');
    }
  }
  if (!isObject(report.claim)) {
    errors.push('claim 必须是对象');
  }
  if (!isObject(report.implementer)) {
    errors.push('implementer 必须是对象');
  }
  if (!isObject(report.git)) {
    errors.push('git 必须是对象');
  }
  if (!isObject(report.env)) {
    errors.push('env 必须是对象');
  }

  checkChangedFiles(report.changedFiles, errors, warnings);
  checkGates(report.gates, errors, warnings, checked);
  checkCases(report.cases, errors, warnings, checked);
  checkCoverage(report.coverage, errors, warnings);
  checkArtifacts(report, bundleDir, errors, warnings, checked);
  checkGateLogs(report, bundleDir, errors);
  checkHashes(report, bundleDir, repoRoot, errors);
  checkSignoff(report, errors, warnings);

  return { ok: errors.length === 0, errors, warnings, checked };
}

/** 自测：在系统临时目录构造证据包，正例应通过、篡改日志后应失败；绝不写入真实仓库 */
function runSelfTest() {
  const baseDir = mkdtempSync(path.join(tmpdir(), 'evidence-verify-self-test-'));
  const bundleDir = path.join(baseDir, 'bundle');
  const repoRoot = path.join(baseDir, 'repo');
  const logDir = path.join(bundleDir, 'logs');
  mkdirSync(logDir, { recursive: true });
  mkdirSync(repoRoot, { recursive: true });

  const logPath = path.join(logDir, 'g1.log');
  const testsLockPath = path.join(repoRoot, 'tests.lock.json');
  try {
    writeFileSync(logPath, 'G1 unit suite\nPASS 12 tests\n');
    writeFileSync(testsLockPath, `${JSON.stringify({ files: {} }, null, 2)}\n`);

    const logSha256 = sha256File(logPath);
    writeFileSync(
      path.join(bundleDir, 'hashes.json'),
      `${JSON.stringify({ files: { 'logs/g1.log': logSha256 } }, null, 2)}\n`,
    );
    const bundleSelfSha256 = sha256File(path.join(bundleDir, 'hashes.json'));

    const report = {
      schemaVersion: '1.0',
      taskId: 'M0-T04',
      runId: '20261103T000000Z-857dc07',
      milestone: 'M0',
      status: 'PENDING-ACCEPTANCE',
      reqs: ['F-ARC-01'],
      claim: {
        claimPath: 'ops/claims/M0-T04.json',
        pathsWrite: ['scripts/gates/**'],
        pathsRead: ['packages/contracts/src/**'],
        leaseUntil: '2026-11-03T09:00:00Z',
      },
      implementer: {
        id: 'impl-selftest',
        model: 'deepseek-v4.1-flash',
        startedAt: '2026-11-03T06:00:00Z',
      },
      git: {
        branch: 'feat/release-engineering-M0-T04',
        baseSha: 'e15138549c813bab876ab652b1a57934988fee19',
        headSha: '857dc07153dce9824b8fa5e89591de1199c08abb',
        baseGreenTag: 'green/M0-T03/20261102T171823Z-857dc07',
      },
      env: {
        os: 'macos',
        arch: 'arm64',
        node: '22.15.1',
        pnpm: '9.12.3',
        electron: '35.0.0',
        vitest: '2.1.9',
        playwright: '1.48.2',
        environmentId: 'macos-14-m2',
      },
      changedFiles: [
        {
          path: 'scripts/gates/evidence-verify.mjs',
          changeType: 'added',
          sha256: logSha256,
          additions: 1,
          deletions: 0,
          inClaimScope: true,
        },
      ],
      gates: [
        {
          id: 'G1',
          name: '单元',
          command: 'pnpm test:unit',
          cwd: '.',
          startedAt: '2026-11-03T06:01:00Z',
          durationMs: 1200,
          timeoutMs: 300000,
          exitCode: 0,
          result: 'pass',
          logPath: 'logs/g1.log',
          logSha256,
        },
      ],
      cases: [
        {
          tcId: 'TC-IPC-01-A',
          gate: 'G1',
          status: 'pass',
          durationMs: 12,
          assertionCount: 3,
          evidencePath: 'logs/g1.log',
        },
      ],
      coverage: {
        scope: 'packages/contracts/src',
        lines: { covered: 100, total: 100, pct: 100 },
        branches: { covered: 40, total: 40, pct: 100 },
        thresholds: { lines: 70, branches: 70, diffLines: 80 },
        pass: true,
      },
      artifacts: [
        {
          type: 'log',
          path: 'logs/g1.log',
          sha256: logSha256,
          bytes: statSync(logPath).size,
        },
      ],
      hashes: {
        testsLockSha256: sha256File(testsLockPath),
        bundleSelfSha256,
      },
      signoff: {
        implementer: {
          id: 'impl-selftest',
          at: '2026-11-03T06:10:00Z',
          sig: '0123456789abcdef0123456789abcdef',
        },
        acceptance: {
          id: 'acc-selftest',
          at: '2026-11-03T07:10:00Z',
          sig: 'fedcba9876543210fedcba9876543210',
          verdict: 'conditional',
          contextIsolation: true,
          recordPath: 'docs/acceptance/M0-scaffold/2026-11-03-857dc07/verdict.md',
        },
      },
    };

    const reportPath = path.join(bundleDir, 'report.json');
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);

    // 正例：合法证据包应通过
    const positive = verifyBundle(reportPath, repoRoot);

    // 反例：篡改日志内容，artifacts 与 gates 的哈希都必须失配
    writeFileSync(logPath, 'G1 unit suite\nTAMPERED AFTER COLLECTION\n');
    const negative = verifyBundle(reportPath, repoRoot);

    const hashMismatch = negative.errors.some((message) => message.includes('哈希不一致'));
    const selfTestOk = positive.ok && !negative.ok && hashMismatch;

    emit({
      ok: selfTestOk,
      mode: 'self-test',
      positive: {
        expectedExitCode: 0,
        actualExitCode: positive.ok ? 0 : 1,
        ok: positive.ok,
        errors: positive.errors,
      },
      negative: {
        expectedExitCode: 1,
        actualExitCode: negative.ok ? 0 : 1,
        ok: !negative.ok,
        hashMismatch,
        errors: negative.errors,
      },
      checked: positive.checked,
    });
    return selfTestOk ? 0 : 1;
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
}

function printResult(result) {
  if (result.errors.length > 0) {
    process.stderr.write(`[evidence-verify] 校验失败 ${result.errors.length} 项\n`);
    for (const error of result.errors) process.stderr.write(`[evidence-verify] ${error}\n`);
  }
  for (const warning of result.warnings)
    process.stderr.write(`[evidence-verify] 警告：${warning}\n`);
  emit(result);
}

function findRepoRoot() {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: ROOT,
      encoding: 'utf8',
    }).trim();
  } catch {
    return ROOT;
  }
}

function main() {
  const args = process.argv.slice(2).filter((arg) => arg !== '--allow-empty-reqs');
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (args.length === 1 && args[0] === '--self-test') {
    return runSelfTest();
  }
  if (args.length !== 1 || args[0].startsWith('-')) {
    process.stderr.write(`[evidence-verify] 参数错误\n${USAGE}\n`);
    emit({
      ok: false,
      error: 'ENV_ERROR',
      message: '需要且仅需要一个 report.json 路径，或使用 --self-test',
      errors: [],
      warnings: [],
      checked: { artifacts: 0, gates: 0, cases: 0 },
    });
    return 2;
  }

  const reportPath = path.resolve(process.cwd(), args[0]);
  if (!existsSync(reportPath)) {
    process.stderr.write(`[evidence-verify] 证据包不存在：${reportPath}\n`);
    emit({
      ok: false,
      error: 'ENV_ERROR',
      message: `报告文件不存在：${reportPath}`,
      errors: [],
      warnings: [],
      checked: { artifacts: 0, gates: 0, cases: 0 },
    });
    return 2;
  }

  const result = verifyBundle(reportPath, findRepoRoot());
  printResult(result);
  return result.ok ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`[evidence-verify] 执行异常：${error?.stack ?? error}\n`);
  emit({
    ok: false,
    error: 'INTERNAL_ERROR',
    message: String(error?.message ?? error),
    errors: [],
    warnings: [],
    checked: { artifacts: 0, gates: 0, cases: 0 },
  });
  process.exitCode = 2;
}

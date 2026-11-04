/**
 * pack.mjs 自动化测试（零依赖，`node --test`）。
 *
 * 作者：Sam（@sam）
 *
 * 覆盖验收方要求的 9 条：
 *   1. 打包 → 验签通过；
 *   2. 改内容一行 → integrity.hash / signature.digest 两段报错，Ed25519 仍 PASS；
 *   3. 派生 variables.json 与 template.yaml 不一致 → PKG-003；
 *   4. 打包器不写 fixtures/（git status -- fixtures 为空）；
 *   5. 无 --trust-ring 且无 --self-trust → 非 0 退出；
 *   6. integrity.hash 带前缀 → 明确报错；
 *   7. 篡改 signature.json 的 digest 但不重签 → Ed25519 失败；
 *   8. classification 只接受 L1–L4，旧词 internal 与 L5 一律拒绝；
 *   9. 内容层 summary 写成裸字符串 → 拒绝，并指明必须是双语对象。
 *
 * 夹具全部现场构造最小包，不依赖 docs/market-content 下的 26 条资产。
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PACK = path.join(ROOT, 'scripts', 'market-content', 'pack.mjs');

function run(args, cwd = ROOT) {
  return spawnSync(process.execPath, [PACK, ...args], { cwd, encoding: 'utf8' });
}

function writeFile(file, content) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content, 'utf8');
}

function skillAsset(root, id = 'pc.skill.demo.sample', options = {}) {
  const dir = path.join(root, id);
  writeFile(
    path.join(dir, 'market-item.json'),
    `${JSON.stringify({ id, packageId: id, name: '示例技能', version: '1.0.0', summary: '仅用于测试的最小技能', kind: 'skill' }, null, 2)}\n`,
  );
  writeFile(path.join(dir, 'SKILL.md'), '# 示例技能\n\n## 适用场景\n\n- 测试用\n');
  writeFile(
    path.join(dir, 'skill.yaml'),
    [
      `id: ${id}`,
      'version: 1.0.0',
      'name:',
      '  zh-CN: 示例技能',
      `classification: ${options.classification ?? 'L2'}`,
      ...(options.summaryLine === undefined ? [] : [options.summaryLine]),
      'owner:',
      '  deptId: dept.demo',
      '  userId: u-1001',
      '  contact: demo@corp.example',
      '',
    ].join('\n'),
  );
  return dir;
}

function templateAsset(root, id = 'pc.template.demo.sample', variablesJson) {
  const dir = path.join(root, id);
  writeFile(
    path.join(dir, 'market-item.json'),
    `${JSON.stringify({ id, packageId: id, name: '示例模板', version: '1.0.0', summary: '仅用于测试的最小模板', kind: 'template' }, null, 2)}\n`,
  );
  writeFile(path.join(dir, 'TEMPLATE.md'), '# 示例模板（骨架）\n\n## 一、基本信息\n');
  writeFile(
    path.join(dir, 'template.yaml'),
    [
      `id: ${id}`,
      'version: 1.0.0',
      'name:',
      '  zh-CN: 示例模板',
      'renderEngine: md-v1',
      'classification: L2',
      'changeNote: 首版示例模板',
      'owner:',
      '  deptId: dept.demo',
      '  userId: u-1001',
      '  contact: demo@corp.example',
      'variables:',
      '  - key: unit_name',
      '    label:',
      '      zh-CN: 单位名称',
      '    type: text',
      '    required: true',
      '',
    ].join('\n'),
  );
  if (variablesJson !== undefined) writeFile(path.join(dir, 'variables.json'), variablesJson);
  return dir;
}

test('1. 打包 → 验签通过', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pc-pack-'));
  const asset = skillAsset(root);
  const out = path.join(root, 'out');
  const packed = run([asset, '--out', out, '--self-trust', '--verify']);
  assert.equal(packed.status, 0, packed.stdout + packed.stderr);
  assert.match(packed.stdout, /SELF-TRUST: 本次验签不构成外部信任根验证/u);
  assert.match(packed.stdout, /VERIFY pc\.skill\.demo\.sample PASS/u);
  // PACK 日志里的 integrity 与 manifest 一致，打裸 hex，不带 sha256: 前缀
  assert.match(packed.stdout, /integrity\(hex\)=[0-9a-f]{64}/u);
  assert.doesNotMatch(packed.stdout, /integrity=sha256:/u);
  const verifyOnly = run([out, '--verify', '--self-trust']);
  assert.equal(verifyOnly.status, 0, verifyOnly.stdout + verifyOnly.stderr);
  assert.match(verifyOnly.stdout, /VERIFY pc\.skill\.demo\.sample PASS/u);
  const signature = JSON.parse(readFileSync(path.join(out, 'signature.json'), 'utf8'));
  assert.equal(signature.schemaVersion, 1);
  assert.match(signature.manifestHash, /^sha256:[0-9a-f]{64}$/u);
  assert.equal(signature.signedAt.slice(-1), 'Z');
  rmSync(root, { recursive: true, force: true });
});

test('2. 改内容一行 → integrity.hash + digest 两段报错，Ed25519 仍 PASS', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pc-pack-'));
  const asset = skillAsset(root);
  const out = path.join(root, 'out');
  assert.equal(run([asset, '--out', out, '--self-trust']).status, 0);
  writeFile(
    path.join(out, 'SKILL.md'),
    `${readFileSync(path.join(out, 'SKILL.md'), 'utf8')}\n篡改一行\n`,
  );
  const result = run([out, '--verify', '--self-trust']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  // 两段完整性比对失败：integrity.hash（内容段）与 signature.digest（整包段）
  assert.match(result.stdout, /INTEGRITY_MISMATCH integrity\.hash=/u);
  assert.match(result.stdout, /INTEGRITY_MISMATCH signature\.digest=/u);
  // Ed25519 通过是正确语义：签名证明 signature.json 的声明字段被签过，
  // 内容是否被改由「声明值与实算值比对」负责，不由签名负责
  assert.match(result.stdout, /signature=ed25519 PASS/u);
  assert.doesNotMatch(result.stdout, /Ed25519 验签失败/u);
  rmSync(root, { recursive: true, force: true });
});

test('3. 派生 variables.json 与 template.yaml 不一致 → PKG-003', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pc-pack-'));
  const asset = templateAsset(
    root,
    'pc.template.demo.sample',
    '[{"key":"forged","label":{"zh-CN":"伪造"},"type":"text","required":true}]\n',
  );
  const out = path.join(root, 'out');
  const result = run([asset, '--out', out, '--self-trust']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /PKG-003/u);
  rmSync(root, { recursive: true, force: true });
});

test('4. 打包器不写 fixtures/', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pc-pack-'));
  const asset = skillAsset(root);
  const out = path.join(root, 'out');
  assert.equal(run([asset, '--out', out, '--self-trust']).status, 0);
  const status = spawnSync('git', ['status', '--porcelain', '--', 'fixtures'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(status.status, 0, status.stderr);
  assert.equal(status.stdout.trim(), '', `fixtures/ 被改动：${status.stdout}`);
  rmSync(root, { recursive: true, force: true });
});

test('5. 无 --trust-ring 且无 --self-trust → 非 0 退出', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pc-pack-'));
  const asset = skillAsset(root);
  const out = path.join(root, 'out');
  const packResult = run([asset, '--out', out]);
  assert.equal(packResult.status, 1, packResult.stdout + packResult.stderr);
  assert.match(packResult.stderr, /--trust-ring/u);
  assert.equal(run([asset, '--out', out, '--self-trust']).status, 0);
  const verifyResult = run([out, '--verify']);
  assert.equal(verifyResult.status, 1, verifyResult.stdout + verifyResult.stderr);
  assert.match(verifyResult.stderr, /--trust-ring/u);
  rmSync(root, { recursive: true, force: true });
});

test('6. integrity.hash 带前缀 → 明确报错', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pc-pack-'));
  const asset = skillAsset(root);
  const out = path.join(root, 'out');
  assert.equal(run([asset, '--out', out, '--self-trust']).status, 0);
  const manifestFile = path.join(out, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  manifest.integrity.hash = `sha256:${manifest.integrity.hash}`;
  writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  const result = run([out, '--verify', '--self-trust']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /integrity\.hash 不得带前缀，见 spec\/24 §2\.5\.2/u);
  rmSync(root, { recursive: true, force: true });
});

test('7. 篡改 signature.json 的 digest 但不重签 → Ed25519 失败', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pc-pack-'));
  const asset = skillAsset(root);
  const out = path.join(root, 'out');
  assert.equal(run([asset, '--out', out, '--self-trust']).status, 0);
  const signatureFile = path.join(out, 'signature.json');
  const signature = JSON.parse(readFileSync(signatureFile, 'utf8'));
  // 改成合法形态但错误的值：只动声明值、不重签，签名必须失效
  signature.digest = `sha256:${'0'.repeat(64)}`;
  writeFile(signatureFile, `${JSON.stringify(signature, null, 2)}\n`);
  const result = run([out, '--verify', '--self-trust']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  // 证明声明值确实在签名保护范围内；签名失败即短路，不再混入完整性差异
  assert.match(result.stdout, /Ed25519 验签失败/u);
  assert.match(result.stdout, /signature=ed25519 FAIL/u);
  assert.doesNotMatch(result.stdout, /INTEGRITY_MISMATCH/u);
  rmSync(root, { recursive: true, force: true });
});

test('8. classification 只接受 L1–L4：旧词 internal 与 L5 均拒绝，合法值通过', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pc-pack-'));
  for (const classification of ['internal', 'L5', 'public']) {
    const asset = skillAsset(root, `pc.skill.demo.bad.${classification}`, { classification });
    const out = path.join(root, `out-${classification}`);
    const result = run([asset, '--out', out, '--self-trust']);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /classification=.*非法：只允许 L1\/L2\/L3\/L4/u);
  }
  const valid = skillAsset(root, 'pc.skill.demo.good', { classification: 'L3' });
  const out = path.join(root, 'out-good');
  const packed = run([valid, '--out', out, '--self-trust', '--verify']);
  assert.equal(packed.status, 0, packed.stdout + packed.stderr);
  const manifest = JSON.parse(readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.equal(manifest.classification, 'L3');
  rmSync(root, { recursive: true, force: true });
});

test('9. 内容层 summary 写成裸字符串 → 拒绝并指明双语对象', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pc-pack-'));
  const asset = skillAsset(root, 'pc.skill.demo.bad.summary', {
    summaryLine: 'summary: 裸字符串不是双语对象',
  });
  const out = path.join(root, 'out');
  const result = run([asset, '--out', out, '--self-trust']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /summary 必须是 \{zh-CN, en-US\?\} 双语对象/u);
  rmSync(root, { recursive: true, force: true });
});

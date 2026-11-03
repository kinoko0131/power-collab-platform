/**
 * Skill 数据资产安装/加载/调用边界用例（v0.13）。
 *
 * 覆盖规范要求的最小通路：
 * 1) 无 entry/commands 的 skill 包验签安装并登记；
 * 2) 篡改 SKILL.md 后 integrity.hash 与 digest 两段失败证据，且 Ed25519 通过；
 * 3) skills.load 返回正文与 config，且审计不含正文；
 * 4) 未安装包加载失败；
 * 5) invoke skill 必须 SKILL-NOT-EXECUTABLE；
 * 7) signature.json 的 manifestHash/signedAt 不被 schema 剥掉；
 * 8) 改 manifest.json 也会改变 digest，证明 manifest 在哈希覆盖内；
 * 9) 规范化载荷对键序不敏感，缺 keyId 验证失败。
 *
 * 作者：Sam（@sam）
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ExtensionHost,
  ExtensionHostError,
  SkillManifestSchema,
  buildSignaturePayload,
  computeManifestHash,
  computePackageDigest,
  computeContentIntegrity,
  readSignature,
  signSignaturePayload,
  verifyPackageSignature,
  type AuditEvent,
  type SignatureFile,
} from './index.js';

const KEY_ID = 'skill-test-key';
const SKILL_ID = 'pc.skill.official-doc.draft';
const BODY_MARKER = '这是只应存在于正文、不得进入审计的标记。';
const SIGNED_AT = '2026-11-04T00:00:00Z';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const PRIVATE_PEM = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
const PUBLIC_PEM = publicKey.export({ format: 'pem', type: 'spki' }).toString();

const cleanup: string[] = [];
afterEach(async () => {
  await Promise.all(cleanup.map((dir) => rm(dir, { recursive: true, force: true })));
  cleanup.length = 0;
});

const SKILL_MD = `# 公文起草\n\n${BODY_MARKER}\n\n## 步骤\n\n1. 读取单位名称。\n`;

const SKILL_YAML = `schemaVersion: "1.0"
id: ${SKILL_ID}
version: 1.0.0
name:
  zh-CN: 公文起草
  en-US: Official Document Draft
summary:
  zh-CN: 起草国企公文并做格式自检
whenToUse:
  - 需要起草通知
  - 需要做格式自检
whenNotToUse:
  - 需要法律意见
scope:
  - user
  - org
classification: L2
config:
  - key: org_name
    type: string
    default: 示例集团
    desc: 落款单位名称
    needsBusinessConfirmation: true
  - key: strict_mode
    type: boolean
    default: true
    desc: 是否启用严格格式检查
    needsBusinessConfirmation: false
`;

async function makeRoot(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'skill-host-'));
  cleanup.push(dir);
  return dir;
}

async function writeSkillPackage(
  root: string,
  options: { readonly tamperBody?: boolean } = {},
): Promise<{ readonly digest: string; readonly manifestHash: string }> {
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, 'SKILL.md'), SKILL_MD);
  await writeFile(path.join(root, 'skill.yaml'), SKILL_YAML);

  // 先算内容完整性（排除 manifest/signature），再写 manifest，避免哈希自指
  const integrity = await computeContentIntegrity(root);
  const manifest = {
    schemaVersion: '1.0',
    kind: 'skill',
    id: SKILL_ID,
    name: { 'zh-CN': '公文起草', 'en-US': 'Official Document Draft' },
    version: '1.0.0',
    publisher: { id: 'pub-1', name: '办公厅', verified: true },
    engine: { client: '>=1.0.0' },
    integrity: { algorithm: 'sha256', hash: integrity },
    classification: 'L2',
    owner: { deptId: 'dept-1', userId: 'u-1', contact: 'u1@example.com' },
    review: { required: false },
    summary: { 'zh-CN': '起草国企公文并做格式自检' },
    tags: ['公文'],
  };
  await writeFile(path.join(root, 'manifest.json'), JSON.stringify(manifest, null, 2));

  const digest = await computePackageDigest(root);
  const manifestHash = await computeManifestHash(root);
  const signature = signSignaturePayload(
    {
      schemaVersion: 1,
      algorithm: 'ed25519',
      keyId: KEY_ID,
      digest,
      manifestHash,
      signedAt: SIGNED_AT,
    },
    PRIVATE_PEM,
  );
  await writeFile(
    path.join(root, 'signature.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        algorithm: 'ed25519',
        keyId: KEY_ID,
        digest,
        manifestHash,
        signedAt: SIGNED_AT,
        signature,
      },
      null,
      2,
    ),
  );

  if (options.tamperBody === true) {
    // 仅在旁追加一行，模拟"包内容被改、signature.json 未变"
    await writeFile(path.join(root, 'SKILL.md'), `${SKILL_MD}\n额外篡改行\n`);
  }
  return { digest, manifestHash };
}

interface HostHarness {
  readonly host: ExtensionHost;
  readonly events: AuditEvent[];
  readonly root: string;
}

async function makeHost(): Promise<HostHarness> {
  const root = await makeRoot();
  const events: AuditEvent[] = [];
  let clock = Date.UTC(2030, 0, 1);
  const host = new ExtensionHost({
    installRoot: path.join(root, 'plugins'),
    skillInstallRoot: path.join(root, 'skills'),
    allowedFileRoots: [root],
    trustedKeys: { [KEY_ID]: PUBLIC_PEM },
    auditSink: (event) => {
      events.push(event);
    },
    now: () => {
      clock += 1_000;
      return clock;
    },
  });
  return { host, events, root };
}

describe('skill 安装', () => {
  it('无 entry/commands 的 skill 包验签成功并按 kind=skill 登记', async () => {
    const { host, root } = await makeHost();
    const source = path.join(root, 'source');
    const { digest } = await writeSkillPackage(source);

    const result = await host.install(source);
    expect(result.packageId).toBe(SKILL_ID);
    expect(result.version).toBe('1.0.0');
    expect(result.digest).toBe(digest);
    expect(result.alreadyInstalled).toBe(false);

    const installed = await host.list();
    expect(installed).toHaveLength(1);
    expect(installed[0]?.kind).toBe('skill');

    const recording = JSON.parse(
      await readFile(path.join(root, 'plugins', 'installed.json'), 'utf8'),
    ) as { installed: { kind: string; packageId: string; manifest: unknown }[] };
    expect(recording.installed[0]).toMatchObject({ kind: 'skill', packageId: SKILL_ID });
    expect(recording.installed[0]?.manifest).not.toHaveProperty('commands');

    // 约束：skill 清单不允许出现插件专有字段
    const forbidden = { ...JSON.parse(await readFile(path.join(source, 'manifest.json'), 'utf8')) };
    for (const key of ['entry', 'commands', 'permissions', 'activationEvents']) {
      expect(
        SkillManifestSchema.safeParse({ ...forbidden, [key]: [] }).success,
        `skill schema 应拒绝 ${key}`,
      ).toBe(false);
    }
  });

  it('篡改 SKILL.md 后 integrity.hash / digest 两段报错，Ed25519 通过', async () => {
    const { host, events, root } = await makeHost();
    const source = path.join(root, 'source');
    await writeSkillPackage(source, { tamperBody: true });

    await expect(host.install(source)).rejects.toMatchObject({
      code: 'ASTER-MKT-INTEGRITY-MISMATCH',
    });

    const denyReasons = events
      .filter((event) => event.action === 'market.install' && event.result === 'deny')
      .map((event) => event.details?.['reason']);
    // 签名只保护 signature.json 的声明值，SKILL.md 被改不会破坏 Ed25519；
    // 因此只剩完整性两段证据，不能出现 signature 归因。
    expect(denyReasons).toEqual(['integrityHash', 'digest']);
    expect(denyReasons).not.toContain('signature');
    expect(denyReasons).not.toContain('manifestHash');
    expect(events.some((event) => event.result === 'allow')).toBe(false);
  });
});

describe('skills.load', () => {
  it('返回 SKILL.md 正文与 config[]，审计只含元数据不含正文', async () => {
    const { host, events, root } = await makeHost();
    const source = path.join(root, 'source');
    await writeSkillPackage(source);
    await host.install(source);

    const loaded = await host.loadSkill({ packageId: SKILL_ID });
    expect(loaded.body).toContain(BODY_MARKER);
    expect(loaded.format).toBe('markdown');
    expect(loaded.config).toEqual([
      expect.objectContaining({ key: 'org_name', type: 'string', default: '示例集团' }),
      expect.objectContaining({ key: 'strict_mode', type: 'boolean', default: true }),
    ]);
    expect(loaded.metadata).toMatchObject({
      name: '公文起草',
      classification: 'L2',
      scope: ['user', 'org'],
    });

    const audit = JSON.stringify(events.filter((event) => event.action === 'skills.load'));
    expect(audit).not.toContain(BODY_MARKER);
    expect(audit).toContain('org_name');
    expect(loaded.auditEventId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('未安装包返回 ASTER-MKT-SKILL-LOAD-FAILED', async () => {
    const { host, events } = await makeHost();
    await expect(
      host.loadSkill({ packageId: 'pc.skill.official-doc.missing' }),
    ).rejects.toMatchObject({
      code: 'ASTER-MKT-SKILL-LOAD-FAILED',
    });
    expect(events.at(-1)?.details?.['reason']).toBe('notInstalled');
  });
});

describe('invoke skill', () => {
  it('返回 ASTER-MKT-SKILL-NOT-EXECUTABLE，而不是 HOST-START-REJECTED', async () => {
    const { host, root } = await makeHost();
    const source = path.join(root, 'source');
    await writeSkillPackage(source);
    await host.install(source);

    const error = await host.invoke({ packageId: SKILL_ID, commandId: 'draft' }).then(
      () => null,
      (cause: unknown) => cause,
    );
    expect(error).toBeInstanceOf(ExtensionHostError);
    expect((error as ExtensionHostError).code).toBe('ASTER-MKT-SKILL-NOT-EXECUTABLE');
  });
});

describe('signature.json 与整包算序', () => {
  it('manifestHash/signedAt 读回后仍存在，不被 schema 剥离', async () => {
    const root = await makeRoot();
    const source = path.join(root, 'source');
    const { digest, manifestHash } = await writeSkillPackage(source);
    const signature = await readSignature(source);
    expect(signature.digest).toBe(digest);
    expect(signature.manifestHash).toBe(manifestHash);
    expect(signature.signedAt).toBe(SIGNED_AT);
  });

  it('改 manifest.json 的 summary 会改变 digest 与 manifestHash，但 Ed25519 仍通过', async () => {
    const { host, events, root } = await makeHost();
    const source = path.join(root, 'source');
    const { digest: originalDigest } = await writeSkillPackage(source);

    const manifestPath = path.join(source, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
    manifest['summary'] = { 'zh-CN': '被篡改的摘要' };
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2));

    const tamperedDigest = await computePackageDigest(source);
    expect(tamperedDigest).not.toBe(originalDigest);

    await expect(host.install(source)).rejects.toMatchObject({
      code: 'ASTER-MKT-INTEGRITY-MISMATCH',
    });
    const reasons = events
      .filter((event) => event.action === 'market.install' && event.result === 'deny')
      .map((event) => event.details?.['reason']);
    // 签名文件未变，Ed25519 保护的是声明值，因此签名通过；失败只来自实算值比对
    expect(reasons).toEqual(['digest', 'manifestHash']);
    expect(reasons).not.toContain('signature');
  });

  it('只改 signature.json 的 digest（形态合法但值错误、不重签）→ Ed25519 失败，且不混入完整性归因', async () => {
    const { host, events, root } = await makeHost();
    const source = path.join(root, 'source');
    await writeSkillPackage(source);

    const signaturePath = path.join(source, 'signature.json');
    const signature = JSON.parse(await readFile(signaturePath, 'utf8')) as Record<string, unknown>;
    signature['digest'] = `sha256:${'0'.repeat(64)}`;
    await writeFile(signaturePath, JSON.stringify(signature, null, 2));

    await expect(host.install(source)).rejects.toMatchObject({
      code: 'ASTER-MKT-INTEGRITY-MISMATCH',
    });
    const reasons = events
      .filter((event) => event.action === 'market.install' && event.result === 'deny')
      .map((event) => event.details?.['reason']);
    // 验签先失败必须终止：不能把"签名被改"和"内容被改"混在一起
    expect(reasons).toEqual(['signature']);
    expect(reasons).not.toContain('integrityHash');
    expect(reasons).not.toContain('digest');
    expect(reasons).not.toContain('manifestHash');
    expect(events.some((event) => event.result === 'allow')).toBe(false);
  });

  it('规范化载荷对键序不敏感；缺 keyId 验签失败', async () => {
    const root = await makeRoot();
    const source = path.join(root, 'source');
    const { digest, manifestHash } = await writeSkillPackage(source);

    const payloadA = {
      schemaVersion: 1 as const,
      algorithm: 'ed25519' as const,
      keyId: KEY_ID,
      digest,
      manifestHash,
      signedAt: SIGNED_AT,
    };
    const payloadB = {
      signedAt: SIGNED_AT,
      digest,
      manifestHash,
      keyId: KEY_ID,
      algorithm: 'ed25519' as const,
      schemaVersion: 1 as const,
    };
    const canonicalA = buildSignaturePayload(payloadA);
    const canonicalB = buildSignaturePayload(payloadB);
    expect(canonicalA).toBe(canonicalB);

    const signatureB = sign(null, Buffer.from(canonicalB, 'utf8'), PRIVATE_PEM).toString('base64');
    const signatureFile: SignatureFile = {
      schemaVersion: 1,
      algorithm: 'ed25519',
      keyId: KEY_ID,
      digest,
      manifestHash,
      signedAt: SIGNED_AT,
      signature: signatureB,
    };
    expect(verifyPackageSignature(signatureFile, { [KEY_ID]: PUBLIC_PEM })).toBe(true);

    const missingKey = { ...signatureFile, keyId: undefined } as unknown as SignatureFile;
    expect(verifyPackageSignature(missingKey, { [KEY_ID]: PUBLIC_PEM })).toBe(false);
  });
});

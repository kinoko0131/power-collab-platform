/**
 * mock profile 五件套加载校验：缺件、非法 JSON、空 cassette、非法故障剧本。
 *
 * 作者：Sam（@sam）
 */
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { loadIdentityProfile } from './fixture-profile.js';

const PROFILE_SOURCE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../../../fixtures/mock/dingtalk-oidc/dingtalk-v1',
);

const tempDirs: string[] = [];

async function cloneProfile(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'aster-profile-'));
  tempDirs.push(dir);
  await cp(PROFILE_SOURCE, dir, { recursive: true });
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('loadIdentityProfile', () => {
  it('合法五件套加载成功并保持 profileId', async () => {
    const profile = await loadIdentityProfile(PROFILE_SOURCE);
    expect(profile.manifest.profileId).toBe('dingtalk-v1');
    expect(profile.schemaFiles).toEqual(['error.json', 'stream-frame.json', 'success.json']);
    expect(profile.cassette.length).toBeGreaterThanOrEqual(10);
    expect(profile.faults.length).toBeGreaterThanOrEqual(5);
  });

  it('缺失 manifest / timing / schema 文件 → ASTER-DEP-PROFILE-NOT-FOUND', async () => {
    const dir = await cloneProfile();
    await rm(path.join(dir, 'manifest.json'));
    await expect(loadIdentityProfile(dir)).rejects.toMatchObject({
      code: 'ASTER-DEP-PROFILE-NOT-FOUND',
    });

    const noTiming = await cloneProfile();
    await rm(path.join(noTiming, 'timing.json'));
    await expect(loadIdentityProfile(noTiming)).rejects.toMatchObject({
      code: 'ASTER-DEP-PROFILE-NOT-FOUND',
    });

    const noSchema = await cloneProfile();
    await rm(path.join(noSchema, 'schema', 'success.json'));
    await expect(loadIdentityProfile(noSchema)).rejects.toMatchObject({
      code: 'ASTER-DEP-PROFILE-NOT-FOUND',
    });
  });

  it('manifest 非法 JSON → ASTER-DEP-CONTRACT-MISMATCH', async () => {
    const dir = await cloneProfile();
    await writeFile(path.join(dir, 'manifest.json'), '{bad', 'utf8');
    await expect(loadIdentityProfile(dir)).rejects.toMatchObject({
      code: 'ASTER-DEP-CONTRACT-MISMATCH',
    });
  });

  it('manifest 字段越界（unknown key / 非法 contractVersion）→ CONTRACT-MISMATCH', async () => {
    const dir = await cloneProfile();
    const manifest = {
      depId: 'idp.dingtalk',
      profileId: 'dingtalk-v1',
      contractVersion: 'v1',
      status: 'synthetic',
      supportedEquivalence: ['EQ-01'],
      oauth: {},
      org: {},
      errorCodes: [],
      extra: true,
    };
    await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest), 'utf8');
    await expect(loadIdentityProfile(dir)).rejects.toMatchObject({
      code: 'ASTER-DEP-CONTRACT-MISMATCH',
    });
  });

  it('空 cassette → CONTRACT-MISMATCH，单行非法 JSON 同样失败', async () => {
    const empty = await cloneProfile();
    await writeFile(path.join(empty, 'cassette.jsonl'), '\n\n', 'utf8');
    await expect(loadIdentityProfile(empty)).rejects.toMatchObject({
      code: 'ASTER-DEP-CONTRACT-MISMATCH',
    });

    const broken = await cloneProfile();
    await writeFile(path.join(broken, 'cassette.jsonl'), '{"id":"x"\n', 'utf8');
    await expect(loadIdentityProfile(broken)).rejects.toMatchObject({
      code: 'ASTER-DEP-CONTRACT-MISMATCH',
    });
  });

  it('非法故障剧本（timeout 缺 match）→ CONTRACT-MISMATCH', async () => {
    const dir = await cloneProfile();
    await writeFile(
      path.join(dir, 'faults', 'bad-timeout.json'),
      JSON.stringify({ id: 'bad', type: 'timeout', afterMs: 100 }),
      'utf8',
    );
    await expect(loadIdentityProfile(dir)).rejects.toMatchObject({
      code: 'ASTER-DEP-CONTRACT-MISMATCH',
    });
  });

  it('故障目录缺失 → PROFILE-NOT-FOUND', async () => {
    const dir = await cloneProfile();
    await rm(path.join(dir, 'faults'), { recursive: true, force: true });
    await expect(loadIdentityProfile(dir)).rejects.toMatchObject({
      code: 'ASTER-DEP-PROFILE-NOT-FOUND',
    });
  });

  it('空 schema 目录 → PROFILE-NOT-FOUND', async () => {
    const dir = await cloneProfile();
    await rm(path.join(dir, 'schema'), { recursive: true, force: true });
    await mkdir(path.join(dir, 'schema'));
    await expect(loadIdentityProfile(dir)).rejects.toMatchObject({
      code: 'ASTER-DEP-PROFILE-NOT-FOUND',
    });
  });
});

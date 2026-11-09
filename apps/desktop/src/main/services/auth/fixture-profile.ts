/**
 * mock profile 五件套加载与校验（spec/30 §3.4）。
 *
 * 加载即校验：manifest/schema/timing/cassette/faults 缺一件或字段越界都直接失败，
 * 不允许"缺文件就用默认值"——那会让 EQ-01/USAGE 类判定失真。
 *
 * 作者：Sam（@sam）
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import { DependencyError } from './dependency-errors.js';

const StrictObject = z.object({}).strict();

const OauthSchema = StrictObject.extend({
  authorizeUrl: z.string().url(),
  userTokenUrl: z.string().url(),
  refreshTokenUrl: z.string().url(),
  userInfoUrl: z.string().url(),
  corpTokenUrl: z.string().url(),
  unionIdLookupUrl: z.string().url(),
  userDetailUrl: z.string().url(),
  departmentListUrl: z.string().url(),
  memberListUrl: z.string().url(),
  clientId: z.string().min(1),
  scope: z.string().min(1),
  redirectPath: z.string().startsWith('/'),
});

const ManifestSchema = StrictObject.extend({
  depId: z.literal('idp.dingtalk'),
  profileId: z.string().min(1),
  contractVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}\.\d+$/u),
  status: z.literal('synthetic'),
  supportedEquivalence: z.array(
    z.enum(['EQ-01', 'EQ-02', 'EQ-03', 'EQ-04', 'EQ-05', 'EQ-06', 'EQ-07', 'EQ-08']),
  ),
  oauth: OauthSchema,
  org: StrictObject.extend({
    orgId: z.string().min(1),
    orgName: z.string().min(1),
    rootDeptId: z.number().int().positive(),
    maxDepth: z.number().int().min(1).max(16),
  }),
  errorCodes: z.array(z.string().min(1)),
});

const TimingSchema = StrictObject.extend({
  userTokenMs: z.number().int().min(0),
  refreshTokenMs: z.number().int().min(0),
  userInfoMs: z.number().int().min(0),
  corpTokenMs: z.number().int().min(0),
  directoryMs: z.number().int().min(0),
  memberPageMs: z.number().int().min(0),
  defaultMs: z.number().int().min(0),
});

const RequestMatchSchema = StrictObject.extend({
  method: z.enum(['GET', 'POST']),
  path: z.string().startsWith('/'),
  bodyMatch: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
});

const ResponseSchema = StrictObject.extend({
  status: z.number().int().min(200).max(599),
  headers: z.record(z.string(), z.string()),
  body: z.unknown(),
});

const CassetteEntrySchema = StrictObject.extend({
  id: z.string().min(1),
  request: RequestMatchSchema,
  response: ResponseSchema,
});

const FaultBase = {
  id: z.string().min(1),
  description: z.string().optional(),
};

const FaultSchema = z.discriminatedUnion('type', [
  StrictObject.extend({ ...FaultBase, type: z.literal('state_mismatch') }),
  StrictObject.extend({ ...FaultBase, type: z.literal('user_cancel') }),
  StrictObject.extend({
    ...FaultBase,
    type: z.literal('timeout'),
    match: RequestMatchSchema,
    afterMs: z.number().int().min(1).max(60_000),
  }),
  StrictObject.extend({
    ...FaultBase,
    type: z.literal('clock_skew'),
    skewMs: z.number().int().positive(),
    match: RequestMatchSchema,
  }),
  StrictObject.extend({
    ...FaultBase,
    type: z.literal('response_override'),
    match: RequestMatchSchema,
    response: ResponseSchema,
  }),
]);

export type IdentityProfileManifest = z.infer<typeof ManifestSchema>;
export type IdentityProfileTiming = z.infer<typeof TimingSchema>;
export type CassetteEntry = z.infer<typeof CassetteEntrySchema>;
export type FaultScript = z.infer<typeof FaultSchema>;

export interface IdentityProfile {
  readonly dir: string;
  readonly manifest: IdentityProfileManifest;
  readonly timing: IdentityProfileTiming;
  readonly cassette: readonly CassetteEntry[];
  readonly faults: readonly FaultScript[];
  readonly schemaFiles: readonly string[];
}

async function readJson(file: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    throw new DependencyError(
      'ASTER-DEP-PROFILE-NOT-FOUND',
      `${file}: ${error instanceof Error ? error.message : 'read failed'}`,
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new DependencyError('ASTER-DEP-CONTRACT-MISMATCH', `${file}: invalid JSON`);
  }
}

function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new DependencyError('ASTER-DEP-CONTRACT-MISMATCH', `${label}: ${parsed.error.message}`);
  }
  return parsed.data;
}

async function loadCassette(file: string): Promise<readonly CassetteEntry[]> {
  const text = await readFile(file, 'utf8').catch(() => {
    throw new DependencyError('ASTER-DEP-PROFILE-NOT-FOUND', file);
  });
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  return lines.map((line, index) => {
    let value: unknown;
    try {
      value = JSON.parse(line) as unknown;
    } catch {
      throw new DependencyError(
        'ASTER-DEP-CONTRACT-MISMATCH',
        `${file}#${index + 1}: invalid JSON`,
      );
    }
    return parseOrThrow(CassetteEntrySchema, value, `${file}#${index + 1}`);
  });
}

async function loadFaults(dir: string): Promise<readonly FaultScript[]> {
  const names = (
    await readdir(dir).catch(() => {
      throw new DependencyError('ASTER-DEP-PROFILE-NOT-FOUND', dir);
    })
  )
    .filter((name) => name.endsWith('.json'))
    .sort();
  const faults: FaultScript[] = [];
  for (const name of names) {
    const file = path.join(dir, name);
    faults.push(parseOrThrow(FaultSchema, await readJson(file), file));
  }
  return faults;
}

export async function loadIdentityProfile(profileDir: string): Promise<IdentityProfile> {
  const manifest = parseOrThrow(
    ManifestSchema,
    await readJson(path.join(profileDir, 'manifest.json')),
    'manifest.json',
  );
  const timing = parseOrThrow(
    TimingSchema,
    await readJson(path.join(profileDir, 'timing.json')),
    'timing.json',
  );
  const schemaDir = path.join(profileDir, 'schema');
  const schemaFiles = (
    await readdir(schemaDir).catch(() => {
      throw new DependencyError('ASTER-DEP-PROFILE-NOT-FOUND', schemaDir);
    })
  )
    .filter((name) => name.endsWith('.json'))
    .sort();
  const requiredSchemas = ['error.json', 'stream-frame.json', 'success.json'];
  for (const required of requiredSchemas) {
    if (!schemaFiles.includes(required)) {
      throw new DependencyError('ASTER-DEP-PROFILE-NOT-FOUND', path.join(schemaDir, required));
    }
  }
  const cassette = await loadCassette(path.join(profileDir, 'cassette.jsonl'));
  const faults = await loadFaults(path.join(profileDir, 'faults'));
  if (cassette.length === 0) {
    throw new DependencyError('ASTER-DEP-CONTRACT-MISMATCH', 'cassette.jsonl 为空');
  }
  return {
    dir: profileDir,
    manifest,
    timing,
    cassette,
    faults,
    schemaFiles,
  };
}

/**
 * 演示/本地联调用的许可种子。生产环境不执行本脚本；
 * 真实许可应由管理系统写入 idp.entitlements。
 *
 * 作者：Sam（@sam）
 */
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../src/config.js';
import { createPool, type DbPool } from '../src/db.js';

export const DEMO_ORG_ID = process.env['IDP_ORG_ID'] ?? 'ding-demo-corp';

export const DEMO_ENTITLEMENTS: readonly {
  subjectType: 'org' | 'user';
  subjectId: string;
  licenseKey: string;
}[] = [
  { subjectType: 'org', subjectId: DEMO_ORG_ID, licenseKey: 'license.base' },
  { subjectType: 'user', subjectId: 'u-1001', licenseKey: 'license.pro' },
  { subjectType: 'user', subjectId: 'u-1001', licenseKey: 'license.docs' },
  { subjectType: 'user', subjectId: 'u-1001', licenseKey: 'role.analyst' },
  { subjectType: 'user', subjectId: 'u-1001', licenseKey: 'clearance.L3' },
];

/** 幂等写入演示许可，返回写入条数；演示脚本启动时自动调用，保证可重复执行 */
export async function seedDemoEntitlements(pool: DbPool, orgId = DEMO_ORG_ID): Promise<number> {
  for (const row of DEMO_ENTITLEMENTS) {
    await pool.query(
      `INSERT INTO idp.entitlements (org_id, subject_type, subject_id, license_key, granted_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (org_id, subject_type, subject_id, license_key) DO NOTHING`,
      [orgId, row.subjectType, row.subjectId, row.licenseKey],
    );
  }
  return DEMO_ENTITLEMENTS.length;
}

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.database);
  try {
    const count = await seedDemoEntitlements(pool);
    process.stdout.write(`已写入演示许可 ${count} 条（org=${DEMO_ORG_ID}）\n`);
  } finally {
    await pool.end();
  }
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) await main();

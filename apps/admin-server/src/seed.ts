/**
 * 种子数据：一条命令写入可复验的本地数据。
 * `pnpm --filter @powercollab/admin-server seed`
 *
 * 数据里刻意埋了四组「会被拒绝」的角色组合，供授权测试与 curl 取证：
 * - 周洋（ADM-USER）审批 → 角色不足
 * - 赵敏（ADM-AUD + 许可 deny(audit)）查审计 → 许可拒绝
 * - 王强（ADM-DEPT）审批需 ADM-SUPER 的申请 → 角色越级
 * - 王强审批自己的申请 → 自审冲突；审批生产运营部的申请 → 超出部门范围
 * 作者：Sam（@sam）
 */
import type { Pool } from 'pg';
import { loadConfig } from './config.js';
import { runMigrations } from './db/migrate.js';
import { createPool } from './db/pool.js';
import { execute, queryAll, withTransaction, type Queryable, type SqlParam } from './db/sql.js';
import { pathToFileURL } from 'node:url';

const NOW = Date.now();
const iso = (offsetMs: number): string => new Date(NOW + offsetMs).toISOString();
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

interface DeptSeed {
  readonly deptId: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly order: number;
  readonly path: readonly string[];
}

const DEPARTMENTS: readonly DeptSeed[] = [
  {
    deptId: 'dept-hq',
    name: '集团总部',
    parentId: null,
    order: 1,
    path: ['华源能源集团', '集团总部'],
  },
  {
    deptId: 'dept-it',
    name: '信息技术部',
    parentId: 'dept-hq',
    order: 2,
    path: ['华源能源集团', '集团总部', '信息技术部'],
  },
  {
    deptId: 'dept-it-ai',
    name: '智能应用组',
    parentId: 'dept-it',
    order: 3,
    path: ['华源能源集团', '集团总部', '信息技术部', '智能应用组'],
  },
  {
    deptId: 'dept-ops',
    name: '生产运营部',
    parentId: 'dept-hq',
    order: 4,
    path: ['华源能源集团', '集团总部', '生产运营部'],
  },
  {
    deptId: 'dept-fin',
    name: '财务部',
    parentId: 'dept-hq',
    order: 5,
    path: ['华源能源集团', '集团总部', '财务部'],
  },
];

interface MemberSeed {
  readonly userId: string;
  readonly personId: string;
  readonly name: string;
  readonly title: string;
  readonly deptId: string;
  readonly extraDeptIds?: readonly string[];
  readonly roles: readonly string[];
  readonly status?: 'active' | 'disabled' | 'left';
}

const MEMBERS: readonly MemberSeed[] = [
  {
    userId: 'u-super',
    personId: 'P0001',
    name: '张启明',
    title: '首席信息官',
    deptId: 'dept-hq',
    roles: ['ADM-SUPER'],
  },
  {
    userId: 'u-org',
    personId: 'P0002',
    name: '李慧',
    title: '组织管理员',
    deptId: 'dept-hq',
    roles: ['ADM-ORG'],
  },
  {
    userId: 'u-dept',
    personId: 'P0003',
    name: '王强',
    title: '信息技术部经理',
    deptId: 'dept-it',
    roles: ['ADM-DEPT'],
  },
  {
    userId: 'u-tpl',
    personId: 'P0004',
    name: '孙倩',
    title: '模板管理员',
    deptId: 'dept-ops',
    roles: ['ADM-TPL'],
  },
  {
    userId: 'u-rev',
    personId: 'P0005',
    name: '郑凯',
    title: '评审专家',
    deptId: 'dept-it',
    roles: ['ADM-REV'],
  },
  {
    userId: 'u-aud',
    personId: 'P0006',
    name: '陈静',
    title: '审计专员',
    deptId: 'dept-hq',
    roles: ['ADM-AUD'],
  },
  {
    userId: 'u-aud-denied',
    personId: 'P0007',
    name: '赵敏',
    title: '审计专员（轮岗观察）',
    deptId: 'dept-hq',
    roles: ['ADM-AUD'],
  },
  {
    userId: 'u-user',
    personId: 'P0008',
    name: '周洋',
    title: '智能应用工程师',
    deptId: 'dept-it-ai',
    roles: ['ADM-USER'],
  },
  {
    userId: 'u-ops',
    personId: 'P0009',
    name: '刘洋',
    title: '生产运营工程师',
    deptId: 'dept-ops',
    roles: ['ADM-USER'],
  },
  {
    userId: 'u-left',
    personId: 'P0010',
    name: '钱伟',
    title: '离职人员',
    deptId: 'dept-fin',
    roles: [],
    status: 'left',
  },
];

interface RequestSeed {
  readonly requestId: string;
  readonly applicantUserId: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly resourceLabel: string;
  readonly reason: string;
  readonly status: 'pending' | 'approved' | 'denied' | 'expired';
  readonly requiredRole: string;
  readonly blockReason?: string;
}

const REQUESTS: readonly RequestSeed[] = [
  {
    requestId: 'req-his-001',
    applicantUserId: 'u-user',
    resourceType: 'plugin',
    resourceId: 'pkg-pdf',
    resourceLabel: 'PDF 精读插件',
    reason: '周报需要批量解析承包商 PDF 报告',
    status: 'approved',
    requiredRole: 'ADM-DEPT',
  },
  {
    requestId: 'req-001',
    applicantUserId: 'u-user',
    resourceType: 'plugin',
    resourceId: 'pkg-ocr',
    resourceLabel: '图纸 OCR 识别插件',
    reason: '现场图纸数字化需要识别盖章文字',
    status: 'pending',
    requiredRole: 'ADM-DEPT',
  },
  {
    requestId: 'req-002',
    applicantUserId: 'u-ops',
    resourceType: 'skill',
    resourceId: 'pkg-inspect',
    resourceLabel: '设备巡检摘要 Skill',
    reason: '巡检记录需要自动汇总成日报',
    status: 'pending',
    requiredRole: 'ADM-SUPER',
  },
  {
    requestId: 'req-003',
    applicantUserId: 'u-dept',
    resourceType: 'template',
    resourceId: 'tpl-quarter',
    resourceLabel: '季度经营分析模板',
    reason: '本部门季度汇报需要统一模板',
    status: 'pending',
    requiredRole: 'ADM-DEPT',
  },
  {
    requestId: 'req-004',
    applicantUserId: 'u-dept',
    resourceType: 'package',
    resourceId: 'pkg-pdf',
    resourceLabel: 'PDF 精读插件（管理权限）',
    reason: '需要为部门统一配置该插件',
    status: 'pending',
    requiredRole: 'ADM-ORG',
  },
  {
    // P6：自定义模型（BYO）申请。审批通过后会写入 license(model.custom/byo, allow)，
    // 桌面端 /me 才能读到该项并解除「+ 添加模型」置灰（spec/53 §4）。
    requestId: 'req-005',
    applicantUserId: 'u-user',
    resourceType: 'model.custom',
    resourceId: 'byo',
    resourceLabel: '自定义模型端点（BYO）',
    reason: '需要接入部门自建的推理端点做图纸摘要',
    status: 'pending',
    requiredRole: 'ADM-DEPT',
  },
];

async function seedOrganization(db: Queryable): Promise<void> {
  await execute(
    db,
    `INSERT INTO org (org_id, name, status, include_children, synced_at, sync_delay_seconds)
     VALUES ('org-hy', '华源能源集团', 'active', 1, $1, 300)`,
    [iso(-5 * MIN)],
  );
  for (const dept of DEPARTMENTS) {
    await execute(
      db,
      `INSERT INTO department (dept_id, org_id, name, parent_id, order_index, path)
       VALUES ($1, 'org-hy', $2, $3, $4, $5)`,
      [dept.deptId, dept.name, dept.parentId, dept.order, JSON.stringify(dept.path)],
    );
  }
}

async function seedMembers(db: Queryable): Promise<void> {
  for (const member of MEMBERS) {
    await execute(
      db,
      `INSERT INTO member (user_id, person_id, org_id, name, title, primary_dept_id, status, joined_at, last_synced_at)
       VALUES ($1, $2, 'org-hy', $3, $4, $5, $6, $7, $8)`,
      [
        member.userId,
        member.personId,
        member.name,
        member.title,
        member.deptId,
        member.status ?? 'active',
        iso(-400 * DAY),
        iso(-5 * MIN),
      ],
    );
    const depts = [member.deptId, ...(member.extraDeptIds ?? [])];
    // 逐条 await：事务内不能留下未等待的写入
    for (const [index, deptId] of depts.entries()) {
      await execute(
        db,
        'INSERT INTO member_dept (user_id, dept_id, is_primary) VALUES ($1, $2, $3)',
        [member.userId, deptId, index === 0 ? 1 : 0],
      );
    }
    for (const role of member.roles) {
      await execute(
        db,
        'INSERT INTO role_binding (user_id, role, org_id, granted_at) VALUES ($1, $2, $3, $4)',
        [member.userId, role, 'org-hy', iso(-300 * DAY)],
      );
    }
  }
}

async function seedLicenses(db: Queryable): Promise<void> {
  const rows: readonly (readonly [
    string,
    string,
    string,
    string,
    string,
    string,
    'allow' | 'deny',
    string | null,
  ])[] = [
    [
      'lic-role-audit',
      'role',
      'ADM-AUD',
      'audit',
      'audit',
      '审计查看',
      'allow',
      '审计角色默认许可',
    ],
    [
      'lic-role-ent',
      'role',
      'ADM-DEPT',
      'entitlement',
      'entitlement',
      '许可审批（本部门）',
      'allow',
      '部门管理员默认许可',
    ],
    [
      'lic-user-aud-deny',
      'user',
      'u-aud-denied',
      'audit',
      'audit',
      '审计查看',
      'deny',
      '轮岗期间暂停审计查看权（合规要求）',
    ],
    [
      'lic-user-tpl',
      'user',
      'u-tpl',
      'template',
      'template',
      '模板管理',
      'allow',
      '模板管理员授权',
    ],
    [
      // deny 示例：同一资源同时存在 allow 时以 deny 为准（spec/45 §4.5）
      'lic-user-ops-byo-deny',
      'user',
      'u-ops',
      'model.custom',
      'byo',
      '自定义模型端点（BYO）',
      'deny',
      '生产运营岗暂不开放外部模型端点',
    ],
  ];
  for (const row of rows) {
    await execute(
      db,
      `INSERT INTO license (license_id, subject_type, subject_id, resource_type, resource_id, label, effect, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [...row],
    );
  }
}

async function seedEntitlements(db: Queryable): Promise<void> {
  for (const request of REQUESTS) {
    const member = MEMBERS.find((candidate) => candidate.userId === request.applicantUserId);
    const dept = DEPARTMENTS.find((candidate) => candidate.deptId === member?.deptId);
    if (!member || !dept) throw new Error(`种子数据引用不存在的成员：${request.applicantUserId}`);
    await execute(
      db,
      `INSERT INTO entitlement_request (request_id, applicant_user_id, applicant_name, applicant_dept_id,
         applicant_dept_name, resource_type, resource_id, resource_label, reason, submitted_at, sla_due_at,
         status, required_role, block_reason, simulate_first_failure)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 0)`,
      [
        request.requestId,
        member.userId,
        member.name,
        dept.deptId,
        dept.name,
        request.resourceType,
        request.resourceId,
        request.resourceLabel,
        request.reason,
        iso(-2 * DAY),
        iso(1 * DAY),
        request.status,
        request.requiredRole,
        request.blockReason ?? null,
      ],
    );
  }
  // 一条历史生效记录：证明 approved 的申请一定有对应 grant
  await execute(
    db,
    `INSERT INTO entitlement_grant (grant_id, request_id, user_id, user_name, resource_type, resource_id,
       resource_label, effect, org_id, dept_ids, granted_at, expires_at, granted_by)
     VALUES ('grant-his-001', 'req-his-001', 'u-user', '周洋', 'plugin', 'pkg-pdf', 'PDF 精读插件',
       'allow', 'org-hy', $1, $2, $3, 'u-org')`,
    [JSON.stringify(['dept-it-ai']), iso(-2 * DAY), iso(178 * DAY)],
  );
}

/** 市场包与模板：让 4 条收敛端点（packages/templates）有真实可读数据 */
async function seedCatalog(db: Queryable): Promise<void> {
  const packages: readonly (readonly SqlParam[])[] = [
    [
      'pkg-ocr',
      'plugin',
      '图纸 OCR 识别',
      'Drawing OCR',
      '识别电力图纸盖章与文字',
      'OCR for stamped drawings',
      '1.4.2',
      'u-super',
      '信息中心',
      1,
      'internal',
      1820,
      4.6,
      iso(-3 * DAY),
      'published',
      JSON.stringify(['ocr', '图纸']),
      1,
      'document',
      'verified',
      'key-2026',
      'dept',
      JSON.stringify(['dept-it', 'dept-ops']),
      JSON.stringify(['ADM-SUPER', 'ADM-DEPT']),
      null,
    ],
    [
      'pkg-inspect',
      'skill',
      '设备巡检摘要',
      'Inspection Digest',
      '把巡检记录汇总成日报',
      'Summarize inspection records',
      '0.9.0',
      'u-ops',
      '生产运营部',
      0,
      'public',
      640,
      4.1,
      iso(-1 * DAY),
      'published',
      JSON.stringify(['巡检', '日报']),
      1,
      'operations',
      'unsigned',
      'key-local',
      'org',
      JSON.stringify([]),
      JSON.stringify(['ADM-SUPER']),
      'internal',
    ],
  ];
  for (const row of packages) {
    await execute(
      db,
      `INSERT INTO package (package_id, type, display_name_zh, display_name_en, summary_zh, summary_en,
         latest_version, publisher_id, publisher_name, publisher_verified, classification, downloads,
         rating, updated_at, status, tags, compatible, category, signature_status, signature_key_id,
         visibility_scope, dept_ids, roles, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)`,
      row,
    );
  }

  const templates: readonly (readonly SqlParam[])[] = [
    [
      'tpl-quarter',
      '季度经营分析模板',
      'Quarterly Business Review',
      '统一季度经营分析口径',
      'Standard quarterly review deck',
      '经营分析',
      JSON.stringify(['季度', '汇报']),
      'L2',
      '2026.3',
      'published',
      'dept-ops',
      '生产运营部',
      'u-tpl',
      '孙倩',
      JSON.stringify(['dept-hq', 'dept-ops', 'dept-fin']),
      iso(-6 * DAY),
      JSON.stringify(['经营指标概览', '同比环比', '风险与措施']),
    ],
    [
      'tpl-safety',
      '安全生产月报模板',
      'Safety Monthly Report',
      '安全生产月度上报',
      'Monthly safety reporting',
      '安全生产',
      JSON.stringify(['月报', '安全']),
      'L3',
      '2026.2',
      'pending_review',
      'dept-hq',
      '集团总部',
      'u-tpl',
      '孙倩',
      JSON.stringify(['dept-hq', 'dept-it', 'dept-ops', 'dept-fin']),
      iso(-2 * DAY),
      JSON.stringify(['事故统计', '整改闭环']),
    ],
  ];
  for (const row of templates) {
    await execute(
      db,
      `INSERT INTO template (template_id, title_zh, title_en, summary_zh, summary_en, category_primary,
         category_secondary, classification, version, status, owner_dept_id, owner_dept_name,
         owner_user_id, owner_name, dept_scope, updated_at, preview_lines)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
      row,
    );
  }
}

/** 更新通道：先只建空通道，版本由后台发布流程写入（不预置发布记录，避免伪造签名） */
async function seedUpdateChannels(db: Queryable): Promise<void> {
  const channels: readonly (readonly SqlParam[])[] = [
    ['chan-mac-arm64-stable', 'darwin', 'arm64', 'stable', null, 100, 0, 1, iso(-30 * MIN)],
    ['chan-mac-arm64-beta', 'darwin', 'arm64', 'beta', null, 20, 0, 1, iso(-30 * MIN)],
  ];
  for (const row of channels) {
    await execute(
      db,
      `INSERT INTO update_channel
         (channel_id, platform, arch, name, current_version, rollout_percent,
          required, enabled, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      row,
    );
  }
}

/**
 * 清空顺序必须是「子表在前、父表在后」，否则后删的父表会被未清的空子表外键卡住
 * （0001_init.sql / 0002_update_channels.sql 的外键全是 NO ACTION，没有 ON DELETE CASCADE）。
 * 原实现把 member 排在 session/template 之前，只要库里存在过一次真实登录（public.session 有行）
 * 或已有模板行，重放种子就报 23503 `session_user_id_fkey` / `template_owner_user_id_fkey`，
 * 整个种子事务回滚、exit 1——「全新环境可复现」因此不成立。
 * 这份顺序由 `test/seed-replay.test.ts` 用 pg_catalog 的真实外键边逐条对账，新增表放错位置即红。
 */
export const WIPE_TABLES: readonly string[] = [
  'update_release', // → update_channel
  'update_channel',
  'entitlement_grant', // → entitlement_request / member / org
  'entitlement_request', // → member / department
  'license', // 无外键
  'role_binding', // → member / org
  'member_dept', // → member / department
  'session', // → member（登录会话：种子不负责造它，但必须比 member 先清）
  'template', // → member / department
  'package', // 无外键
  'audit_event', // 无外键
  'member', // → org / department
  'department', // → org / 自引用 parent_id
  'org',
];

async function wipeExistingRows(db: Queryable): Promise<void> {
  for (const table of WIPE_TABLES) {
    await execute(db, `DELETE FROM ${table}`);
  }
}

export async function seedAll(db: Queryable): Promise<void> {
  await wipeExistingRows(db);
  await seedOrganization(db);
  await seedMembers(db);
  await seedLicenses(db);
  await seedEntitlements(db);
  await seedCatalog(db);
  await seedUpdateChannels(db);
}

/** 独立运行：建池 → 迁移 → 单事务重建种子；任何一步失败都 exit≠0 */
async function runSeedCli(pool: Pool): Promise<void> {
  await runMigrations(pool);
  await withTransaction(pool, (client) => seedAll(client));
  const tables = [
    'org',
    'department',
    'member',
    'role_binding',
    'license',
    'entitlement_request',
    'package',
    'template',
    'update_channel',
    'update_release',
  ];
  const counts: string[] = [];
  for (const table of tables) {
    const rows = await queryAll<{ total: number }>(
      pool,
      `SELECT COUNT(*)::int AS total FROM ${table}`,
    );
    counts.push(`${table}=${rows[0]?.total ?? 0}`);
  }
  process.stdout.write(`种子数据已写入 Postgres\n${counts.join(' ')}\n`);
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const config = loadConfig();
  const pool = createPool(config.database);
  try {
    await runSeedCli(pool);
  } finally {
    await pool.end();
  }
}

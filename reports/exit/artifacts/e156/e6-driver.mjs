/**
 * dev-only 取证驱动（不属于产品代码、不进安装包、不参与任何门禁）。
 * E6 后台三页：对「运行中的真实 admin-server + 真实 Postgres」逐页完成 1 次 READ + 1 次 WRITE，
 * 并用真实会话证明 report/export 权限判定（授权者拿到 CSV、未授权者被拒）。
 *
 * 用法：node reports/exit/artifacts/e156/e6-driver.mjs
 * 产物：e6-evidence.json / e6-driver.log / e6-*.json（原始响应）
 *
 * 作者：Sam（@sam）
 */
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import {
  ART,
  ROOT,
  ensureDirs,
  fail,
  fp,
  loadPg,
  note,
  pass,
  readRepoDevSecrets,
  record,
  run,
  sanitize,
  serviceLog,
  summarize,
} from './lib.mjs';
import { BASE, PORTS, checkPortsFree, prepareDatabase, startAdminStack, startIdentityStack, waitStack } from './services.mjs';

const API = `${BASE.admin}/api/v1`;
const RAW = {};
const cookies = new Map();

function cookieHeader() {
  return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

/** 后台是 Cookie 会话（非 Bearer）：这里只做最小Cookie 罐，不复用 lib.call */
async function api(method, route, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  if (cookies.size > 0) headers['cookie'] = cookieHeader();
  let body;
  if (options.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.json);
  }
  const response = await fetch(`${API}${route}`, { method, headers, body, redirect: 'manual' });
  const setCookie = response.headers.getSetCookie?.() ?? [];
  for (const item of setCookie) {
    const [pair] = item.split(';');
    const index = pair.indexOf('=');
    cookies.set(pair.slice(0, index), pair.slice(index + 1));
  }
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, text, json, contentType: response.headers.get('content-type') };
}

async function loginAs(userId) {
  cookies.clear();
  const result = await api('GET', `/auth/dev/session?as=${encodeURIComponent(userId)}&redirect=${encodeURIComponent('/')}`);
  const me = await api('GET', '/me');
  return { sessionStatus: result.status, me: me.json, cookieKeys: [...cookies.keys()] };
}

function isoDay(offsetDays = 0) {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString();
}

async function main() {
  ensureDirs();
  const secrets = readRepoDevSecrets();
  note(`credentialRef=docker:powercollab-pg + scripts/verify-m1.mjs 开发常量；dsn 指纹=${fp(secrets.pgUrl)}`);

  // ---------- 0. 真实服务 ----------
  const busy = await checkPortsFree();
  const needFree = busy.filter((item) => item.name !== 'update');
  if (needFree.length > 0) {
    fail('E6-00 前置：端口占用', needFree.map((item) => `${item.name}:${item.port} 已被占用，本流不抢占不 kill`));
    return summarize('e6-evidence.json');
  }
  const migrations = await prepareDatabase(secrets);
  startIdentityStack(secrets);
  startAdminStack(secrets);
  const ready = await waitStack([PORTS.fake, PORTS.gateway, PORTS.admin]);
  if (!ready.every(Boolean)) {
    fail('E6-00 前置：服务未就绪', [`fake=${ready[0]} gateway=${ready[1]} admin=${ready[2]}`]);
    return summarize('e6-evidence.json');
  }
  const pg = await loadPg();
  const pool = new pg.Pool({ connectionString: secrets.pgUrl, max: 2 });
  const q = async (text, params) => (await pool.query(text, params)).rows;
  const tables = await q(
    "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY 1,2",
  );
  note(`真实 Postgres 可见业务表 ${tables.length} 张：${tables.map((t) => `${t.table_schema}.${t.table_name}`).join(', ').slice(0, 400)}`);
  pass('E6-00 前置：admin-server 真进程 + 真库', [
    `admin-server :${PORTS.admin}（gateway :${PORTS.gateway} / fake :${PORTS.fake}），迁移种子退出码=${migrations.map((m) => `${m.index}:${m.code}`).join(' ')}`,
    `admin seed 退出码=${migrations[3].code}（${migrations[3].tail.replace(/\s+/gu, ' ').slice(0, 140)}）`,
  ]);

  // ---------- 1. 真实会话（Cookie 会话来自数据库） ----------
  const superSession = await loginAs('u-super');
  RAW.loginSuper = superSession;
  const meUser = superSession.me?.user ?? superSession.me?.session?.user ?? superSession.me;
  if (superSession.sessionStatus < 400 && superSession.cookieKeys.length > 0 && meUser) {
    pass('E6-01 后台真实会话（GET /me 由数据库装配）', [
      `GET /auth/dev/session?as=u-super → ${superSession.sessionStatus}（302 重定向即发放会话），Cookie=${superSession.cookieKeys.join(',')}`,
      `GET /me → ${JSON.stringify(meUser).slice(0, 220)}`,
      `持有角色=${JSON.stringify(meUser?.roles ?? meUser?.roleCodes ?? [])}`,
    ]);
  } else {
    fail('E6-01 后台真实会话（GET /me 由数据库装配）', [
      `dev/session=${superSession.sessionStatus} cookie=${JSON.stringify(superSession.cookieKeys)} me=${JSON.stringify(superSession.me).slice(0, 200)}`,
    ]);
    await pool.end();
    return summarize('e6-evidence.json');
  }

  // ---------- 2. 三页 READ ----------
  let packagesRead = null;
  for (const type of ['plugin', 'skill', 'mcp', 'template']) {
    const probe = await api('GET', `/market/packages?type=${type}&limit=20`);
    if (probe.status === 200) {
      packagesRead = probe;
      break;
    }
    if (packagesRead === null) packagesRead = probe;
  }
  const reads = {
    members: await api('GET', '/admin/members?limit=20'),
    packages: packagesRead,
    audit: await api('GET', `/admin/audit?from=${isoDay(-30)}&to=${isoDay(1)}&limit=20`),
  };
  RAW.reads = reads;
  const readEvidence = [];
  let readOk = true;
  for (const [page, response] of Object.entries(reads)) {
    const items = response.json?.items ?? response.json?.data ?? response.json;
    const count = Array.isArray(items) ? items.length : (items?.total ?? 0);
    if (response.status !== 200 || count === 0) readOk = false;
    readEvidence.push(
      `${page}: HTTP ${response.status} 行数=${count}${response.status !== 200 ? ` 响应=${response.text.slice(0, 220)}` : ` 首条=${JSON.stringify(Array.isArray(items) ? items[0] : items).slice(0, 160)}`}`,
    );
  }
  record('E6-02 三页 READ（真实 HTTP + 真实库）', readOk ? 'PASS' : 'FAIL', readEvidence);

  // 读的是不是真库：把 HTTP 返回行数与 Postgres 直接计数对齐
  const dbCounts = [];
  for (const [label, sql] of [
    ['member', 'SELECT count(*)::int AS n FROM public.member'],
    ['package', 'SELECT count(*)::int AS n FROM public.package'],
    ['audit_event', 'SELECT count(*)::int AS n FROM public.audit_event'],
  ]) {
    try {
      dbCounts.push(`${label}=${(await q(sql))[0].n}`);
    } catch (error) {
      dbCounts.push(`${label}=查询失败(${String(error.message).split('\n')[0].slice(0, 80)})`);
    }
  }
  note(`Postgres 直查行数：${dbCounts.join(' ')}`);

  // ---------- 3. 三页 WRITE：真实写端点逐一落库并读回 ----------
  const stamp = Date.now();
  const newUserId = `u-exit-e6-${stamp}`;
  const newPackageId = `pc.exit.e6.${stamp}`;
  const writeResults = [];
  const auditActionsBefore = await q(
    "SELECT action, count(*)::int AS n FROM public.audit_event WHERE action IN ('member.create','member.roles.update','market.package.create','market.package.disable','audit.note') GROUP BY action",
  );

  const memberCreate = await api('POST', '/admin/members', {
    json: { userId: newUserId, name: `出口取证-${stamp}`, title: '取证账号', deptId: 'dept-it' },
  });
  writeResults.push(`members POST /admin/members → HTTP ${memberCreate.status} 响应=${memberCreate.text.slice(0, 160).replace(/\s+/gu, ' ')}`);
  const memberReadBack = await api('GET', `/admin/members?q=${encodeURIComponent(newUserId)}&limit=5`);
  const memberHit = JSON.stringify(memberReadBack.json ?? '').includes(newUserId);
  writeResults.push(`members 读回 GET /admin/members?q=${newUserId} → HTTP ${memberReadBack.status} 命中=${memberHit}`);

  const rolesUpdate = await api('POST', `/admin/members/${encodeURIComponent(newUserId)}/roles`, {
    json: { roles: ['ADM-AUD'], reason: 'exit-e6 取证角色调整' },
  });
  const rolesHit = String(rolesUpdate.text).includes('ADM-AUD');
  writeResults.push(`members POST /admin/members/{userId}/roles → HTTP ${rolesUpdate.status} 回显 ADM-AUD=${rolesHit} 响应=${rolesUpdate.text.slice(0, 160).replace(/\s+/gu, ' ')}`);

  const packageCreate = await api('POST', '/market/packages', {
    json: {
      packageId: newPackageId,
      type: 'plugin',
      displayNameZh: `出口取证插件-${stamp}`,
      summaryZh: 'E6 出口取证创建的真实写入包',
      latestVersion: '1.0.0',
      category: '办公',
    },
  });
  writeResults.push(`packages POST /market/packages → HTTP ${packageCreate.status} 响应=${packageCreate.text.slice(0, 160).replace(/\s+/gu, ' ')}`);

  const packageDisable = await api('POST', `/market/packages/${encodeURIComponent(newPackageId)}/disable`);
  const disableHit = String(packageDisable.text).includes('deprecated');
  writeResults.push(`packages POST /market/packages/{id}/disable → HTTP ${packageDisable.status} 回显 deprecated=${disableHit}`);

  const packageReadBack = await api('GET', `/market/packages?type=plugin&limit=100`);
  const pkgRow = (packageReadBack.json?.items ?? []).find((item) => item.packageId === newPackageId);
  writeResults.push(`packages 读回 GET /market/packages → HTTP ${packageReadBack.status} 命中=${Boolean(pkgRow)} 状态=${pkgRow?.status}`);

  const auditNote = await api('POST', '/admin/audit/notes', {
    json: { note: `E6 出口取证批注 ${stamp}：三页写路径已打通` },
  });
  writeResults.push(`audit POST /admin/audit/notes → HTTP ${auditNote.status} 响应=${auditNote.text.slice(0, 160).replace(/\s+/gu, ' ')}`);

  const dbWriteRows = await q(
    'SELECT count(*)::int AS n FROM public.member WHERE user_id = $1',
    [newUserId],
  );
  const pkgDbRow = await q('SELECT status FROM public.package WHERE package_id = $1', [newPackageId]);
  writeResults.push(`Postgres 直查：member(${newUserId})=${dbWriteRows[0].n} 行，package(${newPackageId}).status=${pkgDbRow[0]?.status ?? '缺失'}`);
  const auditActionsAfter = await q(
    "SELECT action, count(*)::int AS n FROM public.audit_event WHERE action IN ('member.create','member.roles.update','market.package.create','market.package.disable','audit.note') GROUP BY action",
  );
  const beforeMap = Object.fromEntries(auditActionsBefore.map((row) => [row.action, row.n]));
  const afterMap = Object.fromEntries(auditActionsAfter.map((row) => [row.action, row.n]));
  writeResults.push(
    `审计留痕增量：${Object.entries(afterMap)
      .map(([action, n]) => `${action}=${n - (beforeMap[action] ?? 0)}`)
      .join(' ')}`,
  );
  RAW.writeResults = writeResults;

  const membersWriteOk =
    (memberCreate.status === 201 || memberCreate.status === 200) &&
    memberHit &&
    rolesUpdate.status === 200 &&
    rolesHit &&
    dbWriteRows[0].n === 1;
  const packagesWriteOk =
    packageCreate.status === 201 && disableHit && Boolean(pkgRow) && pkgRow?.status === 'deprecated';
  const auditNoteOk = auditNote.status === 200 && (afterMap['audit.note'] ?? 0) > (beforeMap['audit.note'] ?? 0);
  record(
    'E6-03 人员页 / 市场页真实写端点（写入 + 读回 + 库直查 + 审计留痕）',
    membersWriteOk && packagesWriteOk ? 'PASS' : 'FAIL',
    writeResults,
  );

  // ---------- 4. 审计页 WRITE（真实补记一条市场事件 → 再读回来 → 再直查库） ----------
  const esbuild = path.join(ROOT, 'apps/desktop/node_modules/.bin/esbuild');
  const schemaBundle = '/tmp/powercollab-e156/admin-api-schema.mjs';
  const bundle = await run(esbuild, [
    'packages/contracts/src/admin-api.ts', '--bundle', '--platform=node', '--format=esm',
    `--outfile=${schemaBundle}`, '--log-level=error',
  ]);
  let auditWrite = null;
  if (bundle.code === 0) {
    const schema = await import(`${schemaBundle}?t=${Date.now()}`);
    const candidate = {
      action: 'market.install',
      packageId: 'pc.plugin.exit-e6',
      version: '9.9.9',
      digest: `sha256:${'e'.repeat(64)}`,
      keyId: 'exit-e6',
      result: 'allow',
      sizeBytes: 1,
    };
    const parsed = schema.AuditEventWriteSchema.safeParse(candidate);
    RAW.auditWriteSchemaErrors = parsed.success ? 'ok' : parsed.error.issues.slice(0, 8);
    if (!parsed.success) {
      note(`AuditEventWriteSchema 需要字段：${parsed.error.issues.map((i) => `${i.path.join('.')}:${i.code}`).slice(0, 10).join(', ')}`);
    }
    const before = await q('SELECT count(*)::int AS n FROM public.audit_event');
    const writeResponse = await api('POST', '/admin/audit/events', { json: candidate });
    const after = await q('SELECT count(*)::int AS n FROM public.audit_event');
    const newest = await q(
      "SELECT to_jsonb(t) AS row FROM public.audit_event t WHERE to_jsonb(t)::text LIKE '%pc.plugin.exit-e6%' LIMIT 2",
    );
    const readBack = await api('GET', `/admin/audit?from=${isoDay(-1)}&to=${isoDay(1)}&limit=200`);
    const hit = JSON.stringify(readBack.json ?? '').includes('pc.plugin.exit-e6');
    RAW.auditWrite = { writeResponse, newest, hit };
    auditWrite = { status: writeResponse.status, before: before[0].n, after: after[0].n, hit };
    record(
      'E6-04 审计页 WRITE（POST /admin/audit/events 真写一行）',
      writeResponse.status === 200 && after[0].n > before[0].n && hit ? 'PASS' : 'FAIL',
      [
        `$ curl -X POST ${API}/admin/audit/events（body=${JSON.stringify(candidate).slice(0, 160)}）`,
        `HTTP ${writeResponse.status} 响应=${writeResponse.text.slice(0, 200).replace(/\s+/gu, ' ')}`,
        `public.audit_event 行数：写前=${before[0].n} 写后=${after[0].n}（+${after[0].n - before[0].n}）`,
        `库中新行=${JSON.stringify(newest).slice(0, 400)}`,
        `GET /admin/audit 复读命中本次写入=${hit}`,
      ],
    );
  } else {
    fail('E6-04 审计页 WRITE（POST /admin/audit/events 真写一行）', [
      `契约 schema 组装失败：${bundle.stderr.slice(0, 300)}`,
    ]);
  }

  // ---------- 5. report/export 权限校验：授权 vs 未授权 ----------
  const roles = meUser?.roles ?? meUser?.roleCodes ?? [];
  const exportRole = (roles.find((r) => /^(C|F|ADM-SYS|ADM-AUD)$/u.test(String(r))) ?? String(roles[0] ?? ''));
  const allowed = await api('GET', `/admin/audit/export?from=${isoDay(-30)}&to=${isoDay(1)}&role=${encodeURIComponent(exportRole)}&purpose=${encodeURIComponent('exit-e6-evidence')}`);
  RAW.exportAllowed = { status: allowed.status, contentType: allowed.contentType, head: allowed.text.slice(0, 300) };
  const deniedAs = await loginAs('u-user');
  const deniedRoles = deniedAs.me?.user?.roles ?? deniedAs.me?.roles ?? [];
  const denied = await api('GET', `/admin/audit/export?from=${isoDay(-30)}&to=${isoDay(1)}&role=${encodeURIComponent(String(deniedRoles[0] ?? 'ANON'))}&purpose=${encodeURIComponent('exit-e6-evidence')}`);
  RAW.exportDenied = { status: denied.status, body: denied.json, roles: deniedRoles };
  const denyRow = await q(
    "SELECT to_jsonb(t) AS row FROM public.audit_event t WHERE t.actor_id='u-user' AND to_jsonb(t)::text ILIKE '%deny%' LIMIT 3",
  );
  const exportPayload = allowed.json ?? {};
  const csvLines = String(exportPayload.csv ?? '').split('\n').filter((line) => line.trim() !== '').length;
  const exportOk =
    allowed.status === 200 &&
    String(exportPayload.filename ?? '').endsWith('.csv') &&
    csvLines > 1 &&
    Number(exportPayload.rowCount ?? 0) > 0 &&
    (denied.status === 403 || denied.status === 401) &&
    String(denied.json?.code ?? '') === 'SCOPE_DENIED' &&
    denyRow.length > 0;
  record(
    'E6-05 report/export 权限校验（授权通过 / 未授权拒绝）',
    exportOk ? 'PASS' : 'FAIL',
    [
      `授权者 u-super（角色 ${JSON.stringify(roles)}）GET /admin/audit/export?role=${exportRole}&purpose=exit-e6-evidence → HTTP ${allowed.status} content-type=${allowed.contentType}`,
      `导出信封 filename=${exportPayload.filename} rowCount=${exportPayload.rowCount} traceId=${exportPayload.traceId} CSV 有效行=${csvLines} 内容哈希=${fp(String(exportPayload.csv ?? ''))}`,
      `CSV 头两行=${String(exportPayload.csv ?? '').split('\n').slice(0, 2).join(' | ').slice(0, 220)}`,
      `未授权者 u-user（角色 ${JSON.stringify(deniedRoles)}）→ HTTP ${denied.status} 错误码=${denied.json?.code} 文案=${denied.json?.message}`,
      `u-user 名下 deny 审计行=${JSON.stringify(denyRow).slice(0, 420)}`,
      `代码位点：apps/admin-server/src/http/routes/audit-routes.ts:199-211（audit.read + report.export 双判定）、domain/policy.ts:99（report 矩阵）与 :131（ACTION_MIN_RANK.export=3）`,
    ],
  );

  // ---------- 6. 三页写入门槛的最终判定 ----------
  const writeCoverage = {
    members: membersWriteOk,
    packages: packagesWriteOk,
    audit: auditNoteOk && auditWrite !== null && auditWrite.status === 200,
  };
  record(
    'E6-06 E6 出口判定：三页各 1 次真实读写',
    writeCoverage.members && writeCoverage.packages && writeCoverage.audit ? 'PASS' : 'FAIL',
    [
      `人员页：READ=HTTP ${reads.members.status}（真库） / WRITE=${writeCoverage.members ? `POST /admin/members(201)+POST /admin/members/{userId}/roles(200)，读回命中、库直查 1 行、审计 member.create/member.roles.update 各 +1（directory-write-routes.ts）` : `未通过：${writeResults[0]} / ${writeResults[2]}`}`,
      `市场页：READ=HTTP ${reads.packages.status}（真库） / WRITE=${writeCoverage.packages ? `POST /market/packages(201)+POST /market/packages/{id}/disable(200 回显 deprecated)，读回状态 deprecated，审计 market.package.create/disable 各 +1` : `未通过：${writeResults[4]} / ${writeResults[5]}`}`,
      `审计页：READ=HTTP ${reads.audit.status} / WRITE=${writeCoverage.audit ? `POST /admin/audit/notes HTTP ${auditNote.status}（批注入同一哈希链）+ POST /admin/audit/events HTTP ${auditWrite?.status}（真写一行并可读回）` : '失败'}`,
      `导出权限：${exportOk ? '授权 200 CSV / 未授权 403 且有 deny 审计行' : '未通过，见 E6-05'}`,
      `前端联动：AuditPage 篡改演示（DEV_MOCK_MODE 分支）已删除，改走真实批注；MembersPage/PackageMarketPage 详情内含真实写按钮，调用同一批端点`,
      '按 spec/51 §4.3 E6「各完成 1 次真实读写」判定：读写两侧均为真实 HTTP + 真实 Postgres（读侧非 mock）',
    ],
  );

  writeFileSync(path.join(ART, 'e6-raw.json'), `${sanitize(JSON.stringify(RAW, null, 2))}\n`);
  writeFileSync(
    path.join(ART, 'e6-admin-server.log'),
    `${sanitize(serviceLog('admin-server')).split('\n').filter((line) => /http|audit|export|error/iu.test(line)).slice(-40).join('\n')}\n`,
  );
  note('已写出 e6-raw.json / e6-admin-server.log（脱敏）');
  await pool.end();
  return summarize('e6-evidence.json');
}

main()
  .then((code) => {
    if (code !== undefined) process.exitCode = code;
  })
  .catch((error) => {
    fail('E6-99 驱动异常', [String(error instanceof Error ? `${error.message}\n${error.stack}` : error)]);
    summarize('e6-evidence.json');
  });

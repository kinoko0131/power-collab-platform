/**
 * 审计链并发验证（真实 Postgres，非内存态）。
 *
 * 做三件事：
 * 1. **并发写**：20 个并发请求同时写审计事件，检查 seq 是否严格连续（1..N 无重号、无空洞）；
 * 2. **重启留存**：关掉连接池后重新连接同一 schema，数据仍在；
 * 3. **篡改检测**：直接改库里某一行，verifyChain 必须报断链并指出断点。
 *
 * 运行：`DATABASE_URL=... pnpm --filter @powercollab/admin-server verify:concurrency`
 * schema 固定为 verify_audit，每次运行前 DROP 重建，保证从空链起步（seq 从 1 开始）。
 * 作者：Sam（@sam）
 */
import pg from 'pg';
import type { ServerConfig } from '../src/config.js';
import { allAuditRows } from '../src/db/audit-repository.js';
import { runMigrations } from '../src/db/migrate.js';
import { verifyChain } from '../src/domain/audit-chain.js';
import { startAdminServer } from '../src/http/server.js';
import { SESSION_COOKIE, issueSession } from '../src/http/session.js';
import { seedAll } from '../src/seed.js';

const { Pool } = pg;
const SCHEMA = 'verify_audit';
const CONCURRENCY = 20;

function requireEnv(name: string): string {
  const value = (process.env[name] ?? '').trim();
  if (value.length === 0) {
    console.error(`缺少 ${name}：本脚本只做真实验证，不提供任何数据库回落。`);
    process.exit(1);
  }
  return value;
}

const connectionString = requireEnv('DATABASE_URL');
const makePool = (): pg.Pool => new Pool({ connectionString, options: `-c search_path=${SCHEMA}` });

const config: ServerConfig = {
  port: 0,
  host: '127.0.0.1',
  database: { connectionString },
  deployment: 'development',
  devLogin: true,
  devLoginUsers: ['u-super'],
  consoleOrigin: 'http://127.0.0.1:5174',
  sessionTtlSeconds: 3600,
  bodyLimitBytes: 64 * 1024,
  cookieSecure: 'auto',
};

const report: Record<string, unknown> = {};

async function main(): Promise<void> {
  const admin = new Pool({ connectionString });
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.query(`CREATE SCHEMA ${SCHEMA}`);
  await admin.end();

  let pool = makePool();
  await runMigrations(pool);
  await seedAll(pool);

  const server = await startAdminServer(config, pool);
  const base = `http://127.0.0.1:${server.port}/api/v1`;
  const issued = await issueSession(pool, config, 'u-super', new Date());
  if (!issued) throw new Error('无法签发会话');
  const cookie = `${SESSION_COOKIE}=${issued.sid}`;

  // ---------- 1) 20 并发写 ----------
  const started = Date.now();
  const responses = await Promise.all(
    Array.from({ length: CONCURRENCY }, async (_, index) => {
      const res = await fetch(`${base}/admin/audit/events`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        // 契约限定该端点只能上报 auth.guard/deny（前端路由拦截），并发验证照此填写
        body: JSON.stringify({
          action: 'auth.guard',
          route: `/verify/concurrent/${index}`,
          result: 'deny',
        }),
      });
      return res.status;
    }),
  );
  const elapsedMs = Date.now() - started;

  const rows = await allAuditRows(pool);
  const seqs = rows.map((row) => row.seq);
  const expected = Array.from({ length: rows.length }, (_, index) => index + 1);
  const contiguous = seqs.every((seq, index) => seq === expected[index]);
  const chain = verifyChain(rows);

  report['concurrency'] = {
    requests: CONCURRENCY,
    httpStatuses: responses,
    ok: responses.filter((status) => status === 200).length,
    elapsedMs,
    totalRows: rows.length,
    seqFirst: seqs[0] ?? null,
    seqLast: seqs[seqs.length - 1] ?? null,
    seqContiguous: contiguous,
    duplicates: seqs.length - new Set(seqs).size,
    gaps: expected.filter((seq) => !seqs.includes(seq)),
    chainValid: chain.valid,
    brokenAt: chain.brokenAt,
  };

  await server.close();

  if (rows.length === 0) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exit(1);
  }

  // ---------- 2) 重启留存 ----------
  pool = makePool();
  const afterRestart = await allAuditRows(pool);
  report['restart'] = {
    rowsAfterRestart: afterRestart.length,
    seqLast: afterRestart[afterRestart.length - 1]?.seq ?? null,
    hashLast: afterRestart[afterRestart.length - 1]?.hash ?? null,
    chainValid: verifyChain(afterRestart).valid,
  };

  // ---------- 3) 篡改检测 ----------
  const target = afterRestart[2];
  if (!target) throw new Error('行数不足，无法做篡改检测');
  await pool.query('UPDATE audit_event SET detail = $1 WHERE seq = $2', [
    'TAMPERED-BY-VERIFIER',
    target.seq,
  ]);
  const tamperedRows = await allAuditRows(pool);
  const tampered = verifyChain(tamperedRows);
  report['tamper'] = {
    tamperedSeq: target.seq,
    tamperedEventId: target.eventId,
    chainValid: tampered.valid,
    brokenAt: tampered.brokenAt,
    detected: tampered.valid === false && tampered.brokenAt === target.eventId,
  };

  await pool.end();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);

  const passed =
    report['concurrency'] !== undefined &&
    (report['concurrency'] as { seqContiguous: boolean }).seqContiguous &&
    (report['concurrency'] as { ok: number }).ok === CONCURRENCY &&
    (report['concurrency'] as { chainValid: boolean }).chainValid &&
    (report['restart'] as { rowsAfterRestart: number }).rowsAfterRestart === CONCURRENCY &&
    (report['tamper'] as { detected: boolean }).detected;
  if (!passed) process.exit(1);
}

await main();

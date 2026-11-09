/**
 * dev-only 取证服务层（不属于产品代码、不进安装包、不参与任何门禁）。
 * 职责：以真实进程拉起 fake-dingtalk / identity-gateway / admin-server，
 * 并在真实 Postgres（docker:powercollab-pg）上做迁移与种子；端口被占用时直接阻断，
 * 不抢占、不 kill 其它工作流的进程。
 *
 * 作者：Sam（@sam）
 */
import path from 'node:path';
import {
  ROOT,
  assertPortFree,
  call,
  readRepoDevSecrets,
  run,
  startService,
  waitPort,
} from './lib.mjs';

export const PORTS = { gateway: 8892, fake: 4420, admin: 8888, update: 4319 };
export const BASE = {
  gateway: `http://127.0.0.1:${PORTS.gateway}`,
  fake: `http://127.0.0.1:${PORTS.fake}`,
  admin: `http://127.0.0.1:${PORTS.admin}`,
};

/** 三个端口必须全空闲：并行工作流用的是 8792/4320/8788，本流一律错开 */
export async function checkPortsFree() {
  const checked = await Promise.all(
    Object.entries(PORTS).map(([name, port]) => assertPortFree(port).then((free) => ({ name, port, free }))),
  );
  return checked.filter((item) => !item.free);
}

export function gatewayEnv(secrets) {
  return {
    ASTER_ENV: 'development',
    // 网关自身的上游模式：本地仿真钉钉（spec/30 契约级仿真），不是真实租户
    ASTER_DEP_IDP_DINGTALK_MODE: 'mock',
    IDP_DATABASE_URL: secrets.pgUrl,
    IDP_TOKEN_SIGNING_KEY: secrets.signingKey,
    IDP_PUBLIC_BASE_URL: BASE.gateway,
    IDP_PORT: String(PORTS.gateway),
    IDP_HOST: '127.0.0.1',
    IDP_DINGTALK_AUTH_BASE_URL: BASE.fake,
    IDP_DINGTALK_API_BASE_URL: BASE.fake,
    IDP_DINGTALK_CORP_BASE_URL: BASE.fake,
    FAKE_DINGTALK_PORT: String(PORTS.fake),
  };
}

export function adminEnv(secrets) {
  return {
    DATABASE_URL: secrets.pgUrl,
    NODE_ENV: 'development',
    ADMIN_SERVER_PORT: String(PORTS.admin),
    ADMIN_DEV_LOGIN: '1',
    ADMIN_DEV_LOGIN_USERS: 'u-super,u-aud,u-user',
    IDP_GATEWAY_BASE_URL: BASE.gateway,
  };
}

/** 迁移 + 种子：全部走产品自带脚本；admin seed 的已知 FK 冲突按既有约定容忍 */
export async function prepareDatabase(secrets) {
  const steps = [];
  steps.push(
    await run('pnpm', ['--filter', '@powercollab/identity-gateway', 'migrate'], {
      env: gatewayEnv(secrets),
    }),
  );
  steps.push(
    await run('pnpm', ['--filter', '@powercollab/identity-gateway', 'seed:demo'], {
      env: gatewayEnv(secrets),
    }),
  );
  steps.push(
    await run('pnpm', ['--filter', '@powercollab/admin-server', 'migrate'], {
      env: adminEnv(secrets),
    }),
  );
  steps.push(
    await run('pnpm', ['--filter', '@powercollab/admin-server', 'seed'], {
      env: adminEnv(secrets),
    }),
  );
  return steps.map((step, index) => ({ index, code: step.code, tail: step.stderr.slice(-300) || step.stdout.slice(-300) }));
}

export function startIdentityStack(secrets) {
  startService(
    'fake-dingtalk',
    'node',
    ['--import', './src/ts-resolve.mjs', 'dev/fake-dingtalk/server.ts'],
    gatewayEnv(secrets),
    path.join(ROOT, 'apps/identity-gateway'),
  );
  startService(
    'identity-gateway',
    'pnpm',
    ['--filter', '@powercollab/identity-gateway', 'start'],
    gatewayEnv(secrets),
  );
}

export function startAdminStack(secrets) {
  startService(
    'admin-server',
    'pnpm',
    ['--filter', '@powercollab/admin-server', 'start'],
    adminEnv(secrets),
  );
}

export async function waitStack(ports) {
  return Promise.all(ports.map((port) => waitPort(port)));
}

/** 本地仿真钉钉的当前授权用户（等价于"扫码的那个人"） */
export async function selectFakeUser(userId) {
  return call(BASE.fake, 'POST', '/__fake/user', { json: { userId } });
}

export { readRepoDevSecrets };

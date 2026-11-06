/**
 * 身份服务入口黑盒回归：复用真实 package scripts，不让测试替入口注入类型剥离参数。
 * 作者：Sam（@sam）
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { getFreePort } from './helpers.js';

const APP_DIR = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  scripts: Record<string, string>;
};

function runScript(name: string, env: NodeJS.ProcessEnv = {}): ReturnType<typeof spawnSync> {
  const [command, ...args] = (manifest.scripts[name] ?? '').split(/\s+/u);
  expect(command).toBe('node');
  // 清空外部配置，避免开发机凭证或 NODE_OPTIONS 改变缺配置及原生加载的断言。
  return spawnSync(process.execPath, args, {
    cwd: APP_DIR,
    env: { NODE_ENV: 'production', ...env },
    encoding: 'utf8',
    timeout: 20_000,
  });
}

describe('身份服务真实脚本运行入口', () => {
  it.each(['start', 'migrate', 'seed:demo'])('%s 缺回调地址时进入配置拒绝', (name) => {
    const child = runScript(name);
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status).toBe(1);
    expect(String(child.stderr)).toContain('ASTER-DEP-CREDENTIAL-MISSING');
    expect(String(child.stderr)).toContain('缺少 IDP_PUBLIC_BASE_URL');
    expect(String(child.stderr)).not.toContain('ERR_UNKNOWN_FILE_EXTENSION');
    expect(String(child.stderr)).not.toContain('ERR_MODULE_NOT_FOUND');
  });

  it('生产 start 仍拒绝仿真身份源，且不连接数据库', () => {
    const child = runScript('start', {
      IDP_PUBLIC_BASE_URL: 'https://identity.example.invalid',
      IDP_DATABASE_URL: 'postgres://invalid@127.0.0.1:1/unreachable',
      IDP_TOKEN_SIGNING_KEY: 'startup-negative-test-key-32-chars',
      ASTER_DEP_IDP_DINGTALK_MODE: 'mock',
    });
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(1);
    expect(String(child.stderr)).toContain('ASTER-DEP-MODE-ILLEGAL');
    expect(String(child.stderr)).toContain('生产环境禁止 mock 身份源');
    expect(String(child.stderr)).not.toContain('ECONNREFUSED');
    expect(String(child.stdout)).not.toContain('已启动');
  });

  it('真实 demo 脚本及其子进程完成设备码与会话闭环', async () => {
    // demo 会迁移和写种子，只允许显式指定本次任务隔离库，绝不使用开发库缺省值。
    const databaseUrl = process.env['IDP_TEST_DATABASE_URL'];
    expect(databaseUrl).toBeTruthy();
    const gatewayPort = await getFreePort();
    const fakePort = await getFreePort();
    const fakeBase = `http://127.0.0.1:${fakePort}`;
    const child = runScript('demo', {
      NODE_ENV: 'development',
      IDP_DATABASE_URL: databaseUrl,
      IDP_DEMO_PORT: String(gatewayPort),
      FAKE_DINGTALK_PORT: String(fakePort),
      IDP_TOKEN_SIGNING_KEY: 'startup-demo-test-key-32-characters',
      ASTER_DEP_IDP_DINGTALK_MODE: 'mock',
      IDP_DINGTALK_AUTH_BASE_URL: fakeBase,
      IDP_DINGTALK_API_BASE_URL: fakeBase,
      IDP_DINGTALK_CORP_BASE_URL: fakeBase,
    });
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(String(child.stderr)).not.toContain('ERR_UNKNOWN_FILE_EXTENSION');
    expect(child.status, String(child.stderr)).toBe(0);
    expect(String(child.stdout)).toContain('结果：全部通过');
    expect(String(child.stdout)).not.toMatch(/^FAIL /mu);
  });
});

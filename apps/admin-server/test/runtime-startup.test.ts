/**
 * 服务入口黑盒回归：使用真实 package scripts，防止测试单独补运行参数掩盖部署失败。
 * 作者：Sam（@sam）
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const APP_DIR = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  scripts: Record<string, string>;
};

function runScript(name: string, env: NodeJS.ProcessEnv = {}): ReturnType<typeof spawnSync> {
  const [command, ...args] = (manifest.scripts[name] ?? '').split(/\s+/u);
  expect(command).toBe('node');
  // 不继承 NODE_OPTIONS 或数据库凭据：必须由发布脚本自身正确加载 TS，并在连库前拒绝。
  return spawnSync(process.execPath, args, {
    cwd: APP_DIR,
    env: { NODE_ENV: 'production', ...env },
    encoding: 'utf8',
    timeout: 20_000,
  });
}

describe('服务真实脚本运行入口', () => {
  it.each(['start', 'migrate', 'seed'])('%s 缺数据库配置时进入业务校验', (name) => {
    const child = runScript(name);
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status).toBe(1);
    expect(String(child.stderr)).toContain('缺少数据库连接配置');
    expect(String(child.stderr)).not.toContain('ERR_UNKNOWN_FILE_EXTENSION');
    expect(String(child.stderr)).not.toContain('ERR_MODULE_NOT_FOUND');
  });

  it('实际 start 在生产态禁止开发登录，且不访问数据库', () => {
    const child = runScript('start', {
      DATABASE_URL: 'postgres://invalid@127.0.0.1:1/unreachable',
      ADMIN_DEV_LOGIN: '1',
      ADMIN_DEV_LOGIN_USERS: 'u-super',
    });
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(1);
    expect(String(child.stderr)).toContain('[admin-server] 启动失败');
    expect(String(child.stderr)).toContain('禁止开启开发登录');
    expect(String(child.stderr)).not.toContain('ECONNREFUSED');
    expect(String(child.stdout)).not.toContain('已启动');
  });

  it('并发验证脚本缺数据库配置时明确拒绝', () => {
    const child = runScript('verify:concurrency');
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(1);
    expect(String(child.stderr)).toContain('缺少 DATABASE_URL');
  });
});

/**
 * 命令解析与默认执行器用例（spec/12 §5.4）：引号解析、退出码、超时与启动失败。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { defaultCommandRunner, tokenizeCommand } from './command-runner.js';

describe('tokenizeCommand', () => {
  it('支持单双引号与空白归一', () => {
    expect(tokenizeCommand('pnpm test')).toEqual(['pnpm', 'test']);
    expect(tokenizeCommand('  ls   -la ')).toEqual(['ls', '-la']);
    expect(tokenizeCommand('node -e "console.log(1)"')).toEqual(['node', '-e', 'console.log(1)']);
    expect(tokenizeCommand("echo 'a b'")).toEqual(['echo', 'a b']);
    expect(tokenizeCommand('')).toEqual([]);
  });

  it('未闭合引号拒绝解析', () => {
    expect(() => tokenizeCommand('echo "unterminated')).toThrow(/unterminated_quote/);
    expect(() => tokenizeCommand("echo 'x")).toThrow(/unterminated_quote/);
  });
});

describe('defaultCommandRunner', () => {
  it('执行命令并返回输出与退出码', async () => {
    const ok = await defaultCommandRunner({
      command: 'node -e "console.log(\'ok\')"',
      cwd: process.cwd(),
      timeoutMs: 10_000,
      env: {},
    });
    expect(ok.stdout).toContain('ok');
    expect(ok.exitCode).toBe(0);
    expect(ok.timedOut).toBe(false);
    expect(ok.truncated).toBe(false);
    const failing = await defaultCommandRunner({
      command: 'node -e "process.exit(3)"',
      cwd: process.cwd(),
      timeoutMs: 10_000,
      env: {},
    });
    expect(failing.exitCode).toBe(3);
  });

  it('超时以 SIGKILL 终止并标记 timedOut', async () => {
    const result = await defaultCommandRunner({
      command: 'node -e "setTimeout(()=>{},300)"',
      cwd: process.cwd(),
      timeoutMs: 60,
      env: {},
    });
    expect(result.timedOut).toBe(true);
    expect(result.signal).toBe('SIGKILL');
  });

  it('空命令与无法启动的命令抛错', async () => {
    await expect(
      defaultCommandRunner({
        command: '   ',
        cwd: process.cwd(),
        timeoutMs: 5_000,
        env: {},
      }),
    ).rejects.toThrow(/empty_command/);
    await expect(
      defaultCommandRunner({
        command: '/definitely-not-a-real-binary-xyz',
        cwd: process.cwd(),
        timeoutMs: 5_000,
        env: {},
      }),
    ).rejects.toThrow();
  });
});

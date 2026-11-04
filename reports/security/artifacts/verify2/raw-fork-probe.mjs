// 独立复验 B-1：不改仓库源码，直接以 host.ts 同形/变形 execArgv 派生 sandbox-worker.cjs，
// 观察 (a) 边界自证是否在 flags 漂移时拒绝启动；(b) 正常形态下 worker 是否真的没有网络能力。
import { fork } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';

const WORKER = '/Users/samqiu/Downloads/LocalAgent/packages/extension-host/src/sandbox-worker.cjs';
const root = '/tmp/verify-b1/sandbox';
mkdirSync(path.join(root, 'lib'), { recursive: true });
const libRoot = realpathSync(path.join(root, 'lib'));

const listener = createServer((s) => {
  s.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok');
});
await new Promise((r) => listener.listen(0, '127.0.0.1', r));
let listenerHits = 0;
listener.on('connection', () => { listenerHits += 1; });

function launch(label, execArgv) {
  return new Promise((resolve) => {
    const child = fork(WORKER, [], {
      cwd: libRoot,
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        PATH: process.env.PATH ?? '',
        ASTER_PLUGIN_SANDBOX: '1',
        ASTER_PLUGIN_LIB_ROOT: libRoot,
      },
      execArgv,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      serialization: 'json',
    });
    let settled = false;
    const finish = (v) => { if (!settled) { settled = true; resolve({ label, ...v }); try { child.kill('SIGKILL'); } catch { /* 子进程可能已退出，SIGKILL 失败无需处理 */ } } };
    const out = [];
    child.stdout.on('data', (d) => out.push(String(d)));
    child.stderr.on('data', (d) => out.push(String(d)));
    child.on('message', (m) => { if (m && m.type === 'ready') finish({ ready: true, out }); });
    child.on('exit', (code) => finish({ ready: false, exitCode: code, out: out.join('').slice(0, 300) }));
    setTimeout(() => finish({ ready: false, timeout: true, out: out.join('').slice(0, 300) }), 4000);
  });
}

// 1) 与 host.ts 完全同形的正常启动
const good = await launch('nominal', [
  '--permission',
  `--allow-fs-read=${libRoot}`,
  `--allow-fs-read=${WORKER}`,
  '--max-old-space-size=384',
]);
console.log('nominal ->', JSON.stringify(good));

// 2) 漂移：缺少 --permission（permission model 关闭）
const noPerm = await launch('missing --permission', [
  `--allow-fs-read=${libRoot}`,
  '--max-old-space-size=384',
]);
console.log('missing-permission ->', JSON.stringify({ ready: noPerm.ready, exitCode: noPerm.exitCode, out: noPerm.out }));

// 3) 漂移：多了 --allow-child-process（打开新 realm）
const drift = await launch('with --allow-child-process', [
  '--permission',
  '--allow-child-process',
  `--allow-fs-read=${libRoot}`,
  '--max-old-space-size=384',
]);
console.log('allow-child-process ->', JSON.stringify({ ready: drift.ready, exitCode: drift.exitCode, out: drift.out }));

// 4) 漂移：多了 --allow-worker
const driftWorker = await launch('with --allow-worker', [
  '--permission',
  '--allow-worker',
  `--allow-fs-read=${libRoot}`,
  '--max-old-space-size=384',
]);
console.log('allow-worker ->', JSON.stringify({ ready: driftWorker.ready, exitCode: driftWorker.exitCode, out: driftWorker.out }));

await new Promise((r) => setTimeout(r, 200));
console.log('LISTENER HITS (should be 0):', listenerHits);
listener.close();

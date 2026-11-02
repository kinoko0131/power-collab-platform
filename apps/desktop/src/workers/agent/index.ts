/**
 * Agent utility 进程入口（M0-T04）。
 * 只做三件事：把 parentPort 消息转发给运行时、定时心跳、收到 shutdown 后退出。
 * 业务逻辑全部在 @aster/agent-runtime，本文件不得承担状态机职责。
 *
 * 作者：Sam（@sam）
 */
import { createAgentWorker } from '@aster/agent-runtime';

/** Electron utilityProcess 的 parentPort 最小形状，避免为类型引入 electron 运行时依赖 */
interface ParentPortLike {
  on(event: 'message', listener: (event: { readonly data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

const HEARTBEAT_INTERVAL_MS = 5_000;

function isParentPortLike(value: unknown): value is ParentPortLike {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const on = Reflect.get(value, 'on');
  const postMessage = Reflect.get(value, 'postMessage');
  return typeof on === 'function' && typeof postMessage === 'function';
}

// 普通 node 误启动本文件时没有 parentPort，必须显式失败，避免静默空转
const parentPortCandidate: unknown = Reflect.get(process, 'parentPort');
if (!isParentPortLike(parentPortCandidate)) {
  process.stderr.write(
    '[aster-agent] parentPort unavailable: this entry must run as Electron utilityProcess\n',
  );
  process.exit(1);
}
const parentPort = parentPortCandidate;

const agent = createAgentWorker({
  pid: process.pid,
  now: () => Date.now(),
  post: (message) => {
    parentPort.postMessage(message);
  },
});

let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let shuttingDown = false;

parentPort.on('message', (event) => {
  agent.handleMessage(event.data);
  if (!agent.isStopped() || shuttingDown) {
    return;
  }
  shuttingDown = true;
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  // runtime 已同步 post bye；留一个事件循环再退出，避免消息尚未送达主进程就被切断
  setTimeout(() => {
    process.exit(0);
  }, 50);
});

heartbeatTimer = setInterval(() => {
  agent.heartbeat();
}, HEARTBEAT_INTERVAL_MS);

agent.announceReady();

/**
 * 插件子进程沙箱入口（M1）。
 *
 * 设计依据：docs/spec/47 §3.4.3.1 方案 A（v0.10，7f1c045）。
 * 四层：受限全局（process 代理 / require 拦截 / ESM 钩子）+ 网络全局摘除（fetch/WebSocket
 * 在 Node 22 不经 require，模块白名单挡不住，见第 3 节与 v1 安全审查 B-1）+ Node Permission
 * Model 静态放行 + 默认拒绝与 IPC 审计。**这不是 OS 级沙箱**：permission model 官方定位
 * 是安全带，不对抗恶意代码；真正的边界在兄弟进程，不在本文件的 JS 补丁上。
 * 边界不覆盖的范围（如实登记，不当成已解决）：见第 3 节末尾 ADR 说明与
 * reports/security/2026-11-04-v1安全审查.md 的整改注记。
 *
 * 作者：Sam（@sam）
 */
/* eslint-disable @typescript-eslint/no-require-imports, no-undef -- 本文件是 Node CJS 子进程入口 */
'use strict';

const Module = require('node:module');
const nodePath = require('node:path');
const { fileURLToPath } = require('node:url');

const realProcess = process;
const realFs = require('node:fs');
const { Readable, Writable } = require('node:stream');

/**
 * 已安装 lib 根（host 通过 fork env 传入并已 realpath 归一）。
 * 47 §3.4.3.1 第 10 行：显式 `file:` 动态导入仅允许解析到 lib/** 内，越界一律拒绝。
 * 未拿到根时按"一律拒绝"处理（fail-closed），不猜路径。
 */
const LIB_ROOT = (() => {
  const raw = realProcess.env.ASTER_PLUGIN_LIB_ROOT;
  if (typeof raw !== 'string' || raw === '') return null;
  try {
    return realFs.realpathSync(raw);
  } catch {
    return null;
  }
})();

/** 纯计算内置模块白名单：无文件/网络/进程句柄（47 §3.4.3.1 入口表第 13 行） */
const PURE_BUILTINS = new Set([
  'path',
  'util',
  'buffer',
  'crypto',
  'events',
  'stream',
  'zlib',
  'url',
  'querystring',
  'string_decoder',
  'timers',
  'assert',
  'perf_hooks',
]);

/** fs 族统一归一化后命中同一张表；`node:` 前缀不构成绕过 */
const FS_MODULES = new Set(['fs', 'fs/promises']);

const VIOLATION_CODE = 'ASTER-MKT-HOST-START-REJECTED';

/** 归一化模块名：只剥一层 `node:` 前缀 */
function normalize(request) {
  return request.startsWith('node:') ? request.slice(5) : request;
}

/** 违规统一走同一个错误形态，消息不含宿主绝对路径 */
function violation(entry, attempted) {
  const error = new Error(`插件越权访问被拒绝：${entry}`);
  error.code = VIOLATION_CODE;
  error.detail = { entry, attempted: String(attempted).slice(0, 120) };
  return error;
}

// ---------------------------------------------------------------------------
// 1) 真实 process 收敛：先摘危险属性，再给快照代理（47 §3.4.3.1 机制 1）
// ---------------------------------------------------------------------------

/** 不可配置时 defineProperty 为 undefined；任何失败都不阻断启动（permission 兜底） */
function stripProcessProperty(name) {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(realProcess, name);
    if (descriptor === undefined) return;
    if (descriptor.configurable) {
      delete realProcess[name];
      return;
    }
    Object.defineProperty(realProcess, name, {
      value: undefined,
      writable: false,
      enumerable: false,
      configurable: false,
    });
  } catch {
    // 属性可能由原生 getter 提供，忽略；越权仍由 permission model 拒绝
  }
}

for (const name of ['getBuiltinModule', 'binding', '_linkedBinding', 'dlopen', 'mainModule']) {
  stripProcessProperty(name);
}

/**
 * 宿主 env 的冻结副本：必须剔除 ASTER_* 注入项（含授权根/沙箱标记），否则等于把宿主配置交给插件。
 * 插件对副本的写入只会落在副本上（非严格模式静默失败），不会回写真实 process。
 */
function snapshotEnv() {
  const copy = {};
  for (const [key, value] of Object.entries(realProcess.env)) {
    if (!key.startsWith('ASTER_')) copy[key] = value;
  }
  return Object.freeze(copy);
}

let processProxy;
const processSnapshot = Object.freeze({
  pid: realProcess.pid,
  platform: realProcess.platform,
  arch: realProcess.arch,
  versions: Object.freeze({ ...realProcess.versions }),
  env: snapshotEnv(),
  cwd: () => realProcess.cwd(),
  nextTick: (...args) => realProcess.nextTick(...args),
  // B3：真实 process 的 on/once/off 会返回真实 process，可经它拿到 send/channel/permission；
  // 这里统一返回受限代理自身，保持链式可用的同时不泄漏任何原生句柄（@sam）
  on: (...args) => {
    realProcess.on(...args);
    return processProxy;
  },
  once: (...args) => {
    realProcess.once(...args);
    return processProxy;
  },
  off: (...args) => {
    realProcess.off(...args);
    return processProxy;
  },
  exit: (code) => realProcess.exit(code),
  exitCode: realProcess.exitCode ?? 0,
});

/**
 * 空 handler 的 Proxy：所有反射 trap 都直接落在冻结快照上。
 * 这样 get 必然返回目标自身值（满足 Proxy invariant），ownKeys 与描述符天然一致，
 * 不再手写白名单导致"返回集合多于目标键"的 TypeError（B1/B2 修复）。
 * 副作用是 exitCode 只反映 worker 启动时的快照值、写入无效——插件不该依赖它驱动进程状态。
 */
processProxy = new Proxy(processSnapshot, {});

globalThis.process = processProxy;

// ---------------------------------------------------------------------------
// 2) IPC：所有文件 IO 一律 broker → main，禁止 native fallback（D-13）
// ---------------------------------------------------------------------------

let nextRequestId = 1;
const pending = new Map();

/** 在途代理调用计数：invoke 返回前要等在途调用落定，避免"没 await 就成功"的假成功 */
let inFlightOps = 0;
const idleWatchers = [];

function beginOp() {
  inFlightOps += 1;
}

function endOp() {
  if (inFlightOps === 0) return;
  inFlightOps -= 1;
  if (inFlightOps === 0) {
    for (const watcher of idleWatchers.splice(0)) watcher();
  }
}

/** 等待在途代理调用归零；预算到期也放行，避免后台长流把 invoke 卡死 */
async function settlePendingOps(budgetMs) {
  if (inFlightOps === 0) return;
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, budgetMs);
    idleWatchers.push(finish);
  });
}

function callMain(message) {
  const id = nextRequestId++;
  beginOp();
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    realProcess.send({ ...message, id }, (error) => {
      if (error !== null && error !== undefined) {
        pending.delete(id);
        reject(new Error('IPC 通道不可用'));
      }
    });
  }).finally(endOp);
}

realProcess.on('message', (message) => {
  if (message === null || typeof message !== 'object') return;
  if (message.type === 'fs-response') {
    const entry = pending.get(message.id);
    if (entry === undefined) return;
    pending.delete(message.id);
    if (message.ok === true) entry.resolve(message.data);
    else {
      const error = new Error(message.message ?? '文件操作被拒绝');
      error.code = message.code ?? 'ASTER-MKT-FILE-NOT-GRANTED';
      entry.reject(error);
    }
    return;
  }
  if (message.type === 'invoke') {
    void runInvoke(message);
    return;
  }
  if (message.type === 'cancel') {
    // M1 的取消由 main 侧 SIGKILL 兜底；这里只标记，不尝试中断同步循环
    return;
  }
});

/** 代理面拒绝复用已登记错误码，不自造新码 */
const PROHIBIT_CODE = 'ASTER-MKT-FILE-NOT-GRANTED';

/**
 * 代理面每次拒绝/成功都要让 main 落一条 market.file.read：worker 只上报事实，事件由 main 生成。
 * 用 send 的 fire-and-forget：不等待回包，避免把审计拖进 IPC 往返。
 */
function reportAudit(result, op, bytes, reason) {
  try {
    realProcess.send({
      type: 'fsAudit',
      invokeId: currentInvokeId ?? '',
      result,
      op: String(op).slice(0, 64),
      bytes,
      reason,
    });
  } catch {
    // 通道已断：拒绝仍然生效（抛错/error 事件），invoke 失败路径会兜底留痕
  }
}

function prohibitError(op, reason) {
  const error = new Error(`插件文件操作被拒绝：${op}（${reason}）`);
  error.code = PROHIBIT_CODE;
  error.detail = { entry: `fs-${reason}`, attempted: op };
  return error;
}

/**
 * 同步 API：抛可识别错误 + prohibit 审计。
 * 取舍依据：child_process 通道不接受 SharedArrayBuffer（实测 "could not be cloned"），
 * 无法用 Atomics 同步桥；也不改主进程 IPC 协议，因此统一显式拒绝而不是"方法不存在"。
 */
function syncUnsupported(op) {
  reportAudit('deny', op, 0, 'syncApiUnsupported');
  throw prohibitError(op, 'syncApiUnsupported');
}

/** 异步写操作：返回拒绝的 Promise + prohibit 审计（失败必须以 reject 表达） */
function asyncDenied(op) {
  return () => {
    reportAudit('deny', op, 0, 'writeDenied');
    return Promise.reject(prohibitError(op, 'writeDenied'));
  };
}

/** 同步方法统一包装：调用即抛错并审计 */
function syncDenied(name) {
  return () => syncUnsupported(name);
}

/** 每次方法调用时解析当前 invokeId：插件模块缓存跨 invoke 复用，代理不得绑定构造时的 id（B4） */
function currentInvokeKey() {
  if (currentInvokeId === null) throw violation('invoke-context', '调用上下文已失效');
  return currentInvokeId;
}

/** 流式分帧大小：spec/47 §3.4.6 要求解析库按 ≤1MB 分帧读 inputs/** */
const STREAM_CHUNK_BYTES = 1024 * 1024;

/**
 * 真 Readable：每次 _read 向 main 取 1MB 窗口，越权/撤销/超大一律 destroy(error)，
 * 不以"静默截断"或"假成功对象"收尾（spec/47 §3.4.6）。
 */
function makeReadStream(filePath, options) {
  const opts = options !== null && typeof options === 'object' ? options : {};
  const start = Number.isInteger(opts.start) && opts.start > 0 ? opts.start : 0;
  const end = Number.isInteger(opts.end) && opts.end >= 0 ? opts.end : null;
  let offset = start;
  let pumping = false;
  let done = false;
  // 流创建即绑定 invoke：invoke 结束后 worker 可能接着跑新 invoke，
  // 若每次 _read 都读全局 currentInvokeId，旧流的迟到请求会被记到新 invoke 上，
  // 审计 reason 退化成 fileNotGranted（验收条件 3 的根因）。绑定后不再跟随全局。
  let ownerInvokeId = null;
  let ownerError = null;
  try {
    ownerInvokeId = currentInvokeKey();
  } catch (error) {
    ownerError = error;
  }
  const stream = new Readable({
    read() {
      if (pumping || done) return;
      if (ownerError !== null) {
        done = true;
        stream.destroy(ownerError);
        return;
      }
      pumping = true;
      const want =
        end === null ? STREAM_CHUNK_BYTES : Math.min(STREAM_CHUNK_BYTES, end - offset + 1);
      if (want <= 0) {
        done = true;
        pumping = false;
        stream.push(null);
        return;
      }
      callMain({
        type: 'fs',
        op: 'read',
        via: 'createReadStream',
        invokeId: ownerInvokeId,
        path: String(filePath),
        offset,
        length: want,
      })
        .then((data) => {
          pumping = false;
          const chunk = Buffer.from(data.base64, 'base64');
          if (chunk.byteLength === 0) {
            done = true;
            stream.push(null);
            return;
          }
          offset += chunk.byteLength;
          stream.push(chunk);
          // 短读即到达末尾（或命中 end 边界），本轮主动收尾
          if (chunk.byteLength < want) {
            done = true;
            stream.push(null);
          }
        })
        .catch((error) => {
          pumping = false;
          done = true;
          stream.destroy(error);
        });
    },
  });
  stream.path = String(filePath);
  const encoding = encodingOf(opts);
  if (encoding !== null && !Buffer.isEncoding(encoding)) {
    // 不认识的 encoding 显式拒绝，避免"流能用但用不对"
    reportAudit('deny', 'createReadStream', 0, 'invalidEncoding');
    realProcess.nextTick(() =>
      stream.destroy(prohibitError('createReadStream', 'invalidEncoding')),
    );
    return stream;
  }
  if (encoding !== null) {
    // 交给 StringDecoder 处理跨帧的多字节字符边界（1MB 分帧不会截断中文）
    stream.setEncoding(encoding);
  }
  // 与原生 fs 一致：创建即开始握手（首个 _read），未消费也能在越权时异步报错，
  // 避免"创建了但没人读"被当成成功
  realProcess.nextTick(() => {
    if (!stream.destroyed) stream.read(0);
  });
  return stream;
}

/** 写流：同样是"真流"，但每次写都会以 error 结束（M1 未开放写） */
function makeWriteStream() {
  reportAudit('deny', 'createWriteStream', 0, 'writeDenied');
  const stream = new Writable({
    write(_chunk, _encoding, callback) {
      callback(prohibitError('createWriteStream', 'writeDenied'));
    },
  });
  // 即使调用方不写数据，也在下个 tick 明确失败，不给"看起来正常"的对象
  realProcess.nextTick(() => stream.destroy(prohibitError('createWriteStream', 'writeDenied')));
  return stream;
}

/** 解析 fs 选项里的 encoding（字符串或 {encoding}），未指定返回 null */
function encodingOf(options) {
  if (typeof options === 'string') return options;
  if (options !== null && typeof options === 'object' && typeof options.encoding === 'string') {
    return options.encoding;
  }
  return null;
}

/** 不认识的 encoding 必须显式拒绝 + 审计，不能悄悄返回 Buffer */
function decodeBytes(buffer, encoding, op) {
  if (encoding === null) return buffer;
  if (!Buffer.isEncoding(encoding)) {
    reportAudit('deny', op, 0, 'invalidEncoding');
    throw prohibitError(op, 'invalidEncoding');
  }
  return buffer.toString(encoding);
}

/**
 * 兼容回调式调用：fs.readFile(path, [options], cb) 必须 err-first 回填 cb。
 * 不允许"Promise 成功但 callback 静默不触发"（xlsx/docx 等解析库大量使用回调式）。
 */
function withCallback(operation) {
  return (...args) => {
    const callback = typeof args[args.length - 1] === 'function' ? args.pop() : null;
    let promise;
    try {
      promise = Promise.resolve(operation(...args));
    } catch (error) {
      promise = Promise.reject(error);
    }
    if (callback === null) return promise;
    promise.then(
      (value) => callback(null, value),
      (error) => callback(error),
    );
    return undefined;
  };
}

/** 所有读取都带一次性的 invokeId；main 侧按 invoke 重算授权与审计 */
function makeFsProxy() {
  const rawReadFile = (filePath, options) =>
    callMain({
      type: 'fs',
      op: 'readFile',
      invokeId: currentInvokeKey(),
      path: String(filePath),
    }).then((data) =>
      decodeBytes(Buffer.from(data.base64, 'base64'), encodingOf(options), 'readFile'),
    );
  const rawStat = (filePath) =>
    callMain({ type: 'fs', op: 'stat', invokeId: currentInvokeKey(), path: String(filePath) });
  const rawLstat = (filePath) =>
    callMain({ type: 'fs', op: 'lstat', invokeId: currentInvokeKey(), path: String(filePath) });
  const rawReaddir = (dirPath) =>
    callMain({ type: 'fs', op: 'readdir', invokeId: currentInvokeKey(), path: String(dirPath) });
  const rawRealpath = (filePath) =>
    callMain({ type: 'fs', op: 'realpath', invokeId: currentInvokeKey(), path: String(filePath) });

  // 顶层方法同时支持 promise 与回调两种形态（回调式必须真的回填，不能静默不触发）
  const readFile = withCallback(rawReadFile);
  const stat = withCallback(rawStat);
  const lstat = withCallback(rawLstat);
  const readdir = withCallback(rawReaddir);
  const realpath = withCallback(rawRealpath);

  // 注意：existsSync 是"白名单判断"，不是"存在性判断"。
  // 只有与本 invoke 已下发的 ctx.input.*.relPath 逐字相同的字符串才返回 true；
  // 不做 normalize（'./inputs/...' 会判 false）、不 stat、不反映实时状态（快照被删后仍为 true）。
  // 命中留 ok 行，越界返回 false 并留 deny 行 —— 方向上安全，但绝不能当 fs.existsSync 使用。
  const existsSync = (filePath) => {
    if (currentAuthorized.has(String(filePath))) {
      reportAudit('ok', 'existsSync', 0, 'ok');
      return true;
    }
    reportAudit('deny', 'existsSync', 0, 'fileNotGranted');
    return false;
  };

  const writeDenied = {
    writeFile: asyncDenied('writeFile'),
    appendFile: asyncDenied('appendFile'),
    mkdir: asyncDenied('mkdir'),
    unlink: asyncDenied('unlink'),
    rmdir: asyncDenied('rmdir'),
    rm: asyncDenied('rm'),
    rename: asyncDenied('rename'),
    copyFile: asyncDenied('copyFile'),
    truncate: asyncDenied('truncate'),
    chmod: asyncDenied('chmod'),
    chown: asyncDenied('chown'),
    utimes: asyncDenied('utimes'),
    access: asyncDenied('access'),
    open: asyncDenied('open'),
  };

  // promises 形态只给 promise 语义（原生 fs.promises 也没有回调）
  const promises = Object.freeze({
    readFile: rawReadFile,
    stat: rawStat,
    lstat: rawLstat,
    readdir: rawReaddir,
    realpath: rawRealpath,
    ...writeDenied,
  });

  const target = Object.freeze({
    readFile,
    stat,
    lstat,
    readdir,
    realpath,
    existsSync,
    createReadStream: makeReadStream,
    createWriteStream: makeWriteStream,
    // 同步 API 全量显式拒绝（读的不支持、写的禁止），逐个登记避免"方法不存在"的无声拒绝
    readFileSync: syncDenied('readFileSync'),
    readdirSync: syncDenied('readdirSync'),
    statSync: syncDenied('statSync'),
    lstatSync: syncDenied('lstatSync'),
    realpathSync: syncDenied('realpathSync'),
    openSync: syncDenied('openSync'),
    readSync: syncDenied('readSync'),
    closeSync: syncDenied('closeSync'),
    opendirSync: syncDenied('opendirSync'),
    accessSync: syncDenied('accessSync'),
    readlinkSync: syncDenied('readlinkSync'),
    statfsSync: syncDenied('statfsSync'),
    writeFileSync: syncDenied('writeFileSync'),
    appendFileSync: syncDenied('appendFileSync'),
    mkdirSync: syncDenied('mkdirSync'),
    mkdtempSync: syncDenied('mkdtempSync'),
    unlinkSync: syncDenied('unlinkSync'),
    rmdirSync: syncDenied('rmdirSync'),
    rmSync: syncDenied('rmSync'),
    renameSync: syncDenied('renameSync'),
    copyFileSync: syncDenied('copyFileSync'),
    truncateSync: syncDenied('truncateSync'),
    chmodSync: syncDenied('chmodSync'),
    chownSync: syncDenied('chownSync'),
    utimesSync: syncDenied('utimesSync'),
    futimesSync: syncDenied('futimesSync'),
    writeSync: syncDenied('writeSync'),
    writevSync: syncDenied('writevSync'),
    readvSync: syncDenied('readvSync'),
    fsyncSync: syncDenied('fsyncSync'),
    fdatasyncSync: syncDenied('fdatasyncSync'),
    symlinkSync: syncDenied('symlinkSync'),
    linkSync: syncDenied('linkSync'),
    ...writeDenied,
    promises,
    // 常量表是纯数字，不构成文件能力
    constants: Object.freeze({ ...realFs.constants }),
  });

  return new Proxy(target, {
    get(object, property) {
      if (property === 'then' || property === 'catch' || property === 'finally') return undefined;
      // 未登记方法：显式抛错 + prohibit 审计，绝不返回 undefined（否则插件看到的是"方法不存在"）
      if (typeof property === 'string' && !(property in object)) {
        return () => syncUnsupported(property);
      }
      return Reflect.get(object, property);
    },
  });
}

/** worker 自身的 bootstrap 读取（入口文件、manifest 校验）用真 fs；插件永远拿不到 */
let currentInvokeId = null;
/** 本 invoke 已授权的 relPath：仅用于 existsSync 这类无法回主进程的同步判定 */
let currentAuthorized = new Set();

// ---------------------------------------------------------------------------
// 3) 网络面摘除：worker 内不存在任何直连出网能力（v1 安全审查 B-1）
// ---------------------------------------------------------------------------

/**
 * 需要摘除的全局网络入口。Node 22 的 fetch/WebSocket 是 globalThis 上的**数据属性**
 * （实测 writable+configurable=true），调用它们不经过 require/import，因此第 4 节的模块
 * 白名单对它们完全无效——B-1 实测：与宿主同形的 execArgv 下 `typeof fetch === 'function'`
 * 且真实拿到 `status=200`。EventSource / XMLHttpRequest 在本机 Node 22.23.2 本就不存在，
 * 列进来只为"升级到存在它们的版本时仍然关闭"，不假装它们当前可被绕过。
 */
const NETWORK_GLOBALS = ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest'];

/**
 * 网络/新 realm 类内置模块。默认路径已被"非白名单内置模块一律拒绝"覆盖，单列一张表有两个理由：
 * 审计里要能一眼看出"这是出网越权"而不是泛化的 builtin；以及万一 PURE_BUILTINS 被误加进
 * http/net，这条边界仍然独立成立。worker_threads / child_process 在这里出现的理由是
 * "新 realm 会带着未被摘除的 fetch 重生"，属于同一条网络边界的组成部分。
 */
const NETWORK_BUILTINS = new Set([
  'net',
  'tls',
  'http',
  'https',
  'http2',
  'dgram',
  'dns',
  'child_process',
  'worker_threads',
  'cluster',
  'wasi',
]);

/** 非内置但专司网络的客户端库：插件在 lib 内自带一份同样拒绝（更早、更明确的拒绝点） */
const NETWORK_PACKAGES = new Set(['undici']);

/**
 * 网络尝试留痕：复用既有的单向审计通道（fsAudit），**不新增 worker→main 协议**。
 * op 形如 `net-global:fetch:read`，main 侧按 `net-` 前缀把它分流到
 * market.plugin.violation 而不是 market.file.read（见 host.ts onWorkerAudit）。
 */
function reportNetworkAttempt(entry, name, kind) {
  reportAudit('deny', `${entry}:${name}:${kind}`, 0, 'networkDenied');
}

/**
 * 把网络入口换成"读取即抛越权"的不可配置访问器。为什么不按最小修复建议直接 `delete`：
 * 1. delete 之后属性重新可写，插件一句 `globalThis.fetch = myImpl` 就把边界恢复了；
 *    configurable:false 实测让 delete / 赋值 / 重新 defineProperty 全部失效（严格模式抛、
 *    非严格模式静默失败），同 realm 内**不可恢复**；
 * 2. getter 抛 violation 让"试图用网络"这一步就落审计，插件即使把异常吞掉也抹不掉记录，
 *    与代理面 syncApiUnsupported 的"拒绝必留痕"同一口径。
 * 已知代价（如实写明）：对 fetch 做无保护特征探测（`typeof fetch`、`globalThis.fetch && ...`）
 * 的第三方库会 fail closed 并留下越权行。在"本进程不存在网络能力"的前提下，
 * 这比"静默返回 undefined 让库以为网络可用"更可审计，也更安全。
 */
function lockNetworkGlobal(name) {
  try {
    Object.defineProperty(globalThis, name, {
      configurable: false,
      enumerable: true,
      get() {
        reportNetworkAttempt('net-global', name, 'read');
        throw violation('net-global', name);
      },
      set() {
        reportNetworkAttempt('net-global', name, 'write');
        throw violation('net-global', name);
      },
    });
  } catch {
    return false;
  }
  // 回读自证只查描述符，不触发 getter：避免启动期产生一条假的越权审计
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  return (
    descriptor !== undefined &&
    descriptor.configurable === false &&
    typeof descriptor.get === 'function'
  );
}

const networkGlobalsLocked = NETWORK_GLOBALS.every((name) => lockNetworkGlobal(name));

/**
 * 启动期边界自证。上面这层只在**同一 realm**内成立：跨 realm（子进程 / worker 线程 / 原生
 * addon）会拿到一个全新的 globalThis，fetch 又回来了，那一层只能靠 Node permission model 兜。
 * 实测本机 Node 22.23.2 的两个坑，决定了这里能做什么、不能做什么：
 *   1. `process.permission` 只有 has()，grant/deny 与 --allow-permission-modification 都不存在
 *      → 无法在运行期收紧，只能校验；
 *   2. has('ChildProcess') 在加了 --allow-child-process 之后**仍返回 false**（实测）→ 查询 API
 *      不可信；而"真去 spawn 一次"作为探针本身就会产生副作用（漂移时我们已经起了进程）。
 * 因此自证取"声明式 + 无副作用"的口径：本进程必须带 --permission 启动（fs/child/native 闸门
 * 全部依赖它），且宿主 execArgv 里不得出现会打开新 realm 的 --allow-child-process /
 * --allow-worker / --allow-addons / --allow-wasi（实测 fork 子进程能如实读到自己被传的 flags）。
 * 任一不成立即判定"边界可被新 realm 绕过"：不发送 ready，直接拒绝启动本 worker，
 * 宿主收敛为启动失败，第三方代码一行都不会被执行（fail closed，不带假边界继续跑）。
 * 这一层被 permission flags 的实际行为兜住：无 --allow-worker 时 new Worker() 与
 * child_process.spawnSync 均实测抛 ERR_ACCESS_DENIED（见本模块的回归用例）。
 */
const REALM_ENABLING_FLAGS = [
  '--allow-child-process',
  '--allow-worker',
  '--allow-addons',
  '--allow-wasi',
];

function realmBoundaryHolds() {
  if (realProcess.permission === null || realProcess.permission === undefined) return false;
  const flags = Array.isArray(realProcess.execArgv) ? realProcess.execArgv : [];
  if (!flags.includes('--permission')) return false;
  return !flags.some((flag) => REALM_ENABLING_FLAGS.includes(flag));
}

if (!networkGlobalsLocked || !realmBoundaryHolds()) {
  throw new Error('插件沙箱网络边界无法建立，拒绝启动');
}

/**
 * 为什么这里只是"拒绝"而没有一条 brokered network 通路：本包的既有能力代理只覆盖文件读取
 * （type:'fs' → handleFsRequest → 按 invoke 授权集合 + 放行根判定），清单契约里也没有
 * permissions 字段（manifest.ts PluginManifestSchema 无该项）。**新增网络能力属于跨进程
 * 协议 + 插件权限模型，按 AGENTS.md §9.3 必须先立 ADR**，不得在一次安全修复里顺手发明协议。
 * 因此本轮口径固定为"worker 内无网络"：插件要出网只能等 brokered capability 落地并由主进程
 * 按内网白名单（apps/desktop 侧 egress 策略）判定；在此之前任何出网尝试都是越权且必然留痕。
 */

// ---------------------------------------------------------------------------
// 4) 模块拦截：CJS + ESM 动态 import 共用同一张 normalize 表
// ---------------------------------------------------------------------------

const originalLoad = Module._load;

Module._load = function guardedLoad(request, parent, isMain) {
  const normalized = normalize(request);
  if (NETWORK_BUILTINS.has(normalized) || NETWORK_PACKAGES.has(normalized)) {
    // 网络模块走独立 entry 名（net-module）：出网越权必须能在审计里被单独统计（B-1）
    reportNetworkAttempt('net-module', normalized, 'require');
    throw violation('net-module', request);
  }
  if (FS_MODULES.has(normalized)) {
    // 每次 require('fs') 都返回新代理；方法内部再取当前 invokeId，缓存也不会失效
    return makeFsProxy();
  }
  if (normalized === 'process') {
    return processProxy;
  }
  if (Module.isBuiltin(request)) {
    if (PURE_BUILTINS.has(normalized)) return originalLoad.call(this, request, parent, isMain);
    throw violation('builtin', request);
  }
  // 非内置模块：相对/绝对路径加载保留（受 permission model 的 lib 读放行约束）
  if (
    normalized.startsWith('data:') ||
    normalized.startsWith('http:') ||
    normalized.startsWith('https:')
  ) {
    throw violation('url-import', request);
  }
  return originalLoad.call(this, request, parent, isMain);
};

/** ESM 钩子：resolve 把 fs 族指向内联代理模块，其余按同一张表判定 */
const FS_PROXY_URL = 'aster-fs:proxy';
const FS_PROXY_SOURCE = 'module.exports = globalThis.__ASTER_FS_PROXY__;\n';

globalThis.__ASTER_FS_PROXY__ = null;

/**
 * 显式 `file:` 导入：realpath 必须落在 lib 根内才放行（47 §3.4.3.1 第 10 行）。
 * 解析失败、拿不到 lib 根、越界一律拒绝，不做任何猜测。
 */
function resolveTrustedFileUrl(specifier, context, nextResolve) {
  if (LIB_ROOT === null) throw violation('url-import', 'file:');
  let realPath;
  try {
    realPath = realFs.realpathSync(fileURLToPath(specifier));
  } catch {
    throw violation('url-import', 'file:');
  }
  if (realPath !== LIB_ROOT && !realPath.startsWith(LIB_ROOT + nodePath.sep)) {
    throw violation('url-import', 'file:');
  }
  return nextResolve(specifier, context);
}

if (typeof Module.registerHooks === 'function') {
  Module.registerHooks({
    resolve(specifier, context, nextResolve) {
      const normalized = normalize(specifier);
      if (NETWORK_BUILTINS.has(normalized) || NETWORK_PACKAGES.has(normalized)) {
        // 与 CJS 同一张网络表：动态 import 不得成为绕过摘除的第二条路
        reportNetworkAttempt('net-module', normalized, 'import');
        throw violation('net-module', specifier);
      }
      if (FS_MODULES.has(normalized)) {
        return { url: FS_PROXY_URL, shortCircuit: true };
      }
      if (Module.isBuiltin(specifier)) {
        if (PURE_BUILTINS.has(normalized)) return nextResolve(specifier, context);
        throw violation('dynamic-import', specifier);
      }
      if (specifier.startsWith('data:')) throw violation('url-import', 'data:');
      // 47 §3.4.3.1 第 10 行：file: 仅放行 lib/** 内的已安装模块，越界拒绝
      if (specifier.startsWith('file:')) {
        return resolveTrustedFileUrl(specifier, context, nextResolve);
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === FS_PROXY_URL) {
        return { format: 'commonjs', source: FS_PROXY_SOURCE, shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });
}

/**
 * B5：注册完守卫后移除注册入口，插件无法再追加钩子覆盖它（已注册的钩子不受影响）。
 * 与 loadPlugin 的受限包装构成双重防护：即使某条路径泄漏了 Module 类，也拿不到注册能力。
 */
for (const name of ['registerHooks', 'register']) {
  try {
    delete Module[name];
  } catch {
    // 只读/不可配置属性：忽略，前面那层已挡住主要路径
  }
}

// ---------------------------------------------------------------------------
// 5) 调用循环：一次性初始化插件入口，之后复用模块缓存（D-09 池化）
// ---------------------------------------------------------------------------

function send(message) {
  return new Promise((resolve, reject) => {
    realProcess.send(message, (error) => {
      if (error !== null && error !== undefined) reject(error);
      else resolve();
    });
  });
}

/**
 * 入口在 lib 内，bootstrap 用真 fs 读；插件代码拿不到该引用。
 * 用受限包装代替 module._compile：不把真实 Module 实例交给插件，
 * 从而阻断 module.constructor → Module.registerHooks / _cache 这类内部句柄（B5 修复）。
 * 相对依赖解析仍走同一张拦截表（Module._load 已被替换）。
 */
function loadPlugin(entryPath) {
  const resolved = nodePath.resolve(entryPath);
  const source = realFs.readFileSync(resolved, 'utf8');
  const dirname = nodePath.dirname(resolved);
  const parent = {
    id: resolved,
    filename: resolved,
    paths: Module._nodeModulePaths(dirname),
    children: [],
    loaded: false,
    exports: {},
  };
  const pluginRequire = (request) => Module._load(request, parent, false);
  pluginRequire.resolve = (request) => Module._resolveFilename(request, parent, false);
  const pluginModule = {
    id: resolved,
    filename: resolved,
    path: dirname,
    paths: parent.paths,
    exports: {},
    require: pluginRequire,
  };
  globalThis.__ASTER_FS_PROXY__ = makeFsProxy();
  const factory = new Function('exports', 'require', 'module', '__filename', '__dirname', source);
  factory(pluginModule.exports, pluginRequire, pluginModule, resolved, dirname);
  return pluginModule.exports;
}

const pluginCache = new Map();

async function runInvoke(message) {
  const { invokeId, entryPath, payload } = message;
  currentInvokeId = invokeId;
  currentAuthorized = new Set(
    Array.isArray(message.authorizedRelPaths) ? message.authorizedRelPaths : [],
  );
  globalThis.__ASTER_FS_PROXY__ = makeFsProxy();
  try {
    let exported = pluginCache.get(entryPath);
    if (exported === undefined) {
      exported = loadPlugin(entryPath);
      pluginCache.set(entryPath, exported);
    }
    const invoke = typeof exported === 'function' ? exported : exported?.default;
    if (typeof invoke !== 'function') {
      throw violation('entry', 'entry 未导出函数');
    }
    const ctx = buildCtx(payload);
    const result = await invoke(ctx);
    // 先让在途代理调用落定 + 未处理拒绝浮出：没 await 的越权调用必须让 invoke 失败，
    // 不能因为"值看起来正常"被当成成功（代理面与审计面一致性）
    await settlePendingOps(200);
    await new Promise((resolve) => setImmediate(resolve));
    // 序列化在子进程内完成：getter/thenable 只会在插件自己的 realm 中执行，
    // main 侧只接收纯 JSON，不调用插件提供的任何函数（47 §3.4.4）
    await send({ type: 'result', id: invokeId, result: JSON.stringify(result ?? null) });
  } catch (error) {
    // detail 只在越权拦截时存在（entry/attempted），供 main 落 market.plugin.violation 审计
    const detail =
      error !== null && typeof error === 'object' && typeof error.detail === 'object'
        ? error.detail
        : undefined;
    await send({
      type: 'error',
      id: invokeId,
      code: typeof error?.code === 'string' ? error.code : VIOLATION_CODE,
      message: String(error?.message ?? error).slice(0, 300),
      detail,
    });
  } finally {
    // 授权集合不跨 invoke 复用：invoke 结束后 existsSync 不得再命中旧集合
    currentAuthorized = new Set();
  }
}

/** ctx.fs：只给入参读取入口；relPath 由 main 侧按当前 invoke 授权集合校验（spec/47 §3.4.6） */
function makeCtxFs() {
  const read = (relPath, options) =>
    callMain({
      type: 'fs',
      op: 'read',
      invokeId: currentInvokeKey(),
      path: String(relPath),
      offset: options?.offset,
      length: options?.length,
    }).then((data) => Buffer.from(data.base64, 'base64'));
  const readFile = (relPath) =>
    callMain({
      type: 'fs',
      op: 'readFile',
      invokeId: currentInvokeKey(),
      path: String(relPath),
    }).then((data) => Buffer.from(data.base64, 'base64'));
  return Object.freeze({ read, readFile });
}

/** ctx 只含 JSON 数据与受控函数；任何对象都在子进程这一侧，不再是宿主引用 */
function buildCtx(payload) {
  return {
    packageId: payload.packageId,
    version: payload.version,
    commandId: payload.commandId,
    input: payload.input,
    fs: makeCtxFs(),
  };
}

realProcess.on('uncaughtException', (error) => {
  void send({
    type: 'error',
    id: currentInvokeId ?? 'worker',
    code: VIOLATION_CODE,
    message: `插件进程异常：${String(error?.message ?? error).slice(0, 200)}`,
  });
});

// 未 await 的代理调用（写操作/流）以 unhandled rejection 表达失败：必须让 invoke 失败而不是 ok
realProcess.on('unhandledRejection', (reason) => {
  const error = reason instanceof Error ? reason : new Error(String(reason));
  void send({
    type: 'error',
    id: currentInvokeId ?? 'worker',
    code: typeof error.code === 'string' ? error.code : VIOLATION_CODE,
    message: `插件未处理的拒绝：${String(error.message).slice(0, 200)}`,
    detail: typeof error.detail === 'object' ? error.detail : undefined,
  });
});

void send({ type: 'ready' });

/**
 * 插件子进程沙箱入口（M1）。
 *
 * 设计依据：docs/spec/47 §3.4.3.1 方案 A（v0.10，7f1c045）。
 * 三层：受限全局（process 代理 / require 拦截 / ESM 钩子）+ Node Permission Model
 * 静态放行 + 默认拒绝与 IPC 审计。**这不是 OS 级沙箱**：permission model 官方定位
 * 是安全带，不对抗恶意代码；真正的边界在兄弟进程，不在本文件的 JS 补丁上。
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

/** 快照只放数据与无能力方法；不含任何原生句柄 */
const processSnapshot = Object.freeze({
  pid: realProcess.pid,
  platform: realProcess.platform,
  arch: realProcess.arch,
  versions: Object.freeze({ ...realProcess.versions }),
  env: Object.freeze({ ...realProcess.env }),
  cwd: () => realProcess.cwd(),
  nextTick: (...args) => realProcess.nextTick(...args),
  on: (...args) => realProcess.on(...args),
  once: (...args) => realProcess.once(...args),
  off: (...args) => realProcess.off(...args),
  exit: (code) => realProcess.exit(code),
});

/** 白名单成员以访问器形式经代理转发；危险键在所有 trap 中都不可见 */
const PROCESS_WHITELIST = new Set([
  'pid',
  'platform',
  'arch',
  'versions',
  'env',
  'cwd',
  'nextTick',
  'on',
  'once',
  'off',
  'exit',
  'exitCode',
]);

const processProxy = new Proxy(processSnapshot, {
  get(target, key) {
    if (typeof key !== 'string' || !PROCESS_WHITELIST.has(key)) return undefined;
    if (key === 'exitCode') return realProcess.exitCode;
    if (key === 'env') return realProcess.env;
    return Reflect.get(target, key);
  },
  set(target, key, value) {
    if (typeof key === 'string' && (key === 'exitCode' || key === 'env')) {
      realProcess[key] = value;
      return true;
    }
    return false;
  },
  has(target, key) {
    return typeof key === 'string' && PROCESS_WHITELIST.has(key);
  },
  ownKeys() {
    return [...PROCESS_WHITELIST];
  },
  getOwnPropertyDescriptor(target, key) {
    if (typeof key !== 'string' || !PROCESS_WHITELIST.has(key)) return undefined;
    return { configurable: true, enumerable: true, value: this.get(target, key) };
  },
});

globalThis.process = processProxy;

// ---------------------------------------------------------------------------
// 2) IPC：所有文件 IO 一律 broker → main，禁止 native fallback（D-13）
// ---------------------------------------------------------------------------

let nextRequestId = 1;
const pending = new Map();

function callMain(message) {
  const id = nextRequestId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    realProcess.send({ ...message, id }, (error) => {
      if (error !== null && error !== undefined) {
        pending.delete(id);
        reject(new Error('IPC 通道不可用'));
      }
    });
  });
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

/** fs 代理方法白名单：未列出的方法一律 undefined（避免 Node 新增 API 自动获得能力） */
function denyWrite(name) {
  return () => Promise.reject(violation('fs-method', name));
}

/** 所有读取都带一次性的 invokeId；main 侧按 invoke 重算授权与审计 */
function makeFsProxy(invokeId) {
  const readFile = (filePath) =>
    callMain({ type: 'fs', op: 'readFile', invokeId, path: String(filePath) }).then((data) =>
      Buffer.from(data.base64, 'base64'),
    );
  const stat = (filePath) => callMain({ type: 'fs', op: 'stat', invokeId, path: String(filePath) });
  const lstat = (filePath) =>
    callMain({ type: 'fs', op: 'lstat', invokeId, path: String(filePath) });
  const readdir = (dirPath) =>
    callMain({ type: 'fs', op: 'readdir', invokeId, path: String(dirPath) });
  const realpath = (filePath) =>
    callMain({ type: 'fs', op: 'realpath', invokeId, path: String(filePath) });
  const deny = denyWrite('fs-method');
  const proxy = Object.freeze({
    readFile,
    stat,
    lstat,
    readdir,
    realpath,
    writeFile: deny,
    appendFile: deny,
    mkdir: deny,
    unlink: deny,
    open: deny,
    createReadStream: deny,
    createWriteStream: deny,
    promises: Object.freeze({ readFile, stat, lstat, readdir, realpath }),
  });
  return proxy;
}

/** worker 自身的 bootstrap 读取（入口文件、manifest 校验）用真 fs；插件永远拿不到 */
let currentInvokeId = null;

// ---------------------------------------------------------------------------
// 3) 模块拦截：CJS + ESM 动态 import 共用同一张 normalize 表
// ---------------------------------------------------------------------------

const originalLoad = Module._load;

Module._load = function guardedLoad(request, parent, isMain) {
  const normalized = normalize(request);
  if (FS_MODULES.has(normalized)) {
    return makeFsProxy(currentInvokeId);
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

// ---------------------------------------------------------------------------
// 4) 调用循环：一次性初始化插件入口，之后复用模块缓存（D-09 池化）
// ---------------------------------------------------------------------------

function send(message) {
  return new Promise((resolve, reject) => {
    realProcess.send(message, (error) => {
      if (error !== null && error !== undefined) reject(error);
      else resolve();
    });
  });
}

/** 入口在 lib 内，bootstrap 用真 fs 读；插件代码拿不到该引用 */
function loadPlugin(entryPath) {
  const resolved = nodePath.resolve(entryPath);
  const source = realFs.readFileSync(resolved, 'utf8');
  const module = new Module(resolved, undefined);
  module.filename = resolved;
  module.paths = Module._nodeModulePaths(nodePath.dirname(resolved));
  globalThis.__ASTER_FS_PROXY__ = makeFsProxy(currentInvokeId);
  // 标准 CJS 编译：内部 require 会走上面的 _load 守卫，不存在未拦截窗口
  module._compile(source, resolved);
  return module.exports;
}

const pluginCache = new Map();

async function runInvoke(message) {
  const { invokeId, entryPath, payload } = message;
  currentInvokeId = invokeId;
  globalThis.__ASTER_FS_PROXY__ = makeFsProxy(invokeId);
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
    const ctx = buildCtx(payload, invokeId);
    const result = await invoke(ctx);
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
  }
}

/** ctx 只含 JSON 数据与两个受控函数；任何对象都在子进程这一侧，不再是宿主引用 */
function buildCtx(payload, invokeId) {
  return {
    packageId: payload.packageId,
    version: payload.version,
    commandId: payload.commandId,
    input: payload.input,
    readFile: (filePath) =>
      callMain({ type: 'fs', op: 'snapshot', invokeId, path: String(filePath) }),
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

void send({ type: 'ready' });

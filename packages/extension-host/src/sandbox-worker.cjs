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

/** 每次方法调用时解析当前 invokeId：插件模块缓存跨 invoke 复用，代理不得绑定构造时的 id（B4） */
function currentInvokeKey() {
  if (currentInvokeId === null) throw violation('invoke-context', '调用上下文已失效');
  return currentInvokeId;
}

/** 所有读取都带一次性的 invokeId；main 侧按 invoke 重算授权与审计 */
function makeFsProxy() {
  const readFile = (filePath) =>
    callMain({
      type: 'fs',
      op: 'readFile',
      invokeId: currentInvokeKey(),
      path: String(filePath),
    }).then((data) => Buffer.from(data.base64, 'base64'));
  const stat = (filePath) =>
    callMain({ type: 'fs', op: 'stat', invokeId: currentInvokeKey(), path: String(filePath) });
  const lstat = (filePath) =>
    callMain({ type: 'fs', op: 'lstat', invokeId: currentInvokeKey(), path: String(filePath) });
  const readdir = (dirPath) =>
    callMain({ type: 'fs', op: 'readdir', invokeId: currentInvokeKey(), path: String(dirPath) });
  const realpath = (filePath) =>
    callMain({ type: 'fs', op: 'realpath', invokeId: currentInvokeKey(), path: String(filePath) });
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

void send({ type: 'ready' });

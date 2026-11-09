/**
 * dev-only 取证入口（不属于产品代码，仅被 esbuild 打包后由 drivers 使用）。
 *
 * 目的：在不修改任何产品源码的前提下，把桌面主进程的产品装配面
 * （createTaskToolRuntime / CheckpointStore / openWorkspace）暴露给
 * reports/exit/artifacts 下的一次性驱动脚本，用于真实进程执行 E2/E3/E4 出口条件取证。
 *
 * 作者：Sam（@sam）
 */
// dev-only 取证装配面：必须直达产品模块的真实内部实现，不能改走包入口重新导出，
// 否则取证对象与产品运行对象不是同一份代码，证据失去意义。
/* eslint-disable no-restricted-imports */
export { createTaskToolRuntime } from '../../../apps/desktop/src/main/host/agent-tools.js';
export { expandFileRefs } from '../../../apps/desktop/src/main/host/file-ref-expander.js';
export { CheckpointStore } from '../../../packages/agent-runtime/src/checkpoint/store.js';
export { openWorkspace } from '../../../packages/workspace-fs/src/workspace.js';
export { readFileTool } from '../../../packages/agent-runtime/src/tools/read-file.js';
export {
  createChainedJsonlAuditSink,
  appendChainedJsonl,
  verifyAuditFile,
  exportAuditBundle,
} from '../../../apps/desktop/src/main/audit/local-audit.js';

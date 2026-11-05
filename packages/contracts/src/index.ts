/**
 * 契约包入口。应用侧只允许从这里导入（ESLint 禁止深路径）。
 *
 * 作者：Sam（@sam）
 */
export * from './errors.js';
export * from './events.js';
export * from './result.js';
export * from './ids.js';
export * from './tool-descriptor-policy.js';
export * from './ipc/channel.js';
export * from './ipc/app.js';
export * from './ipc/agent.js';
export * from './ipc/agent-ping-schema.js';
export * from './ipc/auth.js';
export * from './ipc/account.js';
export * from './ipc/host.js';
export * from './ipc/product.js';
export * from './ipc/task-view.js';
export * from './ipc/terminal.js';
export * from './ipc/preview.js';
export * from './ipc/market.js';
export * from './ipc/skills.js';
export * from './ipc/update.js';
export * from './ipc/automation.js';
export * from './ipc/registry.js';
export * from './ipc/public-api.js';
export * from './agent-protocol.js';
export * from './admin-base.js';
export * from './admin-catalog.js';
export * from './admin-updates.js';
export * from './admin-api.js';
// HKY：命令与键位注册表、冲突检测与配置导出（spec/22 §6、PRD F-HKY-01/02/03；TC-HKY-03-A）
export * from './commands/index.js';

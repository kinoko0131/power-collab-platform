/**
 * 命令与键位契约的包内聚合入口（判据 1：契约层唯一来源）。
 * 应用侧仍只从 `@aster/contracts` 根入口导入，本文件不对外暴露深路径。
 *
 * 作者：Sam（@sam）
 */
export * from './command-registry.js';
export * from './key-chord.js';
export * from './keybinding-schema.js';
export * from './default-keybindings.js';
export * from './conflict-detection.js';
export * from './conflict-resolution.js';
export * from './registry-integrity.js';
export * from './config-export.js';

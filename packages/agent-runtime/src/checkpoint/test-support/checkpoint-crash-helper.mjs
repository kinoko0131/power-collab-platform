/**
 * dev-only：只在独立子进程拦截真实文件系统边界，不复制产品的原子写算法。
 * 作者：Sam（@sam）
 */
import fs from 'node:fs/promises';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { basename, dirname } from 'node:path';

const [target, stage] = process.argv.slice(2);
const stages = ['partial-write', 'before-rename', 'after-rename'];
if (!target || !stages.includes(stage) || !process.send) process.exit(2);

// Node 22.15 去除类型不会解析源码中的 .js 引用；只补源码扩展名，不替换产品模块。
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error.code !== 'ERR_MODULE_NOT_FOUND' || !specifier.endsWith('.js')) throw error;
      return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
    }
  },
});

async function pauseAt(material) {
  // 只有真实写入/rename 已到达该边界才握手；IPC 保持进程存活，等待父进程 SIGKILL。
  await new Promise((resolve, reject) => {
    process.once('message', resolve);
    process.send({ stage, material: basename(material) }, (error) => {
      if (error) reject(error);
    });
  });
}

const realOpen = fs.open;
fs.open = async (...args) => {
  const handle = await realOpen(...args);
  if (stage !== 'partial-write' || args[1] !== 'w' || dirname(args[0]) !== dirname(target)) {
    return handle;
  }
  const realWriteFile = handle.writeFile.bind(handle);
  handle.writeFile = async (data) => {
    // 故障注入只完成真实 FileHandle 写入的一部分；路径选择、快照与原子提交仍由产品决定。
    await realWriteFile(data.subarray(0, 31));
    await handle.datasync();
    await pauseAt(args[0]);
  };
  return handle;
};

const realRename = fs.rename;
fs.rename = async (source, destination) => {
  if (destination === target && stage === 'before-rename') await pauseAt(source);
  await realRename(source, destination);
  if (destination === target && stage === 'after-rename') await pauseAt(destination);
};
syncBuiltinESMExports();

const { atomicWriteFile } = await import('../../fs/io.ts');
await atomicWriteFile(target, Buffer.from(`${'B'.repeat(200_000)}\n`));
// 未到达握手就返回应当让父测试失败，不能误认为完成了一次崩溃注入。
process.exit(3);

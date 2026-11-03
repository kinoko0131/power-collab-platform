/* global module */
/**
 * M1 hello-world 插件入口。
 * 文件入参只暴露 relPath；正文必须经 ctx.fs.readFile 向宿主 broker 读取（spec/47 §3.4.6）。
 * 返回 tail 便于 E2E 断言「读到的是全文而不是前 512B」。
 * 作者：Sam（@sam）
 */
module.exports = async function invoke(ctx) {
  const file = ctx.input && ctx.input.file;
  if (!file || typeof file.relPath !== 'string') {
    throw new Error('file 入参缺失');
  }
  const content = await ctx.fs.readFile(file.relPath);
  const bytes = content.byteLength;
  return {
    greeting: `hello from ${ctx.packageId}`,
    commandId: ctx.commandId,
    bytes,
    preview: content.subarray(0, 120).toString('utf8'),
    tail: content.subarray(Math.max(0, bytes - 200)).toString('utf8'),
  };
};

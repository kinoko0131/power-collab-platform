/* global module */
/**
 * M1 hello-world 插件入口。
 * 只依赖宿主注入的 ctx.readFile：文件读取、快照与审计都发生在宿主侧。
 * 作者：Sam（@sam）
 */
module.exports = async function invoke(ctx) {
  const file = ctx.input && ctx.input.file;
  if (!file || !file.path) {
    throw new Error('file 入参缺失');
  }
  const snapshot = await ctx.readFile(file.path);
  return {
    greeting: `hello from ${ctx.packageId}`,
    commandId: ctx.commandId,
    sha256: snapshot.sha256,
    bytes: snapshot.bytes,
    preview: snapshot.preview.slice(0, 120),
  };
};

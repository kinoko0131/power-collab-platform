/**
 * 设置模块错误：以稳定错误码暴露给主进程，UI 依赖错误码而不是文案。
 *
 * 作者：Sam（@sam）
 */
export class SettingsError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'SettingsError';
  }
}

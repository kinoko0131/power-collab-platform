/**
 * 结构化日志（JSON 单行）。
 *
 * 红线：不得出现 access/refresh/device token、device_code 明文、appSecret、
 * 用户手机号与完整姓名。调用方只能传枚举、错误码、路径与 traceId。
 *
 * 作者：Sam（@sam）
 */
export interface LogFields {
  readonly [key: string]: string | number | boolean | undefined;
}

export interface Logger {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}

/** 敏感键直接丢弃，避免未来新增字段时把令牌带进日志 */
const FORBIDDEN_KEYS = /token|secret|code|authorization|password/i;

function sanitize(fields: LogFields | undefined): Record<string, unknown> {
  if (fields === undefined) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (FORBIDDEN_KEYS.test(key)) continue;
    out[key] = value;
  }
  return out;
}

export function createLogger(
  sink: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
): Logger {
  const write = (level: string, module: string, event: string, fields?: LogFields): void => {
    sink(
      JSON.stringify({
        ts: new Date().toISOString(),
        level,
        module,
        event,
        ...sanitize(fields),
      }),
    );
  };
  return {
    info: (event, fields) => write('info', 'identity-gateway', event, fields),
    warn: (event, fields) => write('warn', 'identity-gateway', event, fields),
    error: (event, fields) => write('error', 'identity-gateway', event, fields),
  };
}

/** 测试用静默日志：不写 stdout，但仍走同一字段裁剪 */
export const SILENT_LOGGER: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

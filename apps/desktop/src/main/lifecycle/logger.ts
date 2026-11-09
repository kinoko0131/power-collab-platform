/**
 * 主进程结构化日志（spec/11 §5.2）。
 * 只允许登记字段进入日志，并强制脱敏绝对路径，避免把用户目录或密钥写进证据包。
 *
 * 作者：Sam（@sam）
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type LogFieldValue = string | number | boolean;
export type LogFields = Readonly<Record<string, LogFieldValue>>;

/** 字段白名单：新增日志字段必须先在这里登记，未登记字段会被丢弃 */
const ALLOWED_LOG_FIELDS: ReadonlySet<string> = new Set([
  'channel',
  'result',
  'code',
  'durationMs',
  'restarts',
  'pid',
  'agentState',
  'windowState',
  'width',
  'height',
  'maximized',
  'count',
  'reason',
  // 生效的企业策略版本：标量标识，不含取值内容，用于启动期复核"这台机器受哪份策略治理"
  'policyVersion',
  // 回调端点实际取值（K3 固定端口/覆盖地址上线日志）
  'redirectUri',
  // 设备码登录的网关基址（生产唯一登录入口）
  'gatewayBaseUrl',
  // 登录核对码：可记录，不含任何 device_code 派生信息
  'userCode',
  // 验证页地址：公开 URL，可记录
  'verificationUri',
]);

const LEVEL_WEIGHT: Readonly<Record<LogLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

/** 命中即替换，覆盖 POSIX 绝对路径与 Windows 盘符路径 */
const ABSOLUTE_PATH_PATTERN =
  /(^|[\s"'(=])((?:\/Users\/|\/home\/|\/private\/|\/var\/|[A-Za-z]:\\)[^\s"')]*)/g;

export function redactString(value: string): string {
  return value.replace(
    ABSOLUTE_PATH_PATTERN,
    (_match, prefix: string) => `${prefix}<redacted-path>`,
  );
}

export interface Logger {
  debug(event: string, fields?: LogFields, traceId?: string): void;
  info(event: string, fields?: LogFields, traceId?: string): void;
  warn(event: string, fields?: LogFields, traceId?: string): void;
  error(event: string, fields?: LogFields, traceId?: string): void;
}

export interface LoggerOptions {
  readonly module: string;
  readonly level?: LogLevel;
  /** 默认写 stdout；测试可注入收集器 */
  readonly sink?: (line: string) => void;
  readonly now?: () => string;
}

function filterFields(fields: LogFields | undefined): Record<string, LogFieldValue> | undefined {
  if (!fields) {
    return undefined;
  }
  const filtered: Record<string, LogFieldValue> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!ALLOWED_LOG_FIELDS.has(key)) {
      continue;
    }
    filtered[key] = typeof value === 'string' ? redactString(value) : value;
  }
  return Object.keys(filtered).length > 0 ? filtered : undefined;
}

export function createLogger(options: LoggerOptions): Logger {
  const minimumWeight = LEVEL_WEIGHT[options.level ?? 'info'];
  const now = options.now ?? (() => new Date().toISOString());
  const sink =
    options.sink ??
    ((line: string): void => {
      process.stdout.write(`${line}\n`);
    });

  const emit = (level: LogLevel, event: string, fields?: LogFields, traceId?: string): void => {
    if (LEVEL_WEIGHT[level] < minimumWeight) {
      return;
    }
    const record = {
      ts: now(),
      level,
      module: options.module,
      event,
      ...(traceId ? { traceId } : {}),
      ...(filterFields(fields) ? { fields: filterFields(fields) } : {}),
    };
    sink(JSON.stringify(record));
  };

  return {
    debug: (event, fields, traceId) => emit('debug', event, fields, traceId),
    info: (event, fields, traceId) => emit('info', event, fields, traceId),
    warn: (event, fields, traceId) => emit('warn', event, fields, traceId),
    error: (event, fields, traceId) => emit('error', event, fields, traceId),
  };
}

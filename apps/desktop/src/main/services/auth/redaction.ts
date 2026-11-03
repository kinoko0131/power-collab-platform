/**
 * 认证脱敏出口：规则实现收敛到 `services/shared/redaction.ts`，
 * 本文件只保留 auth 事件类型适配；日志/异常/诊断包与 M3 使用同一份规则。
 *
 * 作者：Sam（@sam）
 */
import { redactLogEvent } from '../shared/redaction.js';

export interface AuthLogEvent {
  readonly level: 'debug' | 'info' | 'warn' | 'error';
  readonly event: string;
  readonly message: string;
  readonly traceId?: string;
  readonly fields?: Readonly<Record<string, string | number | boolean>>;
}

export interface AuthLogger {
  log(event: AuthLogEvent): void;
}

export {
  containsAnySecret,
  redactDeep,
  redactSecrets,
  redactText,
} from '../shared/redaction.js';

/** 日志出口：交给采集器前强制脱敏 */
export function createRedactingLogger(logger: AuthLogger): AuthLogger {
  return {
    log(event: AuthLogEvent): void {
      logger.log(redactLogEvent(event));
    },
  };
}

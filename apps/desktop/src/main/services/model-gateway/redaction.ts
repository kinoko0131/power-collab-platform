/**
 * 模型网关脱敏出口：规则实现收敛到 `services/shared/redaction.ts`，
 * 本文件仅保留 Gateway 专属的事件类型适配，避免 M3 调用方改动。
 *
 * 作者：Sam（@sam）
 */
import type { GatewayLoggerPort, GatewayLogEvent } from './types.js';
import { redactLogEvent } from '../shared/redaction.js';

export {
  containsAnySecret,
  redactDeep,
  redactSecrets,
  redactText,
} from '../shared/redaction.js';

/** 日志出口：交给采集器前强制脱敏 */
export function createRedactingLogger(logger: GatewayLoggerPort): GatewayLoggerPort {
  return {
    log(event: GatewayLogEvent): void {
      logger.log(redactLogEvent(event));
    },
  };
}

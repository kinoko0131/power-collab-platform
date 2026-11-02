/**
 * 主进程结构化日志单测（spec/11 §5.2）。
 * 覆盖：字段白名单、绝对路径脱敏、traceId 关联、级别过滤与可解析的单行 JSON。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';

import { createLogger, type LogLevel, type Logger } from './logger.js';

const FIXED_TS = '2026-11-03T00:00:00.000Z';
const VALID_TRACE_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

interface ParsedLogRecord {
  readonly ts: unknown;
  readonly level: unknown;
  readonly module: unknown;
  readonly event: unknown;
  readonly traceId: unknown;
  readonly fields: unknown;
}

function readField(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  return Reflect.get(value, key);
}

function parseLogLine(line: string): ParsedLogRecord {
  const parsed: unknown = JSON.parse(line);
  return {
    ts: readField(parsed, 'ts'),
    level: readField(parsed, 'level'),
    module: readField(parsed, 'module'),
    event: readField(parsed, 'event'),
    traceId: readField(parsed, 'traceId'),
    fields: readField(parsed, 'fields'),
  };
}

function firstLine(lines: readonly string[]): string {
  const line = lines[0];
  if (line === undefined) {
    throw new Error('期望至少输出一行日志');
  }
  return line;
}

function createCapturedLogger(level: LogLevel = 'info'): {
  readonly lines: string[];
  readonly logger: Logger;
} {
  const lines: string[] = [];
  const logger = createLogger({
    module: 'test-module',
    level,
    sink: (line): void => {
      lines.push(line);
    },
    now: () => FIXED_TS,
  });
  return { lines, logger };
}

describe('createLogger', () => {
  it('丢弃未登记字段，只保留白名单字段', () => {
    const { lines, logger } = createCapturedLogger();
    logger.info('log.test', {
      secret: 'top-secret-value',
      filePath: 'opaque-value',
      channel: 'aster.v1.app.health',
    });

    expect(lines).toHaveLength(1);
    const record = parseLogLine(firstLine(lines));
    expect(record.fields).toEqual({ channel: 'aster.v1.app.health' });
    expect(firstLine(lines)).not.toContain('top-secret-value');
    expect(firstLine(lines)).not.toContain('filePath');
  });

  it('把绝对路径替换为 <redacted-path>', () => {
    const { lines, logger } = createCapturedLogger();
    logger.warn('log.path', { reason: '/Users/secret/project/a.ts' });

    const line = firstLine(lines);
    expect(parseLogLine(line).fields).toEqual({ reason: '<redacted-path>' });
    expect(line).not.toContain('/Users/secret');
  });

  it('写入 traceId，输出为可解析的单行 JSON，ts 来自注入时钟', () => {
    const { lines, logger } = createCapturedLogger();
    logger.info('log.trace', { channel: 'aster.v1.agent.ping' }, VALID_TRACE_ID);

    const line = firstLine(lines);
    expect(line).not.toContain('\n');
    const record = parseLogLine(line);
    expect(record.ts).toBe(FIXED_TS);
    expect(record.level).toBe('info');
    expect(record.module).toBe('test-module');
    expect(record.event).toBe('log.trace');
    expect(record.traceId).toBe(VALID_TRACE_ID);
    expect(record.fields).toEqual({ channel: 'aster.v1.agent.ping' });
  });

  it('level=warn 过滤 debug 与 info，仅放行 warn', () => {
    const { lines, logger } = createCapturedLogger('warn');

    logger.debug('log.debug');
    logger.info('log.info');
    expect(lines).toHaveLength(0);

    logger.warn('log.warn', { channel: 'aster.v1.app.getVersion' });
    expect(lines).toHaveLength(1);
    expect(parseLogLine(firstLine(lines)).level).toBe('warn');
  });
});

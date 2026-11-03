/**
 * 工具调用参数拼接器（spec/14 §5.2）。
 *
 * 上游以 JSON 片段流式下发 arguments，必须等参数完整后才能解析；
 * 严禁按分片直接 `JSON.parse`（这是最常见的兼容性误区）。
 * 解析失败或缺少函数名 → `ASTER-MODEL-TOOL-ARGS-INVALID`，且不得登记为成功工具调用。
 *
 * 作者：Sam（@sam）
 */
import { contextError } from './errors.js';
import type { GatewayEvent, ParseContext, ToolCall } from './types.js';

export interface ToolCallChunk {
  index: number;
  id?: string;
  name?: string;
  argsDelta?: string;
}

interface Entry {
  id: string;
  name: string;
  args: string;
}

export class ToolCallAggregator {
  private readonly entries = new Map<number, Entry>();

  constructor(private readonly ctx: ParseContext) {}

  /** 汇总并返回可立即转发的事件（只含增量，不含解析后的参数） */
  feed(chunk: ToolCallChunk): GatewayEvent[] {
    const existing = this.entries.get(chunk.index);
    if (existing === undefined) {
      const entry: Entry = {
        id: chunk.id ?? `call_${chunk.index}`,
        name: chunk.name ?? '',
        args: '',
      };
      if (chunk.argsDelta !== undefined) entry.args += chunk.argsDelta;
      this.entries.set(chunk.index, entry);
    } else {
      if (chunk.id !== undefined) existing.id = chunk.id;
      if (chunk.name !== undefined) existing.name = chunk.name;
      if (chunk.argsDelta !== undefined) existing.args += chunk.argsDelta;
    }
    const event: GatewayEvent = {
      type: 'gateway.tool_call_delta',
      requestId: this.ctx.requestId,
      index: chunk.index,
    };
    if (chunk.id !== undefined) event.id = chunk.id;
    if (chunk.name !== undefined) event.name = chunk.name;
    if (chunk.argsDelta !== undefined) event.argsDelta = chunk.argsDelta;
    return [event];
  }

  get size(): number {
    return this.entries.size;
  }

  /** 终态：解析全部参数并产出 tool_call_done；任何不合格项整体失败 */
  finalize(): GatewayEvent[] {
    const events: GatewayEvent[] = [];
    for (const [index, entry] of this.entries) {
      if (entry.name === '') {
        throw contextError(
          'ASTER-MODEL-TOOL-ARGS-INVALID',
          `工具调用 #${index} 缺少函数名`,
          this.ctx,
        );
      }
      const parsed = this.parseArguments(index, entry.args);
      const call: ToolCall = { id: entry.id, name: entry.name, arguments: parsed };
      events.push({ type: 'gateway.tool_call_done', requestId: this.ctx.requestId, call });
    }
    return events;
  }

  private parseArguments(index: number, raw: string): Record<string, unknown> {
    if (raw.trim() === '') return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw contextError(
        'ASTER-MODEL-TOOL-ARGS-INVALID',
        `工具调用 #${index} 的 arguments 不是合法 JSON`,
        this.ctx,
      );
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw contextError(
        'ASTER-MODEL-TOOL-ARGS-INVALID',
        `工具调用 #${index} 的 arguments 必须是 JSON 对象`,
        this.ctx,
      );
    }
    return parsed as Record<string, unknown>;
  }
}

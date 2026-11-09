/**
 * 验收用例 TC-MDL-05-A ｜ F-MDL-05 默认模型与任务路由（spec/34 §3.2，MDL 模块强制 1 条）
 * 判据：每次请求记录实际模型；项目覆盖优先（路由断言）
 * 产物：`<ASTER_ACCEPTANCE_ARTIFACT_DIR ?? 临时目录>/TC-MDL-05-A/TC-MDL-05-A.artifact.json`
 * verifier-ticket：PENDING（实现方不得自签）
 * 范围标记：IN-V1
 *
 * 覆盖说明：路由断言的两个可观测面——
 * 1) 端点未注册/已禁用必须 fail-closed（出网请求数 0）；
 * 2) 「记录实际模型」＝用量记录里的 model 必须等于真正发给上游的 model。
 *    项目覆盖在本网关的唯一入口是请求侧 model 与端点声明 model 不一致；
 *    此时若记录端点声明值而非实际发送值，判据前半与后半同时不成立，用第二条 it() 诚实标红。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { streamChat } from '../../../../apps/desktop/src/main/services/model-gateway/gateway.js';
import {
  captureThrow,
  collectEvents,
  endpointOf,
  harnessOf,
} from '../../../../apps/desktop/src/main/services/model-gateway/test-support.js';
import type { GatewayChatRequest } from '../../../../apps/desktop/src/main/services/model-gateway/types.js';
import { writeArtifact } from '../../_support/acceptance-artifact.js';

function request(endpointId: string, model: string): GatewayChatRequest {
  return {
    requestId: `req_${endpointId}_${model}`.replace(/[^a-z0-9_]/giu, '_'),
    endpointId,
    model,
    messages: [{ role: 'user', content: '只回一个字' }],
    maxOutputTokens: 64,
    metadata: { traceId: 'trace_mdl_05', sessionId: 'sess_mdl_05', purpose: 'chat' },
  };
}

describe('TC-MDL-05-A 默认路由与用量记录的实际模型', () => {
  it('端点声明与请求一致时记录实际模型；未注册端点出网请求数为 0', async () => {
    const harness = harnessOf({ endpoint: endpointOf({ model: 'deepseek-chat' }) });
    const signal = new AbortController().signal;
    await collectEvents(streamChat(harness.deps, request('dep.deepseek', 'deepseek-chat'), signal));
    const sentModel = harness.transport.calls[0]?.['body']?.['model'];
    const recorded = harness.usage[0]?.['model'];

    // fail-closed：未注册端点必须在建立连接之前拒绝（禁止"任意 Base URL 直连"）
    const unknownError = await captureThrow(
      streamChat(harness.deps, request('dep.not-registered', 'deepseek-chat'), signal),
    );
    const disabledError = await captureThrow(
      streamChat(
        harnessOf({ endpoint: endpointOf({ enabled: false }) }).deps,
        request('dep.deepseek', 'deepseek-chat'),
        signal,
      ),
    );

    const artifact = writeArtifact('TC-MDL-05-A', {
      sentModel,
      recorded,
      egressCalls: harness.transport.calls.length,
      unknownCode: (unknownError as { code?: string } | null)?.['code'],
      disabledCode: (disabledError as { code?: string } | null)?.['code'],
    });
    expect(artifact.file, '产物必须真实落盘').toContain('TC-MDL-05-A.artifact.json');

    expect(harness.usage, '每次请求都必须留有用量记录').toHaveLength(1);
    expect(recorded, '用量记录的模型必须等于实际发出的模型').toBe(sentModel);
    expect(unknownError, '未注册端点必须被拒').toMatchObject({ code: 'ASTER-MODEL-ENDPOINT-UNKNOWN' });
    expect(disabledError, '已禁用端点必须被拒').toMatchObject({ code: 'ASTER-MODEL-ENDPOINT-UNKNOWN' });
    // 两次被拒都不允许产生出网调用：harness 里只有第一次成功请求留下 1 次记录
    expect(harness.transport.calls, '被拒请求不得建立连接').toHaveLength(1);
  });

  it('项目覆盖（请求模型 ≠ 端点声明模型）时，记录必须跟随实际发送值', async () => {
    // 端点声明默认模型，请求侧带项目覆盖模型：这是覆盖语义在当前网关里的唯一表达路径
    const harness = harnessOf({ endpoint: endpointOf({ model: 'deepseek-chat' }) });
    await collectEvents(
      streamChat(harness.deps, request('dep.deepseek', 'deepseek-reasoner'), new AbortController().signal),
    );
    const sentModel = harness.transport.calls[0]?.['body']?.['model'];
    const recorded = harness.usage[0]?.['model'];
    writeArtifact('TC-MDL-05-A-override', { sentModel, recorded });
    expect(
      recorded,
      `TC-MDL-05-A｜判据缺口：项目覆盖发出的实际模型是 ${String(sentModel)}，` +
        '但用量记录写回的是端点声明模型（gateway.ts 用 endpoint.model 记录），' +
        '"每次请求记录实际模型/项目覆盖优先"两条同时不成立，需登记欠账',
    ).toBe(sentModel);
  });
});

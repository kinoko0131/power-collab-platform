/**
 * 验收用例 TC-TLM-04-A ｜ F-TLM-04 企业遥测端点（spec/34 §3.2，TLM 模块强制 1 条）
 * 判据：配置后默认端点请求数 0；数据不出企业网（egress 断言）
 * 产物：`<ASTER_ACCEPTANCE_ARTIFACT_DIR ?? 临时目录>/TC-TLM-04-A/TC-TLM-04-A.artifact.json`
 * verifier-ticket：PENDING（实现方不得自签）
 * 范围标记：IN-V1
 *
 * 覆盖说明：packages/telemetry 目前为空目录（上报管道未落地），但「数据不出企业网」的
 * 唯一强制点在出网守卫（endpoint-guard）与网关调用序（先守卫后建连）。因此本用例把判据
 * 落实为可观测的 egress 断言：企业白名单生效时，默认公网端点的 transport 调用数必须为 0，
 * 且重定向不得把数据带出白名单。上报载荷的隐私正则（TC-TLM-02-A）不在本判据内。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import { streamChat } from '../../../../apps/desktop/src/main/services/model-gateway/gateway.js';
import {
  assertRedirectAllowed,
  checkEndpointEgress,
} from '../../../../apps/desktop/src/main/services/model-gateway/endpoint-guard.js';
import {
  collectEvents,
  endpointOf,
  harnessOf,
} from '../../../../apps/desktop/src/main/services/model-gateway/test-support.js';
import type { GatewayChatRequest } from '../../../../apps/desktop/src/main/services/model-gateway/types.js';
import { writeArtifact } from '../../_support/acceptance-artifact.js';

const ENTERPRISE_HOST = 'llm.corp.example';

function request(endpointId: string): GatewayChatRequest {
  return {
    requestId: `req_tlm_${endpointId.replace(/[^a-z0-9]/giu, '_')}`,
    endpointId,
    model: 'corp-llm',
    messages: [{ role: 'user', content: 'internal-only' }],
    maxOutputTokens: 32,
    metadata: { traceId: 'trace_tlm_04', sessionId: 'sess_tlm_04', purpose: 'telemetry' },
  };
}

describe('TC-TLM-04-A 企业端点白名单下的出网断言', () => {
  it('白名单只含企业网时，默认公网端点请求数为 0，企业端点仍可用', async () => {
    const policy = { allowedHosts: [ENTERPRISE_HOST] };

    // 1) 默认公网端点（api.deepseek.com）在企业策略下必须被拒且不得建连
    const publicHarness = harnessOf({ endpoint: endpointOf(), allowedHosts: [ENTERPRISE_HOST] });
    let deniedCode = '';
    try {
      await collectEvents(
        streamChat(publicHarness.deps, request('dep.deepseek'), new AbortController().signal),
      );
    } catch (error) {
      deniedCode = String((error as { code?: string }).code ?? '');
    }

    // 2) 反例防线：同一条策略下企业端点必须真的能发出去，否则「请求数 0」是空断言
    const corpEndpoint = endpointOf({
      id: 'ent.corp',
      provider: 'openai-compatible',
      baseUrl: `https://${ENTERPRISE_HOST}/v1`,
      model: 'corp-llm',
    });
    const corpHarness = harnessOf({ endpoint: corpEndpoint, allowedHosts: [ENTERPRISE_HOST] });
    await collectEvents(streamChat(corpHarness.deps, request('ent.corp'), new AbortController().signal));

    // 3) 重定向不允许把数据带出企业网
    let redirectCode = '';
    try {
      assertRedirectAllowed('https://api.deepseek.com/capture', policy);
    } catch (error) {
      redirectCode = String((error as { code?: string }).code ?? '');
    }

    const offList = checkEndpointEgress(endpointOf(), policy);
    const artifact = writeArtifact('TC-TLM-04-A', {
      deniedCode,
      publicEgressCalls: publicHarness.transport.calls.length,
      corpEgressCalls: corpHarness.transport.calls.length,
      corpUrl: corpHarness.transport.calls[0]?.['url'],
      redirectCode,
      offListCode: offList?.['code'] ?? null,
    });
    expect(artifact.file, '产物必须真实落盘').toContain('TC-TLM-04-A.artifact.json');

    expect(deniedCode, '非白名单端点必须在建连前被拒').toBe('ASTER-MODEL-EGRESS-DENIED');
    expect(publicHarness.transport.calls, '默认公网端点请求数必须为 0').toHaveLength(0);
    expect(corpHarness.transport.calls, '企业端点必须真的可达（防空断言）').toHaveLength(1);
    expect(String(corpHarness.transport.calls[0]?.['url']), '请求必须落在企业网主机').toContain(
      ENTERPRISE_HOST,
    );
    expect(redirectCode, '重定向到白名单外主机必须被拒').toBe('ASTER-MODEL-EGRESS-DENIED');
    expect(offList?.['message'], '拒绝原因必须点名越权主机').toContain('api.deepseek.com');
  });
});

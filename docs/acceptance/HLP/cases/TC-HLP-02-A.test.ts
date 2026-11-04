/**
 * 验收用例 TC-HLP-02-A ｜ F-HLP-02 诊断信息与日志打包（spec/34 §3.2，HLP 模块强制 1 条）
 * 判据：诊断包密钥/令牌/代码正文命中 0
 * 产物：`<ASTER_ACCEPTANCE_ARTIFACT_DIR ?? 临时目录>/TC-HLP-02-A/TC-HLP-02-A.artifact.json`
 * verifier-ticket：PENDING（实现方不得自签）
 * 范围标记：IN-V1
 *
 * 覆盖说明：判据三项拆成两条独立用例——
 * 1) 密钥/令牌：诊断包出口 `createDiagnosticsBundle` 必经 redactDeep，命中数必须为 0（可实现，本用例断言）；
 * 2) 代码正文：现有脱敏只处理凭证模式（sk-/Bearer/键值/长随机串），堆栈里携带的业务源码不会被剥离，
 *    因此这一条以「诚实红」保留，直到脱敏面扩展；不允许把它写成恒真断言。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  createDiagnosticsBundle,
  countPlaintextSecrets,
  type DiagnosticsBundle,
  type DiagnosticsInput,
} from '../../../../apps/desktop/src/main/services/model-gateway/diagnostics.js';
import { buildUsageRecord } from '../../../../apps/desktop/src/main/services/model-gateway/usage.js';
import { writeArtifact } from '../../_support/acceptance-artifact.js';

const API_KEY = 'sk-hlp02a1b2c3d4e5f6';
const KEY_VALUE = 'hlp02plainvalue0123456789abcdef';
// 真实业务源码片段：既不含 sk- 也不是长随机串，用来探测诊断包是否剥离代码正文
const CODE_BODY = 'export const monthlyWage = base * coefficient + overtimeHours * rate;';

function bundleOf(message: string): DiagnosticsBundle {
  const input: DiagnosticsInput = {
    generatedAt: 1_700_000_000_000,
    endpoints: [
      { id: 'dep.deepseek', provider: 'deepseek', model: 'deepseek-chat', host: 'api.deepseek.com', enabled: true },
    ],
    usage: [
      buildUsageRecord({
        requestId: 'req_hlp_02',
        endpointId: 'dep.deepseek',
        provider: 'deepseek',
        model: 'deepseek-chat',
        traceId: 'trace_hlp_02',
        sessionId: 'sess_hlp_02',
        purpose: 'chat',
        startedAt: 1,
        latencyMs: 12,
        attempt: 1,
        status: 'success',
      }),
    ],
    logs: [
      { code: 'gateway.upstream_echo', requestId: 'req_hlp_02', endpointId: 'dep.deepseek', message },
    ],
    secretStorageMode: 'encrypted_file',
    notes: [`Authorization: Bearer ${API_KEY}`],
  };
  return createDiagnosticsBundle(input);
}

describe('TC-HLP-02-A 诊断包出口脱敏', () => {
  it('密钥与令牌在诊断包中命中 0（可外发）', () => {
    const bundle = bundleOf(`上游回显 api_key=${KEY_VALUE} 与 ${API_KEY}`);
    const text = JSON.stringify(bundle);
    // 反例防线：脱敏若整体失效，替换标记不会出现（原文已被上面两条断言抓住）
    const hasRedactedMarker = text.includes('[REDACTED]');
    const artifact = writeArtifact('TC-HLP-02-A', {
      credentialHits: countPlaintextSecrets(bundle, [API_KEY, KEY_VALUE]),
      hasRedactedMarker,
      bundleBytes: text.length,
    });
    expect(artifact.file, '产物必须真实落盘').toContain('TC-HLP-02-A.artifact.json');
    // 判据前半：命中数必须为 0，否则诊断包不允许外发
    expect(countPlaintextSecrets(bundle, [API_KEY, KEY_VALUE]), '诊断包仍含明文密钥').toBe(0);
    expect(text, '诊断包不得原样携带 API Key').not.toContain(API_KEY);
    expect(text, '诊断包不得原样携带键值密钥').not.toContain(KEY_VALUE);
    expect(hasRedactedMarker, '脱敏必须留下替换标记而不是整段丢弃日志').toBe(true);
  });

  it('代码正文必须同样命中 0（当前脱敏面未覆盖堆栈内源码）', () => {
    const bundle = bundleOf(`TypeError at compute (${CODE_BODY})`);
    const text = JSON.stringify(bundle);
    writeArtifact('TC-HLP-02-A-codebody', { codeBodyPresent: text.includes('monthlyWage') });
    expect(
      text,
      'TC-HLP-02-A｜判据缺口：诊断包仍含代码正文（spec/34 §3.2「诊断包密钥/令牌/代码正文命中 0」）——' +
        'redactDeep 只替换凭证模式，未剥离日志里的业务源码，需登记欠账后由实现方补齐正文脱敏',
    ).not.toContain('monthlyWage');
  });
});

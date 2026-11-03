/**
 * 共享脱敏收敛：auth 与 model-gateway 指向同一实现，规则覆盖无前缀密钥且不误伤 uuid/路径/域名。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';

import { redactText as authRedactText } from '../auth/redaction.js';
import { redactText as gatewayRedactText } from '../model-gateway/redaction.js';
import { redactText as sharedRedactText } from './redaction.js';

const OPAQUE = 'Zx9Qw8Er7Ty6Ui5Op4As3Df2';

describe('共享脱敏单一实现', () => {
  it('auth 与 model-gateway 导出的是同一个函数', () => {
    expect(authRedactText).toBe(sharedRedactText);
    expect(gatewayRedactText).toBe(sharedRedactText);
  });

  it('无 sk- 前缀的长随机串被脱敏', () => {
    expect(sharedRedactText(`上游回显 ${OPAQUE}`)).not.toContain(OPAQUE);
  });

  it('uuid、路径、域名不误伤', () => {
    const requestId = '123e4567-e89b-12d3-a456-426614174000';
    const text = `requestId=${requestId} path=/v1/chat/completions host=api.deepseek.com`;
    expect(sharedRedactText(text)).toBe(text);
  });
});

/**
 * 代码正文剥离的判定单元测试：类别判定（是不是语句），不是标识符黑名单。
 *
 * 覆盖 spec/34 §3.2 F-HLP-02「诊断包密钥/令牌/代码正文命中 0」的正文半边：
 * 每组用例都同时断言两件事——正文必须消失、可排障结构必须留下，
 * 防止「整段摇掉 message」这种让用例变绿但让产品变残的实现。
 *
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';

import { stripCodeBodies } from './code-body-guard.js';
import { redactDeep, redactText } from './redaction.js';

/** 同时断言「正文消失 + 结构留下 + 幂等」，避免只测一半 */
function expectStripped(
  input: string,
  bodies: readonly string[],
  structures: readonly string[] = [],
) {
  const once = redactText(input);
  for (const body of bodies) expect(once, `正文残留：${body} ← ${input}`).not.toContain(body);
  for (const structure of structures) expect(once, `结构丢失：${structure}`).toContain(structure);
  expect(redactText(once), `非幂等：${input}`).toBe(once);
}

describe('代码正文剥离：多语言语句形态', () => {
  it('JS/TS 赋值语句体被剥离，错误类型与函数名保留', () => {
    expectStripped(
      'TypeError at compute (export const monthlyWage = base * coefficient + overtimeHours * rate;)',
      ['monthlyWage', 'base * coefficient'],
      ['TypeError at compute (', '[REDACTED]'],
    );
  });

  it('换变量名与换语言（韩文/中文标识符）同样命中', () => {
    expectStripped(
      'TypeError at computePayroll (export const 연봉합계 = 기본급 *系数 + 초과근무 * 단가;)',
      ['연봉합계', '기본급'],
    );
    expectStripped('结算异常 at 薪酬核算 (月度薪酬合计 = 基本工资 * 计薪系数 + 加班工时 * 时薪)', [
      '月度薪酬合计',
      '基本工资',
    ]);
  });

  it('Python/Java/Go/Ruby 语句体被剥离，帧头保留', () => {
    expectStripped(
      'ZeroDivisionError at _calc (def _calc(base, rate): return base / rate + overtime)',
      ['def _calc', 'base / rate + overtime'],
      ['ZeroDivisionError at _calc ('],
    );
    expectStripped(
      'NullPointerException at WageService.calc (public int wageOf(int base, int rate) { return base * rate + bonus; })',
      ['wageOf(int base', 'base * rate + bonus'],
      ['NullPointerException at WageService.calc ('],
    );
    expectStripped(
      'panic: divide by zero (func calcPay(base int, rate int) int { return base * rate })',
      ['func calcPay', 'return base * rate'],
    );
    expectStripped(
      'fatal error at handler (function wageOf($base, $rate) { return $base * $rate + $ot; })',
      ['function wageOf($base', '$base * $rate'],
    );
  });

  it('SQL 与 shell 命令体被剥离，报错前缀与可执行路径保留', () => {
    expectStripped("SELECT emp_name, acct_id FROM hr_payroll WHERE dept_code = '9527';", [
      'emp_name',
      'hr_payroll',
    ]);
    // 取舍：`line 7: <语句>; <语句>` 整体是命令正文，行号随正文一起剥离；
    // 保留下来的是「哪个任务在哪个可执行文件里失败」，仍然可以定位问题。
    expectStripped(
      '备份任务失败 at run (/usr/bin/bash: line 7: export WAGE=${BASE}*113; echo $WAGE)',
      ['export WAGE', 'echo $WAGE'],
      ['/usr/bin/bash', '备份任务失败 at run ('],
    );
  });

  it('压缩语句与短语句不因长度保护漏出', () => {
    expectStripped('minified: a=base*coefficient;b=overtime*rate;if(a>b){console.log(a)}', [
      'a=base*coefficient',
      'console.log(a)',
    ]);
    expectStripped('TypeError at compute (x=1+2;)', ['x=1+2'], ['TypeError at compute (']);
    expectStripped('失败上下文: // 计算口径\nconst total = base * coefficient;\nreturn total', [
      'const total = base * coefficient',
      'return total',
    ]);
  });

  it('无括号无分号的多项算术链同样按正文处理', () => {
    expectStripped('wage computed, base * coefficient + overtimeHours * rate, 已外发', [
      'base * coefficient + overtimeHours',
    ]);
    expectStripped('上游回显异常上下文 total = base * coefficient + overtimeHours * rate', [
      'total = base * coefficient',
    ]);
  });
});

describe('代码正文剥离：正文不在 message 也必须处理', () => {
  it('其它字段值与嵌套结构里的正文同样被剥离', () => {
    expectStripped(
      'detail=UPDATE hr_payroll SET monthly_wage = base * rate WHERE tenant_id = 9527;',
      ['monthly_wage = base * rate', 'hr_payroll'],
    );
    const deep = redactDeep({
      nested: [{ sql: 'DELETE FROM audit_trail WHERE tenant_id = 9527;' }],
    });
    expect(JSON.stringify(deep)).not.toContain('audit_trail');
    expect(JSON.stringify(deep)).toContain('[REDACTED]');
  });

  it('栈帧行内夹源码：帧保留、语句剥离', () => {
    const input =
      'Error: 计算失败\n    at computeWage (/srv/app/payroll.js:12:3)\n    at monthlyWage = base * coefficient + bonus (export const rate = 2;)';
    expectStripped(
      input,
      ['base * coefficient + bonus', 'export const rate = 2'],
      ['at computeWage (/srv/app/payroll.js:12:3)'],
    );
  });
});

describe('代码正文剥离：可排障结构不被摇掉', () => {
  it('常规诊断行（k=v/路径/域名/uuid/错误码/量纲数值）原样保留', () => {
    const text =
      'requestId=123e4567-e89b-12d3-a456-426614174000 path=/v1/chat/completions host=api.deepseek.com code=ASTER-MODEL-RATE latency=42ms attempts=2';
    expect(redactText(text)).toBe(text);
  });

  it('无正文的多行栈帧整体保留（含 Array.forEach 这类成员链帧名）', () => {
    const stack =
      'TypeError: x is not iterable\n    at compute (/srv/app/payroll.js:12:3)\n    at Module._compile (node:internal/modules/cjs/loader:1358:14)\n    at Array.forEach (<anonymous>)';
    expect(redactText(stack)).toBe(stack);
  });

  it('英文与中文运维散文、阈值告警、配置摘要不误判为正文', () => {
    for (const text of [
      'warning: no available worker found for queue (size=20)',
      '告警：CPU 使用率 92% > 阈值 85%（持续 30s），队列积压 120 条',
      'config summary {mode=encrypted_file, retry=3, window=60s}',
      '薪酬口径说明：基本工资 乘以 计薪系数 加上 加班工时 乘以 时薪，含五险一金代扣',
      '用户 9527 的结算请求失败，端点 dep.deepseek 返回 429，已在第 2 次重试后放弃',
      'GET https://api.example.com/v1 返回 429，api_key=[REDACTED]，详见 /var/log/powercollab/main.log',
    ]) {
      expect(redactText(text), `误伤：${text}`).toBe(text);
    }
  });

  it('凭证与正文同一条消息时两者都处理，且标记不被二次吞掉', () => {
    const out = redactText('sk-live-abcdef1234567899 计算口径 wage = base * coefficient');
    expect(out).not.toContain('sk-live-abcdef1234567899');
    expect(out).not.toContain('base * coefficient');
    expect(out).toContain('[REDACTED]');
  });
});

describe('代码正文剥离：括号内的配置映射体（YAML flow mapping / JSON 对象字面量）', () => {
  it('业务配置值被剥离，报错前缀与标记形态保留', () => {
    expectStripped(
      'bad config (payroll: {base: 30000, bonusRate: 0.25})',
      ['base: 30000', 'bonusRate: 0.25', 'payroll: {', '30000'],
      ['bad config (', '[REDACTED]'],
    );
  });

  it('判的是结构而不是键名黑名单：换字段名、换中文键名同样命中', () => {
    expectStripped('cfg invalid (salaryPlan: {monthlyBase: 30000, bonusRate: 0.25})', [
      'monthlyBase',
      'bonusRate',
    ]);
    expectStripped('配置解析失败 (薪酬方案: {月度基数: 30000, 奖金系数: 0.25})', [
      '月度基数',
      '奖金系数',
      '薪酬方案',
    ]);
  });

  it('JSON 数组体内的业务字段被剥离，帧前缀保留', () => {
    expectStripped(
      'rules rejected ([{"name":"baseWage","value":30000},{"name":"bonusRate","value":0.25}])',
      ['baseWage', 'bonusRate', '30000'],
      ['rules rejected ([', '[REDACTED]'],
    );
  });

  it('逗号后换行的映射体同样命中（YAML 折行写法）', () => {
    expectStripped('parse error {payroll: {base: 30000,\n bonusRate: 0.25}}', [
      'base: 30000',
      'bonusRate: 0.25',
    ]);
  });

  it('整条消息就是映射体时只剥括号体，不把 message 摇空', () => {
    expectStripped(
      'load profile {tier: gold, quota: 200}',
      ['tier: gold', 'quota: 200'],
      ['load profile {', '[REDACTED]'],
    );
    expectStripped(
      'alert fired {rule: cpu_high, threshold: 92}',
      ['cpu_high', 'threshold: 92'],
      ['alert fired {'],
    );
  });

  it('带冒号的散文、logfmt 摘要与时间范围不误伤（逐字保留）', () => {
    for (const text of [
      'gateway upstream latency p95 = 812ms over 4311 requests',
      'tried 3 attempts before giving up on endpoint dep.deepseek',
      'Reason: timeout after 30s',
      'Host: db.internal',
      'Note: see spec/34',
      'sync aborted (reason: connection refused, retry: 3, host: hr-svc.internal)',
      'config summary {mode=encrypted_file, retry=3, window=60s}',
      'window (12:30, 13:45) skipped',
      'sync started (tenant: payroll)',
      'error at boot (see: docs/spec, ref: v1.2) continues',
      'endpoint cfg (retries: 3, timeout: 30s) applied',
    ]) {
      expect(redactText(text), `误伤：${text}`).toBe(text);
    }
  });

  it('已知边界：值含空白的映射体与括号外裸写形态保持不剥（放宽即误伤同形散文）', () => {
    for (const text of [
      'bad config (payroll: {note: salary policy v2, rate: 0.25})',
      'resolved settings payroll: 30000, bonusRate: 0.25 in payload',
    ]) {
      expect(redactText(text), `边界外误剥：${text}`).toBe(text);
    }
  });
});

describe('stripCodeBodies 单元行为', () => {
  it('无语法标点的文本走快路径原样返回', () => {
    expect(stripCodeBodies('模型请求完成 降级存储 加密')).toBe('模型请求完成 降级存储 加密');
  });

  it('空串与纯空白不抛错', () => {
    expect(stripCodeBodies('')).toBe('');
    expect(stripCodeBodies('   \n  ')).toBe('   \n  ');
  });

  it('正文标记带原长度，重复调用结果不变', () => {
    const input = 'TypeError at compute (const wage = base * rate);';
    const once = stripCodeBodies(input);
    expect(once).toMatch(/\[REDACTED\]\(code \d+\)/u);
    expect(stripCodeBodies(once)).toBe(once);
  });
});

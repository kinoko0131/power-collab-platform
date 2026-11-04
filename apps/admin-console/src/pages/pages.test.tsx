/**
 * 页面组件测试（SSR 渲染）。
 * 目的：验证关键页面的核心内容、98 格矩阵与禁用词约束，不引入 jsdom 依赖。
 * 作者：Sam（@sam）
 */
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AuditPage as AuditPageData, Session } from '../api/types';
import { MockAdminApi } from '../api/mock/mockApi';
import { PERMISSION_MATRIX } from '../domain/permissions';
import { ToastProvider } from '../components/Toast';
import { WorkbenchView } from './WorkbenchPage';
import { MembersView } from './MembersPage';
import { PermissionMatrixView } from './PermissionMatrixPage';
import { PackageMarketView } from './PackageMarketPage';
import { AuditView, type AuditFilters } from './AuditPage';
import { TemplatesView } from './TemplatesPage';

const FORBIDDEN = ['额度', '积分', '余额', '用量上限'];

const EMPTY_FILTERS: AuditFilters = { from: '', to: '', actorId: '', action: '', result: '' };

let api: MockAdminApi;
let session: Session;

beforeAll(async () => {
  api = new MockAdminApi();
  session = await api.getSession();
});

function html(node: React.ReactNode): string {
  return renderToString(<ToastProvider>{node}</ToastProvider>);
}

describe('P0/P1 治理页面', () => {
  it('工作台展示身份、组织与布尔许可，且无额度类表述', async () => {
    const pending = (await api.listEntitlementRequests()).filter(
      (item) => item.status === 'pending',
    );
    const members = await api.listMembers({ limit: 100 });
    const audit = await api.listAudit({ limit: 100 });
    const text = html(
      <WorkbenchView data={{ session, pending, memberTotal: members.total, audit: audit.items }} />,
    );
    expect(text).toContain('工作台');
    expect(text).toContain('布尔许可');
    expect(text).toContain('已允许许可');
    for (const word of FORBIDDEN) expect(text).not.toContain(word);
  });

  it('成员页具备真实角色调整写入口（E6），不出现启用/停用按钮', async () => {
    const members = await api.listMembers({ limit: 100 });
    const departments = await api.getDepartments();
    const text = html(
      <MembersView
        members={members.items}
        total={members.total}
        departments={departments}
        filters={{ q: '', deptId: '', role: '', status: '' }}
        onFilters={() => undefined}
        onReload={() => undefined}
        onAssignRoles={async () => {
          throw new Error('SSR 测试不触发写调用');
        }}
      />,
    );
    expect(text).toContain('成员与角色');
    expect(text).toContain('角色调整');
    expect(text).toContain('SCOPE_DENIED');
    expect(text).not.toContain('启用账号');
    expect(text).not.toContain('分配角色');
  });

  it('权限矩阵渲染 98 个可交互格子与 7 个角色名', () => {
    const first = PERMISSION_MATRIX.cells[0];
    if (!first) throw new Error('矩阵为空');
    const text = html(<PermissionMatrixView selected={first} onSelect={() => undefined} />);
    expect(text).toContain('权限矩阵');
    for (const role of PERMISSION_MATRIX.roles) expect(text).toContain(role.name);
    const cellCount = (text.match(/class="matrix-cell"/g) ?? []).length;
    expect(cellCount).toBeGreaterThanOrEqual(98);
  });

  it('插件市场展示版本、签名与可见范围，并具备真实下架写入口', async () => {
    const packages = await api.listPackages({ type: 'plugin', limit: 100 });
    const text = html(
      <PackageMarketView
        type="plugin"
        packages={packages.items}
        total={packages.total}
        query={{ q: '', status: '', category: '' }}
        onQuery={() => undefined}
        onReload={() => undefined}
        onDisable={async () => {
          throw new Error('SSR 测试不触发写调用');
        }}
      />,
    );
    expect(text).toContain('插件市场');
    expect(text).toContain('签名');
    expect(text).toContain('可见范围');
    expect(text).toContain('下架');
    for (const word of FORBIDDEN) expect(text).not.toContain(word);
  });

  it('Skills 市场展示来源字段', async () => {
    const skills = await api.listPackages({ type: 'skill', limit: 100 });
    const text = html(
      <PackageMarketView
        type="skill"
        packages={skills.items}
        total={skills.total}
        query={{ q: '', status: '', category: '' }}
        onQuery={() => undefined}
        onReload={() => undefined}
        onDisable={async () => {
          throw new Error('SSR 测试不触发写调用');
        }}
      />,
    );
    expect(text).toContain('Skills 市场');
    expect(text).toContain('来源');
  });

  it('模板库展示分类、密级与预览入口', async () => {
    const templates = await api.listTemplates();
    const text = html(
      <TemplatesView
        templates={templates}
        query={{ q: '', category: '' }}
        onQuery={() => undefined}
        onReload={() => undefined}
      />,
    );
    expect(text).toContain('国企办公模板库');
    expect(text).toContain('密级');
    expect(text).toContain('预览');
  });

  it('审计页展示哈希链、筛选、导出与真实批注写入口', async () => {
    const page: AuditPageData = await api.listAudit({ limit: 100 });
    const text = html(
      <AuditView
        session={session}
        page={page}
        filters={EMPTY_FILTERS}
        applied={EMPTY_FILTERS}
        onFilters={() => undefined}
        onApply={() => undefined}
        onReset={() => undefined}
        onReload={() => undefined}
        onExport={async () => ({ filename: 'x.csv', rowCount: 0, traceId: 'tr-x', csv: '' })}
        onAddNote={async () => ({ ok: true, eventId: 'AUD-test' })}
      />,
    );
    expect(text).toContain('审计日志');
    expect(text).toContain('哈希链');
    expect(text).toContain('导出');
    expect(text).toContain('记录批注');
    expect(text).not.toContain('演练：篡改');
    for (const word of FORBIDDEN) expect(text).not.toContain(word);
  });
});

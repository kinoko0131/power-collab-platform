// @vitest-environment jsdom
/**
 * 页面容器交互用例（N-01 补测 + E6 写路径）。
 * 覆盖：许可审批（通过/拒绝/503 回滚/空态/错误态）、成员筛选、审计筛选与导出、
 * 市场与模板、工作台、登录页与外壳路由守卫；
 * E6：成员角色调整 / 市场下架 / 审计批注三处真实写入口（与 httpApi 同形状，服务端为准）。
 * 作者：Sam（@sam）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AdminApiContext } from '../api/context';
import { MockAdminApi, MockApiError } from '../api/mock/mockApi';
import type { AdminApi } from '../api/types';
import { ToastProvider } from '../components/Toast';
import { App } from '../App';
import { LoginPage } from './LoginPage';
import { EntitlementsPage } from './EntitlementsPage';
import { MembersPage } from './MembersPage';
import { AuditPage } from './AuditPage';
import { PackageMarketPage } from './PackageMarketPage';
import { TemplatesPage } from './TemplatesPage';
import { WorkbenchPage } from './WorkbenchPage';

function renderWithApi(node: JSX.Element, api: AdminApi): void {
  render(
    <AdminApiContext.Provider value={api}>
      <ToastProvider>{node}</ToastProvider>
    </AdminApiContext.Provider>,
  );
}

function setHash(hash: string): void {
  window.location.hash = hash;
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

afterEach(() => {
  cleanup();
  window.location.hash = '';
});

describe('许可审批容器', () => {
  let api: MockAdminApi;

  beforeEach(() => {
    api = new MockAdminApi();
  });

  it('其他部门申请可通过并产出生效对象与审计', async () => {
    renderWithApi(<EntitlementsPage />, api);
    await screen.findByText('使用许可审批');
    const row = screen.getByText('李慧').closest('tr');
    if (!row) throw new Error('未找到申请行');
    fireEvent.click(within(row).getByRole('button', { name: '允许' }));

    await screen.findByText('确认允许使用');
    const reason = screen.getByLabelText('操作理由');
    const confirm = screen.getByRole('button', { name: '确认允许' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(reason, { target: { value: '工作确需使用该模型' } });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);

    await screen.findByText(/已生成生效许可/);
    expect(screen.getByText(/生效许可 GRT-/).textContent).toContain('李慧');
    const grants = await api.listGrants();
    expect(grants).toHaveLength(1);
    expect(grants[0]?.scope).toBeTruthy();
    expect(grants[0]?.expiresAt).toBeTruthy();
  });

  it('拒绝同样走二次确认并写入审计', async () => {
    renderWithApi(<EntitlementsPage />, api);
    await screen.findByText('使用许可审批');
    const row = screen.getByText('王建国').closest('tr');
    if (!row) throw new Error('未找到申请行');
    fireEvent.click(within(row).getByRole('button', { name: '拒绝' }));
    await screen.findByText('确认禁止使用');
    fireEvent.change(screen.getByLabelText('操作理由'), {
      target: { value: '岗位职责不需要该终端权限' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认拒绝' }));
    await screen.findByText(/已禁止 王建国 使用/);
    const page = await api.listAudit({ limit: 100 });
    expect(page.items.some((item) => item.action.includes('entitlement'))).toBe(true);
  });

  it('503 回滚：弹窗报错、状态回退且无脏写', async () => {
    renderWithApi(<EntitlementsPage />, api);
    await screen.findByText('使用许可审批');
    const before = await api.listGrants();
    const row = screen.getByText('周敏').closest('tr');
    if (!row) throw new Error('未找到申请行');
    fireEvent.click(within(row).getByRole('button', { name: '允许' }));
    await screen.findByText('确认允许使用');
    fireEvent.change(screen.getByLabelText('操作理由'), {
      target: { value: '本地 MCP 联调需要' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认允许' }));

    await screen.findByText(/操作已回滚/);
    expect(screen.getAllByText(/审批服务繁忙/).length).toBeGreaterThan(0);
    expect(await api.listGrants()).toHaveLength(before.length);
    const requests = await api.listEntitlementRequests();
    expect(requests.find((item) => item.applicant.name === '周敏')?.status).toBe('pending');
  });

  it('申请人自审被禁用，并给出原因说明', async () => {
    renderWithApi(<EntitlementsPage />, api);
    await screen.findByText('使用许可审批');
    const row = screen.getByText('张启明').closest('tr');
    if (!row) throw new Error('未找到申请行');
    expect((within(row).getByRole('button', { name: '允许' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(row.textContent).toContain('申请人不可自审');
  });

  it('数据未到时只显示加载态，到达后同一帧渲染行，不出现空态中间帧', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const listRequests = api.listEntitlementRequests.bind(api);
    vi.spyOn(api, 'listEntitlementRequests').mockImplementationOnce(async () => {
      await gate;
      return listRequests();
    });

    renderWithApi(<EntitlementsPage />, api);
    // 请求挂起期间只允许加载态，「没有申请」的空态不得提前出现
    expect(screen.getByLabelText('加载中')).toBeTruthy();
    expect(screen.queryByText('当前筛选下没有申请')).toBeNull();
    expect(screen.queryByText('李慧')).toBeNull();

    // 放行后只推进一个微任务批次：行必须在这次提交里出现，且全程没有空态帧
    release();
    await act(async () => {});
    expect(screen.queryByText('当前筛选下没有申请')).toBeNull();
    expect(screen.getByText('李慧')).toBeTruthy();
  });

  it('搜索无结果时给出查看全部与状态筛选的出口', async () => {
    renderWithApi(<EntitlementsPage />, api);
    await screen.findByText('使用许可审批');
    fireEvent.change(screen.getByLabelText('搜索'), { target: { value: '不存在的人' } });
    await screen.findByText('当前筛选下没有申请');
    fireEvent.click(screen.getByRole('button', { name: '查看全部' }));
    expect(screen.getByText('当前筛选下没有申请')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('搜索'), { target: { value: '' } });
    await screen.findByText('李慧');
    fireEvent.change(screen.getByLabelText('状态'), { target: { value: 'denied' } });
    await waitFor(() => expect(screen.getByText('当前筛选下没有申请')).toBeTruthy());
  });

  it('加载失败展示错误态并可重试', async () => {
    vi.spyOn(api, 'listEntitlementRequests').mockRejectedValueOnce(
      new MockApiError('NETWORK', '许可服务不可用', 503, 'tr-1'),
    );
    renderWithApi(<EntitlementsPage />, api);
    await screen.findByText('许可审批加载失败');
    expect(screen.getByText('许可服务不可用')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    await screen.findByText('使用许可审批');
  });
});

describe('成员与市场页面容器', () => {
  it('成员页支持关键词、状态、部门筛选与刷新', async () => {
    const api = new MockAdminApi();
    renderWithApi(<MembersPage />, api);
    await screen.findByText('成员与角色');
    fireEvent.change(screen.getByPlaceholderText('姓名、工号、岗位或部门'), {
      target: { value: '周敏' },
    });
    await waitFor(() => expect(screen.queryByText('李慧')).toBeNull());
    expect(screen.getByText('周敏')).toBeTruthy();

    fireEvent.change(document.getElementById('member-status') as HTMLSelectElement, {
      target: { value: 'disabled' },
    });
    await screen.findByText('没有匹配的成员');
    fireEvent.change(document.getElementById('member-status') as HTMLSelectElement, {
      target: { value: '' },
    });

    const deptButton = screen.getByRole('button', { name: /生产技术部/ });
    fireEvent.change(screen.getByPlaceholderText('姓名、工号、岗位或部门'), {
      target: { value: '' },
    });
    fireEvent.click(deptButton);
    await waitFor(() => expect(document.querySelectorAll('tbody tr').length).toBeGreaterThan(0));
  });

  it('插件市场与 Skills 市场容器可加载并筛选', async () => {
    const api = new MockAdminApi();
    renderWithApi(<PackageMarketPage type="plugin" />, api);
    await screen.findByText('插件市场');
    const search = screen.getByPlaceholderText('名称、包 ID、发布方或标签');
    fireEvent.change(search, { target: { value: '安全检查' } });
    await screen.findByText(/安全检查/);
    cleanup();
    renderWithApi(<PackageMarketPage type="skill" />, api);
    await screen.findByText('Skills 市场');
  });

  it('模板库容器可加载并切换分类', async () => {
    const api = new MockAdminApi();
    renderWithApi(<TemplatesPage />, api);
    await screen.findByText('国企办公模板库');
    fireEvent.change(screen.getByPlaceholderText(/模板名称/), {
      target: { value: '不存在的模板' },
    });
    await screen.findByText('没有匹配的模板');
    fireEvent.click(screen.getByRole('button', { name: '重置筛选' }));
    await screen.findByText('国企办公模板库');
    const category = document.getElementById('template-category') as HTMLSelectElement;
    const option = Array.from(category.options).find((item) => item.value !== '');
    if (option) fireEvent.change(category, { target: { value: option.value } });
    await waitFor(() => expect(screen.getByText('国企办公模板库')).toBeTruthy());
  });

  it('工作台容器汇总待办、成员与审计', async () => {
    const api = new MockAdminApi();
    renderWithApi(<WorkbenchPage />, api);
    await screen.findByText('工作台');
    expect(screen.getByText('已允许许可')).toBeTruthy();
  });
});

describe('审计页容器', () => {
  it('筛选、应用与重置可用，且哈希链校验为真', async () => {
    const api = new MockAdminApi();
    renderWithApi(<AuditPage />, api);
    await screen.findByText('审计日志');
    await screen.findByText('哈希链校验通过');
    const actionSelect = screen.getByLabelText('动作') as HTMLSelectElement;
    const actionOption = Array.from(actionSelect.options).find((item) => item.value !== '');
    if (actionOption) fireEvent.change(actionSelect, { target: { value: actionOption.value } });
    fireEvent.click(screen.getByRole('button', { name: '查询' }));
    await waitFor(() => expect(screen.getByText('已应用筛选条件')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '重置' }));
    await screen.findByText('全量查询');
  });

  it('导出需二次确认，确认后提示 traceId 并留痕', async () => {
    const api = new MockAdminApi();
    // jsdom 未实现对象 URL，补桩以便验证下载链路
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn(() => 'blob:mock'),
      configurable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true });
    renderWithApi(<AuditPage />, api);
    await screen.findByText('审计日志');
    fireEvent.click(screen.getByRole('button', { name: '导出 CSV' }));
    await screen.findByText('确认全量导出审计日志');
    const confirm = screen.getByRole('button', { name: '确认导出 CSV' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('导出用途声明'), {
      target: { value: '季度合规抽查留档' },
    });
    fireEvent.click(confirm);
    await screen.findByText(/已导出/);
    expect(screen.getAllByText(/traceId/).length).toBeGreaterThan(0);
  });

  it('未登录时提示会话加载失败', async () => {
    const api = new MockAdminApi();
    vi.spyOn(api, 'getSession').mockRejectedValueOnce(new Error('401 未认证'));
    renderWithApi(<AuditPage />, api);
    await screen.findByText('会话加载失败');
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    await screen.findByText('审计日志');
  });
});

describe('登录页与外壳', () => {
  it('登录页展示目标路由提示与 OIDC 入口', () => {
    const api = new MockAdminApi();
    renderWithApi(<LoginPage intendedRoute="/members" onAuthenticated={() => undefined} />, api);
    expect(screen.getByText('使用钉钉身份登录')).toBeTruthy();
    expect(screen.getByText(/登录后将返回/)).toBeTruthy();
    const link = screen.getByRole('link', { name: '前往钉钉 OIDC 登录' });
    expect(link.getAttribute('href')).toContain('/auth/dingtalk/start?redirect=');
  });

  it('未认证访问受保护路由：跳登录并写审计', async () => {
    const api = new MockAdminApi();
    setHash('#/members');
    renderWithApi(<App env={{ DEV: true, VITE_ADMIN_API_MODE: 'mock' }} />, api);
    await waitFor(() => expect(window.location.hash).toBe('#/login'));
    await screen.findByText(/登录后将返回/);
    await waitFor(async () => {
      const page = await api.listAudit({ limit: 100 });
      expect(
        page.items.some((item) => item.action === 'auth.guard' && item.result === 'deny'),
      ).toBe(true);
    });
  });

  it('http 模式自动校验会话并渲染外壳，可切换路由与退出', async () => {
    const api = new MockAdminApi();
    setHash('#/workbench');
    renderWithApi(<App env={{ DEV: true, VITE_ADMIN_API_MODE: 'http' }} />, api);
    await screen.findAllByText('工作台');
    expect(screen.getByText('张启明')).toBeTruthy();
    expect(screen.getByRole('button', { name: '退出' })).toBeTruthy();

    act(() => setHash('#/audit'));
    await screen.findAllByText('审计日志');

    act(() => setHash('#/matrix'));
    await screen.findAllByText('权限矩阵');

    act(() => setHash('#/nope'));
    await screen.findByText('页面不存在');

    fireEvent.click(screen.getByRole('button', { name: '退出' }));
    await screen.findByText('使用钉钉身份登录');
    expect(window.location.hash).toBe('#/login');
  });

  it('会话加载失败给出错误态与重试', async () => {
    const api = new MockAdminApi();
    const spy = vi
      .spyOn(api, 'listEntitlementRequests')
      .mockRejectedValue(new Error('待办服务不可用'));
    renderWithApi(<App env={{ DEV: true, VITE_ADMIN_API_MODE: 'http' }} />, api);
    await screen.findByText(/待办服务不可用/);
    // 重试前解除故障注入，验证恢复路径
    spy.mockResolvedValue([]);
    fireEvent.click(screen.getByText('重试'));
    await screen.findAllByText('工作台');
  });
});

describe('E6 页面写路径容器（真实读 + 真实写各一）', () => {
  it('成员页：真实读列表 → 详情内调整角色并保存，写后读回含审计', async () => {
    const api = new MockAdminApi();
    renderWithApi(<MembersPage />, api);
    await screen.findByText('成员与角色');
    // 读：列表来自数据层真实查询
    const liHui = screen.getByText('李慧');
    expect(liHui).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '查看 李慧 的详情' }));
    await screen.findByText('后台角色调整（真实写入服务端并留审计）');
    const auditBox = screen.getByRole('checkbox', { name: /ADM-AUD/u });
    if (!(auditBox as HTMLInputElement).checked) fireEvent.click(auditBox);
    fireEvent.change(screen.getByLabelText('变更理由（≥5 字，写入审计）'), {
      target: { value: '季度内控需要审计只读' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存角色变更' }));
    await screen.findByText(/角色已更新/);

    const members = await api.listMembers({ limit: 100, q: '李慧' });
    expect(members.items[0]?.roles).toContain('ADM-AUD');
    const audit = await api.listAudit({ limit: 100 });
    expect(audit.items.some((event) => event.action === 'member.roles.update')).toBe(true);
    expect(audit.chainValid).toBe(true);
  });

  it('市场页：真实读列表 → 详情内下架，写后状态与服务端一致并留审计', async () => {
    const api = new MockAdminApi();
    renderWithApi(<PackageMarketPage type="plugin" />, api);
    await screen.findByText('插件市场');
    const before = await api.listPackages({ type: 'plugin', limit: 100 });
    const target = before.items.find((item) => item.status === 'published');
    if (!target) throw new Error('mock 数据缺少已上架插件');

    fireEvent.click(screen.getAllByRole('button', { name: '查看详情' })[0]!);
    await screen.findByText('治理操作（真实写入服务端并留审计）');
    fireEvent.click(screen.getByRole('button', { name: '下架（置为弃用）' }));
    await screen.findByText(/已下架（状态：deprecated）/u);

    const after = await api.listPackages({ type: 'plugin', limit: 100 });
    expect(after.items.find((item) => item.packageId === target.packageId)?.status).toBe(
      'deprecated',
    );
    const audit = await api.listAudit({ limit: 100 });
    expect(audit.items.some((event) => event.action === 'market.package.disable')).toBe(true);
  });

  it('审计页：真实读链 → 记录批注写入同一哈希链', async () => {
    const api = new MockAdminApi();
    renderWithApi(<AuditPage />, api);
    await screen.findByText('审计日志');
    await screen.findByText('哈希链校验通过');

    expect(screen.queryByText('演练：篡改一条（仅 Mock 开发）')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '记录批注' }));
    await screen.findByText('记录审计批注');
    fireEvent.change(screen.getByLabelText('批注内容'), {
      target: { value: 'Q4 内控复查：与本单据关联工单 CHG-2231' },
    });
    fireEvent.click(screen.getByRole('button', { name: '写入批注' }));
    await screen.findByText(/批注已写入审计链/);

    const audit = await api.listAudit({ limit: 200 });
    expect(audit.items.some((event) => event.action === 'audit.note')).toBe(true);
    expect(audit.chainValid).toBe(true);
  });
});

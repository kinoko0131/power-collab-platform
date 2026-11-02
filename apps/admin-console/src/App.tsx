/**
 * 应用外壳与哈希路由。
 * 无第三方路由依赖；页面只通过 AdminApi 取数，shell 仅负责当前用户、导航与待办角标。
 * 作者：Sam（@sam）
 */
import { useEffect, useState } from 'react';
import type { Session } from './api/types';
import { useAdminApi } from './api/context';
import { resolveApiConfig } from './api';
import { useAsync } from './hooks/useAsync';
import { Badge } from './components/Badge';
import { Button } from './components/Button';
import { Icon, type IconName } from './components/Icon';
import { Skeleton, StateBlock } from './components/States';
import { WorkbenchPage } from './pages/WorkbenchPage';
import { MembersPage } from './pages/MembersPage';
import { EntitlementsPage } from './pages/EntitlementsPage';
import { PermissionMatrixPage } from './pages/PermissionMatrixPage';
import { PackageMarketPage } from './pages/PackageMarketPage';
import { TemplatesPage } from './pages/TemplatesPage';
import { AuditPage } from './pages/AuditPage';
import { LoginPage } from './pages/LoginPage';
import { getRole } from './domain/permissions';

const ROUTE_TITLES: Record<string, string> = {
  '/workbench': '工作台',
  '/members': '成员与角色',
  '/entitlements': '许可审批',
  '/matrix': '权限矩阵',
  '/plugins': '插件市场',
  '/skills': 'Skills 市场',
  '/templates': '国企办公模板库',
  '/audit': '审计日志',
};

interface NavItem {
  href: string;
  label: string;
  icon: IconName;
  badge?: number;
}

function useHashRoute(): string {
  const read = (): string => {
    const raw = window.location.hash.replace(/^#/, '');
    return raw === '' ? '/workbench' : raw;
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const onChange = (): void => setRoute(read());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

interface ShellData {
  session: Session;
  pendingCount: number;
}

function ShellContent({ data, route }: { data: ShellData; route: string }): JSX.Element {
  const { session, pendingCount } = data;
  const groups: Array<{ label: string; items: NavItem[] }> = [
    {
      label: '总览',
      items: [{ href: '#/workbench', label: '工作台', icon: 'home' }],
    },
    {
      label: '组织与许可',
      items: [
        { href: '#/members', label: '成员与角色', icon: 'users' },
        { href: '#/entitlements', label: '许可审批', icon: 'key', badge: pendingCount },
      ],
    },
    {
      label: '权限治理',
      items: [{ href: '#/matrix', label: '权限矩阵', icon: 'grid' }],
    },
    {
      label: '市场与内容',
      items: [
        { href: '#/plugins', label: '插件市场', icon: 'package' },
        { href: '#/skills', label: 'Skills 市场', icon: 'layers' },
        { href: '#/templates', label: '模板库', icon: 'template' },
      ],
    },
    {
      label: '合规',
      items: [{ href: '#/audit', label: '审计日志', icon: 'audit' }],
    },
  ];

  const page = ((): JSX.Element => {
    switch (route) {
      case '/workbench':
        return <WorkbenchPage />;
      case '/members':
        return <MembersPage />;
      case '/entitlements':
        return <EntitlementsPage />;
      case '/matrix':
        return <PermissionMatrixPage />;
      case '/plugins':
        return <PackageMarketPage type="plugin" />;
      case '/skills':
        return <PackageMarketPage type="skill" />;
      case '/templates':
        return <TemplatesPage />;
      case '/audit':
        return <AuditPage />;
      default:
        return (
          <StateBlock
            title="页面不存在"
            description="该路由不在 P0/P1 治理视图内，请从左侧导航进入。"
            action={
              <a href="#/workbench" className="btn btn-primary">
                返回工作台
              </a>
            }
          />
        );
    }
  })();

  const mockMode = resolveApiConfig(import.meta.env).mode === 'mock';

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            PC
          </div>
          <div className="brand-text">
            <div className="brand-title">PowerCollab</div>
            <div className="brand-subtitle">{session.org.name}</div>
          </div>
        </div>

        <nav aria-label="后台主导航" className="page-stack" style={{ gap: 'var(--pn-space-4)' }}>
          {groups.map((group) => (
            <div className="nav-group" key={group.label}>
              <div className="nav-label">{group.label}</div>
              {group.items.map((item) => (
                <a
                  key={item.href}
                  href={item.href}
                  className="nav-item"
                  aria-current={route === item.href ? 'page' : undefined}
                >
                  <span className="nav-icon" aria-hidden="true">
                    <Icon name={item.icon} />
                  </span>
                  <span>{item.label}</span>
                  {item.badge && item.badge > 0 ? (
                    <span className="nav-badge" aria-label={`${item.badge} 条待办`}>
                      {item.badge}
                    </span>
                  ) : null}
                </a>
              ))}
            </div>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div>数据来源：钉钉通讯录</div>
          <div>许可模式：允许 / 禁止</div>
          <div>审计日志不可删除</div>
          <div style={{ marginTop: 'var(--pn-space-2)' }} className="mono">
            P0 · 2026-11
          </div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="topbar-context">
            <span>企业运营后台</span>
            <span aria-hidden="true">/</span>
            <span style={{ color: 'var(--pn-color-fg-primary)' }}>
              {ROUTE_TITLES[route] ?? '未找到'}
            </span>
            {mockMode ? <Badge tone="neutral">Mock 数据</Badge> : null}
          </div>
          <div className="user-chip">
            <div className="avatar" aria-hidden="true">
              {session.user.name.slice(0, 1)}
            </div>
            <div className="user-meta">
              <div className="user-name">{session.user.name}</div>
              <div className="user-role">
                {session.user.primaryDeptName} ·{' '}
                {session.user.roles.map((role) => getRole(role).name).join(' / ')}
              </div>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                sessionStorage.removeItem('pc-admin-auth');
                window.location.hash = '';
                window.location.reload();
              }}
            >
              退出
            </Button>
          </div>
        </header>
        <main className="content">{page}</main>
      </div>
    </div>
  );
}

export function App(): JSX.Element {
  const api = useAdminApi();
  const route = useHashRoute();
  const [authed, setAuthed] = useState(
    () => typeof sessionStorage !== 'undefined' && sessionStorage.getItem('pc-admin-auth') === '1',
  );
  const shell = useAsync<ShellData>(async () => {
    const [session, pending] = await Promise.all([api.getSession(), api.listEntitlementRequests()]);
    return {
      session,
      pendingCount: pending.filter((item) => item.status === 'pending').length,
    };
  }, 'shell');

  if (!authed) {
    return (
      <LoginPage
        onLogin={() => {
          setAuthed(true);
          if (!window.location.hash) window.location.hash = '#/workbench';
        }}
      />
    );
  }

  if (shell.status === 'loading') {
    return (
      <div className="app-shell">
        <aside className="sidebar" aria-hidden="true" />
        <div className="main">
          <div className="content">
            <Skeleton rows={8} />
          </div>
        </div>
      </div>
    );
  }

  if (shell.status === 'error' || !shell.data) {
    return (
      <StateBlock
        tone="error"
        title="会话加载失败"
        description={shell.error?.message ?? '无法获取当前用户，请重新登录。'}
        action={
          <Button
            onClick={() => {
              shell.reload();
            }}
          >
            重试
          </Button>
        }
      />
    );
  }

  return <ShellContent data={shell.data} route={route} />;
}

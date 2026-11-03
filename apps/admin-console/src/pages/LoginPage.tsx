/**
 * 登录页（P0）：钉钉 OIDC 扫码入口。
 * Mock 登录只在显式开关 + 非生产构建下可用；生产构建走真实 OIDC，不存在绕过路径。
 * 作者：Sam（@sam）
 */
import { useState } from 'react';
import type { Session } from '../api/types';
import { useAdminApi } from '../api/context';
import { resolveApiConfig } from '../api';
import { MOCK_AUTH_ENABLED } from '../auth/guard';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';

interface LoginPageProps {
  intendedRoute: string;
  onAuthenticated: (session: Session) => void;
}

export function LoginPage({ intendedRoute, onAuthenticated }: LoginPageProps): JSX.Element {
  const api = useAdminApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const oidcUrl = `${resolveApiConfig(import.meta.env).baseUrl}/auth/dingtalk/start?redirect=${encodeURIComponent(
    `#${intendedRoute}`,
  )}`;

  const loginMock = async (): Promise<void> => {
    // 双重保险：打包后常量分支被删除；运行期再校验一次，避免被手工改写调用
    if (!MOCK_AUTH_ENABLED) return;
    setBusy(true);
    setError(null);
    try {
      const session = await api.getSession();
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <main className="login-card" aria-labelledby="login-title">
        <div className="brand" style={{ padding: 0 }}>
          <div className="brand-mark" aria-hidden="true">
            PC
          </div>
          <div className="brand-text">
            <div className="brand-title">PowerCollab</div>
            <div className="brand-subtitle">企业运营后台</div>
          </div>
          <Badge tone="neutral">国企办公</Badge>
        </div>

        <div style={{ marginTop: 'var(--pn-space-6)' }}>
          <h1 className="page-title" id="login-title">
            使用钉钉身份登录
          </h1>
          <p className="page-desc">
            仅限华源能源集团已同步的在职成员。账号、部门与角色由钉钉通讯录统一维护，不另设本地密码。
          </p>
          {intendedRoute !== '/workbench' ? (
            <div className="notice notice-info" role="note">
              登录后将返回 <span className="mono">{intendedRoute}</span>。
            </div>
          ) : null}
        </div>

        <div className="login-qr" aria-hidden="true">
          {Array.from({ length: 144 }, (_, index) => {
            const row = Math.floor(index / 12);
            const col = index % 12;
            const corner = (row < 3 && col < 3) || (row < 3 && col > 8) || (row > 8 && col < 3);
            const filled = corner || (row * 7 + col * 5 + index) % 3 === 0;
            return <span key={`qr-${index}`} className={filled ? 'qr-cell qr-on' : 'qr-cell'} />;
          })}
        </div>
        <div className="tertiary" style={{ textAlign: 'center', fontSize: 'var(--pn-text-sm)' }}>
          打开钉钉扫一扫，确认登录
        </div>

        <div
          className="page-stack"
          style={{ marginTop: 'var(--pn-space-6)', gap: 'var(--pn-space-3)' }}
        >
          {MOCK_AUTH_ENABLED ? (
            <Button variant="primary" onClick={loginMock} loading={busy} style={{ width: '100%' }}>
              钉钉扫码登录（Mock）
            </Button>
          ) : (
            <a className="btn btn-primary" href={oidcUrl} style={{ width: '100%' }}>
              前往钉钉 OIDC 登录
            </a>
          )}
          {error ? <div className="field-error">{error}</div> : null}
          <div className="field-hint">
            {MOCK_AUTH_ENABLED
              ? '演示模式：本次会话仅存于内存，刷新即失效；Mock 登录需 VITE_ADMIN_MOCK_AUTH=1 且非生产构建。'
              : '生产构建不提供 Mock 登录；会话由 OIDC 回调写入 HttpOnly Cookie，前端通过 /me 校验。'}
          </div>
        </div>

        <div className="login-footnote">
          <span>数据不出组织 · 许可 allow/deny · 全量审计</span>
          <span className="mono">v0.1.0</span>
        </div>
      </main>
    </div>
  );
}

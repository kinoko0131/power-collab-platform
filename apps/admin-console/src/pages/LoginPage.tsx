/**
 * 登录页（P0）：钉钉 OIDC 扫码入口。
 * 认证后端未联调时走 mock：点击后读取 /me 并建立前端会话；接入真实后端后由 OIDC 回调建立 Cookie。
 * 作者：Sam（@sam）
 */
import { useState } from 'react';
import { useAdminApi } from '../api/context';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';

interface LoginPageProps {
  onLogin: () => void;
}

export function LoginPage({ onLogin }: LoginPageProps): JSX.Element {
  const api = useAdminApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const login = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await api.getSession();
      sessionStorage.setItem('pc-admin-auth', '1');
      onLogin();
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
          <Button variant="primary" onClick={login} loading={busy} style={{ width: '100%' }}>
            钉钉扫码登录（Mock）
          </Button>
          {error ? <div className="field-error">{error}</div> : null}
          <div className="field-hint">
            演示模式：点击后以「张启明（ADM-ORG / ADM-AUD）」身份进入；真实环境由 OIDC 回调写入会话
            Cookie。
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

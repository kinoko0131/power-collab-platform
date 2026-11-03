/**
 * 工作台（P0）：当前用户、组织、布尔许可状态、待办与最近审计。
 * 不展示任何额度、余额或用量上限；企业内部只判断 allow / deny。
 * 作者：Sam（@sam）
 */
import { useMemo } from 'react';
import type { AuditEvent, EntitlementRequest, Session } from '../api/types';
import { useAdminApi } from '../api/context';
import { useAsync } from '../hooks/useAsync';
import { Badge } from '../components/Badge';
import { Button } from '../components/Button';
import { PageHeader } from '../components/PageHeader';
import { Skeleton, StateBlock } from '../components/States';
import { formatDateTime } from '../lib/format';
import { getRole } from '../domain/permissions';

interface WorkbenchData {
  session: Session;
  pending: EntitlementRequest[];
  memberTotal: number;
  audit: AuditEvent[];
}

interface WorkbenchViewProps {
  data: WorkbenchData;
  onReload?: () => void;
}

export function WorkbenchView({ data, onReload }: WorkbenchViewProps): JSX.Element {
  const { session, pending, memberTotal, audit } = data;
  const allowCount = session.licenses.filter((item) => item.effect === 'allow').length;
  const denyCount = session.licenses.filter((item) => item.effect === 'deny').length;

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="P0 · 运营入口"
        title="工作台"
        description="当前组织、身份与使用许可一览。本组织采用布尔许可：仅判断允许或禁止使用。"
        actions={
          onReload ? (
            <Button variant="secondary" icon="refresh" onClick={onReload}>
              刷新视图
            </Button>
          ) : null
        }
      />

      <div className="stat-grid">
        <div className="card stat-card">
          <div className="stat-label">待审批许可</div>
          <div className="stat-value">{pending.length}</div>
          <div className="stat-note">申请人 ≠ 审批人，超时按 SLA 升级</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">组织成员</div>
          <div className="stat-value">{memberTotal}</div>
          <div className="stat-note">
            来自钉钉通讯录 · 最近同步 {formatDateTime(session.org.syncedAt)}
          </div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">已允许许可</div>
          <div className="stat-value">{allowCount}</div>
          <div className="stat-note">按当前账号生效的布尔许可项</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">已禁止许可</div>
          <div className="stat-value">{denyCount}</div>
          <div className="stat-note">拒绝项保留理由，可发起复核</div>
        </div>
      </div>

      <div className="split-2">
        <section className="card">
          <div className="card-header">
            <div>
              <div className="card-title">我的身份与许可</div>
              <div className="card-subtitle">账号来自钉钉 OIDC；角色与许可由组织管理员维护</div>
            </div>
            <Badge tone="brand" pill>
              {session.org.status === 'active' ? '组织正常' : '组织停用'}
            </Badge>
          </div>
          <div className="card-body page-stack" style={{ gap: 'var(--pn-space-5)' }}>
            <dl className="detail-list">
              <dt>姓名</dt>
              <dd>
                {session.user.name}
                <span className="tertiary">（{session.user.personId}）</span>
              </dd>
              <dt>部门</dt>
              <dd>{session.user.primaryDeptName}</dd>
              <dt>岗位</dt>
              <dd>{session.user.title}</dd>
              <dt>管理角色</dt>
              <dd className="tag-row">
                {session.user.roles.map((role) => (
                  <Badge key={role} tone="brand">
                    {getRole(role).name} · {role}
                  </Badge>
                ))}
              </dd>
              <dt>所属组织</dt>
              <dd>{session.org.name}</dd>
            </dl>

            <div className="table-wrap">
              <table className="table">
                <caption className="visually-hidden">当前账号的使用许可</caption>
                <thead>
                  <tr>
                    <th scope="col">资源</th>
                    <th scope="col">许可状态</th>
                    <th scope="col">说明</th>
                  </tr>
                </thead>
                <tbody>
                  {session.licenses.map((item) => (
                    <tr key={`${item.resourceType}-${item.resourceId}`}>
                      <td>
                        <div>{item.label}</div>
                        <div className="package-id">{item.resourceType}</div>
                      </td>
                      <td>
                        <Badge tone={item.effect === 'allow' ? 'success' : 'error'} dot>
                          {item.effect === 'allow' ? '允许使用' : '禁止使用'}
                        </Badge>
                      </td>
                      <td className="cell-wrap">
                        {item.effect === 'allow' ? '已通过组织许可策略' : (item.reason ?? '未授予')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <div className="page-stack" style={{ gap: 'var(--pn-space-5)' }}>
          <section className="card">
            <div className="card-header">
              <div>
                <div className="card-title">待办 · 许可审批</div>
                <div className="card-subtitle">仅展示待处理项；审批需二次确认</div>
              </div>
              <a href="#/entitlements" className="btn btn-link btn-sm">
                查看全部
              </a>
            </div>
            <div className="card-body">
              {pending.length === 0 ? (
                <StateBlock
                  title="没有待处理许可"
                  description="新申请提交后会出现在这里，并按 SLA 计时。"
                />
              ) : (
                <div className="page-stack" style={{ gap: 'var(--pn-space-4)' }}>
                  {pending.slice(0, 3).map((item) => (
                    <div key={item.requestId} style={{ display: 'flex', gap: 'var(--pn-space-3)' }}>
                      <div className="avatar" aria-hidden="true">
                        {item.applicant.name.slice(0, 1)}
                      </div>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontWeight: 500 }}>
                          {item.applicant.name}
                          <span className="tertiary"> · {item.applicant.deptName}</span>
                        </div>
                        <div className="tertiary" style={{ fontSize: 'var(--pn-text-sm)' }}>
                          申请 {item.resourceLabel}
                        </div>
                        <div className="tertiary" style={{ fontSize: 'var(--pn-text-caption)' }}>
                          提交于 {formatDateTime(item.submittedAt)}
                        </div>
                      </div>
                      <Badge tone={item.blockReason ? 'warning' : 'review'}>
                        {item.blockReason ? '需他人审批' : '待审批'}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          <section className="card">
            <div className="card-header">
              <div className="card-title">治理入口</div>
            </div>
            <div className="card-body">
              <nav
                aria-label="治理快捷入口"
                className="page-stack"
                style={{ gap: 'var(--pn-space-2)' }}
              >
                {[
                  ['#/members', '成员与角色', '只读查看组织成员、部门与角色分配'],
                  ['#/matrix', '权限矩阵', '7 角色 × 14 资源，含最小权限校验'],
                  ['#/plugins', '插件与 Skills', '签名、版本、可见范围治理视图'],
                  ['#/templates', '国企模板库', '分类、预览与密级治理视图'],
                  ['#/audit', '审计日志', '筛选、哈希链校验与 CSV 导出'],
                ].map(([href, title, desc]) => (
                  <a
                    key={href}
                    href={href}
                    className="nav-item"
                    style={{ display: 'block', height: 'auto', padding: 'var(--pn-space-3)' }}
                  >
                    <div style={{ color: 'var(--pn-color-fg-primary)', fontWeight: 500 }}>
                      {title}
                    </div>
                    <div className="tertiary" style={{ fontSize: 'var(--pn-text-caption)' }}>
                      {desc}
                    </div>
                  </a>
                ))}
              </nav>
            </div>
          </section>
        </div>
      </div>

      <section className="card">
        <div className="card-header">
          <div>
            <div className="card-title">最近审计</div>
            <div className="card-subtitle">仅展示最近 5 条；完整查询请进入审计日志</div>
          </div>
          <a href="#/audit" className="btn btn-link btn-sm">
            查看全部
          </a>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">时间</th>
                <th scope="col">操作人</th>
                <th scope="col">动作</th>
                <th scope="col">对象</th>
                <th scope="col">结果</th>
              </tr>
            </thead>
            <tbody>
              {audit.map((event) => (
                <tr key={event.eventId}>
                  <td className="mono">{formatDateTime(event.at)}</td>
                  <td>
                    {event.actor.name}
                    <span className="tertiary"> · {event.actor.role}</span>
                  </td>
                  <td>{event.actionLabel}</td>
                  <td>{event.targetLabel}</td>
                  <td>
                    <Badge tone={event.result === 'allow' ? 'success' : 'error'}>
                      {event.result === 'allow' ? '成功' : '拒绝'}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export function WorkbenchPage(): JSX.Element {
  const api = useAdminApi();
  const state = useAsync<WorkbenchData>(async () => {
    const [session, pending, members, audit] = await Promise.all([
      api.getSession(),
      api.listEntitlementRequests(),
      api.listMembers({ limit: 1 }),
      api.listAudit({ limit: 5 }),
    ]);
    return {
      session,
      pending: pending.filter((item) => item.status === 'pending'),
      memberTotal: members.total,
      audit: audit.items,
    };
  }, 'workbench');

  const content = useMemo(() => {
    if (state.status === 'loading') return <Skeleton rows={6} />;
    if (state.status === 'error') {
      return (
        <StateBlock
          tone="error"
          title="工作台加载失败"
          description={state.error?.message ?? '请检查网络或切换 mock 配置。'}
          action={<Button onClick={state.reload}>重新加载</Button>}
        />
      );
    }
    if (!state.data) return <StateBlock title="暂无数据" description="当前账号尚未关联组织。" />;
    return <WorkbenchView data={state.data} onReload={state.reload} />;
  }, [state]);

  return content;
}

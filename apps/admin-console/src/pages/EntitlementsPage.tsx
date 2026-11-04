/**
 * 许可审批（P0 唯一写场景）：允许/拒绝均需二次确认，乐观更新失败时原子回滚。
 * 企业内部不做额度限制，审批结果只落 allow / deny。
 * 作者：Sam（@sam）
 */
import { useMemo, useState } from 'react';
import type {
  EntitlementGrant,
  EntitlementRequest,
  EntitlementRequestStatus,
  Session,
} from '../api/types';
import { useAdminApi } from '../api/context';
import { useAsync } from '../hooks/useAsync';
import { Badge } from '../components/Badge';
import { Button } from '../components/Button';
import { ConfirmDialog } from '../components/Modal';
import { Icon } from '../components/Icon';
import { PageHeader } from '../components/PageHeader';
import { Skeleton, StateBlock } from '../components/States';
import { useToast } from '../components/Toast';
import { formatDateTime } from '../lib/format';
import { runOptimistic } from '../lib/optimistic';
import { checkPermission } from '../domain/permissions';

const STATUS_META: Record<
  EntitlementRequestStatus,
  { text: string; tone: 'review' | 'success' | 'error' | 'neutral' }
> = {
  pending: { text: '待处理', tone: 'review' },
  approved: { text: '已允许', tone: 'success' },
  denied: { text: '已拒绝', tone: 'error' },
  expired: { text: '已过期', tone: 'neutral' },
};

function slaText(request: EntitlementRequest): { text: string; overdue: boolean } {
  const due = new Date(request.slaDueAt).getTime();
  const now = Date.now();
  const diffMinutes = Math.round((now - due) / 60000);
  if (diffMinutes > 0) return { text: `已超时 ${diffMinutes} 分钟`, overdue: true };
  return { text: `剩余 ${Math.abs(diffMinutes)} 分钟`, overdue: false };
}

interface PendingDecision {
  request: EntitlementRequest;
  decision: 'allow' | 'deny';
}

interface EntitlementsViewProps {
  session: Session;
  requests: EntitlementRequest[];
  grants: EntitlementGrant[];
  lastGrant?: EntitlementGrant | null;
  loading?: boolean;
  error?: Error | null;
  onReload: () => void;
  onDecide: (
    request: EntitlementRequest,
    decision: 'allow' | 'deny',
    reason: string,
  ) => Promise<EntitlementGrant | null>;
}

export function EntitlementsView({
  session,
  requests,
  grants,
  lastGrant = null,
  loading = false,
  error = null,
  onReload,
  onDecide,
}: EntitlementsViewProps): JSX.Element {
  const [statusFilter, setStatusFilter] = useState<EntitlementRequestStatus | 'all'>('pending');
  const [keyword, setKeyword] = useState('');
  const [pendingDecision, setPendingDecision] = useState<PendingDecision | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const filtered = useMemo(
    () =>
      requests.filter((request) => {
        if (statusFilter !== 'all' && request.status !== statusFilter) return false;
        if (keyword) {
          const text = `${request.applicant.name} ${request.applicant.deptName} ${request.resourceLabel} ${request.requestId}`;
          if (!text.includes(keyword)) return false;
        }
        return true;
      }),
    [requests, statusFilter, keyword],
  );

  const pendingCount = requests.filter((item) => item.status === 'pending').length;
  const overdueCount = requests.filter(
    (item) => item.status === 'pending' && slaText(item).overdue,
  ).length;
  const blockedCount = requests.filter(
    (item) => item.status === 'pending' && item.blockReason,
  ).length;
  const deptCount = new Set(requests.map((item) => item.applicant.deptId)).size;

  const openConfirm = (request: EntitlementRequest, decision: 'allow' | 'deny'): void => {
    setDialogError(null);
    setPendingDecision({ request, decision });
  };

  const confirm = async (reason: string): Promise<void> => {
    if (!pendingDecision) return;
    setBusy(true);
    setDialogError(null);
    try {
      await onDecide(pendingDecision.request, pendingDecision.decision, reason);
      setPendingDecision(null);
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : '审批失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  const scopeText = (grant: EntitlementGrant): string =>
    `${grant.scope.orgId} / ${grant.scope.deptIds.join(',') || '全组织'}`;

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="P0 · 许可审批"
        title="使用许可审批"
        description="审批结果只表达「允许使用 / 禁止使用」。申请人不可自审；每次决定必须填写理由并二次确认。"
        actions={
          <Button variant="secondary" icon="refresh" onClick={onReload}>
            刷新
          </Button>
        }
      />

      <div className="notice notice-info" role="note">
        <Icon name="info" />
        <span>
          最小权限：本动作要求 <span className="mono">entitlement:W</span> 及以上；ADM-DEPT
          仅限本部门子树， ADM-ORG 限本组织；申请人 = 审批人时服务端返回 403。
        </span>
      </div>

      {lastGrant ? (
        <div className="notice notice-success" role="status">
          <Icon name="check" />
          <span>
            已生成生效许可 <span className="mono">{lastGrant.grantId}</span>；范围{' '}
            <span className="mono">{scopeText(lastGrant)}</span>；到期{' '}
            <span className="mono">{formatDateTime(lastGrant.expiresAt)}</span>；审计已记录。
          </span>
        </div>
      ) : null}

      <div className="stat-grid">
        <div className="card stat-card">
          <div className="stat-label">待处理</div>
          <div className="stat-value">{pendingCount}</div>
          <div className="stat-note">默认按提交时间升序</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">SLA 超时</div>
          <div className="stat-value">{overdueCount}</div>
          <div className="stat-note">超时仅提示，不自动批准</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">自审阻断</div>
          <div className="stat-value">{blockedCount}</div>
          <div className="stat-note">需另一位具备权限的审批人处理</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">涉及部门</div>
          <div className="stat-value">{deptCount}</div>
          <div className="stat-note">按申请人主部门统计</div>
        </div>
      </div>

      <section className="card">
        <div className="toolbar">
          <div className="field toolbar-grow">
            <label className="field-label" htmlFor="ent-search">
              搜索
            </label>
            <div className="search-wrap">
              <span className="search-icon" aria-hidden="true">
                <Icon name="search" />
              </span>
              <input
                id="ent-search"
                className="input"
                type="search"
                value={keyword}
                placeholder="申请人、部门、资源或申请单号"
                onChange={(event) => setKeyword(event.target.value)}
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="ent-status">
              状态
            </label>
            <select
              id="ent-status"
              className="select"
              value={statusFilter}
              onChange={(event) =>
                setStatusFilter(event.target.value as EntitlementRequestStatus | 'all')
              }
            >
              <option value="pending">待处理</option>
              <option value="approved">已允许</option>
              <option value="denied">已拒绝</option>
              <option value="all">全部</option>
            </select>
          </div>
        </div>

        {loading ? <Skeleton rows={5} /> : null}
        {error ? (
          <StateBlock
            tone="error"
            title="许可申请加载失败"
            description={error.message}
            action={<Button onClick={onReload}>重新加载</Button>}
          />
        ) : null}
        {!loading && !error && filtered.length === 0 ? (
          <StateBlock
            title="当前筛选下没有申请"
            description="审批完成后待办会移出列表；可切换状态为「全部」查看历史。"
            action={<Button onClick={() => setStatusFilter('all')}>查看全部</Button>}
          />
        ) : null}

        {!loading && !error && filtered.length > 0 ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">申请人 / 部门</th>
                  <th scope="col">申请资源</th>
                  <th scope="col">申请理由</th>
                  <th scope="col">SLA</th>
                  <th scope="col">状态</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((request) => {
                  const status = STATUS_META[request.status];
                  const sla = slaText(request);
                  const selfBlocked = request.applicant.userId === session.user.userId;
                  const permission = checkPermission(session.user.roles, 'entitlement', 'write', {
                    applicantId: request.applicant.userId,
                    actorId: session.user.userId,
                  });
                  const disabled = selfBlocked || !permission.allowed;
                  return (
                    <tr key={request.requestId}>
                      <td>
                        <div style={{ fontWeight: 500 }}>{request.applicant.name}</div>
                        <div className="tertiary" style={{ fontSize: 'var(--pn-text-caption)' }}>
                          {request.applicant.deptName} · {request.requestId}
                        </div>
                      </td>
                      <td>
                        <div>{request.resourceLabel}</div>
                        <div className="package-id">{request.resourceType}</div>
                      </td>
                      <td className="cell-wrap">
                        <div>{request.reason}</div>
                        {request.blockReason ? (
                          <div className="field-error" style={{ marginTop: 'var(--pn-space-1)' }}>
                            {request.blockReason}
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <Badge tone={sla.overdue ? 'warning' : 'neutral'}>{sla.text}</Badge>
                        <div className="tertiary" style={{ fontSize: 'var(--pn-text-caption)' }}>
                          截止 {formatDateTime(request.slaDueAt)}
                        </div>
                      </td>
                      <td>
                        <Badge tone={status.tone}>{status.text}</Badge>
                      </td>
                      <td>
                        {request.status !== 'pending' ? (
                          <span className="tertiary">已归档</span>
                        ) : (
                          <div className="page-actions" style={{ gap: 'var(--pn-space-1)' }}>
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() => openConfirm(request, 'allow')}
                              disabled={disabled}
                              aria-describedby={disabled ? `block-${request.requestId}` : undefined}
                            >
                              允许
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => openConfirm(request, 'deny')}
                              disabled={disabled}
                              aria-describedby={disabled ? `block-${request.requestId}` : undefined}
                            >
                              拒绝
                            </Button>
                            {disabled ? (
                              <span id={`block-${request.requestId}`} className="visually-hidden">
                                {selfBlocked ? '申请人不可自审' : permission.reasonText}
                              </span>
                            ) : null}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

      <section className="card">
        <div className="card-section-title">已生效许可</div>
        <p className="tertiary" style={{ fontSize: 'var(--pn-text-sm)' }}>
          每笔「允许」都会产出可核验的生效对象（grantId / scope / expiresAt），与审计事件一一对应。
        </p>
        {grants.length === 0 ? (
          <div className="tertiary">暂无生效许可。</div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">许可编号</th>
                  <th scope="col">申请人 / 资源</th>
                  <th scope="col">生效范围</th>
                  <th scope="col">到期</th>
                  <th scope="col">结果</th>
                </tr>
              </thead>
              <tbody>
                {grants.slice(0, 6).map((grant) => (
                  <tr key={grant.grantId}>
                    <td className="mono">{grant.grantId}</td>
                    <td>
                      <div>{grant.userName}</div>
                      <div className="tertiary" style={{ fontSize: 'var(--pn-text-caption)' }}>
                        {grant.resourceLabel}
                      </div>
                    </td>
                    <td className="mono">{scopeText(grant)}</td>
                    <td>{formatDateTime(grant.expiresAt)}</td>
                    <td>
                      <Badge tone="success">允许使用</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={pendingDecision !== null}
        title={pendingDecision?.decision === 'allow' ? '确认允许使用' : '确认禁止使用'}
        description={
          pendingDecision
            ? `${pendingDecision.request.applicant.name} 申请「${pendingDecision.request.resourceLabel}」。提交后将立即生效，并写入审计日志。`
            : ''
        }
        consequence={
          pendingDecision?.decision === 'deny'
            ? '禁止后申请人将无法使用该资源；如属误判，可在 P1 开放后走复核流程。'
            : '允许后仅在组织策略范围内生效，不涉及计费。'
        }
        confirmLabel={pendingDecision?.decision === 'allow' ? '确认允许' : '确认拒绝'}
        tone={pendingDecision?.decision === 'deny' ? 'danger' : 'primary'}
        requireReason
        busy={busy}
        error={dialogError}
        onCancel={() => {
          if (!busy) setPendingDecision(null);
        }}
        onConfirm={confirm}
      />
    </div>
  );
}

export function EntitlementsPage(): JSX.Element {
  const api = useAdminApi();
  const { notify } = useToast();
  const sessionState = useAsync(() => api.getSession(), 'session');
  const requestState = useAsync(() => api.listEntitlementRequests(), 'entitlements');
  const grantState = useAsync(() => api.listGrants(), 'grants');
  const [lastGrant, setLastGrant] = useState<EntitlementGrant | null>(null);
  /**
   * 乐观覆盖直接叠加在请求结果上，不再把结果二次拷进 state：
   * 数据到达的那次提交就能渲染出行，不会先闪一帧「没有申请」。
   * base 与服务端结果引用不一致时覆盖自动失效，刷新后不会显示旧行。
   */
  const [requestOverlay, setRequestOverlay] = useState<{
    base: EntitlementRequest[] | null;
    rows: EntitlementRequest[];
  } | null>(null);
  const [grantOverlay, setGrantOverlay] = useState<{
    base: EntitlementGrant[] | null;
    rows: EntitlementGrant[];
  } | null>(null);

  const serverRequests = requestState.data;
  const serverGrants = grantState.data;
  const requests =
    requestOverlay && requestOverlay.base === serverRequests
      ? requestOverlay.rows
      : (serverRequests ?? []);
  const grants =
    grantOverlay && grantOverlay.base === serverGrants ? grantOverlay.rows : (serverGrants ?? []);

  const decide = async (
    request: EntitlementRequest,
    decision: 'allow' | 'deny',
    reason: string,
  ): Promise<EntitlementGrant | null> => {
    if (!sessionState.data) throw new Error('会话未就绪');
    const snapshot = requests;
    const optimistic = requests.map((item) =>
      item.requestId === request.requestId
        ? { ...item, status: decision === 'allow' ? ('approved' as const) : ('denied' as const) }
        : item,
    );
    let grant: EntitlementGrant | null = null;
    const applyRequests = (rows: EntitlementRequest[]): void => {
      setRequestOverlay({ base: serverRequests, rows });
    };
    const result = await runOptimistic(snapshot, optimistic, applyRequests, async () => {
      const decided = await api.decideEntitlement({
        requestId: request.requestId,
        decision,
        reason,
        actorId: sessionState.data?.user.userId ?? '',
        actorName: sessionState.data?.user.name ?? '',
      });
      grant = decided.grant;
    });
    if (result.ok) {
      if (decision === 'allow') {
        // 以服务端返回的生效对象为准，避免只信前端乐观状态
        const grantsNow = await api.listGrants();
        const created = grantsNow[0] ?? null;
        if (created) {
          setLastGrant(created);
          setGrantOverlay({ base: serverGrants, rows: grantsNow });
        }
        notify(
          'success',
          created
            ? `已允许 ${request.applicant.name} 使用，生效许可 ${created.grantId}`
            : `已允许 ${request.applicant.name} 使用`,
        );
        return created;
      }
      notify('success', `已禁止 ${request.applicant.name} 使用`);
      return grant;
    }
    notify('error', `操作已回滚：${result.error?.message ?? '未知错误'}`);
    throw result.error ?? new Error('审批失败');
  };

  if (
    sessionState.status === 'loading' ||
    requestState.status === 'loading' ||
    grantState.status === 'loading'
  ) {
    return <Skeleton rows={6} />;
  }
  if (sessionState.status === 'error' || requestState.status === 'error') {
    return (
      <StateBlock
        tone="error"
        title="许可审批加载失败"
        description={
          sessionState.error?.message ?? requestState.error?.message ?? '请检查网络后重试。'
        }
        action={
          <Button
            onClick={() => {
              sessionState.reload();
              requestState.reload();
              grantState.reload();
            }}
          >
            重新加载
          </Button>
        }
      />
    );
  }
  if (!sessionState.data) return <StateBlock title="会话缺失" description="请重新登录。" />;
  return (
    <EntitlementsView
      session={sessionState.data}
      requests={requests}
      grants={grants}
      lastGrant={lastGrant}
      onReload={() => {
        requestState.reload();
        grantState.reload();
      }}
      onDecide={decide}
    />
  );
}

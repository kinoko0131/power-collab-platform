/**
 * 审计日志（P0）：筛选、哈希链校验、二次确认导出 CSV。
 * 导出文件首行写入「导出人、角色、时间、用途声明、traceId」水印，导出行为本身再记一条审计。
 * 作者：Sam（@sam）
 */
import { useState } from 'react';
import type { AuditEvent, AuditPage as AuditPageData, AuditQuery, Session } from '../api/types';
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
import { downloadCsv } from '../lib/download';
import { checkPermission, pickRoleForAction } from '../domain/permissions';
import { AUDIT_ACTIONS } from '../domain/audit';

export interface AuditFilters {
  from: string;
  to: string;
  actorId: string;
  action: string;
  result: '' | 'allow' | 'deny';
}

const EMPTY_FILTERS: AuditFilters = { from: '', to: '', actorId: '', action: '', result: '' };

interface AuditViewProps {
  session: Session;
  page: AuditPageData | null;
  filters: AuditFilters;
  applied: AuditFilters;
  onFilters: (next: AuditFilters) => void;
  onApply: () => void;
  onReset: () => void;
  onReload: () => void;
  onExport: (
    purpose: string,
  ) => Promise<{ filename: string; rowCount: number; traceId: string; csv: string }>;
  /** E6 真实写路径：人工批注落服务端同一条哈希链（替代已删除的 Mock 篡改演练） */
  onAddNote: (note: string) => Promise<{ ok: boolean; eventId: string }>;
  loading?: boolean;
  error?: Error | null;
}

export function AuditView({
  session,
  page,
  filters,
  applied,
  onFilters,
  onApply,
  onReset,
  onReload,
  onExport,
  onAddNote,
  loading = false,
  error = null,
}: AuditViewProps): JSX.Element {
  const { notify } = useToast();
  const [exportOpen, setExportOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);

  const items = page?.items ?? [];
  const allowCount = items.filter((event) => event.result === 'allow').length;
  const denyCount = items.filter((event) => event.result === 'deny').length;
  const actorCount = new Set(items.map((event) => event.actor.id)).size;
  const fullExport =
    !applied.actorId && !applied.action && !applied.result && !applied.from && !applied.to;

  const permission = checkPermission(session.user.roles, 'report', 'export', {
    actorId: session.user.userId,
  });
  const canExport = permission.allowed;
  // 批注与服务端 report:approve 门槛对齐（服务端 ACTION_MIN_RANK approve=2，即 W/C/F 可写）：
  // 本矩阵中「write」恰为 ['W','C','F']，ADM-AUD（C=仅导出确认级）之外的只读角色不可写。
  const notePermission = checkPermission(session.user.roles, 'report', 'write', {
    actorId: session.user.userId,
  });
  const canNote = notePermission.allowed;

  const submitNote = async (note: string): Promise<void> => {
    setNoteBusy(true);
    setNoteError(null);
    try {
      const result = await onAddNote(note);
      notify('success', `批注已写入审计链，事件 ${result.eventId}。`);
      setNoteOpen(false);
    } catch (err) {
      setNoteError(err instanceof Error ? err.message : '批注写入失败，请重试');
    } finally {
      setNoteBusy(false);
    }
  };

  const exportCsv = async (purpose: string): Promise<void> => {
    setExportBusy(true);
    setExportError(null);
    try {
      const result = await onExport(purpose);
      downloadCsv(result.filename, result.csv);
      notify(
        'success',
        `已导出 ${result.rowCount} 条，traceId ${result.traceId}，导出行为已留痕。`,
      );
      setExportOpen(false);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : '导出失败，请重试');
    } finally {
      setExportBusy(false);
    }
  };

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="P0 · 审计与合规"
        title="审计日志"
        description="操作人、动作、对象、结果与时间全量留痕。支持筛选与 CSV 导出，导出需二次确认并记录用途。"
        actions={
          <>
            <Button variant="secondary" icon="refresh" onClick={onReload}>
              刷新
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setNoteError(null);
                setNoteOpen(true);
              }}
              disabled={!canNote || noteBusy}
              title={canNote ? undefined : notePermission.reasonText}
            >
              记录批注
            </Button>
            <Button
              variant="primary"
              icon="download"
              onClick={() => {
                setExportError(null);
                setExportOpen(true);
              }}
              disabled={!canExport}
              title={canExport ? undefined : permission.reasonText}
            >
              导出 CSV
            </Button>
          </>
        }
      />

      <div className="notice notice-info" role="note">
        <Icon name="info" />
        <span>
          导出权限按 <span className="mono">report:export</span> 判定；ADM-AUD 为
          C（需确认），ADM-ORG 为 W。无权限时导出按钮不可用。文件首行与每 100 行均写入水印。
        </span>
      </div>

      <div className="stat-grid">
        <div className="card stat-card">
          <div className="stat-label">当前筛选记录</div>
          <div className="stat-value">{page?.items.length ?? 0}</div>
          <div className="stat-note">{fullExport ? '全量查询' : '已应用筛选条件'}</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">允许</div>
          <div className="stat-value">{allowCount}</div>
          <div className="stat-note">成功执行的操作</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">拒绝</div>
          <div className="stat-value">{denyCount}</div>
          <div className="stat-note">被策略或权限拒绝</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">涉及操作人</div>
          <div className="stat-value">{actorCount}</div>
          <div className="stat-note">
            <span className={page?.chainValid ? 'chain-ok' : 'field-error'}>
              {page?.chainValid
                ? '哈希链校验通过'
                : page?.chainBrokenAt
                  ? `哈希链断裂 @ ${page.chainBrokenAt}`
                  : '哈希链待校验'}
            </span>
          </div>
        </div>
      </div>

      <section className="card">
        <div className="toolbar">
          <div className="field">
            <label className="field-label" htmlFor="audit-from">
              起始日期
            </label>
            <input
              id="audit-from"
              className="input"
              type="date"
              value={filters.from}
              onChange={(event) => onFilters({ ...filters, from: event.target.value })}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="audit-to">
              结束日期
            </label>
            <input
              id="audit-to"
              className="input"
              type="date"
              value={filters.to}
              onChange={(event) => onFilters({ ...filters, to: event.target.value })}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="audit-actor">
              操作人
            </label>
            <input
              id="audit-actor"
              className="input"
              type="search"
              value={filters.actorId}
              placeholder="姓名或用户 ID"
              onChange={(event) => onFilters({ ...filters, actorId: event.target.value })}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="audit-action">
              动作
            </label>
            <select
              id="audit-action"
              className="select"
              value={filters.action}
              onChange={(event) => onFilters({ ...filters, action: event.target.value })}
            >
              <option value="">全部动作</option>
              {AUDIT_ACTIONS.map((action) => (
                <option key={action.code} value={action.code}>
                  {action.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="audit-result">
              结果
            </label>
            <select
              id="audit-result"
              className="select"
              value={filters.result}
              onChange={(event) =>
                onFilters({ ...filters, result: event.target.value as AuditFilters['result'] })
              }
            >
              <option value="">全部结果</option>
              <option value="allow">允许</option>
              <option value="deny">拒绝</option>
            </select>
          </div>
          <div className="page-actions">
            <Button variant="primary" onClick={onApply}>
              查询
            </Button>
            <Button variant="ghost" onClick={onReset}>
              重置
            </Button>
          </div>
        </div>

        {loading ? <Skeleton rows={8} /> : null}
        {error ? (
          <StateBlock
            tone="error"
            title="审计日志加载失败"
            description={error.message}
            action={<Button onClick={onReload}>重新加载</Button>}
          />
        ) : null}
        {!loading && !error && items.length === 0 ? (
          <StateBlock
            title="当前条件下没有审计记录"
            description="调整日期或操作人筛选；审计日志不可清空，也不可手工删除。"
            action={<Button onClick={onReset}>重置筛选</Button>}
          />
        ) : null}

        {!loading && !error && items.length > 0 ? (
          <>
            <div className="audit-meta" style={{ padding: 'var(--pn-space-3) var(--pn-space-5)' }}>
              <span>快照时间 {page ? formatDateTime(page.snapshotAt) : '—'}</span>
              <span>·</span>
              <span>
                共 {page?.items.length ?? 0} 条
                {page?.nextCursor ? '（还有更多，请细化筛选）' : '（已显示本次查询全部）'}
              </span>
              <span>·</span>
              <span className={page?.chainValid ? 'chain-ok' : ''}>
                {page?.chainValid ? '链头校验通过' : '链状态未知'}
              </span>
            </div>
            <div className="table-wrap">
              <table className="table">
                <caption className="visually-hidden">审计日志列表</caption>
                <thead>
                  <tr>
                    <th scope="col">时间</th>
                    <th scope="col">操作人</th>
                    <th scope="col">动作</th>
                    <th scope="col">对象</th>
                    <th scope="col">结果</th>
                    <th scope="col">详情 / 追踪</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((event: AuditEvent) => (
                    <tr key={event.eventId}>
                      <td className="mono">{formatDateTime(event.at)}</td>
                      <td>
                        <div style={{ fontWeight: 500 }}>{event.actor.name}</div>
                        <div className="tertiary" style={{ fontSize: 'var(--pn-text-caption)' }}>
                          {event.actor.role} · {event.actor.id}
                        </div>
                      </td>
                      <td>{event.actionLabel}</td>
                      <td>
                        <div>{event.targetLabel}</div>
                        <div className="package-id">{event.targetType}</div>
                      </td>
                      <td>
                        <Badge tone={event.result === 'allow' ? 'success' : 'error'} dot>
                          {event.result === 'allow' ? '允许' : '拒绝'}
                        </Badge>
                      </td>
                      <td className="cell-wrap">
                        <div>{event.detail}</div>
                        <div
                          className="tertiary mono"
                          style={{ fontSize: 'var(--pn-text-caption)' }}
                        >
                          {event.traceId}
                        </div>
                        {/* 审计可核验性：展开即可读出完整前序/当前哈希，便于与导出文件比对 */}
                        <details className="tertiary" style={{ marginTop: 'var(--pn-space-1)' }}>
                          <summary style={{ cursor: 'pointer' }}>链字段</summary>
                          <div
                            className="mono"
                            style={{
                              fontSize: 'var(--pn-text-caption)',
                              wordBreak: 'break-all',
                            }}
                          >
                            prevHash {event.prevHash}
                            <br />
                            hash {event.hash}
                          </div>
                        </details>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </section>

      <ConfirmDialog
        open={exportOpen}
        title={fullExport ? '确认全量导出审计日志' : '确认导出审计日志'}
        description={
          fullExport
            ? '当前没有筛选条件，将导出当前组织全部审计记录。全量导出属敏感动作，必须二次确认。'
            : '将按当前筛选条件导出审计记录。'
        }
        consequence="导出文件包含水印四要素与 traceId；导出行为将写入审计日志，不可撤销。"
        confirmLabel="确认导出 CSV"
        requireReason
        reasonLabel="导出用途声明"
        reasonPlaceholder="例如：季度内控抽查（至少 5 个字，将写入文件首行与审计）"
        busy={exportBusy}
        error={exportError}
        onCancel={() => {
          if (!exportBusy) setExportOpen(false);
        }}
        onConfirm={exportCsv}
      />

      <ConfirmDialog
        open={noteOpen}
        title="记录审计批注"
        description="批注将作为一条独立事件写入服务端审计哈希链，与导出/审批共用同一防篡改链路。"
        consequence="批注内容不可修改、不可删除；服务端按 report:approve 权限判定。"
        confirmLabel="写入批注"
        requireReason
        reasonLabel="批注内容"
        reasonPlaceholder="例如：Q4 内控复查发现该单据需关联工单号（5-500 字）"
        busy={noteBusy}
        error={noteError}
        onCancel={() => {
          if (!noteBusy) setNoteOpen(false);
        }}
        onConfirm={submitNote}
      />
    </div>
  );
}

function buildQuery(filters: AuditFilters): AuditQuery {
  const query: AuditQuery = { limit: 100 };
  if (filters.from) query.from = filters.from;
  if (filters.to) query.to = filters.to;
  if (filters.actorId) query.actorId = filters.actorId;
  if (filters.action) query.action = filters.action;
  if (filters.result) query.result = filters.result;
  return query;
}

export function AuditPage(): JSX.Element {
  const api = useAdminApi();
  const sessionState = useAsync(() => api.getSession(), 'session');
  const [filters, setFilters] = useState<AuditFilters>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<AuditFilters>(EMPTY_FILTERS);
  const auditState = useAsync(
    () => api.listAudit(buildQuery(applied)),
    `audit:${applied.from}:${applied.to}:${applied.actorId}:${applied.action}:${applied.result}`,
  );

  if (sessionState.status === 'loading') return <Skeleton rows={8} />;
  if (sessionState.status === 'error' || !sessionState.data) {
    return (
      <StateBlock
        tone={sessionState.status === 'error' ? 'error' : 'empty'}
        title="会话加载失败"
        description={sessionState.error?.message ?? '请重新登录后再访问审计日志。'}
        action={<Button onClick={sessionState.reload}>重新加载</Button>}
      />
    );
  }

  const session = sessionState.data;
  return (
    <AuditView
      session={session}
      page={auditState.data}
      filters={filters}
      applied={applied}
      onFilters={setFilters}
      onApply={() => setApplied(filters)}
      onReset={() => {
        setFilters(EMPTY_FILTERS);
        setApplied(EMPTY_FILTERS);
      }}
      onReload={() => {
        auditState.reload();
      }}
      onAddNote={async (note) => {
        const result = await api.addAuditNote(note);
        auditState.reload();
        return result;
      }}
      loading={auditState.status === 'loading'}
      error={auditState.error}
      onExport={async (purpose) => {
        const result = await api.exportAudit({
          query: buildQuery(applied),
          purpose,
          actor: session.user,
          // 服务端会校验「声明角色确实具备 report.export」；多角色时取最小的合格角色
          role: pickRoleForAction(session.user.roles, 'report', 'export') ?? 'ADM-AUD',
        });
        auditState.reload();
        return result;
      }}
    />
  );
}

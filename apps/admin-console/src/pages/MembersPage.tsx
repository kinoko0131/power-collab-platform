/**
 * 成员与角色。
 * E6 起本页具备真实写路径：详情内可调整后台角色（POST /admin/members/{userId}/roles），
 * 服务端执行范围/越级/自我变更三重守卫并写入审计；启停与许可仍属 P1，不提供入口。
 * 作者：Sam（@sam）
 */
import { useState } from 'react';
import type { DepartmentNode, Member, MemberQuery, MemberStatus, RoleId } from '../api/types';
import { useAdminApi } from '../api/context';
import { useAsync } from '../hooks/useAsync';
import { Badge } from '../components/Badge';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { Modal } from '../components/Modal';
import { PageHeader } from '../components/PageHeader';
import { Skeleton, StateBlock } from '../components/States';
import { useToast } from '../components/Toast';
import { formatDateTime } from '../lib/format';
import { ROLES, getRole } from '../domain/permissions';

const STATUS_LABEL: Record<
  MemberStatus,
  { text: string; tone: 'success' | 'warning' | 'neutral' }
> = {
  active: { text: '在职', tone: 'success' },
  disabled: { text: '已停用', tone: 'warning' },
  left: { text: '已离职', tone: 'neutral' },
};

interface MemberFilters {
  q: string;
  deptId: string;
  role: string;
  status: string;
}

function DepartmentTree({
  nodes,
  selected,
  onSelect,
}: {
  nodes: DepartmentNode[];
  selected: string;
  onSelect: (deptId: string) => void;
}): JSX.Element {
  return (
    <ul className="dept-tree" aria-label="部门树">
      {nodes.map((node) => (
        <li key={node.deptId}>
          <button
            type="button"
            className="dept-node"
            aria-current={selected === node.deptId ? 'true' : undefined}
            onClick={() => onSelect(node.deptId)}
          >
            <span>{node.name}</span>
            <span className="dept-count mono">{node.memberCount}</span>
          </button>
          {node.children.length > 0 ? (
            <DepartmentTree nodes={node.children} selected={selected} onSelect={onSelect} />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

interface MembersViewProps {
  members: Member[];
  total: number;
  departments: DepartmentNode[];
  filters: MemberFilters;
  onFilters: (next: MemberFilters) => void;
  onReload: () => void;
  pageIndex?: number;
  pageCount?: number;
  canPrev?: boolean;
  canNext?: boolean;
  onPrev?: () => void;
  onNext?: () => void;
  /** E6 写路径：角色调整，成功后由调用方刷新列表 */
  onAssignRoles: (userId: string, roles: RoleId[], reason: string) => Promise<Member>;
  loading?: boolean;
  error?: Error | null;
}

export function MembersView({
  members,
  total,
  departments,
  filters,
  onFilters,
  onReload,
  pageIndex = 1,
  pageCount = 1,
  canPrev = false,
  canNext = false,
  onPrev,
  onNext,
  onAssignRoles,
  loading = false,
  error = null,
}: MembersViewProps): JSX.Element {
  const { notify } = useToast();
  const [detail, setDetail] = useState<Member | null>(null);
  const [roleDraft, setRoleDraft] = useState<RoleId[]>([]);
  const [roleReason, setRoleReason] = useState('');
  const [roleBusy, setRoleBusy] = useState(false);
  const [roleError, setRoleError] = useState<string | null>(null);

  const openDetail = (member: Member): void => {
    setDetail(member);
    setRoleDraft(member.roles);
    setRoleReason('');
    setRoleError(null);
    setRoleBusy(false);
  };

  const submitRoles = async (): Promise<void> => {
    if (!detail) return;
    setRoleBusy(true);
    setRoleError(null);
    try {
      const fresh = await onAssignRoles(detail.userId, roleDraft, roleReason);
      notify('success', `${fresh.name} 的角色已更新为 ${fresh.roles.length} 项并留痕。`);
      setDetail(fresh);
    } catch (err) {
      setRoleError(err instanceof Error ? err.message : '角色保存失败，请重试');
    } finally {
      setRoleBusy(false);
    }
  };
  // 同步时间取当前页成员的真实 lastSyncedAt，不再使用写死的演示时间
  const latestSync = members.reduce<string | null>((latest, member) => {
    if (!latest) return member.lastSyncedAt;
    return member.lastSyncedAt > latest ? member.lastSyncedAt : latest;
  }, null);
  const delayMinutes = latestSync
    ? Math.max(0, Math.round((Date.now() - Date.parse(latestSync)) / 60_000))
    : null;

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="P0 · 组织治理"
        title="成员与角色"
        description="账号主数据以钉钉通讯录为准，角色映射到 7 类管理角色。E6 起支持后台角色调整：服务端按部门范围/越级/自我变更守卫并留审计。"
        actions={
          <Button variant="secondary" icon="refresh" onClick={onReload}>
            刷新
          </Button>
        }
      />

      <div className="notice notice-info" role="note">
        <Icon name="info" />
        <span>
          边界：详情内可调整后台角色（需填写理由，落审计哈希链）；启用/停用与许可开关属
          P1，本页仍不提供入口。权限不足或越出部门范围时服务端返回 SCOPE_DENIED。
        </span>
      </div>

      <div className="members-layout">
        <aside className="card dept-panel">
          <div className="card-header">
            <div>
              <div className="card-title">组织架构</div>
              <div className="card-subtitle">共 {total} 名成员</div>
            </div>
          </div>
          <div className="card-body" style={{ padding: 'var(--pn-space-3)' }}>
            <button
              type="button"
              className="dept-node"
              aria-current={filters.deptId === '' ? 'true' : undefined}
              onClick={() => onFilters({ ...filters, deptId: '' })}
            >
              <span>全部部门</span>
              <span className="dept-count mono">{total}</span>
            </button>
            <DepartmentTree
              nodes={departments}
              selected={filters.deptId}
              onSelect={(deptId) => onFilters({ ...filters, deptId })}
            />
            <div className="field-hint" style={{ marginTop: 'var(--pn-space-3)' }}>
              {latestSync ? (
                <>
                  最近同步：{formatDateTime(latestSync)}
                  <br />
                  同步延迟 {delayMinutes} 分钟，
                  {delayMinutes !== null && delayMinutes <= 5
                    ? '低于 5 分钟阈值。'
                    : '超过 5 分钟阈值。'}
                </>
              ) : (
                '当前页暂无可用的同步时间。'
              )}
            </div>
          </div>
        </aside>

        <section className="card" style={{ minWidth: 0 }}>
          <div className="toolbar">
            <div className="field toolbar-grow">
              <label className="field-label" htmlFor="member-search">
                搜索成员
              </label>
              <div className="search-wrap">
                <span className="search-icon" aria-hidden="true">
                  <Icon name="search" />
                </span>
                <input
                  id="member-search"
                  className="input"
                  type="search"
                  placeholder="姓名、工号、岗位或部门"
                  value={filters.q}
                  onChange={(event) => onFilters({ ...filters, q: event.target.value })}
                />
              </div>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="member-role">
                角色
              </label>
              <select
                id="member-role"
                className="select"
                value={filters.role}
                onChange={(event) => onFilters({ ...filters, role: event.target.value })}
              >
                <option value="">全部角色</option>
                {ROLES.map((role) => (
                  <option key={role.id} value={role.id}>
                    {role.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="member-status">
                状态
              </label>
              <select
                id="member-status"
                className="select"
                value={filters.status}
                onChange={(event) => onFilters({ ...filters, status: event.target.value })}
              >
                <option value="">全部状态</option>
                <option value="active">在职</option>
                <option value="disabled">已停用</option>
                <option value="left">已离职</option>
              </select>
            </div>
          </div>

          {loading ? <Skeleton rows={6} /> : null}
          {error ? (
            <StateBlock
              tone="error"
              title="成员列表加载失败"
              description={error.message}
              action={<Button onClick={onReload}>重新加载</Button>}
            />
          ) : null}
          {!loading && !error && members.length === 0 ? (
            <StateBlock
              title="没有匹配的成员"
              description="尝试清空搜索词或切换部门；组织同步后再试。"
              action={
                <Button onClick={() => onFilters({ q: '', deptId: '', role: '', status: '' })}>
                  重置筛选
                </Button>
              }
            />
          ) : null}

          {!loading && !error && members.length > 0 ? (
            <div className="table-wrap">
              <table className="table">
                <caption className="visually-hidden">
                  成员列表，共 {total} 条，当前显示 {members.length} 条
                </caption>
                <thead>
                  <tr>
                    <th scope="col">成员</th>
                    <th scope="col">部门 / 岗位</th>
                    <th scope="col">管理角色</th>
                    <th scope="col">许可状态</th>
                    <th scope="col">账号状态</th>
                    <th scope="col">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {members.map((member) => {
                    const allow = member.entitlements.filter(
                      (item) => item.effect === 'allow',
                    ).length;
                    const deny = member.entitlements.filter(
                      (item) => item.effect === 'deny',
                    ).length;
                    return (
                      <tr key={member.userId}>
                        <td>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 'var(--pn-space-3)',
                            }}
                          >
                            <span className="avatar" aria-hidden="true">
                              {member.name.slice(0, 1)}
                            </span>
                            <div>
                              <div style={{ fontWeight: 500 }}>{member.name}</div>
                              <div className="package-id">{member.personId}</div>
                            </div>
                          </div>
                        </td>
                        <td>
                          <div>{member.primaryDeptName}</div>
                          <div className="tertiary" style={{ fontSize: 'var(--pn-text-caption)' }}>
                            {member.title}
                          </div>
                        </td>
                        <td>
                          <div className="tag-row">
                            {member.roles.map((role) => (
                              <Badge key={role} tone="brand">
                                {getRole(role).name}
                              </Badge>
                            ))}
                          </div>
                        </td>
                        <td>
                          <span className="badge badge-success">允许 {allow}</span>{' '}
                          {deny > 0 ? <span className="badge badge-error">禁止 {deny}</span> : null}
                        </td>
                        <td>
                          <Badge tone={STATUS_LABEL[member.status].tone} dot>
                            {STATUS_LABEL[member.status].text}
                          </Badge>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-link btn-sm"
                            onClick={() => openDetail(member)}
                            aria-label={`查看 ${member.name} 的详情`}
                          >
                            查看
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}

          {!loading && !error && members.length > 0 ? (
            <div
              className="audit-meta"
              style={{
                padding: 'var(--pn-space-3) var(--pn-space-5)',
                justifyContent: 'space-between',
              }}
            >
              <span>
                第 {pageIndex} / {pageCount} 页 · 共 {total} 条
              </span>
              <div className="page-actions">
                <Button variant="secondary" disabled={!canPrev} onClick={onPrev}>
                  上一页
                </Button>
                <Button variant="secondary" disabled={!canNext} onClick={onNext}>
                  下一页
                </Button>
              </div>
            </div>
          ) : null}
        </section>
      </div>

      <Modal
        open={detail !== null}
        title={detail ? `${detail.name} · 成员详情` : '成员详情'}
        onClose={() => setDetail(null)}
        size="lg"
        footer={
          <Button variant="secondary" onClick={() => setDetail(null)}>
            关闭
          </Button>
        }
      >
        {detail ? (
          <div className="page-stack">
            <dl className="detail-list">
              <dt>姓名</dt>
              <dd>
                {detail.name}（{detail.personId}）
              </dd>
              <dt>用户 ID</dt>
              <dd className="mono">{detail.userId}</dd>
              <dt>主部门</dt>
              <dd>{detail.primaryDeptName}</dd>
              <dt>兼任部门</dt>
              <dd>{detail.deptNames.join('、')}</dd>
              <dt>岗位</dt>
              <dd>{detail.title}</dd>
              <dt>账号状态</dt>
              <dd>
                <Badge tone={STATUS_LABEL[detail.status].tone} dot>
                  {STATUS_LABEL[detail.status].text}
                </Badge>
              </dd>
              <dt>管理角色</dt>
              <dd className="tag-row">
                {detail.roles.map((role: RoleId) => (
                  <Badge key={role} tone="brand">
                    {getRole(role).name} · {role}
                  </Badge>
                ))}
              </dd>
              <dt>最近同步</dt>
              <dd className="mono">{formatDateTime(detail.lastSyncedAt)}</dd>
              <dt>入职日期</dt>
              <dd className="mono">{detail.joinedAt}</dd>
            </dl>

            <div>
              <div className="card-title" style={{ marginBottom: 'var(--pn-space-2)' }}>
                使用许可
              </div>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">资源</th>
                      <th scope="col">状态</th>
                      <th scope="col">理由</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.entitlements.map((item) => (
                      <tr key={`${item.resourceType}-${item.resourceId}`}>
                        <td>{item.label}</td>
                        <td>
                          <Badge tone={item.effect === 'allow' ? 'success' : 'error'}>
                            {item.effect === 'allow' ? '允许使用' : '禁止使用'}
                          </Badge>
                        </td>
                        <td className="cell-wrap">{item.reason ?? '按组织策略授予'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <div className="card-title" style={{ marginBottom: 'var(--pn-space-2)' }}>
                后台角色调整（真实写入服务端并留审计）
              </div>
              <div className="tag-row" style={{ marginBottom: 'var(--pn-space-2)' }}>
                {ROLES.map((role) => (
                  <label
                    key={role.id}
                    className="badge"
                    title={role.duty}
                    style={{ cursor: 'pointer', userSelect: 'none' }}
                  >
                    <input
                      type="checkbox"
                      style={{ marginRight: 6 }}
                      checked={roleDraft.includes(role.id)}
                      disabled={roleBusy}
                      onChange={(event) =>
                        setRoleDraft((current) =>
                          event.target.checked
                            ? [...current, role.id]
                            : current.filter((id) => id !== role.id),
                        )
                      }
                    />
                    {role.name} · {role.id}
                  </label>
                ))}
              </div>
              <div className="field">
                <label className="field-label" htmlFor="member-role-reason">
                  变更理由（≥5 字，写入审计）
                </label>
                <input
                  id="member-role-reason"
                  className="input"
                  value={roleReason}
                  disabled={roleBusy}
                  onChange={(event) => setRoleReason(event.target.value)}
                  placeholder="例如：岗位调动至信息化管理部"
                />
              </div>
              {roleError ? (
                <div className="notice notice-warning" role="alert">
                  {roleError}
                </div>
              ) : null}
              <div style={{ marginTop: 'var(--pn-space-2)' }}>
                <Button variant="primary" onClick={() => void submitRoles()} disabled={roleBusy}>
                  {roleBusy ? '保存中…' : '保存角色变更'}
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

/** P0 成员列表的每页条数；服务端游标分页，前端只保留已访问过的游标栈 */
const PAGE_SIZE = 8;

export function MembersPage(): JSX.Element {
  const api = useAdminApi();
  const [filters, setFilters] = useState<MemberFilters>({
    q: '',
    deptId: '',
    role: '',
    status: '',
  });
  const [cursors, setCursors] = useState<string[]>(['']);
  const cursor = cursors[cursors.length - 1] ?? '';

  const query: MemberQuery = { limit: PAGE_SIZE };
  if (cursor) query.cursor = cursor;
  if (filters.q) query.q = filters.q;
  if (filters.deptId) query.deptId = filters.deptId;
  if (filters.role) query.role = filters.role as RoleId;
  if (filters.status) query.status = filters.status as MemberStatus;
  const key = `members:${filters.q}:${filters.deptId}:${filters.role}:${filters.status}:${cursor}`;

  const departmentState = useAsync(() => api.getDepartments(), 'departments');
  const memberState = useAsync(() => api.listMembers(query), key);

  const departments = departmentState.data ?? [];
  const data = memberState.data;
  const total = data?.total ?? 0;
  return (
    <MembersView
      members={data?.items ?? []}
      total={total}
      departments={departments}
      filters={filters}
      onFilters={(next) => {
        setFilters(next);
        setCursors(['']);
      }}
      onReload={memberState.reload}
      pageIndex={cursors.length}
      pageCount={Math.max(1, Math.ceil(total / PAGE_SIZE))}
      canPrev={cursors.length > 1}
      canNext={Boolean(data?.nextCursor)}
      onPrev={() => setCursors((current) => current.slice(0, -1))}
      onAssignRoles={async (userId, roles, reason) => {
        const fresh = await api.assignMemberRoles(userId, { roles, reason });
        memberState.reload();
        return fresh;
      }}
      onNext={() =>
        setCursors((current) => {
          const next = memberState.data?.nextCursor;
          return next ? [...current, next] : current;
        })
      }
      loading={memberState.status === 'loading' || departmentState.status === 'loading'}
      error={memberState.error}
    />
  );
}

/**
 * 角色与权限矩阵（P0 可视化 + 最小权限校验）。
 * 98 格逐格来自 spec/45 §2.3；按 §1.5，角色/策略写操作属 P1，本页不提供编辑入口。
 * 作者：Sam（@sam）
 */
import { useState } from 'react';
import type {
  AdminAction,
  DecisionCheck,
  MatrixCell,
  PermissionLevel,
  ResourceId,
  RoleId,
} from '../api/types';
import { Badge } from '../components/Badge';
import { Icon } from '../components/Icon';
import { PageHeader } from '../components/PageHeader';
import {
  PERMISSION_MATRIX,
  ROLES,
  RESOURCES,
  checkPermission,
  describeCell,
  getCell,
  getResource,
  leastPrivilegeRoles,
} from '../domain/permissions';

const LEVEL_META: Record<PermissionLevel, { label: string; desc: string }> = {
  F: { label: 'F', desc: '全权（增删改 + 审批）' },
  W: { label: 'W', desc: '写（不可审批 / 删除）' },
  C: { label: 'C', desc: '写，需二次确认' },
  R: { label: 'R', desc: '只读' },
  '-': { label: '—', desc: '无权（写操作 403）' },
};

const ACTIONS: Array<{ value: AdminAction; label: string }> = [
  { value: 'read', label: '查看 read' },
  { value: 'write', label: '写入 write' },
  { value: 'approve', label: '审批 approve' },
  { value: 'delete', label: '删除 delete' },
  { value: 'export', label: '导出 export' },
];

type ScopeChoice = 'none' | 'in' | 'out';
type SelfChoice = 'none' | 'yes' | 'no';

function levelCounts(): Record<PermissionLevel, number> {
  const counts: Record<PermissionLevel, number> = { F: 0, W: 0, C: 0, R: 0, '-': 0 };
  for (const cell of PERMISSION_MATRIX.cells) counts[cell.level] += 1;
  return counts;
}

interface MatrixViewProps {
  selected: MatrixCell;
  onSelect: (cell: MatrixCell) => void;
}

export function PermissionMatrixView({ selected, onSelect }: MatrixViewProps): JSX.Element {
  const counts = levelCounts();

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="P1 · 治理视图（只读）"
        title="角色与权限矩阵"
        description="7 个管理角色 × 14 类资源，共 98 格。矩阵为策略可视化与最小权限校验；按 spec/45 §1.5，P0 不提供写入入口。"
        actions={<Badge tone="neutral">只读 · P1 开放编辑</Badge>}
      />

      <div className="notice notice-info" role="note">
        <Icon name="info" />
        <span>
          写边界：策略/端点写配置属
          P1。本页用于核对矩阵、演示最小权限判定；任何写请求仍会被服务端拒绝并记审计。
        </span>
      </div>

      <div className="stat-grid">
        <div className="card stat-card">
          <div className="stat-label">矩阵格子</div>
          <div className="stat-value">{PERMISSION_MATRIX.cells.length}</div>
          <div className="stat-note">7 × 14 = 98，逐格来自 spec/45 §2.3</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">全权 F</div>
          <div className="stat-value">{counts.F}</div>
          <div className="stat-note">含审批；仅治理角色持有</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">需二次确认 C</div>
          <div className="stat-value">{counts.C}</div>
          <div className="stat-note">全量导出等敏感动作</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">无权 —</div>
          <div className="stat-value">{counts['-']}</div>
          <div className="stat-note">写操作必须 403 并审计</div>
        </div>
      </div>

      <div className="split-2 matrix-layout">
        <section className="card" style={{ minWidth: 0 }}>
          <div className="card-header">
            <div>
              <div className="card-title">权限矩阵</div>
              <div className="card-subtitle">点击任意格子查看范围与判定说明</div>
            </div>
            <div className="matrix-legend" aria-label="矩阵图例">
              {(Object.keys(LEVEL_META) as PermissionLevel[]).map((level) => (
                <span key={level}>
                  <i data-level={level} className={`matrix-cell`} aria-hidden="true">
                    {LEVEL_META[level].label}
                  </i>
                  {LEVEL_META[level].desc}
                </span>
              ))}
            </div>
          </div>
          <div className="matrix-scroll">
            <table className="matrix">
              <caption className="visually-hidden">
                角色 × 资源权限矩阵，共 98 格。行是资源，列是角色。
              </caption>
              <thead>
                <tr>
                  <th scope="col">资源 \ 角色</th>
                  {PERMISSION_MATRIX.roles.map((role) => (
                    <th scope="col" key={role.id}>
                      <div>{role.name}</div>
                      <div className="tertiary" style={{ fontSize: 'var(--pn-text-caption)' }}>
                        {role.id}
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {PERMISSION_MATRIX.resources.map((resource) => (
                  <tr key={resource.id}>
                    <td>
                      <div style={{ fontWeight: 500 }}>{resource.name}</div>
                      <div className="package-id">{resource.code}</div>
                    </td>
                    {PERMISSION_MATRIX.roles.map((role) => {
                      const cell = getCell(PERMISSION_MATRIX, role.id, resource.id);
                      const active = selected.role === role.id && selected.resource === resource.id;
                      return (
                        <td key={`${role.id}-${resource.id}`}>
                          <button
                            type="button"
                            className="matrix-cell"
                            data-level={cell.level}
                            aria-pressed={active}
                            aria-label={`${role.name} × ${resource.name}：${LEVEL_META[cell.level].desc}`}
                            onClick={() => onSelect(cell)}
                          >
                            {LEVEL_META[cell.level].label}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <MatrixInspector selected={selected} />
      </div>
    </div>
  );
}

function MatrixInspector({ selected }: { selected: MatrixCell }): JSX.Element {
  const [roles, setRoles] = useState<RoleId[]>([selected.role]);
  const [resource, setResource] = useState<ResourceId>(selected.resource);
  const [action, setAction] = useState<AdminAction>('read');
  const [scope, setScope] = useState<ScopeChoice>('none');
  const [selfTarget, setSelfTarget] = useState<SelfChoice>('none');
  const [sameApplicant, setSameApplicant] = useState(false);

  const context = {
    targetInActorDept: scope === 'none' ? null : scope === 'in',
    targetIsSelf: selfTarget === 'none' ? null : selfTarget === 'yes',
    applicantId: sameApplicant ? 'U001' : null,
    actorId: 'U001',
    targetRole: null,
  };
  const decision: DecisionCheck = checkPermission(roles, resource, action, context);
  const minimal = leastPrivilegeRoles(resource, action);

  const toggleRole = (role: RoleId): void => {
    setRoles((current) =>
      current.includes(role) ? current.filter((item) => item !== role) : [...current, role],
    );
  };

  return (
    <div className="page-stack" style={{ gap: 'var(--pn-space-4)' }}>
      <section className="card">
        <div className="card-header">
          <div>
            <div className="card-title">格子详情</div>
            <div className="card-subtitle">
              {PERMISSION_MATRIX.roles.find((role) => role.id === selected.role)?.name} ×{' '}
              {getResource(selected.resource).name}
            </div>
          </div>
          <Badge tone={selected.level === '-' ? 'error' : 'brand'}>
            {LEVEL_META[selected.level].label}
          </Badge>
        </div>
        <div className="card-body matrix-detail">
          <p style={{ margin: 0 }}>{describeCell(selected)}</p>
          <dl className="detail-list">
            <dt>权限级别</dt>
            <dd>{LEVEL_META[selected.level].desc}</dd>
            <dt>管理范围</dt>
            <dd>{selected.scope ?? '未限定（全组织）'}</dd>
            <dt>角色职责</dt>
            <dd>{PERMISSION_MATRIX.roles.find((role) => role.id === selected.role)?.duty}</dd>
          </dl>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <div className="card-title">最小权限校验</div>
            <div className="card-subtitle">组合角色、动作与范围，验证是否越权</div>
          </div>
        </div>
        <div className="card-body page-stack" style={{ gap: 'var(--pn-space-4)' }}>
          <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="field-label">当前角色（可多选，取并集）</legend>
            <div className="tag-row" style={{ gap: 'var(--pn-space-2)' }}>
              {ROLES.map((role) => (
                <label key={role.id} className="checkbox-chip">
                  <input
                    type="checkbox"
                    checked={roles.includes(role.id)}
                    onChange={() => toggleRole(role.id)}
                  />
                  <span>{role.name}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="matrix-check">
            <div className="field">
              <label className="field-label" htmlFor="checker-resource">
                资源
              </label>
              <select
                id="checker-resource"
                className="select"
                value={resource}
                onChange={(event) => setResource(event.target.value as ResourceId)}
              >
                {RESOURCES.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}（{item.code}）
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="checker-action">
                动作
              </label>
              <select
                id="checker-action"
                className="select"
                value={action}
                onChange={(event) => setAction(event.target.value as AdminAction)}
              >
                {ACTIONS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="matrix-check">
            <div className="field">
              <label className="field-label" htmlFor="checker-scope">
                目标部门范围
              </label>
              <select
                id="checker-scope"
                className="select"
                value={scope}
                onChange={(event) => setScope(event.target.value as ScopeChoice)}
              >
                <option value="none">不涉及部门</option>
                <option value="in">在主部门子树内</option>
                <option value="out">超出主部门子树</option>
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="checker-self">
                目标是否本人
              </label>
              <select
                id="checker-self"
                className="select"
                value={selfTarget}
                onChange={(event) => setSelfTarget(event.target.value as SelfChoice)}
              >
                <option value="none">不涉及本人</option>
                <option value="yes">是本人</option>
                <option value="no">非本人</option>
              </select>
            </div>
          </div>

          <label className="checkbox-chip" style={{ alignSelf: 'flex-start' }}>
            <input
              type="checkbox"
              checked={sameApplicant}
              onChange={(event) => setSameApplicant(event.target.checked)}
            />
            <span>申请人 = 当前操作人（许可审批自审场景）</span>
          </label>

          <div
            className={
              decision.allowed ? 'decision-result decision-allow' : 'decision-result decision-deny'
            }
            role="status"
          >
            <strong>{decision.allowed ? '允许' : '拒绝'}</strong> · {decision.reasonCode}
            <div>{decision.reasonText}</div>
            <div className="tertiary">
              命中角色：{decision.viaRoles.length > 0 ? decision.viaRoles.join('、') : '无'}
              ；最小必要角色：
              {minimal.length > 0
                ? minimal.map((role) => role.name).join('、')
                : '矩阵中无角色具备该动作'}
            </div>
          </div>

          <div className="field-hint">
            提示：矩阵允许不等于最终可执行，仍需许可（entitlement）与策略（policy）同时通过；部门范围与自审规则优先拒绝。
          </div>
        </div>
      </section>
    </div>
  );
}

export function PermissionMatrixPage(): JSX.Element {
  const initial = getCell(PERMISSION_MATRIX, 'ADM-ORG', 'member');
  const [selected, setSelected] = useState<MatrixCell>(initial);

  return (
    <PermissionMatrixView
      selected={selected}
      onSelect={(cell) => {
        setSelected(cell);
      }}
    />
  );
}

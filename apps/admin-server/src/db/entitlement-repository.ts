/**
 * 许可申请与生效实例（grant）的读写。
 * 决策必须「状态 + 生效对象」一起落库：只改 status 会出现「批准了但没有授权记录」的空窗。
 * 作者：Sam（@sam）
 */
import type { DatabaseSync } from 'node:sqlite';
import type { AdminRole, EntitlementGrant, EntitlementRequest } from '@aster/contracts';
import { execute, parseJsonArray, queryAll, queryOne, type SqlParam } from './sql.js';

export interface RequestRow {
  readonly requestId: string;
  readonly applicantUserId: string;
  readonly applicantName: string;
  readonly applicantDeptId: string;
  readonly applicantDeptName: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly resourceLabel: string;
  readonly reason: string;
  readonly submittedAt: string;
  readonly slaDueAt: string;
  readonly status: EntitlementRequest['status'];
  readonly requiredRole: AdminRole;
  readonly blockReason: string | null;
  readonly simulateFirstFailure: number;
}

export interface GrantRow {
  readonly grantId: string;
  readonly requestId: string;
  readonly userId: string;
  readonly userName: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly resourceLabel: string;
  readonly effect: 'allow';
  readonly orgId: string;
  readonly deptIdsJson: string;
  readonly grantedAt: string;
  readonly expiresAt: string;
  readonly grantedBy: string;
}

const REQUEST_COLUMNS = `request_id AS requestId, applicant_user_id AS applicantUserId,
  applicant_name AS applicantName, applicant_dept_id AS applicantDeptId,
  applicant_dept_name AS applicantDeptName, resource_type AS resourceType,
  resource_id AS resourceId, resource_label AS resourceLabel, reason,
  submitted_at AS submittedAt, sla_due_at AS slaDueAt, status,
  required_role AS requiredRole, block_reason AS blockReason,
  simulate_first_failure AS simulateFirstFailure`;

const GRANT_COLUMNS = `grant_id AS grantId, request_id AS requestId, user_id AS userId,
  user_name AS userName, resource_type AS resourceType, resource_id AS resourceId,
  resource_label AS resourceLabel, effect, org_id AS orgId, dept_ids AS deptIdsJson,
  granted_at AS grantedAt, expires_at AS expiresAt, granted_by AS grantedBy`;

export function listRequests(db: DatabaseSync): RequestRow[] {
  return queryAll<RequestRow>(
    db,
    `SELECT ${REQUEST_COLUMNS} FROM entitlement_request ORDER BY submitted_at, request_id`,
  );
}

export function getRequest(db: DatabaseSync, requestId: string): RequestRow | null {
  return queryOne<RequestRow>(
    db,
    `SELECT ${REQUEST_COLUMNS} FROM entitlement_request WHERE request_id = ?`,
    [requestId],
  );
}

export function toRequest(row: RequestRow): EntitlementRequest {
  return {
    requestId: row.requestId,
    applicant: {
      userId: row.applicantUserId,
      name: row.applicantName,
      deptId: row.applicantDeptId,
      deptName: row.applicantDeptName,
    },
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    resourceLabel: row.resourceLabel,
    reason: row.reason,
    submittedAt: row.submittedAt,
    slaDueAt: row.slaDueAt,
    status: row.status,
    requiredRole: row.requiredRole,
    blockReason: row.blockReason,
    simulateFirstFailure: row.simulateFirstFailure !== 0,
  };
}

export function listGrants(db: DatabaseSync): GrantRow[] {
  return queryAll<GrantRow>(
    db,
    `SELECT ${GRANT_COLUMNS} FROM entitlement_grant ORDER BY granted_at, grant_id`,
  );
}

export function toGrant(row: GrantRow): EntitlementGrant {
  return {
    grantId: row.grantId,
    requestId: row.requestId,
    userId: row.userId,
    userName: row.userName,
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    resourceLabel: row.resourceLabel,
    effect: 'allow',
    scope: { orgId: row.orgId, deptIds: parseJsonArray<string>(row.deptIdsJson) },
    grantedAt: row.grantedAt,
    expiresAt: row.expiresAt,
    grantedBy: row.grantedBy,
  };
}

export interface NewGrant {
  readonly grantId: string;
  readonly requestId: string;
  readonly userId: string;
  readonly userName: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly resourceLabel: string;
  readonly orgId: string;
  readonly deptIds: readonly string[];
  readonly grantedAt: string;
  readonly expiresAt: string;
  readonly grantedBy: string;
}

/** 状态与生效对象同事务写入：要么两者都在，要么都不在 */
export function applyDecision(
  db: DatabaseSync,
  requestId: string,
  status: EntitlementRequest['status'],
  grant: NewGrant | null,
): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    execute(db, 'UPDATE entitlement_request SET status = ? WHERE request_id = ?', [
      status,
      requestId,
    ]);
    if (grant) {
      execute(
        db,
        `INSERT INTO entitlement_grant (grant_id, request_id, user_id, user_name, resource_type,
           resource_id, resource_label, effect, org_id, dept_ids, granted_at, expires_at, granted_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'allow', ?, ?, ?, ?, ?)`,
        [
          grant.grantId,
          grant.requestId,
          grant.userId,
          grant.userName,
          grant.resourceType,
          grant.resourceId,
          grant.resourceLabel,
          grant.orgId,
          JSON.stringify([...grant.deptIds]),
          grant.grantedAt,
          grant.expiresAt,
          grant.grantedBy,
        ] satisfies SqlParam[],
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

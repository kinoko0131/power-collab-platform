/**
 * RBAC 矩阵与最小权限判定测试。
 * 覆盖 98 格完整性、关键格子抽查、自审拒绝、范围拒绝与角色越级拒绝。
 * 作者：Sam（@sam）
 */
import { describe, expect, it } from 'vitest';
import {
  PERMISSION_MATRIX,
  ROLES,
  RESOURCES,
  checkPermission,
  getCell,
  leastPrivilegeRoles,
  pickRoleForAction,
} from './permissions';

describe('98 格权限矩阵', () => {
  it('7 角色 × 14 资源 = 98 格，且每格唯一', () => {
    expect(ROLES).toHaveLength(7);
    expect(RESOURCES).toHaveLength(14);
    expect(PERMISSION_MATRIX.cells).toHaveLength(98);
    const keys = new Set(PERMISSION_MATRIX.cells.map((cell) => `${cell.role}:${cell.resource}`));
    expect(keys.size).toBe(98);
  });

  it('逐角色覆盖全部 14 个资源', () => {
    for (const role of ROLES) {
      const cells = PERMISSION_MATRIX.cells.filter((cell) => cell.role === role.id);
      expect(cells).toHaveLength(14);
    }
  });

  it('关键格子与 spec/45 §2.3 一致', () => {
    expect(getCell(PERMISSION_MATRIX, 'ADM-SUPER', 'org').level).toBe('F');
    expect(getCell(PERMISSION_MATRIX, 'ADM-ORG', 'member').level).toBe('F');
    expect(getCell(PERMISSION_MATRIX, 'ADM-DEPT', 'member').level).toBe('W');
    expect(getCell(PERMISSION_MATRIX, 'ADM-USER', 'member').level).toBe('R');
    expect(getCell(PERMISSION_MATRIX, 'ADM-AUD', 'audit').level).toBe('R');
    expect(getCell(PERMISSION_MATRIX, 'ADM-REV', 'review').level).toBe('W');
    expect(getCell(PERMISSION_MATRIX, 'ADM-TPL', 'template').level).toBe('F');
  });
});

describe('最小权限判定', () => {
  it('组织管理员可审批本组织许可', () => {
    const decision = checkPermission(['ADM-ORG'], 'entitlement', 'write', {
      actorId: 'U001',
      applicantId: 'U002',
    });
    expect(decision.allowed).toBe(true);
    expect(decision.reasonCode).toBe('OK');
  });

  it('申请人自审被拒绝（APPROVAL_SELF_DENIED）', () => {
    const decision = checkPermission(['ADM-ORG'], 'entitlement', 'approve', {
      actorId: 'U001',
      applicantId: 'U001',
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reasonCode).toBe('APPROVAL_SELF_DENIED');
  });

  it('部门管理员越出主部门子树被拒绝（SCOPE_DENIED）', () => {
    const decision = checkPermission(['ADM-DEPT'], 'member', 'write', {
      targetInActorDept: false,
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reasonCode).toBe('SCOPE_DENIED');
  });

  it('普通用户仅能在本人范围只读', () => {
    expect(checkPermission(['ADM-USER'], 'member', 'read', { targetIsSelf: true }).allowed).toBe(
      true,
    );
    expect(checkPermission(['ADM-USER'], 'member', 'read', { targetIsSelf: false }).allowed).toBe(
      false,
    );
  });

  it('组织管理员不可授予超级管理员（ROLE_ESCALATION_DENIED）', () => {
    const decision = checkPermission(['ADM-ORG'], 'role', 'write', {
      targetRole: 'ADM-SUPER',
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reasonCode).toBe('ROLE_ESCALATION_DENIED');
  });

  it('需二次确认的 C 级动作返回 CONFIRM_REQUIRED', () => {
    const decision = checkPermission(['ADM-AUD'], 'report', 'export');
    expect(decision.allowed).toBe(true);
    expect(decision.level).toBe('C');
    expect(decision.reasonCode).toBe('CONFIRM_REQUIRED');
  });

  it('导出门槛与服务端一致：ADM-DEPT / ADM-ORG 不可导出，ADM-AUD 可', () => {
    expect(checkPermission(['ADM-DEPT'], 'report', 'export').allowed).toBe(false);
    expect(checkPermission(['ADM-ORG'], 'report', 'export').allowed).toBe(false);
    expect(checkPermission(['ADM-AUD'], 'report', 'export').allowed).toBe(true);
    expect(pickRoleForAction(['ADM-DEPT', 'ADM-AUD'], 'report', 'export')).toBe('ADM-AUD');
  });

  it('最小必要角色：成员写入只需部门管理员', () => {
    const roles = leastPrivilegeRoles('member', 'write');
    expect(roles.map((role) => role.id)).toEqual(['ADM-DEPT']);
  });
});

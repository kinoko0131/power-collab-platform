/**
 * 身份快照类型：授权成功时冻结，令牌签发与会话恢复都以该结构为准。
 *
 * 字段命名与客户端 `gateway-client.ts` 的 GatewayIdentity / OrgSnapshot 逐字段对齐：
 * deptPath 是可展示的人类可读路径（如「示例集团/研发部」），不是部门 ID 数组。
 *
 * 作者：Sam（@sam）
 */
export interface GatewayUser {
  readonly userId: string;
  readonly unionId: string;
  readonly displayName: string;
  readonly title: string;
  readonly deptIds: readonly number[];
  /** 与客户端 DirectoryUser 一致：left / disabled / active */
  readonly status: 'active' | 'left' | 'disabled';
}

export interface FrozenIdentity {
  readonly user: GatewayUser;
  readonly orgId: string;
  readonly orgName: string;
  readonly deptId: number;
  /** 人类可读部门路径，如「示例集团/研发部」 */
  readonly deptPath: string;
  readonly roles: readonly string[];
  readonly clearance: string;
  readonly licenses: readonly string[];
}

/**
 * 组织全量快照，供客户端 `/org/sync/full` 直接落库。
 * licenses 是「org 级 ∪ 当前请求者」的许可字符串数组，避免把其他成员的许可泄露给当前用户。
 */
export interface OrgSnapshot {
  readonly orgId: string;
  readonly orgName: string;
  readonly orgVersion: string;
  readonly syncedAt: number;
  readonly departments: readonly {
    deptId: number;
    name: string;
    parentId: number;
    path: string;
    order: number;
    status: 'active';
  }[];
  readonly members: readonly {
    userId: string;
    unionId: string;
    displayName: string;
    title: string;
    deptIds: readonly number[];
    status: 'active' | 'left' | 'disabled';
    modifiedAt: number;
  }[];
  readonly licenses: readonly string[];
}

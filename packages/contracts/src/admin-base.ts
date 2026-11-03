/**
 * 管理后台契约的公共基元：角色、错误码映射、时间与分页壳。
 * 单独成文件，使 `admin-api.ts` 与 `admin-catalog.ts` 共享同一份定义而不产生循环依赖。
 * 作者：Sam（@sam）
 */
import { z, type ZodType, type ZodTypeAny } from 'zod';

/** 后台角色（与 admin-console 的 RoleId 保持一致） */
export const ADMIN_ROLES = [
  'ADM-SUPER',
  'ADM-ORG',
  'ADM-DEPT',
  'ADM-TPL',
  'ADM-REV',
  'ADM-AUD',
  'ADM-USER',
] as const;
export const AdminRoleSchema = z.enum(ADMIN_ROLES);
export type AdminRole = z.infer<typeof AdminRoleSchema>;

/**
 * 后台 HTTP 错误码：与 401/403/503 的映射是契约的一部分。
 * 注意这些码不进入 IPC 的 `ERROR_REGISTRY`（后者仅承载 ASTER-* 应用错误）。
 */
export const ADMIN_ERROR_CODE_VALUES = [
  'UNAUTHENTICATED',
  /** 通用 400：请求体/查询串不满足 schema；原契约只有 REASON_REQUIRED，无法覆盖其它校验失败 */
  'INVALID_REQUEST',
  'REASON_REQUIRED',
  'APPROVAL_SELF_DENIED',
  'SCOPE_DENIED',
  'ROLE_ESCALATION_DENIED',
  'NOT_FOUND',
  'SERVICE_BUSY',
] as const;
export type AdminErrorCode = (typeof ADMIN_ERROR_CODE_VALUES)[number];
export const AdminErrorCodeSchema = z.enum(ADMIN_ERROR_CODE_VALUES);

/** 错误码 → HTTP 状态码的唯一映射 */
export const ADMIN_ERROR_STATUS: Readonly<Record<AdminErrorCode, number>> = Object.freeze({
  UNAUTHENTICATED: 401,
  INVALID_REQUEST: 400,
  REASON_REQUIRED: 400,
  APPROVAL_SELF_DENIED: 403,
  SCOPE_DENIED: 403,
  ROLE_ESCALATION_DENIED: 403,
  NOT_FOUND: 404,
  SERVICE_BUSY: 503,
});

export const AdminErrorSchema = z.object({
  code: AdminErrorCodeSchema,
  message: z.string().min(1),
});

/** 带时区偏移的 ISO 8601；不带偏移的 naive 时间一律拒绝，避免跨时区审计时间产生歧义 */
export const IsoDateTimeSchema = z.string().datetime({ offset: true });

/** 分页壳的输出类型；条目类型随工厂入参推导，避免各处手写重复结构 */
export interface Paged<T> {
  items: T[];
  nextCursor: string | null;
  total: number;
}

/**
 * 通用分页壳。`total` 由服务端在过滤后统计，前端不再依据当页长度推断。
 * 之所以是工厂函数而非固定 schema：成员、包列表的条目 schema 不同。
 * 返回类型显式声明为 `ZodType<Paged<...>>`，使 `z.infer` 能拿到条目类型（`ZodTypeAny` 会退化为 any）。
 */
export function pagedSchema<T extends ZodTypeAny>(item: T): ZodType<Paged<z.infer<T>>> {
  return z.object({
    items: z.array(item),
    nextCursor: z.string().nullable(),
    total: z.number().int().nonnegative(),
  });
}

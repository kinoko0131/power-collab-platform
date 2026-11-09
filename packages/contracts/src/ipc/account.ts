/**
 * 账户页只读契约：身份、组织、部门、角色与许可状态。
 *
 * 数据全部来自服务端 `/me`，桌面端不提供任何写操作；
 * 许可的 effect/reason 原样透出，便于界面如实呈现被拒原因。
 *
 * 作者：Sam（@sam）
 */
import { z } from 'zod';
import { defineIpcChannel, TraceIdSchema } from './channel.js';

const IPC_ERRORS = ['ASTER-IPC-INVALID-ARGS', 'ASTER-TIMEOUT', 'ASTER-INTERNAL'] as const;

/** 账户读取失败：无会话、主进程未配置后台地址或后台不可达 */
const ACCOUNT_ERRORS = [
  ...IPC_ERRORS,
  'AUTH-2006',
  'AUTH-2002',
  'ASTER-ACCOUNT-UNCONFIGURED',
  'ASTER-ACCOUNT-UPSTREAM-UNAVAILABLE',
] as const;

export const AccountLicenseSchema = z.object({
  resourceType: z.string().min(1),
  resourceId: z.string().min(1),
  label: z.string().min(1),
  effect: z.enum(['allow', 'deny']),
  /** 被拒原因：deny 时由服务端给出，allow/未知时为 null */
  reason: z.string().nullable(),
});

export const accountGet = defineIpcChannel({
  name: 'aster.v1.account.get',
  version: 1,
  request: z.object({ traceId: TraceIdSchema }),
  response: z.object({
    userId: z.string().min(1),
    name: z.string().min(1),
    title: z.string(),
    orgId: z.string().min(1),
    orgName: z.string().min(1),
    orgStatus: z.enum(['active', 'suspended']),
    deptId: z.string().min(1),
    deptName: z.string().min(1),
    deptPath: z.string().min(1),
    roles: z.array(z.string()),
    licenses: z.array(AccountLicenseSchema),
    loginAt: z.string().nullable(),
  }),
  errorCodes: ACCOUNT_ERRORS,
  timeoutMs: 10_000,
  permission: 'auth.read',
  idempotent: true,
});

export type AccountView = z.infer<typeof accountGet.response>;
export type AccountLicense = z.infer<typeof AccountLicenseSchema>;

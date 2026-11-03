/**
 * 组织同步骨架：全量遍历部门树 + 分页拉成员，成功后一次性落库。
 *
 * 失败不推进游标：只有全部页面成功才 save()，因此异常时旧快照与旧 cursor 原样保留。
 * 本轮不做权限矩阵执行，roles 留空由后续管理端补齐。
 *
 * 作者：Sam（@sam）
 */
import { DomainError } from './auth-errors.js';
import type { DingTalkAdapter, RawDepartment } from './oidc-adapter.js';
import type { Department, Member } from './types.js';
import type { OrgSnapshot, OrgStore } from './org-store.js';

const MAX_DEPARTMENTS = 10_000;
const MAX_PAGES = 200;

export interface FullSyncInput {
  readonly adapter: DingTalkAdapter;
  readonly corpAccessToken: string;
  readonly orgId: string;
  readonly orgName: string;
  readonly rootDeptId: number;
  readonly maxDepth: number;
  readonly now: number;
}

export interface IncrementalSyncInput {
  readonly adapter: DingTalkAdapter;
  readonly corpAccessToken: string;
  readonly orgId: string;
  readonly orgName: string;
  readonly rootDeptId: number;
  readonly now: number;
}

export interface OrgSyncService {
  fullSync(input: FullSyncInput): Promise<OrgSnapshot>;
  incrementalSync(input: IncrementalSyncInput): Promise<OrgSnapshot>;
  snapshot(): Promise<OrgSnapshot | null>;
  /**
   * 网关全量同步结果落库：调用方必须先完成整体校验，
   * 只要走进这里就是完整快照，旧缓存被原子替换。
   */
  applyRemote(snapshot: OrgSnapshot): Promise<OrgSnapshot>;
}

function assertNoCycle(byId: ReadonlyMap<number, RawDepartment>, candidate: RawDepartment): void {
  if (byId.has(candidate.deptId)) {
    throw new DomainError('ORG-3003', `部门 ${candidate.deptId} 重复出现`);
  }
  if (candidate.parentId === candidate.deptId) {
    throw new DomainError('ORG-3003', `部门 ${candidate.deptId} 自引用`);
  }
}

async function collectDepartments(input: FullSyncInput): Promise<readonly Department[]> {
  const root: Department = {
    deptId: input.rootDeptId,
    name: input.orgName,
    parentId: 0,
    path: input.orgName,
    order: 0,
    status: 'active',
  };
  const rawById = new Map<number, RawDepartment>();
  const departments: Department[] = [root];
  const pathById = new Map<number, string>([[input.rootDeptId, input.orgName]]);
  const queue: Array<{ readonly deptId: number; readonly depth: number }> = [
    { deptId: input.rootDeptId, depth: 0 },
  ];

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    if (current.depth >= input.maxDepth) {
      throw new DomainError('ORG-3003', `部门层级超过 ${input.maxDepth}`);
    }
    const children = await input.adapter.listDepartments(input.corpAccessToken, current.deptId);
    const parentPath = pathById.get(current.deptId) ?? input.orgName;
    for (const child of children) {
      assertNoCycle(rawById, child);
      if (departments.length >= MAX_DEPARTMENTS) {
        throw new DomainError('ORG-3003', '部门数量超过上限');
      }
      rawById.set(child.deptId, child);
      const path = `${parentPath}/${child.name}`;
      pathById.set(child.deptId, path);
      departments.push({
        deptId: child.deptId,
        name: child.name,
        parentId: child.parentId,
        path,
        order: child.order,
        status: 'active',
      });
      queue.push({ deptId: child.deptId, depth: current.depth + 1 });
    }
  }
  return departments;
}

async function collectMembers(
  input: FullSyncInput,
  departments: readonly Department[],
): Promise<readonly Member[]> {
  const deduped = new Map<string, Member>();
  for (const department of departments) {
    let cursor = 0;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const result = await input.adapter.listMembers(
        input.corpAccessToken,
        department.deptId,
        cursor,
      );
      for (const member of result.members) {
        const existing = deduped.get(member.userId);
        if (existing === undefined) {
          deduped.set(member.userId, member);
        } else {
          deduped.set(member.userId, {
            ...existing,
            deptIds: [...new Set([...existing.deptIds, ...member.deptIds])],
          });
        }
      }
      if (!result.hasMore) break;
      if (result.nextCursor === null) throw new DomainError('ORG-3001', '成员分页游标缺失');
      cursor = result.nextCursor;
      if (page === MAX_PAGES - 1) throw new DomainError('ORG-3003', '成员分页超过上限');
    }
  }
  return [...deduped.values()];
}

export function createOrgSyncService(options: {
  readonly store: OrgStore;
  readonly clock: { now(): number };
}): OrgSyncService {
  return {
    async fullSync(input: FullSyncInput): Promise<OrgSnapshot> {
      const departments = await collectDepartments(input);
      const members = await collectMembers(input, departments);
      const snapshot: OrgSnapshot = {
        orgId: input.orgId,
        orgName: input.orgName,
        orgVersion: `${input.orgId}-${input.now}-${members.length}`,
        syncedAt: input.now,
        stale: false,
        cursor: null,
        // 直连钉钉路径拿不到许可，只有网关全量同步会下发
        licenses: [],
        departments,
        members,
      };
      await options.store.save(snapshot);
      return snapshot;
    },

    async incrementalSync(input: IncrementalSyncInput): Promise<OrgSnapshot> {
      const existing = await options.store.load();
      if (existing === null || existing.cursor === null) throw new DomainError('ORG-3002');
      const page = await input.adapter.listMembers(
        input.corpAccessToken,
        input.rootDeptId,
        existing.cursor,
      );
      const merged = new Map(existing.members.map((member) => [member.userId, member]));
      for (const member of page.members) merged.set(member.userId, member);
      const snapshot: OrgSnapshot = {
        ...existing,
        orgVersion: `${input.orgId}-${input.now}-${merged.size}`,
        syncedAt: input.now,
        stale: false,
        cursor: page.hasMore ? page.nextCursor : null,
        members: [...merged.values()],
      };
      await options.store.save(snapshot);
      return snapshot;
    },

    async snapshot(): Promise<OrgSnapshot | null> {
      return options.store.load();
    },

    async applyRemote(snapshot: OrgSnapshot): Promise<OrgSnapshot> {
      await options.store.save(snapshot);
      return snapshot;
    },
  };
}

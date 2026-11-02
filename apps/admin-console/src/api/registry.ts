/**
 * 外部依赖注册表。
 * 页面只通过 AdminApi 取数；钉钉通讯录同步走端口接口，切换真实实现时仅替换注册项，不改页面。
 * 作者：Sam（@sam）
 */
import type { DepartmentNode, Member, OrgSummary } from './types';
import { MEMBERS, ORG, buildDepartmentTree } from './mock/fixtures/people';

export interface DingTalkDirectorySnapshot {
  org: OrgSummary;
  departments: DepartmentNode[];
  members: Member[];
  syncedAt: string;
}

export interface DingTalkDirectoryPort {
  pullDirectory(): Promise<DingTalkDirectorySnapshot>;
}

/** mock 适配器：输出与真实同步接口一致的快照形状。 */
export class MockDingTalkDirectory implements DingTalkDirectoryPort {
  public async pullDirectory(): Promise<DingTalkDirectorySnapshot> {
    return {
      org: { ...ORG },
      departments: buildDepartmentTree(),
      members: MEMBERS.map((member) => ({ ...member, entitlements: [...member.entitlements] })),
      syncedAt: ORG.syncedAt,
    };
  }
}

/** 真实适配器骨架：后端到位后注入，不需要改页面。 */
export class HttpDingTalkDirectory implements DingTalkDirectoryPort {
  public constructor(private readonly baseUrl: string) {}

  public async pullDirectory(): Promise<DingTalkDirectorySnapshot> {
    const response = await fetch(`${this.baseUrl}/admin/dingtalk/snapshot`, {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`钉钉通讯录同步失败：HTTP ${response.status}`);
    }
    return (await response.json()) as DingTalkDirectorySnapshot;
  }
}

export type DependencyKey = 'dingtalk.directory';

class Registry {
  private readonly entries = new Map<DependencyKey, unknown>();

  public register<T>(key: DependencyKey, implementation: T): void {
    this.entries.set(key, implementation);
  }

  public resolve<T>(key: DependencyKey): T {
    const implementation = this.entries.get(key);
    if (!implementation) throw new Error(`依赖未注册：${key}`);
    return implementation as T;
  }

  public has(key: DependencyKey): boolean {
    return this.entries.has(key);
  }

  public reset(): void {
    this.entries.clear();
  }
}

export const DependencyRegistry = new Registry();

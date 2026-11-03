/**
 * 外部依赖注册表。
 * 页面只通过 AdminApi 取数；钉钉通讯录同步走端口接口，切换真实实现时仅替换注册项，不改页面。
 * Mock 适配器在 `mock/dingtalk.ts`（仅 mock 数据源动态引用），因此生产产物不含 fixtures。
 * 作者：Sam（@sam）
 */
import type { DepartmentNode, Member, OrgSummary } from './types';
import { ADMIN_PATHS } from './http/endpoints';

export interface DingTalkDirectorySnapshot {
  org: OrgSummary;
  departments: DepartmentNode[];
  members: Member[];
  syncedAt: string;
}

export interface DingTalkDirectoryPort {
  pullDirectory(): Promise<DingTalkDirectorySnapshot>;
}

/** 真实适配器骨架：后端到位后注入，不需要改页面。 */
export class HttpDingTalkDirectory implements DingTalkDirectoryPort {
  public constructor(private readonly baseUrl: string) {}

  public async pullDirectory(): Promise<DingTalkDirectorySnapshot> {
    const response = await fetch(`${this.baseUrl}${ADMIN_PATHS.dingtalkSnapshot}`, {
      // 会话是 HttpOnly Cookie：缺 credentials 时浏览器不发送 Cookie，服务端只会回 401
      credentials: 'include',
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

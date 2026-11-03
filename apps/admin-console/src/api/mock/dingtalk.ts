/**
 * 钉钉通讯录 Mock 适配器。
 * 该文件只被 mock 数据源动态引用，生产构建中不进入产物；切换真实实现时只换 DependencyRegistry 注册项。
 * 作者：Sam（@sam）
 */
import type { DingTalkDirectoryPort, DingTalkDirectorySnapshot } from '../registry';
import type { Member } from '../types';
import { MEMBERS, ORG, buildDepartmentTree } from '../fixtures/people';

/** mock 适配器：输出与真实同步接口一致的快照形状。 */
export class MockDingTalkDirectory implements DingTalkDirectoryPort {
  public async pullDirectory(): Promise<DingTalkDirectorySnapshot> {
    return {
      org: { ...ORG },
      departments: buildDepartmentTree(),
      members: MEMBERS.map(
        (member): Member => ({ ...member, entitlements: [...member.entitlements] }),
      ),
      syncedAt: ORG.syncedAt,
    };
  }
}

/** 桌面持久审计来源；宿主与菜单必须共用，避免执行链落在未导出的目录。作者：Sam（@sam） */
import { join } from 'node:path';
import type { AuditSource } from './local-audit.js';

export function agentAuditFile(userData: string): string {
  // 审计属于应用状态，路径不随进程 PID 或工作区变化，重启才能续接原链。
  return join(userData, 'audit', 'agent-events.jsonl');
}

export function createDesktopAuditSources(userData: string): readonly AuditSource[] {
  return [
    { label: 'market', path: join(userData, 'market', 'audit', 'market.jsonl') },
    { label: 'settings', path: join(userData, 'settings', 'settings-audit.jsonl') },
    { label: 'diff-review', path: join(userData, 'audit', 'diff-review.jsonl') },
    { label: 'agent', path: agentAuditFile(userData) },
  ];
}

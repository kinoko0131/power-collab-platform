/**
 * 宿主装配入口（K1）。
 *
 * 把「已验收但未接线」的内核库装进产品：
 * - workspace / fs → @aster/workspace-fs + @aster/editor-host（真实调用链）；
 * - project / settings → 最近项目持久化 + 设置端口（K3 负责密钥加密，这里只保留接口）；
 * - model → M3 `@aster/model-provider` + `services/model-gateway`（真实 `streamChat`）；
 *   设置/密钥端口由 K3 注入，未接线时 `model.chat` 如实返回 ASTER-SECRET-UNAVAILABLE。
 *
 * 会话与会话回合不在此文件内：它们以端口形式注入（见 session-host / agent-turn-host），
 * 宿主层不写第二套存储或回合实现。
 *
 * 作者：Sam（@sam）
 */
import { refreshRecentProjectAvailability } from '@aster/workspace-fs';
import { stat } from 'node:fs/promises';
import type { HostServiceAdapters } from '../ipc/handlers.js';
import { createModelHost, type ModelHostOptions } from './model-host.js';
import { createJsonRecentProjectStore, type RecentProjectStore } from './recent-store.js';
import type { SettingsPort } from './settings-host.js';
import { createSettingsHost } from './settings-host.js';
import { createWorkspaceHost, projectIdForPath, type WatchEventSink } from './workspace-host.js';
import type { WatchFactory } from '@aster/workspace-fs';

export interface HostAdapterOptions {
  /** 最近项目 JSON 的绝对路径（生产由 app.getPath('userData') 推导） */
  readonly recentStorePath: string;
  readonly settings?: SettingsPort;
  /** 模型宿主选项：settings/resolveSecret 端口 + 事件出口（生产注入 AgentEventHub.publish） */
  readonly model?: ModelHostOptions;
  readonly now?: () => number;
  readonly onWatchEvent?: WatchEventSink;
  readonly watchFactory?: WatchFactory;
  readonly onStoreCorrupt?: () => void;
  /** 测试可注入替身；生产使用 JSON 文件实现 */
  readonly store?: RecentProjectStore;
}

export interface HostAdapters extends HostServiceAdapters {
  dispose(): Promise<void>;
}

export function createHostAdapters(options: HostAdapterOptions): HostAdapters {
  const store = options.store ?? createJsonRecentProjectStore(options.recentStorePath);
  const workspaceHost = createWorkspaceHost({
    store,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.onWatchEvent === undefined ? {} : { onWatchEvent: options.onWatchEvent }),
    ...(options.watchFactory === undefined ? {} : { watchFactory: options.watchFactory }),
    ...(options.onStoreCorrupt === undefined ? {} : { onStoreCorrupt: options.onStoreCorrupt }),
  });
  const settingsHost = createSettingsHost(options.settings);
  const modelHost = createModelHost({
    ...(options.model ?? {}),
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  const handleProjectList = async (): Promise<unknown> => {
    const loaded = await store.load();
    if (loaded.corrupt) {
      options.onStoreCorrupt?.();
    }
    const refreshed = await refreshRecentProjectAvailability(loaded.entries, async (itemPath) => {
      try {
        return (await stat(itemPath)).isDirectory();
      } catch {
        return false;
      }
    });
    return {
      projects: refreshed.map((entry) => ({
        id: projectIdForPath(entry.path),
        name: entry.name,
        path: entry.path,
        lastActiveAt: entry.lastOpenedAt,
      })),
    };
  };

  return {
    project: { list: handleProjectList },
    workspace: workspaceHost.workspace,
    fs: workspaceHost.fs,
    settings: settingsHost,
    model: modelHost,
    async dispose() {
      await workspaceHost.dispose();
    },
  };
}

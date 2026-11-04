/**
 * 市场控制器：把视图动作接到已登记的市场通道。
 *
 * 只做状态推进，不合成数据：列表、详情、安装/更新/卸载/启停结果全部来自宿主回包。
 * 通道缺失（旧版主进程）时停在可刷新的错误态，不崩溃、不伪造；
 * 详情/卸载/更新/启停按能力探测结果控制，视图据此决定是否出按钮。
 * 订阅 market.events：主进程推送安装/更新/卸载/启停变化后自动刷新，页面不轮询。
 *
 * 作者：Sam（@sam）
 */
import type { MarketBridge } from './market-bridge.js';
import {
  createInitialMarketState,
  failureOf,
  isNewerVersion,
  markInstalled,
  type MarketCapabilities,
  type MarketFailure,
  type MarketState,
} from './market-model.js';

function probeCapabilities(bridge: MarketBridge | null): MarketCapabilities {
  const has = (name: string): boolean =>
    bridge !== null && typeof (bridge as unknown as Record<string, unknown>)[name] === 'function';
  return {
    detail: has('detail'),
    uninstall: has('uninstall'),
    update: has('update'),
    setEnabled: has('setEnabled'),
  };
}

export class MarketController {
  private state: MarketState;
  private readonly listeners = new Set<(state: MarketState) => void>();
  private readonly bridge: MarketBridge | null;
  private readonly detachEvents: (() => void) | null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private loading: Promise<void> | null = null;

  constructor(bridge: MarketBridge | null) {
    this.bridge = bridge;
    this.state = createInitialMarketState(bridge !== null, probeCapabilities(bridge));
    // 推送订阅失败不应阻塞页面：失败即退化为手动刷新
    this.detachEvents =
      bridge !== null &&
      typeof (bridge as unknown as Record<string, unknown>)['events'] === 'function'
        ? bridge.events(() => this.scheduleRefresh())
        : null;
  }

  getState(): MarketState {
    return this.state;
  }

  subscribe(listener: (state: MarketState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 页面卸载时退订推送 */
  dispose(): void {
    this.detachEvents?.();
    if (this.refreshTimer !== null) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
  }

  load(): Promise<void> {
    // 并发合并：事件推送与手动刷新同时到来时只跑一次 list
    this.loading ??= this.loadInternal().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async loadInternal(): Promise<void> {
    if (this.bridge === null) {
      this.commit({
        ...this.state,
        phase: 'error',
        error: failureOf({
          code: 'ASTER-IPC-UNIMPLEMENTED',
          message: '宿主未提供市场通道',
        }),
      });
      return;
    }
    // 首次进入显示骨架；已有列表时原地刷新，避免闪空
    if (this.state.items.length === 0) this.commit({ ...this.state, phase: 'loading' });
    const result = await this.bridge.list();
    if (!result.ok) {
      this.commit({ ...this.state, phase: 'error', error: failureOf(result.error) });
      return;
    }
    const items = result.value.items;
    const selected = this.state.selectedId;
    const stillExists = items.some((item) => item.packageId === selected);
    this.commit({
      ...this.state,
      phase: 'ready',
      error: null,
      items,
      selectedId: stillExists ? selected : null,
      // 选中项被卸载/移除后同步收起详情，避免保留过期清单
      detail: stillExists ? this.state.detail : null,
      confirmUninstallId:
        this.state.confirmUninstallId !== null && stillExists
          ? this.state.confirmUninstallId
          : null,
    });
  }

  /** 选中即读取详情：数据只来自 market.detail，不用列表字段拼装 */
  select(packageId: string): void {
    this.commit({
      ...this.state,
      selectedId: packageId,
      invokeError: null,
      run: null,
      detail: null,
      detailError: null,
      detailLoading: this.state.capabilities.detail,
      confirmUninstallId: null,
      actionError: null,
    });
    if (this.state.capabilities.detail) void this.loadDetail(packageId);
  }

  async loadDetail(packageId: string): Promise<void> {
    if (this.bridge === null || !this.state.capabilities.detail) return;
    this.commit({ ...this.state, detailLoading: true, detailError: null });
    const result = await this.bridge.detail(packageId);
    // 回包时用户可能已切换选择：只接受当前选中项的详情
    if (this.state.selectedId !== packageId) return;
    if (!result.ok) {
      this.commit({
        ...this.state,
        detailLoading: false,
        detail: null,
        detailError: failureOf(result.error),
      });
      return;
    }
    this.commit({ ...this.state, detailLoading: false, detail: result.value, detailError: null });
  }

  retryDetail(): void {
    const selected = this.state.selectedId;
    if (selected !== null) void this.loadDetail(selected);
  }

  /** 关闭详情抽屉：只清选中与详情，不影响列表 */
  closeDetail(): void {
    this.commit({
      ...this.state,
      selectedId: null,
      detail: null,
      detailError: null,
      detailLoading: false,
      confirmUninstallId: null,
      actionError: null,
      invokeError: null,
      run: null,
    });
  }

  async install(packageId: string): Promise<void> {
    if (this.bridge === null || this.state.installingId !== null) return;
    this.commit({
      ...this.state,
      installingId: packageId,
      installErrors: omitKey(this.state.installErrors, packageId),
    });
    const result = await this.bridge.install(packageId);
    if (!result.ok) {
      this.commit({
        ...this.state,
        installingId: null,
        installErrors: { ...this.state.installErrors, [packageId]: failureOf(result.error) },
      });
      return;
    }
    let next = markInstalled(this.state, packageId, result.value.version);
    // 安装后回拉一次列表，用本地 manifest 回填命令；失败不覆盖已确认的安装结果
    const listed = await this.bridge.list();
    if (listed.ok) next = { ...next, items: listed.value.items };
    this.commit(next);
    if (this.state.selectedId === packageId) await this.loadDetail(packageId);
  }

  async invoke(packageId: string, commandId: string, filePath: string): Promise<void> {
    if (this.bridge === null || this.state.invoking) return;
    this.commit({ ...this.state, invoking: true, invokeError: null, run: null });
    const file = filePath.trim();
    const result = await this.bridge.invoke({
      packageId,
      commandId,
      ...(file.length === 0 ? {} : { files: { file } }),
    });
    if (!result.ok) {
      this.commit({ ...this.state, invoking: false, invokeError: failureOf(result.error) });
      return;
    }
    this.commit({
      ...this.state,
      invoking: false,
      run: { packageId, commandId, output: result.value },
    });
  }

  /** 第一次点击只进入二次确认态；真正执行必须再调 confirmUninstall */
  requestUninstall(packageId: string): void {
    if (!this.state.capabilities.uninstall || this.state.busy !== null) return;
    this.commit({ ...this.state, confirmUninstallId: packageId, actionError: null });
  }

  cancelUninstall(): void {
    this.commit({ ...this.state, confirmUninstallId: null });
  }

  async confirmUninstall(packageId: string): Promise<void> {
    if (this.bridge === null || !this.state.capabilities.uninstall) return;
    if (this.state.confirmUninstallId !== packageId || this.state.busy !== null) return;
    this.commit({
      ...this.state,
      busy: { action: 'uninstall', packageId },
      confirmUninstallId: null,
      actionError: null,
    });
    const result = await this.bridge.uninstall(packageId);
    if (!result.ok) {
      this.commit({
        ...this.state,
        busy: null,
        actionError: failureOf(result.error),
      });
      return;
    }
    // 卸载后选中项不复存在：清空详情与输出，列表由 list 回包刷新
    const cleared: MarketState = {
      ...this.state,
      busy: null,
      selectedId: this.state.selectedId === packageId ? null : this.state.selectedId,
      detail: this.state.selectedId === packageId ? null : this.state.detail,
      run: null,
      invokeError: null,
    };
    this.commit(cleared);
    await this.refreshAfterChange(packageId);
  }

  async update(packageId: string): Promise<void> {
    if (this.bridge === null || !this.state.capabilities.update || this.state.busy !== null) return;
    const item = this.state.items.find((entry) => entry.packageId === packageId);
    // 有新版才允许更新；防止按钮消失后仍被事件/脚本触发
    if (item === undefined || item.installedVersion === null) return;
    if (!isNewerVersion(item.version, item.installedVersion)) return;
    this.commit({
      ...this.state,
      busy: { action: 'update', packageId },
      actionError: null,
    });
    const result = await this.bridge.update(packageId);
    if (!result.ok) {
      this.commit({ ...this.state, busy: null, actionError: failureOf(result.error) });
      return;
    }
    this.commit({ ...this.state, busy: null });
    await this.refreshAfterChange(packageId);
  }

  async setEnabled(packageId: string, enabled: boolean): Promise<void> {
    if (this.bridge === null || !this.state.capabilities.setEnabled || this.state.busy !== null)
      return;
    this.commit({
      ...this.state,
      busy: { action: 'toggle', packageId },
      actionError: null,
    });
    const result = await this.bridge.setEnabled({ packageId, enabled });
    if (!result.ok) {
      this.commit({ ...this.state, busy: null, actionError: failureOf(result.error) });
      return;
    }
    this.commit({ ...this.state, busy: null });
    await this.refreshAfterChange(packageId);
  }

  /** 管理动作完成后统一刷新列表与详情（详情仍然只认 market.detail） */
  private async refreshAfterChange(packageId: string): Promise<void> {
    await this.load();
    if (this.state.selectedId === packageId) await this.loadDetail(packageId);
  }

  /** 事件推送合并成一次刷新，避免安装→列表→详情连续推送时重复请求 */
  private scheduleRefresh(): void {
    if (this.refreshTimer !== null) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.load().then(() => {
        const selected = this.state.selectedId;
        if (selected !== null) void this.loadDetail(selected);
      });
    }, 0);
  }

  private commit(next: MarketState): void {
    this.state = next;
    for (const listener of this.listeners) listener(next);
  }
}

function omitKey(
  record: Readonly<Record<string, MarketFailure>>,
  key: string,
): Record<string, MarketFailure> {
  const copy: Record<string, MarketFailure> = { ...record };
  delete copy[key];
  return copy;
}

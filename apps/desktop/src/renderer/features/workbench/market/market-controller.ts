/**
 * 市场控制器：把视图动作接到三条已登记通道。
 *
 * 只做状态推进，不合成数据：列表、安装、调用结果全部来自宿主回包。
 * 通道缺失（旧版主进程）时停在可刷新的错误态，不崩溃、不伪造。
 *
 * 作者：Sam（@sam）
 */
import type { MarketBridge } from './market-bridge.js';
import {
  createInitialMarketState,
  failureOf,
  markInstalled,
  type MarketFailure,
  type MarketState,
} from './market-model.js';

export class MarketController {
  private state: MarketState;
  private readonly listeners = new Set<(state: MarketState) => void>();
  private readonly bridge: MarketBridge | null;

  constructor(bridge: MarketBridge | null) {
    this.bridge = bridge;
    this.state = createInitialMarketState(bridge !== null);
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

  async load(): Promise<void> {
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
    this.commit({
      ...this.state,
      phase: 'ready',
      error: null,
      items,
      selectedId: items.some((item) => item.packageId === selected) ? selected : null,
    });
  }

  select(packageId: string): void {
    this.commit({
      ...this.state,
      selectedId: packageId,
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

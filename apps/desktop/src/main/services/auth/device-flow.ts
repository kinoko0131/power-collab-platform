/**
 * 设备码登录流程（客户端侧）：申请事务 → 按频率轮询 → 拿到网关会话。
 *
 * 频率下限由服务端强制（慢于 interval 才发请求是本客户端的义务）；
 * 本文件额外加本地下限，避免上游返回 0 时形成忙轮询。
 * deviceCode 只在本实例内存中，不进入日志、不进渲染层。
 *
 * 作者：Sam（@sam）
 */
import { DomainError } from './auth-errors.js';
import type { DeviceBeginResult, GatewayClient, GatewayIdentity } from './gateway-client.js';
import type { Clock } from './types.js';

/** 中断信号可能在其他异步步骤中变更，用函数读取避免控制流收窄误判 */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** 客户端本地轮询下限：即使服务端给出更小值也不忙轮询 */
const MIN_POLL_INTERVAL_MS = 500;

export interface DeviceFlowBegin {
  readonly userCode: string;
  readonly verificationUri: string;
  readonly intervalMs: number;
  readonly expiresAt: number;
}

export interface DeviceFlowOptions {
  readonly gateway: GatewayClient;
  readonly clock: Clock;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly appVersion?: string;
}

export class DeviceFlow {
  private transaction: DeviceBeginResult | null = null;
  private expiresAt = 0;

  constructor(private readonly options: DeviceFlowOptions) {}

  /** 申请登录事务；重复调用会作废旧事务，避免并发双轨 */
  async begin(): Promise<DeviceFlowBegin> {
    const begun = await this.options.gateway.beginDeviceLogin({
      deviceId: this.options.deviceId,
      deviceName: this.options.deviceName,
      ...(this.options.appVersion === undefined ? {} : { appVersion: this.options.appVersion }),
    });
    this.transaction = begun;
    this.expiresAt = this.options.clock.now() + begun.expiresInMs;
    return {
      userCode: begun.userCode,
      verificationUri: begun.verificationUri,
      intervalMs: Math.max(begun.intervalMs, MIN_POLL_INTERVAL_MS),
      expiresAt: this.expiresAt,
    };
  }

  /** 单次轮询；未申请事务属于调用方错误，直接拒绝而不是猜 */
  async poll(
    signal?: AbortSignal,
  ): Promise<
    | { readonly status: 'pending' }
    | { readonly status: 'authorized'; readonly identity: GatewayIdentity }
  > {
    const transaction = this.transaction;
    if (transaction === null) throw new DomainError('AUTH-2001', '登录事务未开始');
    if (this.options.clock.now() >= this.expiresAt) {
      this.transaction = null;
      throw new DomainError('AUTH-2004');
    }
    const result = await this.options.gateway.pollDeviceLogin(transaction.deviceCode, signal);
    if (result.status === 'authorized') this.transaction = null;
    return result;
  }

  /** 阻塞式等待（供旧的 login 通道内部转发）；超时按事务过期处理 */
  async waitForAuthorization(signal?: AbortSignal): Promise<GatewayIdentity> {
    const intervalMs = Math.max(this.transaction?.intervalMs ?? 5_000, MIN_POLL_INTERVAL_MS);
    while (true) {
      if (isAborted(signal)) throw new DomainError('AUTH-2005');
      if (this.options.clock.now() >= this.expiresAt) {
        this.transaction = null;
        throw new DomainError('AUTH-2004');
      }
      const result = await this.poll(signal);
      if (result.status === 'authorized') return result.identity;
      try {
        await this.options.clock.sleep(intervalMs, signal);
      } catch (error) {
        // 时钟实现以 AbortError 表示中断；统一收敛为"已取消"，避免被记成登录失败
        if (isAborted(signal)) throw new DomainError('AUTH-2005');
        throw error;
      }
    }
  }

  cancel(): void {
    this.transaction = null;
    this.expiresAt = 0;
  }
}

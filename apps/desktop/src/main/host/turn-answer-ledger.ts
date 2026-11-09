/**
 * 回合回答账本：模型回合与计划步骤之间的唯一同步点。
 *
 * 为什么需要它：文本回答由独立的 `model.chat` 通道产出，而渲染层固定先发
 * `agent.runStep` 再起流（`startTask` 用 setTimeout 排流，pump 的 runStep 走微任务尾巴，
 * 一定先出队）。步骤判据若在 runStep 进入的那一刻做快照，纯文本回答还没有任何产出，
 * 于是回合在模型还没吐第一个字时就被判 failed：过早的 turn.done 让渲染层立刻退出
 * busy，"停止"按钮再也出不来（E2 实测 A④/A⑤ 同一条时间线：终态时间戳早于传输层收到
 * 模型请求的时间戳）。
 *
 * 规则：`send` 开一扇窗，回合的真实收尾（文本落库 / 断流 / 取消）负责结算；
 * runStep 只对"已开窗"的回合等待。未开窗（纯集成调用方直接 runStep，没有模型流可等）
 * 立即返回 none，保持原有"无产出即失败"的判定，不把用例拖成超时。
 *
 * 窗还带一份可见产出基线：会话记录是跨回合累积的，上一回合的落库文本对本回合
 * 不构成证据（E2 实测 A⑤：第二回合被第一回合的 1434 字符满足，终态在自己的首个
 * text.delta 之前发出，渲染层退出 busy，"停止"按钮永不渲染）。判据一律取
 * 「相对本回合开窗时基线的增长」，窗与回合同生命周期，因此不需要给消息加回合标识
 * （改数据格式要走 ADR，见 spec/17）。
 *
 * 作者：Sam（@sam）
 */

/** 回合收尾事实：answered=模型文本已落库，failed=断流，cancelled=用户中断 */
export type TurnAnswer =
  | { readonly kind: 'answered'; readonly text: string }
  | { readonly kind: 'failed'; readonly code: string }
  | { readonly kind: 'cancelled' };

/** runStep 的等待结果；none=该回合没有流可等，timeout=开窗后始终没有收尾 */
export type TurnAnswerWait = TurnAnswer | { readonly kind: 'none' } | { readonly kind: 'timeout' };

interface TurnWindow {
  readonly sessionId: string;
  readonly turnId: string;
  /** 开窗时的可见产出计数，回合级证据 = 相对该基线的增长 */
  readonly baseline: number;
  /** 已结算事实：先落库再唤醒等待方，避免等待方读到尚未含回答的记录 */
  answer: TurnAnswer | null;
  readonly promised: Promise<TurnAnswer>;
  readonly settle: (answer: TurnAnswer) => void;
}

/** 有界：装配异常（模型流始终不来）时窗口不得无限堆积 */
const MAX_WINDOWS = 64;

function keyOf(sessionId: string, turnId: string): string {
  return `${sessionId}\u0000${turnId}`;
}

export interface TurnAnswerLedger {
  /** 开一扇窗：同一会话只保留最新回合，旧回合的窗（含基线）随之丢弃 */
  open(sessionId: string, turnId: string, baseline: number): void;
  /** 本回合开窗时的产出基线；没有窗时返回 0，判据退化为"有任何可见产出" */
  baselineOf(sessionId: string, turnId: string): number;
  /** 结算：没有对应窗时静默丢弃（回合已过期或被新回合取代） */
  settle(sessionId: string, turnId: string, answer: TurnAnswer): void;
  /** 等待结算；timeoutMs 必须 > 0，且要显著小于调用方 IPC 通道的超时 */
  wait(
    sessionId: string,
    turnId: string,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<TurnAnswerWait>;
}

export function createTurnAnswerLedger(): TurnAnswerLedger {
  const windows = new Map<string, TurnWindow>();

  function dropStaleOfSameSession(sessionId: string, turnId: string): void {
    for (const [key, entry] of windows) {
      if (entry.sessionId === sessionId && entry.turnId !== turnId) windows.delete(key);
    }
  }

  function dropOldestWhenFull(): void {
    while (windows.size > MAX_WINDOWS) {
      const oldest = windows.keys().next();
      if (oldest.done === true) return;
      windows.delete(oldest.value);
    }
  }

  return {
    open(sessionId, turnId, baseline) {
      // 回合可重开（同一会话连续追问）：旧窗不丢弃会让新回合等到一个过期事实
      dropStaleOfSameSession(sessionId, turnId);
      const key = keyOf(sessionId, turnId);
      if (windows.has(key)) return;
      let publish: (answer: TurnAnswer) => void = () => undefined;
      const promised = new Promise<TurnAnswer>((resolve) => {
        publish = resolve;
      });
      const entry: TurnWindow = {
        sessionId,
        turnId,
        baseline,
        answer: null,
        promised,
        settle: (answer) => {
          if (entry.answer !== null) return;
          entry.answer = answer;
          publish(answer);
        },
      };
      windows.set(key, entry);
      dropOldestWhenFull();
    },

    baselineOf(sessionId, turnId) {
      return windows.get(keyOf(sessionId, turnId))?.baseline ?? 0;
    },

    settle(sessionId, turnId, answer) {
      windows.get(keyOf(sessionId, turnId))?.settle(answer);
    },

    async wait(sessionId, turnId, signal, timeoutMs) {
      const entry = windows.get(keyOf(sessionId, turnId));
      if (entry === undefined) return { kind: 'none' };
      // 收尾可能早于 runStep 到达（快模型/慢调度）：已结算就直接给事实，不再等
      if (entry.answer !== null) return entry.answer;
      if (timeoutMs <= 0) return { kind: 'none' };
      signal.throwIfAborted();
      return await new Promise<TurnAnswerWait>((resolve, reject) => {
        const timer = setTimeout(() => {
          cleanup();
          // 超时不是"没有回答"的结论，只是没有等到收尾：交由步骤判据如实失败
          resolve({ kind: 'timeout' });
        }, timeoutMs);
        const onAbort = (): void => {
          cleanup();
          reject(signal.reason);
        };
        function cleanup(): void {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
        }
        signal.addEventListener('abort', onAbort, { once: true });
        void entry.promised.then((answer) => {
          cleanup();
          resolve(answer);
        });
      });
    },
  };
}

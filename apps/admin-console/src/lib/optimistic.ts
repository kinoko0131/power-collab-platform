/**
 * 乐观更新工具：先落 UI，再提交；提交失败原子回滚到快照。
 * 作者：Sam（@sam）
 */
export interface OptimisticResult {
  ok: boolean;
  error: Error | null;
}

export async function runOptimistic<T>(
  snapshot: T,
  optimisticValue: T,
  apply: (value: T) => void,
  commit: () => Promise<void>,
): Promise<OptimisticResult> {
  apply(optimisticValue);
  try {
    await commit();
    return { ok: true, error: null };
  } catch (error) {
    apply(snapshot);
    return {
      ok: false,
      error: error instanceof Error ? error : new Error('操作失败'),
    };
  }
}

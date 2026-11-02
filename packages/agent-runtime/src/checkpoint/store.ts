/**
 * Checkpoint 存储与回滚（spec/12 §7、spec/15 checkpoints）。
 *
 * 目录结构（位于应用状态目录，不放进工作区）：
 *   blobs/<sha256>             内容寻址快照
 *   manifests/<id>.json        清单（含自身 hash）
 *   restores/<id>.json         恢复日志（started/completed/failed/rolled_back）
 *
 * 崩溃对账：restores 里存在 started 但没有终态的，必须按 pre_restore 快照回滚。
 * 所有写入走 atomicWriteFile，保证 kill -9 不产生半写文件。
 *
 * 作者：Sam（@sam）
 */
import { randomUUID } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { AgentRuntimeError } from '../errors.js';
import {
  atomicWriteFile,
  hashFileOrNull,
  readTextFile,
  removeIfExists,
  sha256Bytes,
  sha256Text,
} from '../fs/io.js';
import { assertRealPathInside, toWorkspaceRelative } from '../fs/paths.js';
import type {
  CheckpointCreateInput,
  CheckpointExpectation,
  CheckpointFileRecord,
  CheckpointManifest,
  CheckpointPort,
  ReconcileOutcome,
  RestoreOutcome,
} from './types.js';

type RestoreStatus = 'started' | 'completed' | 'failed' | 'rolled_back';

interface RestoreJournal {
  readonly checkpointId: string;
  readonly taskId: string;
  readonly preRestoreCheckpointId: string;
  readonly status: RestoreStatus;
  readonly startedAt: number;
  readonly finishedAt?: number;
  /** 该次恢复涉及的文件总数，用于对账时判断是否全部完成 */
  readonly totalFiles?: number;
  /** 已写入成功的文件数（逐文件日志，崩溃后可据此判断进度） */
  readonly appliedFiles?: number;
  /** 回滚失败导致工作区处于不可信状态：必须阻止后续恢复 */
  readonly unavailable?: boolean;
  readonly failedPath?: string;
  readonly error?: string;
}

function errorText(error: unknown): string {
  return error instanceof Error ? `${error.name}:${error.message}` : String(error);
}

/** 从规范错误 details 中取出失败文件，便于日志定位 */
function failedPathOf(error: unknown): string | undefined {
  if (error instanceof AgentRuntimeError) {
    const path = error.details['path'];
    return typeof path === 'string' ? path : undefined;
  }
  return undefined;
}

/** 稳定 JSON：按 key 排序，保证清单 hash 可复算 */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value);
    return encoded ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

export class CheckpointStore implements CheckpointPort {
  private readonly workspaceRoot: string;
  private readonly root: string;
  private readonly now: () => number;

  constructor(options: {
    readonly workspaceRoot: string;
    readonly checkpointRoot: string;
    readonly now?: () => number;
  }) {
    this.workspaceRoot = options.workspaceRoot;
    this.root = options.checkpointRoot;
    this.now = options.now ?? (() => Date.now());
  }

  /** 创建工作区文件的基线快照 */
  async create(input: CheckpointCreateInput): Promise<CheckpointManifest> {
    const files: CheckpointFileRecord[] = [];
    for (const rawPath of input.paths) {
      const { absPath, relPath } = toWorkspaceRelative(this.workspaceRoot, rawPath);
      await assertRealPathInside(this.workspaceRoot, absPath);
      const info = await stat(absPath).catch(() => undefined);
      if (info !== undefined && info.isDirectory()) {
        throw new AgentRuntimeError('ASTER-FS-IS-DIRECTORY', { path: relPath });
      }
      const data = await this.readIfExists(absPath, relPath);
      if (data === null) {
        files.push({
          path: relPath,
          changeType: 'add',
          existsBefore: false,
          sha256: null,
          size: 0,
        });
        continue;
      }
      const sha256 = sha256Bytes(data);
      await this.writeBlob(sha256, data);
      files.push({
        path: relPath,
        changeType: 'modify',
        existsBefore: true,
        sha256,
        size: data.byteLength,
      });
    }
    const body = {
      checkpointId: `ckpt_${this.now()}_${randomUUID().slice(0, 8)}`,
      taskId: input.taskId,
      createdAt: this.now(),
      trigger: input.trigger,
      message: input.message,
      files,
    };
    const manifest: CheckpointManifest = {
      ...body,
      manifestSha256: sha256Text(canonicalJson(body)),
    };
    await atomicWriteFile(
      this.manifestPath(manifest.checkpointId),
      Buffer.from(JSON.stringify(manifest), 'utf8'),
    );
    return manifest;
  }

  async get(checkpointId: string): Promise<CheckpointManifest | null> {
    let raw: string;
    try {
      raw = (await readTextFile(this.manifestPath(checkpointId))).text;
    } catch (error) {
      if (error instanceof AgentRuntimeError && error.code === 'ASTER-FS-NOT-FOUND') {
        return null;
      }
      throw error;
    }
    let parsed: CheckpointManifest;
    try {
      parsed = JSON.parse(raw) as CheckpointManifest;
    } catch {
      throw new AgentRuntimeError('ASTER-CKPT-CORRUPT', { checkpointId, reason: 'json_invalid' });
    }
    const { manifestSha256, ...body } = parsed;
    if (manifestSha256 !== sha256Text(canonicalJson(body))) {
      throw new AgentRuntimeError('ASTER-CKPT-CORRUPT', { checkpointId, reason: 'hash_mismatch' });
    }
    return parsed;
  }

  /** 写路径闸门：checkpoint 必须属于该任务，且覆盖期望基线 */
  async verify(
    checkpointId: string,
    taskId: string,
    expectations: readonly CheckpointExpectation[],
  ): Promise<boolean> {
    const manifest = await this.get(checkpointId);
    if (manifest === null || manifest.taskId !== taskId) {
      return false;
    }
    return expectations.every((expectation) => {
      const record = manifest.files.find((file) => file.path === expectation.path);
      return record !== undefined && record.sha256 === expectation.baselineSha256;
    });
  }

  /**
   * 回滚到指定 checkpoint：全有或全无。
   * 顺序：预校验全部 blob 可读 → 拍 pre_restore 快照 → 写 started 日志 → 逐文件写入并记日志。
   * 任一步失败时先用 pre_restore 快照回滚已完成部分；回滚也失败则标记 unavailable 并阻止后续恢复。
   */
  async restore(checkpointId: string): Promise<RestoreOutcome> {
    // 先判断工作区是否处于不可信状态，避免在未解决故障上继续恢复
    await this.assertRestoreNotBlocked();
    const manifest = await this.get(checkpointId);
    if (manifest === null) {
      throw new AgentRuntimeError('ASTER-CKPT-NOT-FOUND', { checkpointId });
    }
    // 关键：先证明所有 blob 可读，避免「写一半才发现缺 blob」
    await this.prevalidate(manifest);
    const pre = await this.create({
      taskId: manifest.taskId,
      trigger: 'pre_restore',
      message: `restore:${checkpointId}`,
      paths: manifest.files.map((file) => file.path),
    });
    const journal: RestoreJournal = {
      checkpointId,
      taskId: manifest.taskId,
      preRestoreCheckpointId: pre.checkpointId,
      status: 'started',
      startedAt: this.now(),
      totalFiles: manifest.files.length,
      appliedFiles: 0,
    };
    await this.writeJournal(journal);
    try {
      await this.applyManifest(manifest, async (applied) => {
        await this.writeJournal({ ...journal, appliedFiles: applied });
      });
    } catch (error) {
      return this.failRestore(journal, error);
    }
    await this.writeJournal({
      ...journal,
      status: 'completed',
      appliedFiles: manifest.files.length,
      finishedAt: this.now(),
    });
    return {
      checkpointId,
      preRestoreCheckpointId: pre.checkpointId,
      restoredFiles: manifest.files.map((file) => file.path),
    };
  }

  /**
   * 恢复失败的统一收尾：先把 failed 落盘（进入对账），再尝试用 pre_restore 回滚。
   * 回滚成功 → rolled_back；回滚失败 → 保留 failed + unavailable，阻止后续 restore。
   */
  private async failRestore(journal: RestoreJournal, error: unknown): Promise<never> {
    const failedPath = failedPathOf(error);
    const base: RestoreJournal = {
      ...journal,
      status: 'failed',
      finishedAt: this.now(),
      error: errorText(error),
      ...(failedPath === undefined ? {} : { failedPath }),
    };
    await this.writeJournal(base); // 先落 failed，保证崩溃后可对账
    const pre = await this.get(journal.preRestoreCheckpointId).catch(() => null);
    let rolledBack = false;
    if (pre !== null) {
      try {
        await this.applyManifest(pre);
        rolledBack = true;
      } catch {
        rolledBack = false;
      }
    }
    if (rolledBack) {
      await this.writeJournal({ ...base, status: 'rolled_back', unavailable: false });
      throw new AgentRuntimeError('ASTER-CKPT-ROLLBACK-FAILED', {
        reason: 'restore_failed_rolled_back',
        checkpointId: journal.checkpointId,
        preRestoreCheckpointId: journal.preRestoreCheckpointId,
      });
    }
    await this.writeJournal({ ...base, unavailable: true });
    throw new AgentRuntimeError('ASTER-CKPT-ROLLBACK-FAILED', {
      reason: 'restore_unavailable',
      checkpointId: journal.checkpointId,
      preRestoreCheckpointId: journal.preRestoreCheckpointId,
    });
  }

  /**
   * 启动时对账：started 无终态 → 用 pre_restore 快照回滚；
   * failed（含回滚失败）也必须重试回滚，成功转 rolled_back，仍失败则 needs_attention。
   */
  async reconcilePendingRestores(): Promise<readonly ReconcileOutcome[]> {
    const directory = join(this.root, 'restores');
    const names = await readdir(directory).catch(() => [] as string[]);
    const outcomes: ReconcileOutcome[] = [];
    for (const name of names.filter((entry) => entry.endsWith('.json'))) {
      const raw = await readFile(join(directory, name), 'utf8').catch(() => null);
      let journal: RestoreJournal | null = null;
      try {
        journal = raw === null ? null : (JSON.parse(raw) as RestoreJournal);
      } catch {
        journal = null;
      }
      if (journal === null) {
        outcomes.push({
          checkpointId: name.replace(/\.json$/, ''),
          action: 'needs_attention',
          preRestoreCheckpointId: null,
        });
        continue;
      }
      if (journal.status === 'completed') {
        continue; // 已完成，无需任何动作
      }
      if (journal.status === 'rolled_back') {
        outcomes.push({
          checkpointId: journal.checkpointId,
          action: 'none',
          preRestoreCheckpointId: journal.preRestoreCheckpointId,
        });
        continue;
      }
      // started（崩溃中断）与 failed（回滚失败）都尝试用快照回滚
      const pre = await this.get(journal.preRestoreCheckpointId).catch(() => null);
      if (pre === null) {
        outcomes.push({
          checkpointId: journal.checkpointId,
          action: 'needs_attention',
          preRestoreCheckpointId: journal.preRestoreCheckpointId,
        });
        continue;
      }
      try {
        await this.applyManifest(pre);
      } catch {
        outcomes.push({
          checkpointId: journal.checkpointId,
          action: 'needs_attention',
          preRestoreCheckpointId: journal.preRestoreCheckpointId,
        });
        continue;
      }
      await this.writeJournal({
        ...journal,
        status: 'rolled_back',
        unavailable: false,
        finishedAt: this.now(),
      });
      outcomes.push({
        checkpointId: journal.checkpointId,
        action: 'rolled_back',
        preRestoreCheckpointId: journal.preRestoreCheckpointId,
      });
    }
    return outcomes;
  }

  /** 存在 unresolved 的 failed 日志时，拒绝发起新的恢复，避免在不可信状态上继续写 */
  private async assertRestoreNotBlocked(): Promise<void> {
    const directory = join(this.root, 'restores');
    const names = await readdir(directory).catch(() => [] as string[]);
    for (const name of names.filter((entry) => entry.endsWith('.json'))) {
      const raw = await readFile(join(directory, name), 'utf8').catch(() => null);
      if (raw === null) {
        continue;
      }
      try {
        const journal = JSON.parse(raw) as RestoreJournal;
        if (journal.status === 'failed' && journal.unavailable === true) {
          throw new AgentRuntimeError('ASTER-CKPT-ROLLBACK-FAILED', {
            reason: 'restore_blocked',
            checkpointId: journal.checkpointId,
          });
        }
      } catch (error) {
        if (error instanceof AgentRuntimeError) {
          throw error;
        }
        // 日志损坏交给对账处理，不在此阻断
      }
    }
  }

  /** 预校验：所有 blob 存在且 hash 匹配，任何一路失败都在写盘前中止 */
  private async prevalidate(manifest: CheckpointManifest): Promise<void> {
    for (const file of manifest.files) {
      const { absPath, relPath } = toWorkspaceRelative(this.workspaceRoot, file.path);
      await assertRealPathInside(this.workspaceRoot, absPath);
      if (file.sha256 === null) {
        continue;
      }
      let blob: Buffer;
      try {
        blob = await readFile(this.blobPath(file.sha256));
      } catch {
        throw new AgentRuntimeError('ASTER-CKPT-CORRUPT', {
          checkpointId: manifest.checkpointId,
          reason: 'blob_missing',
          path: relPath,
        });
      }
      if (sha256Bytes(blob) !== file.sha256) {
        throw new AgentRuntimeError('ASTER-CKPT-CORRUPT', {
          checkpointId: manifest.checkpointId,
          reason: 'blob_hash_mismatch',
          path: relPath,
        });
      }
    }
  }

  private async applyManifest(
    manifest: CheckpointManifest,
    onApplied?: (applied: number) => Promise<void>,
  ): Promise<void> {
    let applied = 0;
    for (const file of manifest.files) {
      const { absPath } = toWorkspaceRelative(this.workspaceRoot, file.path);
      await assertRealPathInside(this.workspaceRoot, absPath);
      if (file.sha256 === null) {
        if ((await hashFileOrNull(absPath)) !== null) {
          await removeIfExists(absPath);
        }
        applied += 1;
        await onApplied?.(applied);
        continue;
      }
      // 内容已等于目标时跳过：回滚只需重写真正被改过的文件，
      // 否则目标目录不可写会让「本来没动过」的文件也被判成回滚失败。
      if ((await hashFileOrNull(absPath)) === file.sha256) {
        applied += 1;
        await onApplied?.(applied);
        continue;
      }
      const blob = await readFile(this.blobPath(file.sha256)).catch(() => {
        throw new AgentRuntimeError('ASTER-CKPT-CORRUPT', {
          checkpointId: manifest.checkpointId,
          reason: 'blob_missing',
          path: file.path,
        });
      });
      if (sha256Bytes(blob) !== file.sha256) {
        throw new AgentRuntimeError('ASTER-CKPT-CORRUPT', {
          checkpointId: manifest.checkpointId,
          reason: 'blob_hash_mismatch',
          path: file.path,
        });
      }
      await atomicWriteFile(absPath, blob);
      const verified = await hashFileOrNull(absPath);
      if (verified !== file.sha256) {
        throw new AgentRuntimeError('ASTER-CKPT-ROLLBACK-FAILED', { path: file.path });
      }
      applied += 1;
      await onApplied?.(applied);
    }
  }

  private async readIfExists(absPath: string, relPath: string): Promise<Buffer | null> {
    const exists = await hashFileOrNull(absPath);
    if (exists === null) {
      return null;
    }
    try {
      return (await readTextFile(absPath, 64 * 1_048_576)).data;
    } catch (error) {
      if (error instanceof AgentRuntimeError && error.code === 'ASTER-FS-BINARY') {
        // 二进制文件按原始字节快照，不做文本解码
        return readFile(absPath);
      }
      if (error instanceof AgentRuntimeError && error.code === 'ASTER-FS-NOT-FOUND') {
        return null;
      }
      throw new AgentRuntimeError('ASTER-CKPT-CORRUPT', {
        reason: 'snapshot_failed',
        path: relPath,
      });
    }
  }

  private async writeBlob(sha256: string, data: Buffer): Promise<void> {
    const target = this.blobPath(sha256);
    try {
      await stat(target);
      return; // 内容寻址：已存在即复用
    } catch {
      await atomicWriteFile(target, data);
    }
  }

  private async writeJournal(journal: RestoreJournal): Promise<void> {
    await atomicWriteFile(
      join(this.root, 'restores', `${journal.checkpointId}.json`),
      Buffer.from(JSON.stringify(journal), 'utf8'),
    );
  }

  private manifestPath(checkpointId: string): string {
    return join(this.root, 'manifests', `${checkpointId}.json`);
  }

  private blobPath(sha256: string): string {
    return join(this.root, 'blobs', sha256);
  }
}

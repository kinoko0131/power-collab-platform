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
  readonly error?: string;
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
   * 回滚到指定 checkpoint：先给当前状态拍 pre_restore 快照，再原子恢复。
   * 恢复前写 started 日志；中途崩溃由 reconcilePendingRestores 处理。
   */
  async restore(checkpointId: string): Promise<RestoreOutcome> {
    const manifest = await this.get(checkpointId);
    if (manifest === null) {
      throw new AgentRuntimeError('ASTER-CKPT-NOT-FOUND', { checkpointId });
    }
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
    };
    await this.writeJournal(journal);
    try {
      await this.applyManifest(manifest);
    } catch (error) {
      await this.writeJournal({
        ...journal,
        status: 'failed',
        finishedAt: this.now(),
        error: error instanceof Error ? error.name : 'unknown',
      });
      throw new AgentRuntimeError('ASTER-CKPT-ROLLBACK-FAILED', {
        checkpointId,
        preRestoreCheckpointId: pre.checkpointId,
      });
    }
    await this.writeJournal({ ...journal, status: 'completed', finishedAt: this.now() });
    return {
      checkpointId,
      preRestoreCheckpointId: pre.checkpointId,
      restoredFiles: manifest.files.map((file) => file.path),
    };
  }

  /** 启动时对账：started 无终态 → 用 pre_restore 快照回滚 */
  async reconcilePendingRestores(): Promise<readonly ReconcileOutcome[]> {
    const directory = join(this.root, 'restores');
    const names = await readdir(directory).catch(() => [] as string[]);
    const outcomes: ReconcileOutcome[] = [];
    for (const name of names.filter((entry) => entry.endsWith('.json'))) {
      const raw = await readFile(join(directory, name), 'utf8');
      let journal: RestoreJournal;
      try {
        journal = JSON.parse(raw) as RestoreJournal;
      } catch {
        outcomes.push({
          checkpointId: name,
          action: 'needs_attention',
          preRestoreCheckpointId: null,
        });
        continue;
      }
      if (journal.status !== 'started') {
        outcomes.push({
          checkpointId: journal.checkpointId,
          action: journal.status === 'failed' ? 'needs_attention' : 'none',
          preRestoreCheckpointId: journal.preRestoreCheckpointId,
        });
        continue;
      }
      const pre = await this.get(journal.preRestoreCheckpointId).catch(() => null);
      if (pre === null) {
        outcomes.push({
          checkpointId: journal.checkpointId,
          action: 'needs_attention',
          preRestoreCheckpointId: journal.preRestoreCheckpointId,
        });
        continue;
      }
      await this.applyManifest(pre);
      await this.writeJournal({
        ...journal,
        status: 'rolled_back',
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

  private async applyManifest(manifest: CheckpointManifest): Promise<void> {
    for (const file of manifest.files) {
      const { absPath } = toWorkspaceRelative(this.workspaceRoot, file.path);
      await assertRealPathInside(this.workspaceRoot, absPath);
      if (file.sha256 === null) {
        await removeIfExists(absPath);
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

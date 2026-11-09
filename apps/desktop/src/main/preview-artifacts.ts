/**
 * 预览截图产物落盘（P7 二期，spec/56）。
 *
 * 截图必须是真文件：写入 `<artifactsRoot>/<sessionId>/preview-<ts>-<rand>.png`，
 * 并在写完后再算 sha256（先写后取哈希，避免把内存里的字节当成“已落盘证据”）。
 *
 * 归属校验放在这里：`openArtifact` 只接受 artifactId，由本模块拼接绝对路径并
 * realpath 校验仍在会话产物根内，渲染层无法用 `../` 或绝对路径读任意文件。
 *
 * 作者：Sam（@sam）
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { PreviewArtifact } from '@aster/contracts';

/** 会话/产物 id 参与路径，先于任何 IO 校验，杜绝路径穿越 */
const SAFE_SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;
const ARTIFACT_ID = /^preview-\d{6,}-[a-z0-9]{6}\.png$/;

export interface PreviewArtifactFile extends PreviewArtifact {
  /** 落盘绝对路径：用于诊断与 sha256 复算，不进入任务视图 */
  readonly path: string;
}

export interface PreviewArtifactStore {
  capture(input: {
    sessionId: string;
    png: Buffer;
    width: number;
    height: number;
  }): Promise<PreviewArtifactFile>;
  /** 返回可打开的绝对路径；不存在返回 null，id 非法抛错（由调用方映射错误码） */
  resolve(sessionId: string, artifactId: string): Promise<string | null>;
  sessionDir(sessionId: string): string;
}

export interface PreviewArtifactStoreOptions {
  readonly root: string;
  readonly now?: () => number;
}

export function createPreviewArtifactStore(
  options: PreviewArtifactStoreOptions,
): PreviewArtifactStore {
  const now = options.now ?? Date.now;
  const sessionDir = (sessionId: string): string => {
    if (!SAFE_SESSION_ID.test(sessionId)) {
      throw new Error('unsafe_session_id');
    }
    return join(options.root, sessionId);
  };

  return {
    sessionDir,
    async capture({ sessionId, png, width, height }) {
      if (png.byteLength === 0) throw new Error('empty_png');
      const dir = sessionDir(sessionId);
      const at = now();
      const artifactId = `preview-${at}-${randomUUID().slice(0, 6)}.png`;
      const target = join(dir, artifactId);
      await mkdir(dir, { recursive: true });
      // 先落盘，再对磁盘字节取哈希：sha256 与文件内容严格对应
      await writeFile(target, png);
      // 从磁盘回读再取哈希：sha256 与真实文件字节严格对应，可直接用 shasum 复算
      const onDisk = await readFile(target);
      const sha256 = createHash('sha256').update(onDisk).digest('hex');
      return {
        artifactId,
        name: artifactId,
        sha256,
        bytes: onDisk.byteLength,
        width,
        height,
        at,
        path: target,
      };
    },
    async resolve(sessionId, artifactId) {
      if (!ARTIFACT_ID.test(artifactId)) return null;
      const dir = sessionDir(sessionId);
      const target = resolve(dir, artifactId);
      try {
        const realRoot = await realpath(dir);
        const realTarget = await realpath(target);
        if (!realTarget.startsWith(`${realRoot}/`)) return null;
        return realTarget;
      } catch {
        return null;
      }
    },
  };
}

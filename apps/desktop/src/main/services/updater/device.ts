/**
 * 设备标识：首次运行生成随机 UUID 并持久化到更新工作目录。
 *
 * 只用于灰度分桶与请求头哈希前缀；不上传原始 ID，不含机器指纹。
 *
 * 作者：Sam（@sam）
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 读取或创建 device-id；文件损坏时重新生成（不影响升级） */
export function resolveDeviceId(workDir: string): string {
  mkdirSync(workDir, { recursive: true });
  const path = join(workDir, 'device-id');
  if (existsSync(path)) {
    const existing = readFileSync(path, 'utf8').trim();
    if (UUID_PATTERN.test(existing)) {
      return existing;
    }
  }
  const created = randomUUID();
  writeFileSync(path, `${created}\n`, { encoding: 'utf8', mode: 0o600 });
  return created;
}

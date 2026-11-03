/**
 * M7：随包分发的仓库清单内容断言。
 *
 * `config/external-deps.manifest.json` 不是测试数据：`apps/desktop/scripts/build.mjs`
 * 会把它复制到 `apps/desktop/config/` 并随安装包分发，所以它本身就是交付物。
 * 本用例直接读仓库里的真实文件，改坏任何一行（例如把 production 写成 mock）都必须变红。
 *
 * 作者：Sam（@sam）
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../../../../..', import.meta.url));
const MANIFEST_PATH = path.join(REPO_ROOT, 'config', 'external-deps.manifest.json');

interface ManifestEntry {
  readonly depId?: unknown;
  readonly modes?: Record<string, unknown>;
}

interface ShippedManifest {
  readonly schemaVersion?: unknown;
  readonly deps?: readonly ManifestEntry[];
}

async function readShippedManifest(): Promise<ShippedManifest> {
  return JSON.parse(await readFile(MANIFEST_PATH, 'utf8')) as ShippedManifest;
}

describe('M7 随包清单 config/external-deps.manifest.json', () => {
  it('schemaVersion 存在且为 1', async () => {
    const manifest = await readShippedManifest();
    expect(manifest.schemaVersion).toBe(1);
  });

  it('deps[] 必须包含 idp.dingtalk', async () => {
    const manifest = await readShippedManifest();
    expect(Array.isArray(manifest.deps)).toBe(true);
    expect((manifest.deps ?? []).map((entry) => entry.depId)).toContain('idp.dingtalk');
  });

  it('idp.dingtalk：modes 四键齐全，production/default 仅 real，development/test 仅 mock|real', async () => {
    const manifest = await readShippedManifest();
    const entry = (manifest.deps ?? []).find((item) => item.depId === 'idp.dingtalk');
    expect(entry).toBeDefined();
    const modes = entry?.modes ?? {};
    // 四键必须齐全：缺任意一个键即红，避免 undefined 被当作“未约束”
    for (const key of ['development', 'test', 'production', 'default'] as const) {
      expect(modes).toHaveProperty(key);
    }
    // 交付物口径：生产与默认环境不得出现 mock，否则上线即用假身份源
    expect(modes['production']).toBe('real');
    expect(modes['default']).toBe('real');
    // 无凭证的本地开发/测试允许 mock，但只允许 mock|real，undefined 或其它字符串一律不合格
    expect(['mock', 'real']).toContain(modes['development']);
    expect(['mock', 'real']).toContain(modes['test']);
  });
});

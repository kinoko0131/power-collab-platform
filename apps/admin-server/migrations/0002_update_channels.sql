-- 更新通道与发布记录。可重放：全部 DDL 使用 IF NOT EXISTS。
-- 作者：Sam（@sam）

CREATE TABLE IF NOT EXISTS update_channel (
  channel_id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  arch TEXT NOT NULL,
  name TEXT NOT NULL,
  current_version TEXT,
  rollout_percent INTEGER NOT NULL DEFAULT 100,
  required INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  CONSTRAINT update_channel_name_check CHECK (name IN ('stable', 'beta', 'hotfix')),
  CONSTRAINT update_channel_rollout_check CHECK (rollout_percent BETWEEN 0 AND 100),
  CONSTRAINT update_channel_identity_unique UNIQUE (platform, arch, name)
);

CREATE INDEX IF NOT EXISTS idx_update_channel_enabled
  ON update_channel (enabled, platform, arch, name);

CREATE TABLE IF NOT EXISTS update_release (
  release_id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES update_channel (channel_id),
  version TEXT NOT NULL,
  build INTEGER NOT NULL,
  sequence INTEGER NOT NULL,
  artifact_url TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  key_id TEXT NOT NULL,
  signature TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  minimum_version TEXT NOT NULL,
  published_by TEXT NOT NULL,
  published_by_name TEXT NOT NULL,
  published_at TEXT NOT NULL,
  yanked_at TEXT,
  CONSTRAINT update_release_sequence_unique UNIQUE (channel_id, sequence),
  CONSTRAINT update_release_sha256_check CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT update_release_size_check CHECK (size_bytes > 0)
);

CREATE INDEX IF NOT EXISTS idx_update_release_channel
  ON update_release (channel_id, sequence DESC);

CREATE INDEX IF NOT EXISTS idx_update_release_active
  ON update_release (channel_id, yanked_at);

-- 身份网关初始 schema（独立于 admin-server 的 public schema）
-- 作者：Sam（@sam）

CREATE SCHEMA IF NOT EXISTS idp;

-- 设备码登录事务：device_code 只存 SHA-256，明文仅在创建响应中出现一次
CREATE TABLE idp.device_transactions (
  id                text PRIMARY KEY,
  device_code_hash  text NOT NULL UNIQUE,
  user_code         text NOT NULL UNIQUE,
  device_id         text NOT NULL,
  device_name       text NOT NULL,
  app_version       text,
  status            text NOT NULL CHECK (status IN ('pending', 'authorized', 'denied', 'used')),
  interval_sec      integer NOT NULL,
  attempts          integer NOT NULL DEFAULT 0,
  oauth_state       text NOT NULL UNIQUE,
  oauth_state_used_at timestamptz,
  identity          jsonb,
  created_at        timestamptz NOT NULL,
  expires_at        timestamptz NOT NULL,
  authorized_at     timestamptz,
  consumed_at       timestamptz,
  last_polled_at    timestamptz
);
CREATE INDEX idx_device_tx_expires ON idp.device_transactions (expires_at);

-- 组织快照
CREATE TABLE idp.orgs (
  org_id       text PRIMARY KEY,
  name         text NOT NULL,
  status       text NOT NULL,
  org_version  text NOT NULL,
  synced_at    timestamptz NOT NULL
);

CREATE TABLE idp.departments (
  org_id      text NOT NULL,
  dept_id     bigint NOT NULL,
  name        text NOT NULL,
  parent_id   bigint NOT NULL,
  path        text NOT NULL,
  order_index integer NOT NULL DEFAULT 0,
  status      text NOT NULL,
  PRIMARY KEY (org_id, dept_id)
);

CREATE TABLE idp.members (
  org_id       text NOT NULL,
  user_id      text NOT NULL,
  union_id     text NOT NULL,
  display_name text NOT NULL,
  title        text NOT NULL DEFAULT '',
  dept_ids     bigint[] NOT NULL DEFAULT '{}',
  status       text NOT NULL,
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX idx_members_union ON idp.members (org_id, union_id);

-- 许可：org 级与 user 级取并集
CREATE TABLE idp.entitlements (
  org_id       text NOT NULL,
  subject_type text NOT NULL CHECK (subject_type IN ('org', 'user')),
  subject_id   text NOT NULL,
  license_key  text NOT NULL,
  granted_at   timestamptz NOT NULL,
  PRIMARY KEY (org_id, subject_type, subject_id, license_key)
);

-- 市场目录（静态产品数据，由迁移写入）
CREATE TABLE idp.market_items (
  kind             text NOT NULL CHECK (kind IN ('plugin', 'skill')),
  item_id          text NOT NULL,
  name             text NOT NULL,
  version          text NOT NULL,
  summary          text NOT NULL,
  required_license text,
  status           text NOT NULL DEFAULT 'published',
  updated_at       timestamptz NOT NULL,
  PRIMARY KEY (kind, item_id)
);

-- 会话：access token 只携带 session id，吊销状态以本表为准
CREATE TABLE idp.sessions (
  id            text PRIMARY KEY,
  user_id       text NOT NULL,
  org_id        text NOT NULL,
  device_id     text NOT NULL,
  identity      jsonb NOT NULL,
  created_at    timestamptz NOT NULL,
  last_seen_at  timestamptz NOT NULL,
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  revoked_reason text
);

-- refresh 家族：任意一次重放都会撤销整个家族
CREATE TABLE idp.refresh_families (
  id          text PRIMARY KEY,
  session_id  text NOT NULL REFERENCES idp.sessions (id),
  user_id     text NOT NULL,
  org_id      text NOT NULL,
  device_id   text NOT NULL,
  created_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  revoked_reason text
);
CREATE INDEX idx_families_session ON idp.refresh_families (session_id);

CREATE TABLE idp.refresh_tokens (
  id          text PRIMARY KEY,
  family_id   text NOT NULL REFERENCES idp.refresh_families (id),
  token_hash  text NOT NULL UNIQUE,
  generation  integer NOT NULL,
  issued_at   timestamptz NOT NULL,
  expires_at  timestamptz NOT NULL,
  retired_at  timestamptz,
  revoked_at  timestamptz,
  replaced_by text,
  UNIQUE (family_id, generation)
);

-- 跨实例共享的固定窗口限流
CREATE TABLE idp.rate_limits (
  bucket       text PRIMARY KEY,
  window_start timestamptz NOT NULL,
  count        integer NOT NULL
);

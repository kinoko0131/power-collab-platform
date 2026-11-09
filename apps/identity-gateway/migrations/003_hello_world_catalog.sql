-- M1：登记 hello-world 验收插件（产品静态数据，非用户数据）
-- 仅补齐一条已发布条目，不修改既有 002 种子。
-- 作者：Sam（@sam）

INSERT INTO idp.market_items (kind, item_id, name, version, summary, required_license, status, updated_at) VALUES
  ('plugin', 'pc.plugin.hello', 'Hello World', '1.0.0', 'M1 验收用最小插件：读取一个文件并返回内容摘要', NULL, 'published', '2026-11-03T00:00:00Z')
ON CONFLICT (kind, item_id) DO NOTHING;

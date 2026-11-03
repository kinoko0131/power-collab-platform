-- 市场目录种子（产品静态数据，非用户数据）
-- 作者：Sam（@sam）

INSERT INTO idp.market_items (kind, item_id, name, version, summary, required_license, status, updated_at) VALUES
  ('plugin', 'pc.plugin.basic',  '基础工具集',   '1.4.0', '无需许可即可使用的基础插件', NULL,               'published', '2026-10-01T00:00:00Z'),
  ('plugin', 'pc.plugin.docs',   '文档协作插件', '2.1.0', '面向文档团队的协作插件',     'license.docs',     'published', '2026-10-20T00:00:00Z'),
  ('plugin', 'pc.plugin.pro',    '专业分析插件', '3.0.2', '面向专业分析场景的高级插件', 'license.pro',      'published', '2026-11-01T00:00:00Z'),
  ('skill',  'pc.skill.basic',   '通用检索技能', '1.2.0', '通用检索与摘要技能',         NULL,               'published', '2026-10-05T00:00:00Z'),
  ('skill',  'pc.skill.review',  '评审辅助技能', '2.0.0', '代码与文档评审辅助技能',     'license.pro',      'published', '2026-10-28T00:00:00Z')
ON CONFLICT (kind, item_id) DO NOTHING;

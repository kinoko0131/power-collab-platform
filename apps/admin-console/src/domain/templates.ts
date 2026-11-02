/**
 * 模板分类与密级字典（来自 docs/spec/26 §2.1 / §2.2），不属于 mock 数据。
 * 作者：Sam（@sam）
 */
export const TEMPLATE_CATEGORY_NAMES: Record<string, string> = {
  'TPL-C-01': '公文',
  'TPL-C-02': '汇报',
  'TPL-C-03': '方案',
  'TPL-C-04': '会议纪要',
  'TPL-C-05': '党建',
  'TPL-C-10': '技术文档',
};

export const TEMPLATE_LEVEL_NAMES: Record<string, string> = {
  L1: '公开',
  L2: '内部',
  L3: '秘密',
  L4: '机密',
};

export function categoryName(code: string): string {
  return TEMPLATE_CATEGORY_NAMES[code] ?? code;
}

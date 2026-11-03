/**
 * 国企办公模板库（P1 只读治理视图）。
 * 展示分类、密级、部门范围与预览；上架/审批属 P1，本页不提供写按钮。
 * 作者：Sam（@sam）
 */
import { useState } from 'react';
import type { TemplateItem } from '../api/types';
import { useAdminApi } from '../api/context';
import { useAsync } from '../hooks/useAsync';
import { Badge, type BadgeTone } from '../components/Badge';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { Modal } from '../components/Modal';
import { PageHeader } from '../components/PageHeader';
import { Skeleton, StateBlock } from '../components/States';
import { formatDateTime } from '../lib/format';
import { TEMPLATE_CATEGORY_NAMES, TEMPLATE_LEVEL_NAMES, categoryName } from '../domain/templates';

const STATUS_META: Record<TemplateItem['status'], { text: string; tone: BadgeTone }> = {
  draft: { text: '草稿', tone: 'neutral' },
  pending_review: { text: '待审核', tone: 'review' },
  published: { text: '已上架', tone: 'success' },
  expired: { text: '已过期', tone: 'warning' },
  revoked: { text: '已吊销', tone: 'error' },
};

interface TemplatesViewProps {
  templates: TemplateItem[];
  query: { q: string; category: string };
  onQuery: (next: { q: string; category: string }) => void;
  loading?: boolean;
  error?: Error | null;
  onReload: () => void;
}

export function TemplatesView({
  templates,
  query,
  onQuery,
  loading = false,
  error = null,
  onReload,
}: TemplatesViewProps): JSX.Element {
  const [preview, setPreview] = useState<TemplateItem | null>(null);
  const visible = templates.filter((item) => {
    if (query.category && item.categoryPath.primary !== query.category) return false;
    if (query.q) {
      const text = `${item.title['zh-CN']} ${item.summary['zh-CN']} ${item.templateId} ${item.owner.deptName}`;
      if (!text.includes(query.q)) return false;
    }
    return true;
  });
  const published = templates.filter((item) => item.status === 'published').length;
  const pending = templates.filter((item) => item.status === 'pending_review').length;
  const categories = new Set(templates.map((item) => item.categoryPath.primary)).size;

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="P1 · 模板治理（只读）"
        title="国企办公模板库"
        description="按国企办公语境维护模板分类、密级与部门范围。上架与审批属 P1；本页提供分类、预览与治理视图。"
        actions={<Badge tone="neutral">只读 · P1 开放上架</Badge>}
      />

      <div className="notice notice-info" role="note">
        <Icon name="info" />
        <span>
          依据 spec/45 §1.5，模板审批编排为 P1；模板上架/下架不在 P0 写范围。L3
          及以上模板需双人双审后才可见。
        </span>
      </div>

      <div className="stat-grid">
        <div className="card stat-card">
          <div className="stat-label">模板总数</div>
          <div className="stat-value">{templates.length}</div>
          <div className="stat-note">当前组织模板库</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">已上架</div>
          <div className="stat-value">{published}</div>
          <div className="stat-note">可见范围按部门与密级收敛</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">待审核</div>
          <div className="stat-value">{pending}</div>
          <div className="stat-note">P1 审批队列，本页只读</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">分类数</div>
          <div className="stat-value">{categories}</div>
          <div className="stat-note">公文 / 汇报 / 方案 / 会议纪要等</div>
        </div>
      </div>

      <section className="card">
        <div className="toolbar">
          <div className="field toolbar-grow">
            <label className="field-label" htmlFor="template-search">
              搜索模板
            </label>
            <div className="search-wrap">
              <span className="search-icon" aria-hidden="true">
                <Icon name="search" />
              </span>
              <input
                id="template-search"
                className="input"
                type="search"
                value={query.q}
                placeholder="模板名称、编号、摘要或归属部门"
                onChange={(event) => onQuery({ ...query, q: event.target.value })}
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="template-category">
              分类
            </label>
            <select
              id="template-category"
              className="select"
              value={query.category}
              onChange={(event) => onQuery({ ...query, category: event.target.value })}
            >
              <option value="">全部分类</option>
              {Object.entries(TEMPLATE_CATEGORY_NAMES).map(([code, name]) => (
                <option key={code} value={code}>
                  {name}（{code}）
                </option>
              ))}
            </select>
          </div>
        </div>

        {loading ? <Skeleton rows={6} /> : null}
        {error ? (
          <StateBlock
            tone="error"
            title="模板库加载失败"
            description={error.message}
            action={<Button onClick={onReload}>重新加载</Button>}
          />
        ) : null}
        {!loading && !error && visible.length === 0 ? (
          <StateBlock
            title="没有匹配的模板"
            description="尝试清空搜索或切换分类；未通过审核的模板不会出现在治理视图。"
            action={<Button onClick={() => onQuery({ q: '', category: '' })}>重置筛选</Button>}
          />
        ) : null}

        {!loading && !error && visible.length > 0 ? (
          <div className="card-body template-grid">
            {visible.map((item) => (
              <article className="card template-card" key={item.templateId}>
                <div className="template-preview" aria-hidden="true">
                  <div className="paper">
                    {item.previewLines.slice(0, 6).map((line, index) => (
                      <span className="paper-line" key={`${item.templateId}-${index}`} />
                    ))}
                  </div>
                </div>
                <div className="template-body">
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: 'var(--pn-space-2)',
                    }}
                  >
                    <div className="package-name">{item.title['zh-CN']}</div>
                    <Badge tone={STATUS_META[item.status].tone} dot>
                      {STATUS_META[item.status].text}
                    </Badge>
                  </div>
                  <div className="package-id">{item.templateId}</div>
                  <p className="package-summary">{item.summary['zh-CN']}</p>
                  <div className="tag-row">
                    <Badge tone="info">{categoryName(item.categoryPath.primary)}</Badge>
                    <Badge
                      tone={
                        item.classification === 'L3' || item.classification === 'L4'
                          ? 'warning'
                          : 'neutral'
                      }
                    >
                      {item.classification} · {TEMPLATE_LEVEL_NAMES[item.classification]}
                    </Badge>
                    <Badge>部门范围 {item.deptScope.length}</Badge>
                  </div>
                  <div className="package-footer">
                    <span className="tertiary">
                      v{item.version} · {formatDateTime(item.updatedAt)}
                    </span>
                    <Button size="sm" variant="secondary" onClick={() => setPreview(item)}>
                      预览
                    </Button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        ) : null}
      </section>

      <Modal
        open={preview !== null}
        title={preview ? `${preview.title['zh-CN']} · 预览` : '模板预览'}
        onClose={() => setPreview(null)}
        size="lg"
        footer={
          <Button variant="secondary" onClick={() => setPreview(null)}>
            关闭
          </Button>
        }
      >
        {preview ? (
          <div className="page-stack">
            <div className="preview-paper" aria-label="模板内容预览">
              {preview.previewLines.map((line, index) => (
                <p
                  key={`${preview.templateId}-line-${index}`}
                  className={index === 0 ? 'preview-title' : 'preview-line'}
                >
                  {line}
                </p>
              ))}
            </div>
            <dl className="detail-list">
              <dt>模板编号</dt>
              <dd className="mono">{preview.templateId}</dd>
              <dt>分类</dt>
              <dd>
                {categoryName(preview.categoryPath.primary)}
                {preview.categoryPath.secondary.length > 0
                  ? ` · ${preview.categoryPath.secondary.join('、')}`
                  : ''}
              </dd>
              <dt>密级</dt>
              <dd>
                {preview.classification} · {TEMPLATE_LEVEL_NAMES[preview.classification]}
              </dd>
              <dt>版本</dt>
              <dd className="mono">{preview.version}</dd>
              <dt>归属</dt>
              <dd>
                {preview.owner.deptName} · {preview.owner.name}
              </dd>
              <dt>部门范围</dt>
              <dd>
                {preview.deptScope.length} 个部门（{preview.deptScope.join('、')}）
              </dd>
              <dt>更新时间</dt>
              <dd className="mono">{formatDateTime(preview.updatedAt)}</dd>
              <dt>状态</dt>
              <dd>
                <Badge tone={STATUS_META[preview.status].tone}>
                  {STATUS_META[preview.status].text}
                </Badge>
              </dd>
            </dl>
            <div className="notice notice-warning" role="note">
              本页只读。模板上架、下架与审批编排属 P1；L3/L4 模板需双人双审并留审计。
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

export function TemplatesPage(): JSX.Element {
  const api = useAdminApi();
  const [query, setQuery] = useState({ q: '', category: '' });
  const state = useAsync(() => api.listTemplates(), 'templates');
  const templates = state.data ?? [];

  if (state.status === 'loading') return <Skeleton rows={6} />;
  if (state.status === 'error') {
    return (
      <StateBlock
        tone="error"
        title="模板库加载失败"
        description={state.error?.message ?? '请检查网络后重试。'}
        action={<Button onClick={state.reload}>重新加载</Button>}
      />
    );
  }
  return (
    <TemplatesView templates={templates} query={query} onQuery={setQuery} onReload={state.reload} />
  );
}

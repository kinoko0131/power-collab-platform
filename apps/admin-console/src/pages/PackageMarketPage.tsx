/**
 * 插件市场 / Skills 市场（P1 只读治理视图）。
 * 列表、版本、签名状态、可见范围来自 docs/spec/25 §2.1 / §2.6；
 * 上架/下架/灰度属 P1，本页不提供写按钮，避免 P0 越界。
 * 作者：Sam（@sam）
 */
import { useState } from 'react';
import type {
  Classification,
  PackageStatus,
  PackageSummary,
  PackageType,
  SignatureStatus,
  VisibilityScope,
} from '../api/types';
import { useAdminApi } from '../api/context';
import { useAsync } from '../hooks/useAsync';
import { Badge, type BadgeTone } from '../components/Badge';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { Modal } from '../components/Modal';
import { PageHeader } from '../components/PageHeader';
import { Skeleton, StateBlock } from '../components/States';
import { formatDateTime, formatNumber } from '../lib/format';

const STATUS_META: Record<PackageStatus, { text: string; tone: BadgeTone }> = {
  published: { text: '已上架', tone: 'success' },
  deprecated: { text: '已弃用', tone: 'warning' },
  yanked: { text: '已下架', tone: 'error' },
  revoked: { text: '已吊销', tone: 'error' },
};

const CLASSIFICATION_META: Record<Classification, { text: string; tone: BadgeTone }> = {
  public: { text: '公开', tone: 'neutral' },
  internal: { text: '内部', tone: 'info' },
  secret: { text: '秘密', tone: 'warning' },
  confidential: { text: '机密', tone: 'error' },
};

const SIGNATURE_META: Record<SignatureStatus, { text: string; tone: BadgeTone }> = {
  verified: { text: '已验签', tone: 'success' },
  unsigned: { text: '未签名', tone: 'warning' },
  invalid: { text: '验签失败', tone: 'error' },
};

const VISIBILITY_META: Record<VisibilityScope, string> = {
  org: '本组织',
  dept: '指定部门',
  user: '指定人员',
};

interface MarketViewProps {
  type: PackageType;
  packages: PackageSummary[];
  total: number;
  loading?: boolean;
  error?: Error | null;
  query: { q: string; status: string; category: string };
  onQuery: (next: { q: string; status: string; category: string }) => void;
  onReload: () => void;
}

export function PackageMarketView({
  type,
  packages,
  total,
  loading = false,
  error = null,
  query,
  onQuery,
  onReload,
}: MarketViewProps): JSX.Element {
  const [detail, setDetail] = useState<PackageSummary | null>(null);
  const isPlugin = type === 'plugin';
  const title = isPlugin ? '插件市场' : 'Skills 市场';
  const categories = Array.from(new Set(packages.map((item) => item.category)));
  // 本地筛选保持分类选项稳定；真实后端也可用 /market/packages 同形状的服务端筛选。
  const visible = packages.filter((item) => {
    if (query.status && item.status !== query.status) return false;
    if (query.category && item.category !== query.category) return false;
    if (query.q) {
      const text = `${item.displayName['zh-CN']} ${item.packageId} ${item.publisher.name} ${item.tags.join(' ')}`;
      if (!text.includes(query.q)) return false;
    }
    return true;
  });
  const verified = packages.filter((item) => item.signature.status === 'verified').length;
  const attention = packages.filter(
    (item) =>
      item.status === 'yanked' || item.status === 'revoked' || item.signature.status === 'invalid',
  ).length;
  const published = packages.filter((item) => item.status === 'published').length;

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="P1 · 市场治理（只读）"
        title={title}
        description={
          isPlugin
            ? '查看插件版本、签名状态、密级与可见范围。上架/下架、灰度与吊销属 P1，本期仅治理视图。'
            : '查看 Skills 版本、来源、签名状态与可见范围。Skills 上架/下架与来源认证属 P1。'
        }
        actions={<Badge tone="neutral">只读 · P1 开放上下架</Badge>}
      />

      <div className="notice notice-info" role="note">
        <Icon name="info" />
        <span>
          依据 spec/45 §1.5，市场审核/灰度/吊销为 P1；本页无写入口。签名失败或已吊销的包必须由 P1
          审核流程处置，禁止在本页绕过。
        </span>
      </div>

      <div className="stat-grid">
        <div className="card stat-card">
          <div className="stat-label">全部{isPlugin ? '插件' : ' Skills'}</div>
          <div className="stat-value">{total}</div>
          <div className="stat-note">当前组织可见范围</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">已上架</div>
          <div className="stat-value">{published}</div>
          <div className="stat-note">当前列表内统计</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">已验签</div>
          <div className="stat-value">{verified}</div>
          <div className="stat-note">Attestation verified</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">需关注</div>
          <div className="stat-value">{attention}</div>
          <div className="stat-note">下架/吊销/验签失败</div>
        </div>
      </div>

      <section className="card">
        <div className="toolbar">
          <div className="field toolbar-grow">
            <label className="field-label" htmlFor={`${type}-search`}>
              搜索
            </label>
            <div className="search-wrap">
              <span className="search-icon" aria-hidden="true">
                <Icon name="search" />
              </span>
              <input
                id={`${type}-search`}
                className="input"
                type="search"
                value={query.q}
                placeholder="名称、包 ID、发布方或标签"
                onChange={(event) => onQuery({ ...query, q: event.target.value })}
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor={`${type}-status`}>
              状态
            </label>
            <select
              id={`${type}-status`}
              className="select"
              value={query.status}
              onChange={(event) => onQuery({ ...query, status: event.target.value })}
            >
              <option value="">全部状态</option>
              <option value="published">已上架</option>
              <option value="deprecated">已弃用</option>
              <option value="yanked">已下架</option>
              <option value="revoked">已吊销</option>
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor={`${type}-category`}>
              分类
            </label>
            <select
              id={`${type}-category`}
              className="select"
              value={query.category}
              onChange={(event) => onQuery({ ...query, category: event.target.value })}
            >
              <option value="">全部分类</option>
              {categories.map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </select>
          </div>
        </div>

        {loading ? <Skeleton rows={6} /> : null}
        {error ? (
          <StateBlock
            tone="error"
            title={`${title}加载失败`}
            description={error.message}
            action={<Button onClick={onReload}>重新加载</Button>}
          />
        ) : null}
        {!loading && !error && visible.length === 0 ? (
          <StateBlock
            title={`没有匹配的${isPlugin ? '插件' : ' Skills'}`}
            description="尝试清空搜索条件；若包尚未通过审核，不会出现在治理视图。"
            action={
              <Button onClick={() => onQuery({ q: '', status: '', category: '' })}>重置筛选</Button>
            }
          />
        ) : null}

        {!loading && !error && visible.length > 0 ? (
          <div className="card-body market-grid">
            {visible.map((item) => (
              <article className="card package-card" key={item.packageId}>
                <div className="package-head">
                  <div className="package-icon" aria-hidden="true">
                    {item.displayName['zh-CN'].slice(0, 1)}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="package-name">{item.displayName['zh-CN']}</div>
                    <div className="package-id">{item.packageId}</div>
                  </div>
                  <Badge tone={STATUS_META[item.status].tone} dot>
                    {STATUS_META[item.status].text}
                  </Badge>
                </div>
                <p className="package-summary">{item.summary['zh-CN']}</p>
                <div className="tag-row">
                  <Badge tone={CLASSIFICATION_META[item.classification].tone}>
                    {CLASSIFICATION_META[item.classification].text}
                  </Badge>
                  <Badge tone={SIGNATURE_META[item.signature.status].tone}>
                    {SIGNATURE_META[item.signature.status].text}
                  </Badge>
                  {item.source ? <Badge tone="neutral">来源 {item.source}</Badge> : null}
                  {item.tags.map((tag) => (
                    <Badge key={tag}>{tag}</Badge>
                  ))}
                </div>
                <div className="package-meta">
                  <div>
                    <span>版本</span>
                    <div className="mono">{item.latestVersion}</div>
                  </div>
                  <div>
                    <span>可见范围</span>
                    <div>{VISIBILITY_META[item.visibility.scope]}</div>
                  </div>
                  <div>
                    <span>发布方</span>
                    <div>{item.publisher.name}</div>
                  </div>
                  <div>
                    <span>更新</span>
                    <div className="mono">{formatDateTime(item.updatedAt)}</div>
                  </div>
                </div>
                <div className="package-footer">
                  <span className="tertiary">
                    下载 {formatNumber(item.downloads)} · 评分 {item.rating.toFixed(1)}
                  </span>
                  <Button size="sm" variant="secondary" onClick={() => setDetail(item)}>
                    查看详情
                  </Button>
                </div>
              </article>
            ))}
          </div>
        ) : null}
      </section>

      <Modal
        open={detail !== null}
        title={detail ? `${detail.displayName['zh-CN']} · 治理详情` : '治理详情'}
        onClose={() => setDetail(null)}
        size="lg"
        footer={
          <Button variant="secondary" onClick={() => setDetail(null)}>
            关闭
          </Button>
        }
      >
        {detail ? (
          <div className="page-stack">
            <dl className="detail-list">
              <dt>包 ID</dt>
              <dd className="mono">{detail.packageId}</dd>
              <dt>类型</dt>
              <dd>{detail.type === 'plugin' ? '插件' : 'Skill'}</dd>
              <dt>最新版本</dt>
              <dd className="mono">{detail.latestVersion}</dd>
              <dt>发布方</dt>
              <dd>
                {detail.publisher.name}
                {detail.publisher.verified ? '（已认证）' : '（未认证）'}
              </dd>
              <dt>密级</dt>
              <dd>
                <Badge tone={CLASSIFICATION_META[detail.classification].tone}>
                  {CLASSIFICATION_META[detail.classification].text}
                </Badge>
              </dd>
              <dt>签名状态</dt>
              <dd>
                <Badge tone={SIGNATURE_META[detail.signature.status].tone}>
                  {SIGNATURE_META[detail.signature.status].text}
                </Badge>
                <span className="tertiary mono"> · keyId {detail.signature.keyId}</span>
              </dd>
              <dt>可见范围</dt>
              <dd>
                {VISIBILITY_META[detail.visibility.scope]}
                {detail.visibility.deptIds.length > 0
                  ? ` · 部门 ${detail.visibility.deptIds.join('、')}`
                  : ''}
                {detail.visibility.roles.length > 0
                  ? ` · 角色 ${detail.visibility.roles.join('、')}`
                  : ''}
              </dd>
              <dt>分类</dt>
              <dd>{detail.category}</dd>
              {detail.source ? (
                <>
                  <dt>来源</dt>
                  <dd>{detail.source}</dd>
                </>
              ) : null}
              <dt>兼容性</dt>
              <dd>{detail.compatible ? '当前客户端兼容' : '当前客户端不兼容'}</dd>
              <dt>更新时间</dt>
              <dd className="mono">{formatDateTime(detail.updatedAt)}</dd>
            </dl>
            <div className="notice notice-warning" role="note">
              本页只读。上架、下架、灰度与吊销需在 P1 按角色矩阵执行；确需处置请联系具备
              <span className="mono"> package:F / rollout:F </span>权限的管理员。
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

export function PackageMarketPage({ type }: { type: PackageType }): JSX.Element {
  const api = useAdminApi();
  const [query, setQuery] = useState({ q: '', status: '', category: '' });
  const state = useAsync(() => api.listPackages({ type, limit: 50 }), `${type}:all`);

  if (state.status === 'loading' && !state.data) return <Skeleton rows={8} />;
  if (state.status === 'error') {
    return (
      <StateBlock
        tone="error"
        title="市场数据加载失败"
        description={state.error?.message ?? '请检查网络后重试。'}
        action={<Button onClick={state.reload}>重新加载</Button>}
      />
    );
  }
  return (
    <PackageMarketView
      type={type}
      packages={state.data?.items ?? []}
      total={state.data?.total ?? 0}
      loading={state.status === 'loading'}
      error={null}
      query={query}
      onQuery={setQuery}
      onReload={state.reload}
    />
  );
}

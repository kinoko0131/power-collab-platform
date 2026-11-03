/**
 * 市场包与模板库读取（对应收敛进契约的 `/market/packages`、`/templates`）。
 * 过滤在应用层完成：本服务数据量小，且能保持 SQL 可移植；换 Postgres 且数据上量后应下推为 WHERE。
 * 作者：Sam（@sam）
 */
import type { PackageSummary, TemplateItem } from '@aster/contracts';
import { parseJsonArray, queryAll, type Queryable } from './sql.js';

interface PackageRow {
  readonly packageId: string;
  readonly type: PackageSummary['type'];
  readonly displayNameZh: string;
  readonly displayNameEn: string | null;
  readonly summaryZh: string;
  readonly summaryEn: string | null;
  readonly latestVersion: string;
  readonly publisherId: string;
  readonly publisherName: string;
  readonly publisherVerified: number;
  readonly classification: PackageSummary['classification'];
  readonly downloads: number;
  readonly rating: number;
  readonly updatedAt: string;
  readonly status: PackageSummary['status'];
  readonly tagsJson: string;
  readonly compatible: number;
  readonly category: string;
  readonly signatureStatus: PackageSummary['signature']['status'];
  readonly signatureKeyId: string;
  readonly visibilityScope: PackageSummary['visibility']['scope'];
  readonly deptIdsJson: string;
  readonly rolesJson: string;
  readonly source: PackageSummary['source'];
}

interface TemplateRow {
  readonly templateId: string;
  readonly titleZh: string;
  readonly titleEn: string | null;
  readonly summaryZh: string;
  readonly summaryEn: string | null;
  readonly categoryPrimary: string;
  readonly categorySecondaryJson: string;
  readonly classification: TemplateItem['classification'];
  readonly version: string;
  readonly status: TemplateItem['status'];
  readonly ownerDeptId: string;
  readonly ownerDeptName: string;
  readonly ownerUserId: string;
  readonly ownerName: string;
  readonly deptScopeJson: string;
  readonly updatedAt: string;
  readonly previewLinesJson: string;
}

export interface PackageFilter {
  readonly type: PackageSummary['type'];
  readonly q?: string | undefined;
  readonly status?: PackageSummary['status'] | undefined;
  readonly category?: string | undefined;
}

function localized(zh: string, en: string | null): PackageSummary['displayName'] {
  return en === null ? { 'zh-CN': zh } : { 'zh-CN': zh, 'en-US': en };
}

function toPackage(row: PackageRow): PackageSummary {
  return {
    packageId: row.packageId,
    type: row.type,
    displayName: localized(row.displayNameZh, row.displayNameEn),
    summary: localized(row.summaryZh, row.summaryEn),
    latestVersion: row.latestVersion,
    publisher: {
      id: row.publisherId,
      name: row.publisherName,
      verified: row.publisherVerified !== 0,
    },
    classification: row.classification,
    downloads: row.downloads,
    rating: row.rating,
    updatedAt: row.updatedAt,
    status: row.status,
    tags: parseJsonArray<string>(row.tagsJson),
    compatible: row.compatible !== 0,
    category: row.category,
    signature: { status: row.signatureStatus, keyId: row.signatureKeyId },
    visibility: {
      scope: row.visibilityScope,
      deptIds: parseJsonArray<string>(row.deptIdsJson),
      roles: parseJsonArray<PackageSummary['visibility']['roles'][number]>(row.rolesJson),
    },
    source: row.source,
  };
}

export async function listPackages(db: Queryable): Promise<PackageSummary[]> {
  const rows = await queryAll<PackageRow>(
    db,
    `SELECT package_id AS "packageId", type, display_name_zh AS "displayNameZh",
            display_name_en AS "displayNameEn", summary_zh AS "summaryZh", summary_en AS "summaryEn",
            latest_version AS "latestVersion", publisher_id AS "publisherId",
            publisher_name AS "publisherName", publisher_verified AS "publisherVerified",
            classification, downloads, rating, updated_at AS "updatedAt", status,
            tags AS "tagsJson", compatible, category,
            signature_status AS "signatureStatus", signature_key_id AS "signatureKeyId",
            visibility_scope AS "visibilityScope", dept_ids AS "deptIdsJson",
            roles AS "rolesJson", source
       FROM package ORDER BY updated_at DESC, package_id`,
  );
  return rows.map(toPackage);
}

function matchesPackage(row: PackageSummary, filter: PackageFilter): boolean {
  if (row.type !== filter.type) return false;
  if (filter.status !== undefined && row.status !== filter.status) return false;
  if (filter.category !== undefined && row.category !== filter.category) return false;
  if (filter.q === undefined) return true;
  const needle = filter.q.toLowerCase();
  return (
    row.packageId.toLowerCase().includes(needle) ||
    row.displayName['zh-CN'].toLowerCase().includes(needle) ||
    row.tags.some((tag) => tag.toLowerCase().includes(needle))
  );
}

export async function queryPackages(
  db: Queryable,
  filter: PackageFilter,
): Promise<PackageSummary[]> {
  const all = await listPackages(db);
  return all.filter((row) => matchesPackage(row, filter));
}

export async function queryTemplates(
  db: Queryable,
  filter: { readonly q?: string | undefined; readonly category?: string | undefined },
): Promise<TemplateItem[]> {
  const rows = await queryAll<TemplateRow>(
    db,
    `SELECT template_id AS "templateId", title_zh AS "titleZh", title_en AS "titleEn",
            summary_zh AS "summaryZh", summary_en AS "summaryEn",
            category_primary AS "categoryPrimary", category_secondary AS "categorySecondaryJson",
            classification, version, status, owner_dept_id AS "ownerDeptId",
            owner_dept_name AS "ownerDeptName", owner_user_id AS "ownerUserId",
            owner_name AS "ownerName", dept_scope AS "deptScopeJson",
            updated_at AS "updatedAt", preview_lines AS "previewLinesJson"
       FROM template ORDER BY updated_at DESC, template_id`,
  );
  const items = rows.map(
    (row): TemplateItem => ({
      templateId: row.templateId,
      title: localized(row.titleZh, row.titleEn),
      summary: localized(row.summaryZh, row.summaryEn),
      categoryPath: {
        primary: row.categoryPrimary,
        secondary: parseJsonArray<string>(row.categorySecondaryJson),
      },
      classification: row.classification,
      version: row.version,
      status: row.status,
      owner: {
        deptId: row.ownerDeptId,
        deptName: row.ownerDeptName,
        userId: row.ownerUserId,
        name: row.ownerName,
      },
      deptScope: parseJsonArray<string>(row.deptScopeJson),
      updatedAt: row.updatedAt,
      previewLines: parseJsonArray<string>(row.previewLinesJson),
    }),
  );
  return items.filter((item) => {
    if (filter.category !== undefined && item.categoryPath.primary !== filter.category)
      return false;
    if (filter.q === undefined) return true;
    const needle = filter.q.toLowerCase();
    return (
      item.templateId.toLowerCase().includes(needle) ||
      item.title['zh-CN'].toLowerCase().includes(needle)
    );
  });
}

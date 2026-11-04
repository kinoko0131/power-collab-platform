/**
 * 更新通道管理 + 客户端清单端点。
 *
 * - 管理面：通道列表/创建/修改、发布、下架、发布历史；读走 `rollout:read`，
 *   写走 `rollout:approve`（矩阵中只有 ADM-SUPER 达到 W，沿用既有 C/F 收紧口径）；
 * - 客户端面：匿名只读已签名清单，无可用版本一律 204，避免客户端把「没更新」当失败；
 * - 所有写操作在同一请求内落审计，detail 记录操作前后的完整对象。
 *
 * 作者：Sam（@sam）
 */
import {
  AdminUpdateChannelCreateSchema,
  AdminUpdateChannelQuerySchema,
  AdminUpdateChannelUpdateSchema,
  AdminUpdateReleasePublishSchema,
  AdminUpdateReleaseQuerySchema,
  AdminUpdateReleaseYankSchema,
} from '@aster/contracts';
import {
  UpdateConflictError,
  createChannel,
  findChannelById,
  findManifestSource,
  findReleaseById,
  listChannels,
  listReleases,
  publishRelease,
  updateChannel,
  yankRelease,
} from '../../db/update-repository.js';
import {
  ArtifactNameError,
  artifactNameOf,
  buildAdminUpdateManifest,
} from '../../domain/update-manifest.js';
import { recordAudit, sessionActor } from '../audit-writer.js';
import { HttpProblem } from '../errors.js';
import { requireAccess } from '../guard.js';
import { parseWith, queryToObject } from '../query.js';
import type { HandlerResult, RequestContext, RouteDef } from '../types.js';

function sessionOf(ctx: RequestContext): NonNullable<RequestContext['session']> {
  if (!ctx.session) throw new HttpProblem('UNAUTHENTICATED', '需要先登录');
  return ctx.session;
}

function auditDetail(before: unknown, after: unknown): string {
  return JSON.stringify({ before, after });
}

async function listChannelsHandler(ctx: RequestContext): Promise<HandlerResult> {
  await requireAccess(ctx, 'rollout', 'read');
  const query = parseWith(AdminUpdateChannelQuerySchema, queryToObject(ctx.url), '更新通道查询');
  return { status: 200, body: await listChannels(ctx.db, query) };
}

async function createChannelHandler(ctx: RequestContext): Promise<HandlerResult> {
  await requireAccess(ctx, 'rollout', 'approve');
  const input = parseWith(AdminUpdateChannelCreateSchema, ctx.body, '创建更新通道');
  const now = new Date().toISOString();
  try {
    const channel = await createChannel(
      ctx.db,
      {
        platform: input.platform,
        arch: input.arch,
        name: input.name,
        rolloutPercent: input.rolloutPercent ?? 100,
        required: input.required ?? false,
        enabled: input.enabled ?? true,
      },
      now,
    );
    const session = sessionOf(ctx);
    await recordAudit(ctx.db, ctx.traceId, {
      ...sessionActor(session, session.org.orgId),
      action: 'update.channel.create',
      actionLabel: '创建更新通道',
      targetType: 'update_channel',
      targetId: channel.channelId,
      targetLabel: `${channel.platform}/${channel.arch}/${channel.name}`,
      result: 'allow',
      detail: auditDetail(null, channel),
    });
    return { status: 201, body: channel };
  } catch (error) {
    if (error instanceof UpdateConflictError) {
      throw new HttpProblem('INVALID_REQUEST', '同平台/架构/通道名已存在，不能重复创建');
    }
    throw error;
  }
}

async function updateChannelHandler(ctx: RequestContext): Promise<HandlerResult> {
  await requireAccess(ctx, 'rollout', 'approve');
  const channelId = ctx.params['channelId'] ?? '';
  const patch = parseWith(AdminUpdateChannelUpdateSchema, ctx.body, '更新通道配置');
  if (Object.keys(patch).length === 0) {
    throw new HttpProblem('INVALID_REQUEST', '至少需要提供一个可更新字段');
  }
  const before = await findChannelById(ctx.db, channelId);
  if (!before) throw new HttpProblem('NOT_FOUND', `更新通道不存在：${channelId}`);
  const after = await updateChannel(ctx.db, channelId, patch, new Date().toISOString());
  if (!after) throw new HttpProblem('NOT_FOUND', `更新通道不存在：${channelId}`);
  const session = sessionOf(ctx);
  await recordAudit(ctx.db, ctx.traceId, {
    ...sessionActor(session, session.org.orgId),
    action: 'update.channel.update',
    actionLabel: '修改更新通道',
    targetType: 'update_channel',
    targetId: channelId,
    targetLabel: `${after.platform}/${after.arch}/${after.name}`,
    result: 'allow',
    detail: auditDetail(before, after),
  });
  return { status: 200, body: after };
}

async function listReleasesHandler(ctx: RequestContext): Promise<HandlerResult> {
  await requireAccess(ctx, 'rollout', 'read');
  const query = parseWith(AdminUpdateReleaseQuerySchema, queryToObject(ctx.url), '发布历史查询');
  return {
    status: 200,
    body: await listReleases(ctx.db, { channelId: query.channelId, limit: query.limit ?? 50 }),
  };
}

async function publishReleaseHandler(ctx: RequestContext): Promise<HandlerResult> {
  await requireAccess(ctx, 'rollout', 'approve');
  const input = parseWith(AdminUpdateReleasePublishSchema, ctx.body, '发布更新版本');
  if (!(await findChannelById(ctx.db, input.channelId))) {
    throw new HttpProblem('NOT_FOUND', `更新通道不存在：${input.channelId}`);
  }
  // 提前校验包地址，避免「先落库、后 500」把不可用的包写进发布历史
  try {
    artifactNameOf(input.artifactUrl);
  } catch (error) {
    if (error instanceof ArtifactNameError) {
      throw new HttpProblem('INVALID_REQUEST', '包地址必须指向一个合法的文件名');
    }
    throw error;
  }
  const session = sessionOf(ctx);
  let release: Awaited<ReturnType<typeof publishRelease>>;
  try {
    release = await publishRelease(
      ctx.db,
      {
        channelId: input.channelId,
        version: input.version,
        build: input.build,
        sequence: input.sequence,
        artifactUrl: input.artifactUrl,
        sha256: input.sha256,
        sizeBytes: input.sizeBytes,
        keyId: input.keyId,
        signature: input.signature,
        notes: input.notes ?? '',
        minimumVersion: input.minimumVersion,
        publishedBy: session.user.userId,
        publishedByName: session.user.name,
      },
      new Date().toISOString(),
    );
  } catch (error) {
    if (error instanceof UpdateConflictError) {
      throw new HttpProblem('INVALID_REQUEST', '该通道的发布序号已存在，请确认签名中的 sequence');
    }
    throw error;
  }
  if (!release) throw new HttpProblem('NOT_FOUND', `更新通道不存在：${input.channelId}`);
  await recordAudit(ctx.db, ctx.traceId, {
    ...sessionActor(session, session.org.orgId),
    action: 'update.release.publish',
    actionLabel: '发布更新版本',
    targetType: 'update_release',
    targetId: release.releaseId,
    targetLabel: `${release.channel}/${release.version}+${release.build}`,
    result: 'allow',
    detail: auditDetail(null, release),
  });
  return { status: 201, body: release };
}

async function yankReleaseHandler(ctx: RequestContext): Promise<HandlerResult> {
  await requireAccess(ctx, 'rollout', 'approve');
  const releaseId = ctx.params['releaseId'] ?? '';
  const { reason } = parseWith(AdminUpdateReleaseYankSchema, ctx.body, '下架更新版本');
  const before = await findReleaseById(ctx.db, releaseId);
  if (!before) throw new HttpProblem('NOT_FOUND', `发布记录不存在：${releaseId}`);
  const release = await yankRelease(ctx.db, releaseId, new Date().toISOString());
  if (!release) throw new HttpProblem('NOT_FOUND', `发布记录不存在：${releaseId}`);
  const session = sessionOf(ctx);
  await recordAudit(ctx.db, ctx.traceId, {
    ...sessionActor(session, session.org.orgId),
    action: 'update.release.yank',
    actionLabel: '下架更新版本',
    targetType: 'update_release',
    targetId: releaseId,
    targetLabel: `${release.channel}/${release.version}+${release.build}`,
    result: 'allow',
    detail: `${reason}；${auditDetail(before, release)}`,
  });
  return { status: 200, body: release };
}

/** 客户端清单：无通道/通道停用/无未下架版本 → 204，不制造失败态 */
async function manifestHandler(ctx: RequestContext): Promise<HandlerResult> {
  const platform = ctx.params['platform'] ?? '';
  const arch = ctx.params['arch'] ?? '';
  const channel = ctx.params['channel'] ?? '';
  const source = await findManifestSource(ctx.db, platform, arch, channel);
  if (!source) {
    ctx.res.writeHead(204, { 'x-trace-id': ctx.traceId, 'Cache-Control': 'no-store' });
    ctx.res.end();
    return { status: 204, body: null, written: true };
  }
  try {
    return { status: 200, body: buildAdminUpdateManifest(source.channel, source.release) };
  } catch (error) {
    if (error instanceof ArtifactNameError) {
      // 存量脏数据不应让客户端崩溃：按「无可用版本」处理
      ctx.res.writeHead(204, { 'x-trace-id': ctx.traceId, 'Cache-Control': 'no-store' });
      ctx.res.end();
      return { status: 204, body: null, written: true };
    }
    throw error;
  }
}

export const updateRoutes: RouteDef[] = [
  {
    id: 'updateChannels',
    method: 'GET',
    path: '/admin/updates/channels',
    auth: true,
    handler: listChannelsHandler,
  },
  {
    id: 'createUpdateChannel',
    method: 'POST',
    path: '/admin/updates/channels',
    auth: true,
    handler: createChannelHandler,
  },
  {
    id: 'updateUpdateChannel',
    method: 'POST',
    path: '/admin/updates/channels/{channelId}',
    auth: true,
    handler: updateChannelHandler,
  },
  {
    id: 'updateReleases',
    method: 'GET',
    path: '/admin/updates/releases',
    auth: true,
    handler: listReleasesHandler,
  },
  {
    id: 'publishUpdateRelease',
    method: 'POST',
    path: '/admin/updates/releases',
    auth: true,
    handler: publishReleaseHandler,
  },
  {
    id: 'yankUpdateRelease',
    method: 'POST',
    path: '/admin/updates/releases/{releaseId}/yank',
    auth: true,
    handler: yankReleaseHandler,
  },
  {
    id: 'updateManifest',
    method: 'GET',
    path: '/updates/{platform}/{arch}/{channel}/manifest.json',
    auth: false,
    handler: manifestHandler,
  },
];

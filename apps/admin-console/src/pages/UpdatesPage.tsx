/**
 * 更新通道管理（可写）。
 *
 * 页面目标：一个页面完成「通道配置 → 发布版本 → 下架 → 查看发布历史」。
 * 签名由发布人离线生成，表单要求同时填写 keyId / signature / sha256，
 * 服务端只存储并在客户端清单里原样返回，不代签、不改写 sequence。
 *
 * 作者：Sam（@sam）
 */
import { useEffect, useState } from 'react';
import type {
  Session,
  UpdateChannel,
  UpdateChannelCreateInput,
  UpdateChannelName,
  UpdateChannelPatch,
  UpdateRelease,
  UpdateReleasePublishInput,
} from '../api/types';
import { useAdminApi } from '../api/context';
import { useAsync } from '../hooks/useAsync';
import { Badge } from '../components/Badge';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { PageHeader } from '../components/PageHeader';
import { Skeleton, StateBlock } from '../components/States';
import { useToast } from '../components/Toast';
import { formatDateTime } from '../lib/format';
import { checkPermission } from '../domain/permissions';

const CHANNEL_NAMES: readonly UpdateChannelName[] = ['stable', 'beta', 'hotfix'];
const PLATFORMS = ['darwin', 'win32', 'linux'] as const;
const ARCHES = ['arm64', 'x64'] as const;

interface CreateChannelForm {
  platform: UpdateChannel['platform'];
  arch: UpdateChannel['arch'];
  name: UpdateChannelName;
  rolloutPercent: string;
}

interface PublishForm {
  channelId: string;
  version: string;
  build: string;
  sequence: string;
  artifactUrl: string;
  sha256: string;
  sizeBytes: string;
  keyId: string;
  signature: string;
  notes: string;
  minimumVersion: string;
}

const EMPTY_PUBLISH: PublishForm = {
  channelId: '',
  version: '',
  build: '',
  sequence: '',
  artifactUrl: '',
  sha256: '',
  sizeBytes: '',
  keyId: 'key-2026',
  signature: '',
  notes: '',
  minimumVersion: '',
};

function nextSequence(releases: UpdateRelease[], channelId: string): string {
  const max = releases
    .filter((release) => release.channelId === channelId)
    .reduce((value, release) => Math.max(value, release.sequence), 0);
  return String(max + 1);
}

function shortHash(value: string): string {
  return `${value.slice(0, 12)}…${value.slice(-6)}`;
}

interface UpdatesData {
  session: Session;
  channels: UpdateChannel[];
  releases: UpdateRelease[];
}

export function UpdatesPage(): JSX.Element {
  const api = useAdminApi();
  const toast = useToast();
  const state = useAsync<UpdatesData>(
    async () => ({
      session: await api.getSession(),
      channels: await api.listUpdateChannels(),
      releases: await api.listUpdateReleases(),
    }),
    'updates:overview',
  );

  const [createForm, setCreateForm] = useState<CreateChannelForm>({
    platform: 'darwin',
    arch: 'arm64',
    name: 'stable',
    rolloutPercent: '100',
  });
  const [publishForm, setPublishForm] = useState<PublishForm>(EMPTY_PUBLISH);
  const [yankTarget, setYankTarget] = useState<UpdateRelease | null>(null);
  const [yankReason, setYankReason] = useState('后台下架：版本存在问题');
  const [busy, setBusy] = useState(false);

  const data = state.data;
  const canWrite = data
    ? checkPermission(data.session.user.roles, 'rollout', 'approve').allowed
    : false;

  // 默认选中第一个通道，并按其历史自动填下一个发布序号；用户仍可手改
  useEffect(() => {
    if (!data || publishForm.channelId) return;
    const first = data.channels[0];
    if (!first) return;
    setPublishForm((current) => ({
      ...current,
      channelId: first.channelId,
      sequence: nextSequence(data.releases, first.channelId),
    }));
  }, [data, publishForm.channelId]);

  if (state.status === 'loading' && !data) return <Skeleton rows={8} />;
  if (state.status === 'error' && !data) {
    return (
      <StateBlock
        tone="error"
        title="更新通道加载失败"
        description={state.error?.message ?? '无法读取通道列表'}
        action={<Button onClick={state.reload}>重试</Button>}
      />
    );
  }
  if (!data) return <Skeleton rows={8} />;

  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true);
    try {
      await action();
      state.reload();
    } catch (error) {
      toast.notify('error', error instanceof Error ? error.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  const onCreateChannel = (): void => {
    const percent = Number.parseInt(createForm.rolloutPercent, 10);
    if (!Number.isInteger(percent) || percent < 0 || percent > 100) {
      toast.notify('error', '灰度比例必须是 0–100 的整数');
      return;
    }
    const input: UpdateChannelCreateInput = {
      platform: createForm.platform,
      arch: createForm.arch,
      name: createForm.name,
      rolloutPercent: percent,
      required: false,
      enabled: true,
    };
    void run(async () => {
      const channel = await api.createUpdateChannel(input);
      toast.notify('success', `通道已创建：${channel.platform}/${channel.arch}/${channel.name}`);
    });
  };

  const onPatchChannel = (channel: UpdateChannel, patch: UpdateChannelPatch): void => {
    void run(async () => {
      const updated = await api.updateUpdateChannel(channel.channelId, patch);
      toast.notify('success', `通道已更新：${updated.platform}/${updated.arch}/${updated.name}`);
    });
  };

  const onPublish = (): void => {
    const build = Number.parseInt(publishForm.build, 10);
    const sequence = Number.parseInt(publishForm.sequence, 10);
    const sizeBytes = Number.parseInt(publishForm.sizeBytes, 10);
    if (!publishForm.channelId) {
      toast.notify('error', '请先选择通道');
      return;
    }
    if (!publishForm.version.trim()) {
      toast.notify('error', '版本号不能为空');
      return;
    }
    if (!Number.isInteger(build) || build < 1) {
      toast.notify('error', 'build 必须是正整数');
      return;
    }
    if (!Number.isInteger(sequence) || sequence < 1) {
      toast.notify('error', '发布序号必须是正整数');
      return;
    }
    if (!/^[0-9a-f]{64}$/.test(publishForm.sha256)) {
      toast.notify('error', 'sha256 必须是 64 位小写十六进制');
      return;
    }
    if (!Number.isInteger(sizeBytes) || sizeBytes < 1) {
      toast.notify('error', '包大小必须是正整数');
      return;
    }
    if (!publishForm.keyId.trim() || !publishForm.signature.trim()) {
      toast.notify('error', 'keyId 与签名不能为空（签名必须覆盖完整清单）');
      return;
    }
    const input: UpdateReleasePublishInput = {
      channelId: publishForm.channelId,
      version: publishForm.version.trim(),
      build,
      sequence,
      artifactUrl: publishForm.artifactUrl.trim(),
      sha256: publishForm.sha256,
      sizeBytes,
      keyId: publishForm.keyId.trim(),
      signature: publishForm.signature.trim(),
      notes: publishForm.notes,
      minimumVersion: publishForm.minimumVersion.trim() || publishForm.version.trim(),
    };
    void run(async () => {
      const release = await api.publishUpdateRelease(input);
      toast.notify('success', `已发布 ${release.channel}/${release.version}+${release.build}`);
      setPublishForm((current) => ({
        ...EMPTY_PUBLISH,
        channelId: current.channelId,
        sequence: String(release.sequence + 1),
      }));
    });
  };

  const onYank = (): void => {
    if (!yankTarget) return;
    if (yankReason.trim().length < 5) {
      toast.notify('error', '下架原因至少 5 个字');
      return;
    }
    const target = yankTarget;
    void run(async () => {
      await api.yankUpdateRelease(target.releaseId, yankReason.trim());
      toast.notify('success', `已下架 ${target.version}+${target.build}`);
      setYankTarget(null);
    });
  };

  const selectedChannel = data.channels.find(
    (channel) => channel.channelId === publishForm.channelId,
  );

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="P6 · 更新通道"
        title="更新通道与发布"
        description="管理桌面端更新通道、发布已签名版本并支持下架。客户端只接受验签通过且 sha256 匹配的清单。"
        actions={
          <Badge tone={canWrite ? 'success' : 'neutral'}>
            {canWrite ? '可发布 / 可下架' : '只读（需要 ADM-SUPER）'}
          </Badge>
        }
      />

      <section className="card">
        <div className="card-header">
          <div>
            <div className="card-title">通道列表</div>
            <div className="card-subtitle">启停、强制更新与灰度比例即时生效；发布历史见下方。</div>
          </div>
        </div>
        <div className="card-body" style={{ padding: 0 }}>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>平台 / 架构 / 通道</th>
                  <th>当前版本</th>
                  <th>灰度比例</th>
                  <th>强制更新</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {data.channels.map((channel) => (
                  <tr key={channel.channelId}>
                    <td className="mono">
                      {channel.platform}/{channel.arch}/{channel.name}
                    </td>
                    <td className="mono">{channel.currentVersion ?? '—'}</td>
                    <td>
                      <input
                        className="input"
                        aria-label={`${channel.channelId} 灰度比例`}
                        style={{ width: 88 }}
                        type="number"
                        min={0}
                        max={100}
                        defaultValue={channel.rolloutPercent}
                        disabled={!canWrite || busy}
                        onBlur={(event) => {
                          const value = Number.parseInt(event.currentTarget.value, 10);
                          if (!Number.isInteger(value) || value < 0 || value > 100) {
                            toast.notify('error', '灰度比例必须是 0–100 的整数');
                            event.currentTarget.value = String(channel.rolloutPercent);
                            return;
                          }
                          if (value !== channel.rolloutPercent) {
                            onPatchChannel(channel, { rolloutPercent: value });
                          }
                        }}
                      />
                      <span className="mono">%</span>
                    </td>
                    <td>
                      <Button
                        size="sm"
                        variant={channel.required ? 'danger' : 'ghost'}
                        disabled={!canWrite || busy}
                        onClick={() => onPatchChannel(channel, { required: !channel.required })}
                      >
                        {channel.required ? '强制' : '非强制'}
                      </Button>
                    </td>
                    <td>
                      <Badge tone={channel.enabled ? 'success' : 'neutral'}>
                        {channel.enabled ? '启用' : '停用'}
                      </Badge>
                    </td>
                    <td>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={!canWrite || busy}
                        onClick={() => onPatchChannel(channel, { enabled: !channel.enabled })}
                      >
                        {channel.enabled ? '停用' : '启用'}
                      </Button>
                    </td>
                  </tr>
                ))}
                {data.channels.length === 0 ? (
                  <tr>
                    <td colSpan={6}>
                      <div className="card-subtitle">还没有更新通道，请用下方表单创建。</div>
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <div className="card-title">新建通道</div>
            <div className="card-subtitle">同一平台/架构/通道名唯一；创建后可发布版本。</div>
          </div>
        </div>
        <div className="card-body">
          <div
            className="toolbar"
            style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}
          >
            <label className="field">
              <span className="field-label">平台</span>
              <select
                className="select"
                value={createForm.platform}
                disabled={!canWrite || busy}
                onChange={(event) =>
                  setCreateForm((current) => ({
                    ...current,
                    platform: event.target.value as UpdateChannel['platform'],
                  }))
                }
              >
                {PLATFORMS.map((platform) => (
                  <option key={platform} value={platform}>
                    {platform}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">架构</span>
              <select
                className="select"
                value={createForm.arch}
                disabled={!canWrite || busy}
                onChange={(event) =>
                  setCreateForm((current) => ({
                    ...current,
                    arch: event.target.value as UpdateChannel['arch'],
                  }))
                }
              >
                {ARCHES.map((arch) => (
                  <option key={arch} value={arch}>
                    {arch}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">通道</span>
              <select
                className="select"
                value={createForm.name}
                disabled={!canWrite || busy}
                onChange={(event) =>
                  setCreateForm((current) => ({
                    ...current,
                    name: event.target.value as UpdateChannelName,
                  }))
                }
              >
                {CHANNEL_NAMES.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">灰度比例（%）</span>
              <input
                className="input"
                type="number"
                min={0}
                max={100}
                value={createForm.rolloutPercent}
                disabled={!canWrite || busy}
                onChange={(event) =>
                  setCreateForm((current) => ({ ...current, rolloutPercent: event.target.value }))
                }
              />
            </label>
          </div>
          <Button disabled={!canWrite || busy} onClick={onCreateChannel}>
            创建通道
          </Button>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <div className="card-title">发布新版本</div>
            <div className="card-subtitle">
              签名覆盖「除 signature 外的整份清单」，请按 sequence / sha256 /
              包文件名离线签名后再粘贴。
            </div>
          </div>
        </div>
        <div className="card-body page-stack">
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
              gap: 'var(--pn-space-3)',
            }}
          >
            <label className="field">
              <span className="field-label">通道</span>
              <select
                className="select"
                value={publishForm.channelId}
                disabled={!canWrite || busy}
                onChange={(event) => {
                  const channelId = event.target.value;
                  setPublishForm((current) => ({
                    ...current,
                    channelId,
                    sequence: nextSequence(data.releases, channelId),
                  }));
                }}
              >
                {data.channels.map((channel) => (
                  <option key={channel.channelId} value={channel.channelId}>
                    {channel.platform}/{channel.arch}/{channel.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">版本号</span>
              <input
                className="input"
                placeholder="1.4.0"
                value={publishForm.version}
                disabled={!canWrite || busy}
                onChange={(event) =>
                  setPublishForm((current) => ({ ...current, version: event.target.value }))
                }
              />
            </label>
            <label className="field">
              <span className="field-label">build</span>
              <input
                className="input"
                type="number"
                min={1}
                value={publishForm.build}
                disabled={!canWrite || busy}
                onChange={(event) =>
                  setPublishForm((current) => ({ ...current, build: event.target.value }))
                }
              />
            </label>
            <label className="field">
              <span className="field-label">发布序号 sequence</span>
              <input
                className="input"
                type="number"
                min={1}
                value={publishForm.sequence}
                disabled={!canWrite || busy}
                onChange={(event) =>
                  setPublishForm((current) => ({ ...current, sequence: event.target.value }))
                }
              />
              <span className="field-hint">已固定参与签名，服务端不会改写；同通道不可重复。</span>
            </label>
            <label className="field">
              <span className="field-label">包地址</span>
              <input
                className="input"
                placeholder="https://download.example.com/Aster-1.4.0-arm64.zip"
                value={publishForm.artifactUrl}
                disabled={!canWrite || busy}
                onChange={(event) =>
                  setPublishForm((current) => ({ ...current, artifactUrl: event.target.value }))
                }
              />
            </label>
            <label className="field">
              <span className="field-label">包大小（字节）</span>
              <input
                className="input"
                type="number"
                min={1}
                value={publishForm.sizeBytes}
                disabled={!canWrite || busy}
                onChange={(event) =>
                  setPublishForm((current) => ({ ...current, sizeBytes: event.target.value }))
                }
              />
            </label>
            <label className="field">
              <span className="field-label">sha256</span>
              <input
                className="input mono"
                placeholder="64 位小写十六进制"
                value={publishForm.sha256}
                disabled={!canWrite || busy}
                onChange={(event) =>
                  setPublishForm((current) => ({ ...current, sha256: event.target.value }))
                }
              />
            </label>
            <label className="field">
              <span className="field-label">签名 keyId</span>
              <input
                className="input"
                value={publishForm.keyId}
                disabled={!canWrite || busy}
                onChange={(event) =>
                  setPublishForm((current) => ({ ...current, keyId: event.target.value }))
                }
              />
            </label>
            <label className="field">
              <span className="field-label">最低版本（不填=本版本）</span>
              <input
                className="input"
                placeholder="1.2.0"
                value={publishForm.minimumVersion}
                disabled={!canWrite || busy}
                onChange={(event) =>
                  setPublishForm((current) => ({ ...current, minimumVersion: event.target.value }))
                }
              />
            </label>
          </div>
          <label className="field">
            <span className="field-label">签名（base64）</span>
            <textarea
              className="input mono"
              rows={3}
              value={publishForm.signature}
              disabled={!canWrite || busy}
              onChange={(event) =>
                setPublishForm((current) => ({ ...current, signature: event.target.value }))
              }
            />
          </label>
          <label className="field">
            <span className="field-label">发布说明</span>
            <textarea
              className="input"
              rows={2}
              value={publishForm.notes}
              disabled={!canWrite || busy}
              onChange={(event) =>
                setPublishForm((current) => ({ ...current, notes: event.target.value }))
              }
            />
          </label>
          {selectedChannel ? (
            <div className="notice notice-info" role="note">
              <Icon name="info" />
              <span className="mono">
                签名文件名：artifactName；通道当前版本：
                {selectedChannel.currentVersion ?? '—'}；强制更新：
                {selectedChannel.required ? '开' : '关'}
              </span>
            </div>
          ) : null}
          <Button disabled={!canWrite || busy} onClick={onPublish}>
            发布版本
          </Button>
        </div>
      </section>

      {yankTarget ? (
        <section className="card">
          <div className="card-header">
            <div>
              <div className="card-title">
                下架 {yankTarget.version}+{yankTarget.build}
              </div>
              <div className="card-subtitle">
                下架后客户端清单会回退到上一条未下架版本或「无更新」。
              </div>
            </div>
          </div>
          <div className="card-body toolbar">
            <label className="field toolbar-grow">
              <span className="field-label">下架原因</span>
              <input
                className="input"
                value={yankReason}
                onChange={(event) => setYankReason(event.target.value)}
              />
            </label>
            <Button variant="danger" disabled={busy} onClick={onYank}>
              确认下架
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => setYankTarget(null)}>
              取消
            </Button>
          </div>
        </section>
      ) : null}

      <section className="card">
        <div className="card-header">
          <div>
            <div className="card-title">发布历史</div>
            <div className="card-subtitle">最多展示最近 50 条；下架记录保留且标记时间。</div>
          </div>
        </div>
        <div className="card-body" style={{ padding: 0 }}>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>版本 / build</th>
                  <th>通道</th>
                  <th>序号</th>
                  <th>sha256</th>
                  <th>发布</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {data.releases.map((release) => (
                  <tr key={release.releaseId}>
                    <td className="mono">
                      {release.version}+{release.build}
                    </td>
                    <td className="mono">
                      {release.platform}/{release.arch}/{release.channel}
                    </td>
                    <td className="mono">{release.sequence}</td>
                    <td className="mono" title={release.sha256}>
                      {shortHash(release.sha256)}
                    </td>
                    <td>
                      {release.publishedByName}
                      <div className="card-subtitle">{formatDateTime(release.publishedAt)}</div>
                    </td>
                    <td>
                      {release.yankedAt ? (
                        <Badge tone="warning">已下架</Badge>
                      ) : (
                        <Badge tone="success">生效中</Badge>
                      )}
                    </td>
                    <td>
                      {release.yankedAt ? (
                        <span className="card-subtitle">{formatDateTime(release.yankedAt)}</span>
                      ) : (
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={!canWrite || busy}
                          onClick={() => {
                            setYankTarget(release);
                            setYankReason('后台下架：版本存在问题');
                          }}
                        >
                          下架
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
                {data.releases.length === 0 ? (
                  <tr>
                    <td colSpan={7}>
                      <div className="card-subtitle">
                        还没有发布记录，发布后客户端即可检查到更新。
                      </div>
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
}

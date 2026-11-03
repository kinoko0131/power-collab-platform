/**
 * 安装模式判定（spec/29 §11.7）。
 *
 * 关键边界：
 * - 只有「Developer ID 签名 + 安装目录可写 + 未被 MDM 管理」才允许 signed-managed；
 * - 未签名/ad-hoc 包一律 unsigned-handoff，绝不原地替换（否则 Gatekeeper 报"应用已损坏"）；
 * - MDM 管理设备只检查、不下载、不安装。
 *
 * 判定依据来自构建产物 `codesign -dv`，不靠环境变量"猜"，可注入以便测试。
 *
 * 作者：Sam（@sam）
 */
import { execFile } from 'node:child_process';
import { constants as fsConstants, accessSync } from 'node:fs';
import { promisify } from 'node:util';
import type { UpdateInstallMode } from '@aster/contracts';

const execFileAsync = promisify(execFile);

export interface CodesignProbeResult {
  readonly ok: boolean;
  readonly output: string;
}

export interface InstallModeInput {
  readonly platform: NodeJS.Platform;
  readonly appPath: string;
  readonly managed: boolean;
  readonly codesign?: (appPath: string) => Promise<CodesignProbeResult>;
  readonly isWritable?: (path: string) => boolean;
}

export interface InstallModeDecision {
  readonly mode: UpdateInstallMode;
  readonly reason: string;
  readonly installDirWritable: boolean;
  readonly managed: boolean;
}

/** 生产探针：codesign -dv --verbose=4；未安装 codesign 或非签名包均视为不通过 */
async function probeCodesign(appPath: string): Promise<CodesignProbeResult> {
  try {
    const { stdout, stderr } = await execFileAsync('codesign', ['-dv', '--verbose=4', appPath]);
    return { ok: true, output: `${stdout}\n${stderr}` };
  } catch (error) {
    const stderr =
      typeof error === 'object' && error !== null && 'stderr' in error
        ? String((error as { stderr: unknown }).stderr)
        : '';
    return { ok: false, output: stderr };
  }
}

/** 可写性探针：只检查安装目录（.app 所在目录），不尝试写文件 */
function probeWritable(path: string): boolean {
  try {
    accessSync(path, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** 企业策略判定：策略项 updater.policy=managed 或存在 MDM 配置 */
export function isManagedDevice(input: {
  readonly policyValue?: string | null;
  readonly mdmConfigExists?: boolean;
}): boolean {
  return input.mdmConfigExists === true || input.policyValue === 'managed';
}

/**
 * 判定安装模式。
 * 优先级：Windows 未验证 → MDM 管理 → 未签名/非 Developer ID → 目录不可写 → 已签名可管理。
 */
export async function detectInstallMode(input: InstallModeInput): Promise<InstallModeDecision> {
  const installDirWritable = (input.isWritable ?? probeWritable)(input.appPath);

  if (input.platform !== 'darwin') {
    return {
      mode: 'unverified',
      reason: 'Windows nsis 更新在 v1 未实机验证，仅保留配置',
      installDirWritable,
      managed: input.managed,
    };
  }
  if (input.managed) {
    return {
      mode: 'managed',
      reason: '设备由企业 MDM/策略管理，仅检查更新，请联系管理员安装',
      installDirWritable,
      managed: true,
    };
  }

  const probe = await (input.codesign ?? probeCodesign)(input.appPath);
  if (!probe.ok || !/Authority=Developer ID Application/.test(probe.output)) {
    return {
      mode: 'unsigned-handoff',
      reason: '构建产物未使用 Developer ID 签名，下载校验后交由用户安装',
      installDirWritable,
      managed: false,
    };
  }
  if (!installDirWritable) {
    return {
      mode: 'unsigned-handoff',
      reason: '安装目录不可写，已降级为手动安装（ASTER-UPD-INSTALL-READONLY）',
      installDirWritable,
      managed: false,
    };
  }
  return {
    mode: 'signed-managed',
    reason: '已签名且安装目录可写，退出时替换并重启',
    installDirWritable,
    managed: false,
  };
}

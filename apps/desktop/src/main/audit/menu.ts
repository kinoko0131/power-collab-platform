/**
 * 桌面端审计导出入口（应用菜单，不走 IPC、不在渲染层暴露管理员能力）。
 *
 * 选择目录后先校验本地审计链；校验失败弹窗直接显示断裂行号与原因，且不写任何文件。
 * 成功时导出 JSONL + verify.md，并提示文件位置。
 *
 * 作者：Sam（@sam）
 */
import {
  dialog,
  Menu,
  type BrowserWindow,
  type MenuItemConstructorOptions,
  type MessageBoxOptions,
} from 'electron';
import { exportAuditBundle, type AuditSource } from './local-audit.js';

export interface AuditExportMenuOptions {
  readonly sources: readonly AuditSource[];
  readonly appVersion: string;
  readonly getWindow: () => BrowserWindow | null;
  readonly warn?: (message: string) => void;
}

async function runExport(options: AuditExportMenuOptions): Promise<void> {
  const window = options.getWindow();
  const picked = window
    ? await dialog.showOpenDialog(window, {
        title: '选择审计导出目录',
        properties: ['openDirectory', 'createDirectory'],
      })
    : await dialog.showOpenDialog({
        title: '选择审计导出目录',
        properties: ['openDirectory', 'createDirectory'],
      });
  if (picked.canceled || picked.filePaths.length === 0) return;
  const outDir = picked.filePaths[0];
  if (!outDir) return;

  const show = async (config: MessageBoxOptions): Promise<void> => {
    if (window) {
      await dialog.showMessageBox(window, config);
    } else {
      await dialog.showMessageBox(config);
    }
  };

  try {
    const result = exportAuditBundle({
      sources: options.sources,
      outDir,
      appVersion: options.appVersion,
    });
    options.warn?.(`审计导出完成：${result.recordCount} 条`);
    await show({
      type: 'info',
      title: '审计导出完成',
      message: `已导出 ${result.recordCount} 条审计记录，哈希链校验通过。`,
      detail: result.files.join('\n'),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    options.warn?.(detail);
    // 校验失败必须是可见错误，而不是静默不导出
    await show({
      type: 'error',
      title: '审计校验失败',
      message: '本地审计日志未通过哈希链校验，已停止导出。',
      detail,
    });
  }
}

export function installAuditExportMenu(options: AuditExportMenuOptions): void {
  const exportItem: MenuItemConstructorOptions = {
    id: 'audit-export',
    label: '导出审计日志…',
    click: () => {
      void runExport(options);
    },
  };
  const template: MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    { label: '文件', submenu: [{ role: 'close' }, { type: 'separator' }, exportItem] },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

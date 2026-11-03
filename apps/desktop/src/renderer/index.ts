/**
 * 渲染进程入口。作者：Sam（@sam）
 */
import './styles.css';
import { boot } from './features/workbench/boot.js';

const root = document.getElementById('app');
if (root !== null) {
  void boot(root);
}

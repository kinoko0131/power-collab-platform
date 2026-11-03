/**
 * 品牌标记：只做等比缩放，不改色、不加阴影、不参与任何装饰拼贴。
 * 尺寸档位固定（28px / 96px），对应 spec/21 §9.2.1 L-01。
 * 作者：Sam（@sam）
 */
import { LOGO_MARK } from '../assets/logo.js';
import { t } from '../i18n.js';

/** 首屏 / 空状态使用的小尺寸标记 */
export const BRAND_MARK_SM = 28;
/** 登录页使用的主视觉标记 */
export const BRAND_MARK_LG = 96;

export function logoMark(className: string): HTMLImageElement {
  const image = document.createElement('img');
  image.src = LOGO_MARK;
  image.alt = t('login.logoAlt');
  image.className = className;
  image.decoding = 'async';
  image.draggable = false;
  return image;
}

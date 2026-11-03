/**
 * 品牌 Logo 资源槽。
 *
 * 约定位置：从 bundle 所在的 dist/renderer 起算 `../../resources/brand/logo.svg`
 * （即 apps/desktop/resources/brand/logo.svg）。文件存在时显示图片，
 * 缺失时回退为文字标「电力协作平台」，不写死美术资源、不产生报错。
 *
 * 作者：Sam（@sam）
 */
import { t } from '../workbench/i18n.js';
import { el } from '../workbench/views/primitives.js';

/** 单一约定路径：替换 logo 只需覆盖该文件，不在组件里散落资源地址 */
export const BRAND_LOGO_SOURCE = '../../resources/brand/logo.svg';

export interface BrandSlotOptions {
  readonly className?: string;
  readonly alt?: string;
}

export function createBrandSlot(options: BrandSlotOptions = {}): HTMLElement {
  const wrap = el('span', {
    className: `pc-brandslot${options.className === undefined ? '' : ` ${options.className}`}`,
  });
  const fallback = el('span', {
    className: 'pc-brandslot__text',
    text: t('update.brand.fallback'),
  });
  const image = el('img', {
    className: 'pc-brandslot__image',
    attrs: {
      src: BRAND_LOGO_SOURCE,
      alt: options.alt ?? t('update.brand.fallback'),
      width: '16',
      height: '16',
      decoding: 'async',
    },
  });
  // 先隐藏图片，加载成功后再替换文字；失败则移除图片，文字标保持可见
  image.hidden = true;
  image.addEventListener('load', () => {
    image.hidden = false;
    fallback.hidden = true;
  });
  image.addEventListener('error', () => {
    image.remove();
  });
  wrap.append(image, fallback);
  return wrap;
}

/**
 * 轻量图标集：无第三方依赖，统一 currentColor 与 16px 画布。
 * 作者：Sam（@sam）
 */
import type { SVGProps } from 'react';

export type IconName =
  | 'home'
  | 'users'
  | 'key'
  | 'grid'
  | 'package'
  | 'layers'
  | 'template'
  | 'audit'
  | 'search'
  | 'close'
  | 'check'
  | 'alert'
  | 'info'
  | 'chevron'
  | 'download'
  | 'refresh';

const PATHS: Record<IconName, string[]> = {
  home: ['M3 8.5 8 4l5 4.5', 'M4.5 7.5v5h7v-5'],
  users: [
    'M6 8.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
    'M2.5 13c.4-2 1.8-3 3.5-3s3.1 1 3.5 3',
    'M11 8.2a1.6 1.6 0 1 0 0-3.2',
    'M11.5 12.8c.7-.5 1.5-.6 2.2-.2.6.4 1 1 1.2 1.9',
  ],
  key: [
    'M8 3.5a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4Z',
    'M9.6 7.1 13.5 11',
    'M12 9.5l1.5 1.5',
    'M11 8.5l1 1',
  ],
  grid: ['M3 3h4v4h-4z', 'M9 3h4v4h-4z', 'M3 9h4v4h-4z', 'M9 9h4v4h-4z'],
  package: ['M8 2.5 13.5 5.5v5L8 13.5 2.5 10.5v-5L8 2.5Z', 'M2.5 5.5 8 8.5l5.5-3', 'M8 8.5v5'],
  layers: ['M8 3 13 6l-5 3-5-3 5-3Z', 'M3 8.5 8 11.5l5-3', 'M3 11 8 14l5-3'],
  template: ['M4 2.5h6l2 2v9H4z', 'M10 2.5v2h2', 'M6 7h4', 'M6 9.5h4'],
  audit: ['M4 2.5h6l2 2v9H4z', 'M6 7.5h4', 'M6 10h4', 'M6 12.5h2'],
  search: ['M7 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z', 'M10 10l3 3'],
  close: ['M4 4l8 8', 'M12 4 4 12'],
  check: ['M3 8.5 6.5 12 13 4'],
  alert: ['M8 3 14 13H2L8 3Z', 'M8 6.5v3.5', 'M8 11.8v.2'],
  info: ['M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11Z', 'M8 7v4', 'M8 5v.2'],
  chevron: ['M5 6.5 8 9.5l3-3'],
  download: ['M8 3v7', 'M5 8l3 3 3-3', 'M3 13h10'],
  refresh: ['M13 6.5A5 5 0 0 0 3.8 5', 'M3 3v3h3', 'M3 9.5A5 5 0 0 0 12.2 11', 'M13 13v-3h-3'],
};

interface IconProps extends SVGProps<SVGSVGElement> {
  name: IconName;
}

/** 图标以装饰角色呈现，语义由相邻文本或 aria-label 提供。 */
export function Icon({ name, ...props }: IconProps): JSX.Element {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {PATHS[name].map((path, index) => (
        <path key={`${name}-${index}`} d={path} />
      ))}
    </svg>
  );
}

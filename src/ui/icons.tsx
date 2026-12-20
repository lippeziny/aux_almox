import React from 'react';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { colors } from '../theme';

export type IconName =
  | 'box'
  | 'arrow-right'
  | 'arrow-left'
  | 'transfer'
  | 'doc'
  | 'clock'
  | 'settings'
  | 'plus'
  | 'trash'
  | 'edit'
  | 'search'
  | 'share'
  | 'print'
  | 'check'
  | 'close'
  | 'warehouse'
  | 'upload'
  | 'alert'
  | 'chevron-right'
  | 'signature'
  | 'eye'
  | 'undo'
  | 'save'
  | 'list';

interface Props {
  name: IconName;
  size?: number;
  color?: string;
  strokeWidth?: number;
}

export function Icon({ name, size = 24, color = colors.ink, strokeWidth = 2.2 }: Props) {
  const common = {
    stroke: color,
    strokeWidth,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    fill: 'none',
  };
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
      {renderIcon(name, common, color)}
    </Svg>
  );
}

function renderIcon(name: IconName, common: Record<string, unknown>, color: string) {
  switch (name) {
    case 'box':
      return (
        <>
          <Path d="M3.5 7.5 12 3l8.5 4.5v9L12 21l-8.5-4.5v-9Z" {...common} />
          <Path d="M3.5 7.5 12 12l8.5-4.5M12 12v9" {...common} />
          <Path d="M7.8 5.2 16.3 9.8" {...common} />
        </>
      );
    case 'arrow-right':
      return <Path d="M4 12h16M13 5l7 7-7 7" {...common} />;
    case 'arrow-left':
      return <Path d="M20 12H4M11 5l-7 7 7 7" {...common} />;
    case 'transfer':
      return (
        <>
          <Path d="M4 8h13M13 4l4 4-4 4" {...common} />
          <Path d="M20 16H7M11 12l-4 4 4 4" {...common} />
        </>
      );
    case 'doc':
      return (
        <>
          <Path d="M6 3h8l4 4v14H6V3Z" {...common} />
          <Path d="M14 3v4h4M9 12h6M9 16h6" {...common} />
        </>
      );
    case 'clock':
      return (
        <>
          <Circle cx="12" cy="12" r="9" {...common} />
          <Path d="M12 7v5l3.5 2" {...common} />
        </>
      );
    case 'settings':
      return (
        <>
          <Circle cx="12" cy="12" r="3.2" {...common} />
          <Path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1" {...common} />
        </>
      );
    case 'plus':
      return <Path d="M12 5v14M5 12h14" {...common} />;
    case 'trash':
      return (
        <>
          <Path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13" {...common} />
          <Path d="M10 11v5M14 11v5" {...common} />
        </>
      );
    case 'edit':
      return (
        <>
          <Path d="M4 20h4l10.5-10.5-4-4L4 16v4Z" {...common} />
          <Path d="M13.5 6.5l4 4" {...common} />
        </>
      );
    case 'search':
      return (
        <>
          <Circle cx="10.5" cy="10.5" r="6.5" {...common} />
          <Path d="m15.5 15.5 5 5" {...common} />
        </>
      );
    case 'share':
      return (
        <>
          <Path d="M12 15V3M8 7l4-4 4 4" {...common} />
          <Path d="M5 12v8h14v-8" {...common} />
        </>
      );
    case 'print':
      return (
        <>
          <Path d="M7 8V3h10v5M7 17H4V8h16v9h-3" {...common} />
          <Path d="M7 14h10v7H7v-7Z" {...common} />
        </>
      );
    case 'check':
      return <Path d="m4.5 12.5 5 5 10-11" {...common} />;
    case 'close':
      return <Path d="M5 5l14 14M19 5 5 19" {...common} />;
    case 'warehouse':
      return (
        <>
          <Path d="M3 21V9l9-5 9 5v12H3Z" {...common} />
          <Path d="M7 21v-7h10v7M7 17h10" {...common} />
        </>
      );
    case 'upload':
      return (
        <>
          <Path d="M12 16V4M7.5 8.5 12 4l4.5 4.5" {...common} />
          <Path d="M4 15v5h16v-5" {...common} />
        </>
      );
    case 'alert':
      return (
        <>
          <Path d="M12 3 2.5 20h19L12 3Z" {...common} />
          <Path d="M12 9.5v5M12 17.3v.2" {...common} />
        </>
      );
    case 'chevron-right':
      return <Path d="m9 5 7 7-7 7" {...common} />;
    case 'signature':
      return (
        <>
          <Path d="M3 17c3-1 4.5-8 6.5-8s1 6 3 6 2.5-3 4-3 1.5 3 4.5 2" {...common} />
          <Path d="M4 21h16" {...common} />
        </>
      );
    case 'eye':
      return (
        <>
          <Path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" {...common} />
          <Circle cx="12" cy="12" r="2.8" {...common} />
        </>
      );
    case 'undo':
      return (
        <>
          <Path d="M4 9h10a6 6 0 0 1 0 12h-3" {...common} />
          <Path d="M8 5 4 9l4 4" {...common} />
        </>
      );
    case 'save':
      return (
        <>
          <Path d="M5 3h11l3 3v15H5V3Z" {...common} />
          <Path d="M8 3v6h8V3M8 21v-7h8v7" {...common} />
        </>
      );
    case 'list':
      return (
        <>
          <Path d="M8 6h12M8 12h12M8 18h12" {...common} />
          <Circle cx="4" cy="6" r="1" fill={color} stroke="none" />
          <Circle cx="4" cy="12" r="1" fill={color} stroke="none" />
          <Circle cx="4" cy="18" r="1" fill={color} stroke="none" />
        </>
      );
    default:
      return <Rect x="4" y="4" width="16" height="16" {...common} />;
  }
}

export function ArrowBadge({ color = colors.ink, bg = colors.accent }: { color?: string; bg?: string }) {
  return (
    <Svg width={28} height={28} viewBox="0 0 28 28" accessible={false}>
      <Circle cx="14" cy="14" r="13" fill={bg} />
      <Path d="M8 14h12M15 9l5 5-5 5" stroke={color} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </Svg>
  );
}

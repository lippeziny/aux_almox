import { Easing } from 'react-native';

export const colors = {
  bg: '#F1ECE1',
  surface: '#FFFDF8',
  surfaceAlt: '#E7E0D1',
  ink: '#121619',
  inkSoft: '#2B3237',
  muted: '#5C564B',
  line: '#C9BFAC',
  primary: '#0B5D44',
  primaryDark: '#084635',
  onPrimary: '#FFFFFF',
  accent: '#F4B740',
  accentInk: '#1B1405',
  danger: '#A4261D',
  dangerDark: '#7F1C15',
  onDanger: '#FFFFFF',
  success: '#0B6B46',
  info: '#1F4E79',
  scrim: 'rgba(18, 22, 25, 0.58)',
  shadow: '#121619',
  white: '#FFFFFF',
  black: '#000000',
} as const;

export const space = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const radius = {
  sm: 10,
  md: 14,
  lg: 20,
  pill: 999,
} as const;

export const type = {
  display: 40,
  title: 30,
  h2: 24,
  body: 20,
  label: 18,
  button: 22,
  min: 18,
} as const;

export const touch = {
  min: 56,
  primary: 68,
  icon: 56,
} as const;

export const motion = {
  press: 110,
  quick: 180,
  base: 260,
  slow: 420,
  easeOut: Easing.out(Easing.cubic),
  easeInOut: Easing.inOut(Easing.cubic),
} as const;

export const shadow = {
  shadowColor: colors.shadow,
  shadowOffset: { width: 3, height: 4 },
  shadowOpacity: 1,
  shadowRadius: 0,
  elevation: 4,
} as const;

export const shadowSoft = {
  shadowColor: colors.shadow,
  shadowOffset: { width: 0, height: 6 },
  shadowOpacity: 0.14,
  shadowRadius: 14,
  elevation: 5,
} as const;

export const mono = 'monospace';

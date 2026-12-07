// BrickColor palette & default neutral bot rosters for Roadblocks.
// Linearized or sRGB float triplets [r, g, b] in 0..1.

export type RGB = readonly [number, number, number];

export const BRICK_COLOR = {
  BRIGHT_RED: [0.77, 0.16, 0.11] as RGB,
  BRIGHT_BLUE: [0.05, 0.41, 0.67] as RGB,
  BRIGHT_YELLOW: [0.96, 0.80, 0.19] as RGB,
  BRIGHT_GREEN: [0.29, 0.59, 0.29] as RGB,
  EARTH_GREEN: [0.15, 0.28, 0.18] as RGB,
  DARK_GREEN: [0.16, 0.49, 0.23] as RGB,
  MED_STONE_GREY: [0.64, 0.64, 0.65] as RGB,
  DARK_STONE_GREY: [0.39, 0.37, 0.38] as RGB,
  LIGHT_STONE_GREY: [0.89, 0.89, 0.88] as RGB,
  INSTITUTIONAL_WHITE: [0.97, 0.97, 0.97] as RGB,
  REALLY_BLACK: [0.07, 0.07, 0.08] as RGB,
  BLACK: [0.11, 0.16, 0.21] as RGB,
  BRIGHT_ORANGE: [0.85, 0.52, 0.25] as RGB,
  BRIGHT_VIOLET: [0.42, 0.20, 0.49] as RGB,
  TEAL: [0.07, 0.68, 0.78] as RGB,
  SAND_YELLOW: [0.85, 0.78, 0.56] as RGB,
  REDDISH_BROWN: [0.41, 0.25, 0.16] as RGB,
  NOUGAT: [0.80, 0.56, 0.42] as RGB,
  NEON_LIME: [0.30, 0.95, 0.25] as RGB,
  NEON_RED: [0.98, 0.14, 0.14] as RGB,
  NEON_CYAN: [0.10, 0.88, 0.98] as RGB,
  NEON_GOLD: [1.0, 0.82, 0.12] as RGB,
  NEON_MAGENTA: [0.95, 0.20, 0.85] as RGB,
  WATER_BLUE: [0.18, 0.56, 0.86] as RGB,
  ACID_GREEN: [0.45, 0.95, 0.15] as RGB,
} as const;

export const BOT_NAMES: readonly string[] = [
  'Bot_1',
  'Bot_2',
  'Bot_3',
  'Bot_4',
  'Bot_5',
  'Bot_6',
  'Bot_7',
  'Bot_8',
];

export const BOT_CHAT_LINES: readonly string[] = [
  'oof!',
  'who wants to sword fight?',
  'watch out for my rocket!',
  'gg!',
  'nice jump!',
  'let us race the obby!',
  'my tower is falling!',
  'nice lunge!',
];

import type { BoardFontFamily } from './board.js';

export const DEFAULT_BOARD_FONT: BoardFontFamily = 'default';
export const BOARD_FONT_OPTIONS: ReadonlyArray<{ value: BoardFontFamily; label: string }> = [
  { value: 'default', label: 'Стандартный' },
  { value: 'caveat', label: 'Caveat' },
  { value: 'amatic', label: 'Amatic SC' },
];

export const CAVEAT_FONT_FAMILY = 'Caveat, "Comic Sans MS", cursive';
export const AMATIC_FONT_FAMILY = '"Amatic SC", "Caveat", cursive';
export const DEFAULT_FONT_FAMILY = 'system-ui, sans-serif';

export function isBoardFontFamily(value: unknown): value is BoardFontFamily {
  return value === 'default' || value === 'caveat' || value === 'amatic';
}

/** CSS value used by HTML controls. An empty string means "inherit the interface font". */
export function cssFontFamily(font: BoardFontFamily | null | undefined): string {
  if (font === 'caveat') return CAVEAT_FONT_FAMILY;
  if (font === 'amatic') return AMATIC_FONT_FAMILY;
  return '';
}

/** Font stack handed to Konva, which cannot inherit CSS. */
export function canvasFontFamily(font: BoardFontFamily | null | undefined): string {
  if (font === 'caveat') return CAVEAT_FONT_FAMILY;
  if (font === 'amatic') return AMATIC_FONT_FAMILY;
  return DEFAULT_FONT_FAMILY;
}

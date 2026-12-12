import type { Coc7thSheetData } from './schema.js';

type BaseSanitySource = Pick<Coc7thSheetData, 'baseSanity' | 'characteristics'>;

/**
 * Base Sanity is the manually tracked starting Sanity value («Баз. Рассудок»)
 * that the GM or player fixes at the start of a game day. It is stored on the
 * sheet and never derived from POW once initialized.
 *
 * Legacy sheets written before this field existed have `baseSanity === null`;
 * for them only we fall back to POW so their displayed value stays unchanged
 * until the first write initializes and persists the independent field.
 */
export function cocBaseSanity(data: BaseSanitySource): number | null {
  return data.baseSanity ?? data.characteristics.pow;
}

/**
 * One fifth of Base Sanity is the agreed madness threshold. It is derived from
 * the manually stored Base Sanity (not from current/maximum Sanity) and is
 * rounded down to a whole number. Never stored separately.
 */
export function cocInsanityThreshold(data: BaseSanitySource): number | null {
  const base = cocBaseSanity(data);
  return base === null ? null : Math.floor(base / 5);
}

import type { Coc7thSheetData } from './schema.js';

type BaseSanitySource = Pick<Coc7thSheetData, 'baseSanity' | 'characteristics'>;

/**
 * Base Sanity is the manually tracked starting Sanity value («Базовый Рассудок»)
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

type CharacteristicSource = Pick<Coc7thSheetData, 'characteristics'>;

/**
 * Maximum Hit Points = (CON + SIZ) / 10, rounded down. Derived on read and
 * never written into the stored `health.max` slot.
 */
export function cocHealthMax(data: CharacteristicSource): number | null {
  const con = data.characteristics.con;
  const siz = data.characteristics.siz;
  if (con === null || siz === null) return null;
  return Math.floor((con + siz) / 10);
}

/**
 * Maximum Magic Points = POW / 5, rounded down. Derived on read like the
 * madness threshold and never written into the stored `magic.max` slot.
 */
export function cocMagicMax(data: CharacteristicSource): number | null {
  const pow = data.characteristics.pow;
  return pow === null ? null : Math.floor(pow / 5);
}

type SkillSource = Pick<Coc7thSheetData, 'skills'>;

/**
 * Maximum Sanity = 99 − «Мифы Ктулху». Derived on read from the existing
 * skill value and never written into the stored `sanity.max` slot. A missing
 * skill value leaves the maximum unknown instead of guessing 99.
 */
export function cocSanityMax(data: SkillSource): number | null {
  const mythos = data.skills.cthulhu_mythos;
  return mythos === null ? null : 99 - mythos;
}

/* ------------------------ damage bonus and build ------------------------ */

export type CocDamageBonusMode = 'full' | 'half' | 'none';

export interface CocDamageBonus {
  /** STR + SIZ used for the lookup. */
  sum: number;
  /** Build («Комплекция») from the same table. */
  build: number;
  /** Dice part of the bonus; null for the flat −2/−1/0 bands. */
  dice: { sides: 4 | 6; count: number } | null;
  /** Flat part of the bonus (−2, −1 or 0). */
  flat: number;
  /** Display label such as `−2`, `+1d4`, `+2d6` or `0`. */
  label: string;
}

export type CocDamageBonusOutcome =
  | { kind: 'ok'; bonus: CocDamageBonus }
  | { kind: 'missing' }
  | { kind: 'invalid'; sum: number };

function signed(value: number): string {
  if (value > 0) return `+${value}`;
  if (value < 0) return `−${Math.abs(value)}`;
  return '0';
}

function bonusLabel(dice: CocDamageBonus['dice'], flat: number): string {
  if (!dice) return signed(flat);
  const diceLabel = `${dice.count}d${dice.sides}`;
  return flat === 0 ? `+${diceLabel}` : `${flat > 0 ? '+' : '−'}${diceLabel}${flat > 0 ? `+${flat}` : `−${Math.abs(flat)}`}`;
}

/**
 * CoC-7th damage bonus / build table.
 *
 * The first bands are fixed by the agreed table. From 205 points onward every
 * 80 points add one more d6 and one point of Build. A missing STR or SIZ keeps
 * the values unknown; a sum below the table's minimum (2) is reported as
 * invalid instead of being guessed.
 */
export function cocDamageBonus(
  data: Pick<Coc7thSheetData, 'characteristics'>,
): CocDamageBonusOutcome {
  const str = data.characteristics.str;
  const siz = data.characteristics.siz;
  if (str === null || siz === null) return { kind: 'missing' };
  const sum = str + siz;
  if (!Number.isSafeInteger(sum) || sum < 2) return { kind: 'invalid', sum };

  let dice: CocDamageBonus['dice'] = null;
  let flat = 0;
  let build = 0;
  if (sum <= 64) {
    flat = -2;
    build = -2;
  } else if (sum <= 84) {
    flat = -1;
    build = -1;
  } else if (sum <= 124) {
    flat = 0;
    build = 0;
  } else if (sum <= 164) {
    dice = { sides: 4, count: 1 };
    flat = 1;
    build = 1;
  } else if (sum <= 204) {
    dice = { sides: 6, count: 1 };
    flat = 2;
    build = 2;
  } else {
    const extra = Math.floor((sum - 205) / 80);
    dice = { sides: 6, count: 2 + extra };
    flat = 3 + extra;
    build = 3 + extra;
  }

  return { kind: 'ok', bonus: { sum, build, dice, flat, label: bonusLabel(dice, flat) } };
}

/** Display helper for Build; keeps zero neutral and marks positive values. */
export function cocBuildLabel(build: number): string {
  return signed(build);
}

/**
 * Half damage bonus, isolated on purpose.
 *
 * The 7th edition table does not define an unambiguous half value for every
 * result (notably a single die). The chosen, documented interpretation is:
 * halve the number of dice and the flat part separately, rounding toward zero,
 * never the final rolled damage. This keeps the rule deterministic; the
 * limitation is recorded in the implementation report.
 */
export function cocHalfDamageBonus(bonus: CocDamageBonus): CocDamageBonus {
  const count = bonus.dice ? Math.floor(bonus.dice.count / 2) : 0;
  const dice = bonus.dice && count > 0 ? { sides: bonus.dice.sides, count } : null;
  const rawFlat = Math.trunc(bonus.flat / 2);
  const flat = rawFlat === 0 ? 0 : rawFlat;
  return { ...bonus, dice, flat, label: bonusLabel(dice, flat) };
}

/** Applies the weapon's mode; `none` yields no bonus at all. */
export function cocApplyDamageBonusMode(
  bonus: CocDamageBonus,
  mode: CocDamageBonusMode,
): CocDamageBonus | null {
  if (mode === 'none') return null;
  return mode === 'half' ? cocHalfDamageBonus(bonus) : bonus;
}

/* ------------------------------- speed ---------------------------------- */

export interface CocSpeed {
  base: number;
  penalty: number;
  total: number;
}

/**
 * Base Move rate from DEX, STR and SIZ.
 *
 * Equality must never push a character into 7 or 9: both comparisons are
 * strict, so any tie falls through to the neutral 8.
 */
export function cocBaseSpeed(dex: number | null, str: number | null, siz: number | null): number | null {
  if (dex === null || str === null || siz === null) return null;
  if (dex < siz && str < siz) return 7;
  if (dex > siz && str > siz) return 9;
  return 8;
}

/** Age penalty: one point per decade from 40, capped at five from 80 onward. */
export function cocAgePenalty(age: number | null): number {
  if (age === null || age < 40) return 0;
  if (age < 50) return 1;
  if (age < 60) return 2;
  if (age < 70) return 3;
  if (age < 80) return 4;
  return 5;
}

/** Final Speed = base − age penalty. Missing characteristics yield null. */
export function cocSpeed(data: Pick<Coc7thSheetData, 'characteristics' | 'age'>): CocSpeed | null {
  const base = cocBaseSpeed(data.characteristics.dex, data.characteristics.str, data.characteristics.siz);
  if (base === null) return null;
  const penalty = cocAgePenalty(data.age);
  return { base, penalty, total: base - penalty };
}

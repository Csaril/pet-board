import type { RandomInt } from '../../../shared/dice.js';
import type { CocDamageDieGroup } from '../../../shared/board.js';

/**
 * Limited, safe CoC-7th damage notation.
 *
 * Supported terms are `NdM` (count optional, defaults to 1), plain integers and
 * the `db` marker. Terms are separated by `+` or `-`; whitespace is ignored.
 * Nothing is evaluated: every term is parsed into data and rolled with the
 * server-provided generator. The `db` marker only records that the formula
 * already mentions the damage bonus so the attack path never adds it twice.
 */
export interface CocDamageGroupInput {
  count: number;
  sides: number;
}

export interface CocParsedDamageFormula {
  groups: CocDamageGroupInput[];
  flat: number;
  /** The formula contains a `db` / `DB` term. */
  usesDb: boolean;
}

export type CocDamageFormulaResult =
  | { ok: true; value: CocParsedDamageFormula }
  | { ok: false; error: string };

export const COC_DAMAGE_GROUP_COUNT_MAX = 100;
export const COC_DAMAGE_SIDES_MAX = 1000;
export const COC_DAMAGE_FLAT_MAX = 100000;

export function parseCocDamageFormula(formula: string): CocDamageFormulaResult {
  const compact = formula.replace(/\s+/g, '').toLowerCase();
  if (!compact) return { ok: false, error: 'формула пуста' };
  const parts = compact.match(/[+-]?[^+-]+/g);
  if (!parts || parts.join('') !== compact) {
    return { ok: false, error: 'допустимы только числа, кубики NdM и знаки +/−' };
  }

  const groups: CocDamageGroupInput[] = [];
  let flat = 0;
  let usesDb = false;

  for (const part of parts) {
    let sign = 1;
    let body = part;
    if (body.startsWith('+')) body = body.slice(1);
    else if (body.startsWith('-')) {
      sign = -1;
      body = body.slice(1);
    }
    if (!body) return { ok: false, error: 'пропущен элемент формулы' };

    if (body === 'db') {
      usesDb = true;
      continue;
    }

    const dice = /^(\d*)d(\d+)$/.exec(body);
    if (dice) {
      if (sign < 0) return { ok: false, error: 'отрицательные кубики не поддерживаются' };
      const count = dice[1] ? Number(dice[1]) : 1;
      const sides = Number(dice[2]);
      if (!Number.isSafeInteger(count) || count < 1 || count > COC_DAMAGE_GROUP_COUNT_MAX) {
        return { ok: false, error: `количество кубиков должно быть от 1 до ${COC_DAMAGE_GROUP_COUNT_MAX}` };
      }
      if (!Number.isSafeInteger(sides) || sides < 2 || sides > COC_DAMAGE_SIDES_MAX) {
        return { ok: false, error: `грани кубика должны быть от 2 до ${COC_DAMAGE_SIDES_MAX}` };
      }
      groups.push({ count, sides });
      continue;
    }

    if (!/^\d+$/.test(body)) {
      return { ok: false, error: `неизвестный элемент «${body}»` };
    }
    const value = Number(body);
    if (!Number.isSafeInteger(value) || value > COC_DAMAGE_FLAT_MAX) {
      return { ok: false, error: `числовое слагаемое должно быть не больше ${COC_DAMAGE_FLAT_MAX}` };
    }
    flat += sign * value;
  }

  if (!groups.length && !usesDb && flat === 0) {
    return { ok: false, error: 'формула не содержит урона' };
  }
  return { ok: true, value: { groups, flat, usesDb } };
}

function rollGroup(group: CocDamageGroupInput, randomInt: RandomInt): CocDamageDieGroup {
  const values = Array.from({ length: group.count }, () => {
    const value = randomInt(1, group.sides + 1);
    if (!Number.isInteger(value) || value < 1 || value > group.sides) {
      throw new Error(`Генератор вернул значение вне диапазона d${group.sides}.`);
    }
    return value;
  });
  return { count: group.count, sides: group.sides, values };
}

/** Roll every group independently and keep each die value for the history card. */
export function rollCocDamageGroups(
  groups: readonly CocDamageGroupInput[],
  randomInt: RandomInt,
): CocDamageDieGroup[] {
  return groups.map((group) => rollGroup(group, randomInt));
}

export function cocDamageGroupsTotal(groups: readonly CocDamageDieGroup[]): number {
  return groups.reduce(
    (total, group) => total + group.values.reduce((sum, value) => sum + value, 0),
    0,
  );
}

/** `2d6` label for one rolled group. */
export function cocDamageGroupLabel(group: Pick<CocDamageDieGroup, 'count' | 'sides'>): string {
  return `${group.count}d${group.sides}`;
}

/** Remove a `db` marker from a formula so only applied dice are shown. */
export function stripCocDamageBonusToken(formula: string): string {
  return formula
    .replace(/([+-]?)\s*\bdb\b/gi, '')
    .replace(/^\s*[+-]\s*/, '')
    .trim();
}

/** Allowed sides for the «Урон по разуму» dialog (`d1` is intentionally valid). */
export const COC_SANITY_DAMAGE_SIDES = [1, 2, 3, 4, 10, 100] as const;
export const COC_SANITY_DAMAGE_COUNT_MAX = 100;
export const COC_SANITY_DAMAGE_VALUE_MAX = 9999;
export const COC_SANITY_DAMAGE_BONUS_MAX = 9999;

export interface CocSanityDamageFormulaInput {
  mode: 'fixed' | 'dice';
  fixed?: number | null;
  count?: number | null;
  sides?: number | null;
  bonus: number;
}

/** Canonical formula shown in the damage dialog and frozen into history. */
export function cocSanityDamageFormula(input: CocSanityDamageFormulaInput): string {
  const base = input.mode === 'fixed'
    ? String(input.fixed ?? 0)
    : `${input.count ?? 1}d${input.sides ?? 1}`;
  if (input.bonus > 0) return `${base} + ${input.bonus}`;
  if (input.bonus < 0) return `${base} - ${Math.abs(input.bonus)}`;
  return base;
}

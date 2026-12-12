import type { RandomInt } from '../../../shared/dice.js';
import type { CocDegree, CocRollDetails } from '../../../shared/board.js';

/**
 * Pure CoC-7th d100 rules.
 *
 * This stage implements only the universal check: the user enters a difficulty,
 * chooses a bonus or penalty, and the server rolls that many independent d100
 * dice. The standard CoC "tens die" bonus mechanic is intentionally not used.
 */

export const COC_ROLL_SIDES = 100;
export const COC_DIFFICULTY_MIN = 1;
export const COC_DIFFICULTY_MAX = 100;
/**
 * Automatic checks keep the exact value stored on the sheet. That range starts
 * at 0 (a legitimate skill value) and is wider than 100 because CoC skills may
 * exceed 100; manual rolls keep the historical 1–100 range.
 */
export const COC_CHECK_DIFFICULTY_MIN = 0;
export const COC_CHECK_DIFFICULTY_MAX = 9999;
export const COC_MODIFIER_MIN = -2;
export const COC_MODIFIER_MAX = 2;
export const COC_DEFAULT_DIFFICULTY = 50;

export type CocModifier = -2 | -1 | 0 | 1 | 2;

export const COC_MODIFIERS: readonly CocModifier[] = [-2, -1, 0, 1, 2];

export function isCocModifier(value: unknown): value is CocModifier {
  return value === -2 || value === -1 || value === 0 || value === 1 || value === 2;
}

export function isCocDifficulty(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= COC_DIFFICULTY_MIN
    && value <= COC_DIFFICULTY_MAX;
}

/** Automatic sheet checks accept the stored 0…9999 range. */
export function isCocCheckDifficulty(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= COC_CHECK_DIFFICULTY_MIN
    && value <= COC_CHECK_DIFFICULTY_MAX;
}

export interface CocCheckRollOptions {
  /** Manual rolls default to 1; automatic checks pass 0. */
  minimumDifficulty?: number;
  maximumDifficulty?: number;
}

/** Number of independent d100 dice thrown for a modifier. */
export function cocRollCount(modifier: CocModifier): number {
  return 1 + Math.abs(modifier);
}

/** Pick the best die for a bonus (+), the worst for a penalty (−), or the only die. */
export function cocSelectResult(rolls: readonly number[], modifier: CocModifier): number {
  if (!rolls.length) throw new Error('Нет результатов броска.');
  if (modifier > 0) return Math.min(...rolls);
  if (modifier < 0) return Math.max(...rolls);
  return rolls[0]!;
}

/**
 * Grade a selected result against the difficulty.
 *
 * Priorities match the stage brief: 91–100 is always a critical failure and
 * 1–10 is always an extreme success, before the ordinary thresholds. Fractional
 * thresholds are compared directly because the result is an integer.
 */
export function cocDegree(selected: number, difficulty: number): CocDegree {
  if (selected >= 91) return 'critical-failure';
  if (selected <= 10) return 'extreme-success';
  if (selected <= difficulty / 5) return 'extreme-success';
  if (selected <= difficulty / 2) return 'hard-success';
  if (selected <= difficulty) return 'success';
  return 'failure';
}

export const COC_DEGREE_LABELS: Readonly<Record<CocDegree, string>> = {
  'extreme-success': 'Экстремальный успех',
  'hard-success': 'Трудный успех',
  success: 'Успех',
  failure: 'Провал',
  'critical-failure': 'Критический провал',
};

/** `+2`, `+1`, `0`, `−1`, `−2` for display. */
export function cocModifierLabel(modifier: CocModifier): string {
  if (modifier > 0) return `+${modifier}`;
  if (modifier < 0) return `−${Math.abs(modifier)}`;
  return '0';
}

/** Short caption under the bonus/penalty switch. */
export function cocModifierCaption(modifier: CocModifier): string {
  switch (modifier) {
    case 2: return '3 броска, выбрать лучший';
    case 1: return '2 броска, выбрать лучший';
    case 0: return 'обычный бросок';
    case -1: return '2 броска, выбрать худший';
    case -2: return '3 броска, выбрать худший';
  }
}

function rollD100(randomInt: RandomInt): number {
  const value = randomInt(1, COC_ROLL_SIDES + 1);
  if (!Number.isInteger(value) || value < 1 || value > COC_ROLL_SIDES) {
    throw new Error('Генератор вернул значение вне диапазона d100.');
  }
  return value;
}

/** Roll the required number of independent d100 dice and grade the keeper. */
export function rollCocCheck(
  difficulty: number,
  modifier: CocModifier,
  randomInt: RandomInt,
  options: CocCheckRollOptions = {},
): CocRollDetails {
  const minimum = options.minimumDifficulty ?? COC_DIFFICULTY_MIN;
  const maximum = options.maximumDifficulty ?? COC_DIFFICULTY_MAX;
  if (!isCocCheckDifficulty(difficulty) || difficulty < minimum || difficulty > maximum) {
    throw new Error(`Сложность должна быть целым числом от ${minimum} до ${maximum}.`);
  }
  if (!isCocModifier(modifier)) {
    throw new Error('Бонус или штраф должен быть целым числом от −2 до +2.');
  }
  const rolls = Array.from({ length: cocRollCount(modifier) }, () => rollD100(randomInt));
  const selected = cocSelectResult(rolls, modifier);
  return { difficulty, modifier, rolls, selected, degree: cocDegree(selected, difficulty) };
}

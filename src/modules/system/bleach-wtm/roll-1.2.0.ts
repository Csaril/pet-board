/**
 * Pure Bleach-WTM d10 dice pool rules and Reiryoku bonus distribution.
 *
 * Shared by the client preview/validation and the authoritative server roll
 * implementation. The server generates random dice and never trusts client
 * dice outcomes or Reiryoku totals.
 */
import type { BleachRollComponent, BleachRollDetails, BleachRollDie } from '../../../shared/board.js';
import {
  attributeDefinition,
  isBleachWtmAttributeKey,
  isBleachWtmSkillKey,
  skillDefinition,
  type BleachWtmV3SheetData,
} from './schema-1.2.0.js';

export const BLEACH_DICE_SIDES = 10;
export const BLEACH_SUCCESS_THRESHOLD = 6;
export const BLEACH_MAX_DICE_COUNT = 100;
export const BLEACH_DICE_MODIFIER_LIMIT = 100;

export interface BleachStatRef {
  kind: 'attribute' | 'skill';
  key: string;
}

export interface BleachComponentValidation {
  ok: boolean;
  error?: string;
  components: BleachRollComponent[];
  baseDiceCount: number;
  label: string;
}

/**
 * Validates the selected components for a Bleach-WTM check:
 * - 1 attribute + 1 skill, OR
 * - 2 different attributes.
 * Two skills, duplicate entries, or more than 2 components are rejected.
 */
export function validateBleachRollSelection(
  selection: readonly BleachStatRef[],
  data: Pick<BleachWtmV3SheetData, 'reiryokuLevel' | 'attributes' | 'skills'>,
): BleachComponentValidation {
  if (selection.length === 0) {
    return { ok: false, error: 'Выберите два показателя: атрибут и навык или два разных атрибута.', components: [], baseDiceCount: 0, label: '' };
  }
  if (selection.length === 1) {
    return { ok: false, error: 'Выберите второй показатель для формирования броска.', components: [], baseDiceCount: 0, label: '' };
  }
  if (selection.length > 2) {
    return { ok: false, error: 'Одновременно можно выбрать не более двух показателей.', components: [], baseDiceCount: 0, label: '' };
  }

  const seen = new Set<string>();
  const components: BleachRollComponent[] = [];
  let skillCount = 0;

  for (const item of selection) {
    const uniqueKey = `${item.kind}:${item.key}`;
    if (seen.has(uniqueKey)) {
      return { ok: false, error: 'Нельзя выбрать один и тот же показатель дважды.', components: [], baseDiceCount: 0, label: '' };
    }
    seen.add(uniqueKey);

    if (item.kind === 'attribute') {
      if (!isBleachWtmAttributeKey(item.key)) {
        return { ok: false, error: 'Выбран неизвестный атрибут.', components: [], baseDiceCount: 0, label: '' };
      }
      const def = attributeDefinition(item.key);
      components.push({
        id: def.key,
        label: def.label,
        value: data.attributes[def.key],
        kind: 'attribute',
      });
    } else if (item.kind === 'skill') {
      skillCount += 1;
      if (skillCount > 1) {
        return { ok: false, error: 'Нельзя выбрать два навыка одновременно.', components: [], baseDiceCount: 0, label: '' };
      }
      if (!isBleachWtmSkillKey(item.key)) {
        return { ok: false, error: 'Выбран неизвестный навык.', components: [], baseDiceCount: 0, label: '' };
      }
      const def = skillDefinition(item.key);
      components.push({
        id: def.key,
        label: def.label,
        value: data.skills[def.key],
        kind: 'skill',
      });
    } else {
      return { ok: false, error: 'Неизвестный тип показателя.', components: [], baseDiceCount: 0, label: '' };
    }
  }

  const baseDiceCount = components[0]!.value + components[1]!.value;
  const label = `${components[0]!.label} + ${components[1]!.label}`;
  return { ok: true, components, baseDiceCount, label };
}

/**
 * Applies one stat click to the two-slot check selection.
 *
 * Rules:
 * - clicking an already selected stat removes it;
 * - only one skill may be selected at a time;
 * - at most two attributes may be selected;
 * - a new attribute replaces the oldest attribute, except when the current
 *   pair is "attribute + skill": then it replaces the skill and forms a pair of
 *   two attributes;
 * - a new skill replaces the current skill, or, when two attributes are
 *   already selected, replaces the oldest attribute.
 */
export function toggleBleachStatSelection(
  selection: readonly BleachStatRef[],
  ref: BleachStatRef,
): BleachStatRef[] {
  const existingIndex = selection.findIndex((entry) => entry.kind === ref.kind && entry.key === ref.key);
  if (existingIndex >= 0) {
    return selection.filter((_, index) => index !== existingIndex);
  }

  const next = [...selection];
  const attributeIndexes = next
    .map((entry, index) => entry.kind === 'attribute' ? index : -1)
    .filter((index) => index >= 0);

  if (ref.kind === 'attribute') {
    if (attributeIndexes.length >= 2) {
      // Two attributes: replace the earlier one.
      next.splice(attributeIndexes[0]!, 1);
      next.push(ref);
    } else if (attributeIndexes.length === 1 && next.length >= 2) {
      // Attribute + skill: the new attribute replaces the skill.
      const skillIndex = next.findIndex((entry) => entry.kind === 'skill');
      if (skillIndex >= 0) next.splice(skillIndex, 1);
      next.push(ref);
    } else {
      next.push(ref);
    }
  } else {
    const skillIndex = next.findIndex((entry) => entry.kind === 'skill');
    if (skillIndex >= 0) {
      next[skillIndex] = ref;
    } else if (next.length >= 2 && attributeIndexes.length >= 2) {
      // Two attributes + skill: keep the most recent attribute.
      next.splice(attributeIndexes[0]!, 1);
      next.push(ref);
    } else {
      next.push(ref);
    }
  }

  return next.slice(0, 2);
}

export function computeBleachDiceCount(baseDiceCount: number, diceModifier: number): { ok: true; diceCount: number } | { ok: false; error: string } {
  if (!Number.isSafeInteger(baseDiceCount) || !Number.isSafeInteger(diceModifier)) {
    return { ok: false, error: 'Количество кубиков и модификатор должны быть целыми числами.' };
  }
  const diceCount = baseDiceCount + diceModifier;
  if (diceCount < 1) {
    return { ok: false, error: 'Итоговое количество кубиков должно быть не меньше 1.' };
  }
  if (diceCount > BLEACH_MAX_DICE_COUNT) {
    return { ok: false, error: `Итоговое количество кубиков не должно превышать ${BLEACH_MAX_DICE_COUNT}.` };
  }
  return { ok: true, diceCount };
}

export function classifyNaturalBleachDie(natural: number): BleachRollDie['outcome'] {
  if (natural === 1) return 'critical-failure';
  if (natural === 10) return 'critical-success';
  if (natural >= BLEACH_SUCCESS_THRESHOLD) return 'success';
  return 'failure';
}

export interface ReiryokuDistributionResult {
  dice: BleachRollDie[];
  reiryokuLevel: number;
  reiryokuUsed: number;
  reiryokuRemaining: number;
  successes: number;
  criticalFailures: number;
  criticalSuccesses: number;
}

/**
 * Successes contributed by a single die.
 *
 * Critical status and the double success are tied to the natural face:
 * - natural 1 is a critical failure and never scores;
 * - natural 2..5 score only if a modifier pushed the final value to 6+;
 * - natural 6..9 score once;
 * - natural 10 scores twice (critical success);
 * - a value raised to 10 by Reiryoku scores once and is not a critical success.
 */
export function countBleachDieSuccesses(die: Pick<BleachRollDie, 'natural' | 'final'>): number {
  if (die.natural === 1) return 0;
  if (die.natural === 10) return 2;
  if (die.natural >= BLEACH_SUCCESS_THRESHOLD) return 1;
  return die.final >= BLEACH_SUCCESS_THRESHOLD ? 1 : 0;
}

export function countBleachSuccesses(dice: readonly Pick<BleachRollDie, 'natural' | 'final'>[]): number {
  return dice.reduce((total, die) => total + countBleachDieSuccesses(die), 0);
}

/**
 * Distributes the character's Reiryoku level as a pool of bonus points across
 * failed d10 dice (2..5) to maximize the number of successes (>= 6):
 * - Natural 1 is a critical failure and can never be modified.
 * - Natural 6..10 are already successes and are never modified.
 * - Candidates (2..5) are sorted by ascending cost (6 - natural), preserving
 *   original die order on ties.
 * - No partial spending: if remaining Reiryoku is less than the next die's
 *   cost, distribution stops.
 */
export function distributeReiryoku(
  naturalDice: readonly number[],
  reiryokuLevel: number,
): ReiryokuDistributionResult {
  const pool = Number.isSafeInteger(reiryokuLevel) && reiryokuLevel > 0 ? reiryokuLevel : 0;
  const dice: BleachRollDie[] = naturalDice.map((natural) => {
    if (!Number.isInteger(natural) || natural < 1 || natural > BLEACH_DICE_SIDES) {
      throw new Error(`Недопустимое значение d10: ${natural}`);
    }
    return {
      natural,
      bonus: 0,
      final: natural,
      outcome: classifyNaturalBleachDie(natural),
    };
  });

  const candidates = dice
    .map((die, index) => ({ index, cost: BLEACH_SUCCESS_THRESHOLD - die.natural }))
    .filter((entry) => dice[entry.index]!.natural >= 2 && dice[entry.index]!.natural <= 5)
    .sort((left, right) => left.cost - right.cost || left.index - right.index);

  let remaining = pool;
  let used = 0;

  for (const candidate of candidates) {
    if (remaining < candidate.cost) break;
    const die = dice[candidate.index]!;
    die.bonus = candidate.cost;
    die.final = die.natural + candidate.cost;
    // Critical status is strictly determined by the natural die value;
    // boosted dice become regular successes.
    die.outcome = 'success';
    remaining -= candidate.cost;
    used += candidate.cost;
  }

  let criticalFailures = 0;
  let criticalSuccesses = 0;
  for (const die of dice) {
    if (die.outcome === 'critical-failure') criticalFailures += 1;
    else if (die.outcome === 'critical-success') criticalSuccesses += 1;
  }
  const successes = countBleachSuccesses(dice);

  return {
    dice,
    reiryokuLevel: pool,
    reiryokuUsed: used,
    reiryokuRemaining: remaining,
    successes,
    criticalFailures,
    criticalSuccesses,
  };
}

export function calculateBleachRoll(
  options: {
    mode: 'components' | 'custom';
    label: string;
    characterName: string;
    isNpc: boolean;
    components: BleachRollComponent[];
    baseDiceCount: number;
    diceModifier: number;
    reiryokuLevel: number;
  },
  randomInt: (min: number, max: number) => number,
): BleachRollDetails {
  const checked = computeBleachDiceCount(options.baseDiceCount, options.diceModifier);
  if (!checked.ok) throw new Error(checked.error);
  const naturalDice: number[] = [];
  for (let i = 0; i < checked.diceCount; i += 1) {
    naturalDice.push(randomInt(1, BLEACH_DICE_SIDES + 1));
  }
  const distributed = distributeReiryoku(naturalDice, options.reiryokuLevel);
  return {
    mode: options.mode,
    label: options.label,
    characterName: options.characterName,
    isNpc: options.isNpc,
    components: options.components,
    baseDiceCount: options.baseDiceCount,
    diceModifier: options.diceModifier,
    diceCount: checked.diceCount,
    reiryokuLevel: distributed.reiryokuLevel,
    reiryokuUsed: distributed.reiryokuUsed,
    reiryokuRemaining: distributed.reiryokuRemaining,
    successes: distributed.successes,
    criticalFailures: distributed.criticalFailures,
    criticalSuccesses: distributed.criticalSuccesses,
    dice: distributed.dice,
  };
}

/** Block pool: defender weapon damage + Block skill + 1. */
export function bleachBlockBaseDiceCount(defender: {
  weaponDamage: number;
  block: number;
  /** Additive block-only bonus from abilities; weapon damage is already counted above. */
  blockDiceBonus?: number;
}): number {
  return defender.weaponDamage + defender.block + 1 + (defender.blockDiceBonus ?? 0);
}

/** Dodge pool: Agility + Hoho. The removed Dodge skill is not involved. */
export function bleachDodgeBaseDiceCount(defender: { agility: number; hoho: number }): number {
  return defender.agility + defender.hoho;
}

export function resolveBleachBlockDamage(
  attackSuccesses: number,
  attackWeaponDamage: number,
  blockSuccesses: number,
): number {
  return Math.max(1, attackSuccesses + attackWeaponDamage - blockSuccesses);
}

/** Result of a dodge comparison, including the card explanation. */
export interface BleachDodgeResolution {
  /** Attack successes minus the defender's Speed. */
  margin: number;
  dodged: boolean;
  damage: number;
  /** Card text: `A − S = margin; D > margin` (or `≤` on a failed dodge). */
  condition: string;
  result: string;
}

/**
 * Dodge avoids the hit when the defender's dodge successes are strictly
 * greater than `attack successes - defender Speed`. A failed dodge takes
 * `attack successes + weapon damage - defender Speed` (never below zero);
 * dodge successes themselves do not reduce the damage.
 */
export function describeBleachDodgeResult(
  attackSuccesses: number,
  attackWeaponDamage: number,
  dodgeSuccesses: number,
  defenderSpeed: number,
): BleachDodgeResolution {
  const margin = attackSuccesses - defenderSpeed;
  const dodged = dodgeSuccesses > margin;
  return {
    margin,
    dodged,
    damage: dodged ? 0 : Math.max(0, attackSuccesses + attackWeaponDamage - defenderSpeed),
    condition: `${attackSuccesses} − ${defenderSpeed} = ${margin}; ${dodgeSuccesses} ${dodged ? '>' : '≤'} ${margin}`,
    result: dodged ? 'успешное уклонение' : 'уклонение не удалось',
  };
}

export function resolveBleachDodgeDamage(
  attackSuccesses: number,
  attackWeaponDamage: number,
  dodgeSuccesses: number,
  defenderSpeed: number,
): { dodged: boolean; damage: number } {
  const resolution = describeBleachDodgeResult(attackSuccesses, attackWeaponDamage, dodgeSuccesses, defenderSpeed);
  return { dodged: resolution.dodged, damage: resolution.damage };
}

export interface BleachAcceptResolution {
  damage: number;
  /** Card text: `A + W − S = damage`. */
  formula: string;
}

export function describeBleachAcceptResult(
  attackSuccesses: number,
  attackWeaponDamage: number,
  defenderSpeed: number,
): BleachAcceptResolution {
  const damage = Math.max(0, attackSuccesses + attackWeaponDamage - defenderSpeed);
  return { damage, formula: `${attackSuccesses} + ${attackWeaponDamage} − ${defenderSpeed} = ${damage}` };
}

/** Accepting a hit never rolls; only the defender's Speed reduces the damage. */
export function resolveBleachAcceptDamage(
  attackSuccesses: number,
  attackWeaponDamage: number,
  defenderSpeed: number,
): number {
  return describeBleachAcceptResult(attackSuccesses, attackWeaponDamage, defenderSpeed).damage;
}

export interface BleachReactionDiceResult {
  diceCount: number;
  dice: BleachRollDie[];
  reiryokuLevel: number;
  reiryokuUsed: number;
  reiryokuRemaining: number;
  successes: number;
  criticalFailures: number;
  criticalSuccesses: number;
}

/**
 * Rolls a defensive reaction pool and distributes the defender's Reiryoku with
 * the same shared algorithm used by regular Bleach-WTM rolls and attacks.
 * Reactions do not spend Reiatsu and do not reduce the sheet's Reiryoku.
 */
export function rollBleachReactionDice(
  baseDiceCount: number,
  diceModifier: number,
  reiryokuLevel: number,
  randomInt: (min: number, max: number) => number,
): BleachReactionDiceResult {
  const checked = computeBleachDiceCount(baseDiceCount, diceModifier);
  if (!checked.ok) throw new Error(checked.error);
  const naturalDice: number[] = [];
  for (let index = 0; index < checked.diceCount; index += 1) {
    naturalDice.push(randomInt(1, BLEACH_DICE_SIDES + 1));
  }
  const distributed = distributeReiryoku(naturalDice, reiryokuLevel);
  return {
    diceCount: checked.diceCount,
    dice: distributed.dice,
    reiryokuLevel: distributed.reiryokuLevel,
    reiryokuUsed: distributed.reiryokuUsed,
    reiryokuRemaining: distributed.reiryokuRemaining,
    successes: distributed.successes,
    criticalFailures: distributed.criticalFailures,
    criticalSuccesses: distributed.criticalSuccesses,
  };
}

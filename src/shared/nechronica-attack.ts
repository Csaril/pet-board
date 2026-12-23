import type {
  NechronicaAttackResult,
  NechronicaAttackRowKey,
} from './board.js';

export interface NechronicaAttackTableRow {
  key: NechronicaAttackRowKey;
  range: string;
  degree: string;
  detail: string;
}

/** Full interpretation table shown only in the attack tooltip. */
export const NECHRONICA_ATTACK_TABLE: readonly NechronicaAttackTableRow[] = [
  { key: 'critical-failure', range: '≤ 1', degree: 'Критическая неудача', detail: 'Поражается союзник; локацию выбирает союзник.' },
  { key: 'failure', range: '2–5', degree: 'Провал', detail: 'Атака не достигает цели.' },
  { key: 'success-target', range: '6', degree: 'Успех', detail: 'Локацию выбирает цель.' },
  { key: 'legs', range: '7', degree: 'Ноги', detail: 'Атака попадает в ноги.' },
  { key: 'torso', range: '8', degree: 'Торс', detail: 'Атака попадает в торс.' },
  { key: 'arms', range: '9', degree: 'Руки', detail: 'Атака попадает в руки.' },
  { key: 'head', range: '10', degree: 'Голова', detail: 'Атака попадает в голову.' },
  { key: 'critical-success', range: '≥ 11', degree: 'Критический успех', detail: 'Локацию выбирает атакующий.' },
];

/**
 * Nechronica attack interpretation depends on the final total (including the
 * bonus), unlike the ordinary roll where only a natural 1 or 10 is critical.
 * Natural 10 always totals 10 (head); a total of 11+ needs a bonus.
 */
export function classifyNechronicaAttack(total: number): NechronicaAttackResult {
  if (!Number.isSafeInteger(total)) throw new Error('Некорректный итог атаки.');
  if (total <= 1) {
    return {
      severity: 'critical-failure', rowKey: 'critical-failure', degree: 'Критическая неудача',
      location: 'ally', locationLabel: 'Поражается союзник; локацию выбирает союзник',
      summary: 'Критическая неудача · Союзник',
    };
  }
  if (total <= 5) {
    return {
      severity: 'failure', rowKey: 'failure', degree: 'Провал',
      location: null, locationLabel: 'Атака не достигает цели',
      summary: 'Провал',
    };
  }
  if (total === 6) {
    return {
      severity: 'success', rowKey: 'success-target', degree: 'Успех',
      location: 'target', locationLabel: 'Локацию выбирает цель',
      summary: 'Успех · Локация на выбор цели',
    };
  }
  if (total === 7) {
    return {
      severity: 'success', rowKey: 'legs', degree: 'Успех · Ноги',
      location: 'legs', locationLabel: 'Ноги',
      summary: 'Успех · Ноги',
    };
  }
  if (total === 8) {
    return {
      severity: 'success', rowKey: 'torso', degree: 'Успех · Торс',
      location: 'torso', locationLabel: 'Торс',
      summary: 'Успех · Торс',
    };
  }
  if (total === 9) {
    return {
      severity: 'success', rowKey: 'arms', degree: 'Успех · Руки',
      location: 'arms', locationLabel: 'Руки',
      summary: 'Успех · Руки',
    };
  }
  if (total === 10) {
    return {
      severity: 'success', rowKey: 'head', degree: 'Успех · Голова',
      location: 'head', locationLabel: 'Голова',
      summary: 'Успех · Голова',
    };
  }
  return {
    severity: 'critical-success', rowKey: 'critical-success', degree: 'Критический успех',
    location: 'attacker', locationLabel: 'Локацию выбирает атакующий',
    summary: 'Критический успех · Выбор атакующего',
  };
}

/** Attack category/critical flags align with the attack table, not natural-only rules. */
export function nechronicaAttackOutcome(result: NechronicaAttackResult): {
  category: 'failure' | 'success';
  critical: 'critical-failure' | 'critical-success' | null;
} {
  if (result.severity === 'critical-failure') return { category: 'failure', critical: 'critical-failure' };
  if (result.severity === 'critical-success') return { category: 'success', critical: 'critical-success' };
  return { category: result.severity === 'success' ? 'success' : 'failure', critical: null };
}

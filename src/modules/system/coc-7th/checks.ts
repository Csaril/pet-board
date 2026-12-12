import type { CocCheckKind } from '../../../shared/board.js';
import {
  COC_CHARACTERISTIC_KEYS,
  COC_CHARACTERISTIC_LABELS,
  COC_SKILL_LABELS,
  type Coc7thSheetData,
  type CocCharacteristicKey,
  type CocSkillKey,
} from './schema.js';

/**
 * A sheet value that can be turned into a d100 difficulty.
 *
 * The reference is deliberately small: the client sends only what the user
 * clicked, and every participant re-resolves the name and the current value
 * from the latest `systemData` snapshot.
 */
export interface CocCheckRef {
  kind: CocCheckKind;
  key: string;
}

export interface CocResolvedCheck {
  kind: CocCheckKind;
  key: string;
  name: string;
  value: number;
}

const CHECK_KINDS: readonly CocCheckKind[] = ['characteristic', 'skill', 'custom-skill', 'sanity', 'luck'];
const CHARACTERISTIC_KEYS = new Set<string>(COC_CHARACTERISTIC_KEYS);
const SKILL_KEYS = new Set<string>(Object.keys(COC_SKILL_LABELS));

export function isCocCheckKind(value: unknown): value is CocCheckKind {
  return typeof value === 'string' && (CHECK_KINDS as readonly string[]).includes(value);
}

function validValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 9999;
}

/**
 * Resolves a check reference against the current sheet payload. A missing,
 * deleted or non-numeric value returns `null`; nothing is substituted with 0,
 * a maximum or the sanity placeholder.
 */
export function resolveCocCheck(data: Coc7thSheetData, ref: CocCheckRef): CocResolvedCheck | null {
  switch (ref.kind) {
    case 'characteristic': {
      if (!CHARACTERISTIC_KEYS.has(ref.key)) return null;
      const key = ref.key as CocCharacteristicKey;
      const value = data.characteristics[key];
      if (!validValue(value)) return null;
      return { kind: 'characteristic', key, name: COC_CHARACTERISTIC_LABELS[key], value };
    }
    case 'skill': {
      if (!SKILL_KEYS.has(ref.key)) return null;
      const key = ref.key as CocSkillKey;
      const value = data.skills[key];
      if (!validValue(value)) return null;
      return { kind: 'skill', key, name: COC_SKILL_LABELS[key], value };
    }
    case 'custom-skill': {
      const skill = data.customSkills.find((entry) => entry.id === ref.key);
      if (!skill || !validValue(skill.value)) return null;
      return {
        kind: 'custom-skill',
        key: skill.id,
        name: skill.name.trim() || 'Пользовательский навык',
        value: skill.value,
      };
    }
    case 'sanity': {
      if (!validValue(data.sanity.current)) return null;
      return { kind: 'sanity', key: 'sanity', name: 'Рассудок', value: data.sanity.current };
    }
    case 'luck': {
      if (!validValue(data.luck)) return null;
      return { kind: 'luck', key: 'luck', name: 'Удача', value: data.luck };
    }
  }
}

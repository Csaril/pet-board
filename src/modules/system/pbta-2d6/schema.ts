import type { SheetCharacteristicKey } from '../../../shared/board.js';

/**
 * Persisted PbtA sheet shape. The client and the server module share this
 * compact schema, but the core never imports it.
 */
export const pbtaSheetSchema = {
  version: 1,
  characteristics: [
    { key: 'might', name: 'Могущество' },
    { key: 'insight', name: 'Познание' },
    { key: 'glory', name: 'Величие' },
    { key: 'will', name: 'Воля' },
  ],
} as const satisfies {
  version: number;
  characteristics: ReadonlyArray<{ key: SheetCharacteristicKey; name: string }>;
};

export function defaultPbtACharacteristics(): Record<SheetCharacteristicKey, number> {
  return { might: 0, insight: 0, glory: 0, will: 0 };
}

export function isPbtACharacteristicKey(value: unknown): value is SheetCharacteristicKey {
  return typeof value === 'string' && pbtaSheetSchema.characteristics.some((entry) => entry.key === value);
}

export type PbtAHackId = 'cosmoopera' | 'potteriana';

export interface PbtAHackConfig {
  id: PbtAHackId;
  name: string;
  characteristicNames: Record<SheetCharacteristicKey, string>;
  abilityLabel: string;
  specialLabel: string;
  specialSectionLabel: string;
  accent: string;
}

export const PBTA_HACKS: readonly PbtAHackConfig[] = [
  {
    id: 'cosmoopera',
    name: 'Космоопера',
    characteristicNames: { might: 'Могущество', insight: 'Познание', glory: 'Величие', will: 'Воля' },
    abilityLabel: 'Особые способности',
    specialLabel: 'Способности',
    specialSectionLabel: 'Особое',
    accent: '#1f6fb2',
  },
  {
    id: 'potteriana',
    name: 'Поттериана',
    characteristicNames: { might: 'Храбрость', insight: 'Хитрость', glory: 'Разумность', will: 'Верность' },
    abilityLabel: 'Способности',
    specialLabel: 'Заклинания/Артефакты',
    specialSectionLabel: 'Заклинания/Артефакты',
    accent: '#8a6a30',
  },
] as const;

export function normalizePbtAHackId(value: unknown): PbtAHackId {
  return value === 'potteriana' ? 'potteriana' : 'cosmoopera';
}

export function getPbtAHackConfig(value: unknown): PbtAHackConfig {
  const id = normalizePbtAHackId(value);
  return PBTA_HACKS.find((hack) => hack.id === id) ?? PBTA_HACKS[0]!;
}

export interface PbtASpecialEntry {
  id: string;
  name: string;
  description: string;
  assetId: string | null;
  orderIndex: number;
}

export interface PbtASheetData {
  specialEntries: PbtASpecialEntry[];
  images: Array<{ id: string; assetId: string; crop: { x: number; y: number; zoom: number } | null }>;
}

export function parsePbtASheetData(value: unknown): PbtASheetData {
  const raw = value && typeof value === 'object' ? value as Partial<PbtASheetData> : {};
  const specialEntries = Array.isArray(raw.specialEntries)
    ? raw.specialEntries.filter((entry): entry is PbtASpecialEntry =>
      Boolean(entry && typeof entry === 'object' && typeof entry.id === 'string'))
      .map((entry, index) => ({
        id: entry.id,
        name: typeof entry.name === 'string' ? entry.name : '',
        description: typeof entry.description === 'string' ? entry.description : '',
        assetId: typeof entry.assetId === 'string' ? entry.assetId : null,
        orderIndex: typeof entry.orderIndex === 'number' ? entry.orderIndex : index,
      }))
    : [];
  const images = Array.isArray(raw.images)
    ? raw.images.filter((entry): entry is PbtASheetData['images'][number] =>
      Boolean(entry && typeof entry === 'object' && typeof entry.id === 'string' && typeof entry.assetId === 'string'))
    : [];
  return { specialEntries, images };
}

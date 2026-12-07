/**
 * Persisted Bleach-WTM 1.2.0 sheet shape (schemaVersion 3) and pure
 * derived-parameter calculations shared by client and server.
 */
import type { SheetCharacteristicKey } from '../../../shared/board.js';
import {
  BLEACH_WTM_V2_SHEET_SCHEMA_VERSION,
  BLEACH_WTM_V3_SHEET_SCHEMA_VERSION,
} from './module.js';
import { parseBleachWtmV2SheetData } from './schema-1.1.0.js';
import { bleachWtmGallery, parseBleachWtmSheetData, type BleachWtmImage } from './schema.js';

export const BLEACH_WTM_CATEGORY_KEYS = ['physical', 'social', 'mental'] as const;
export type BleachWtmCategoryKey = (typeof BLEACH_WTM_CATEGORY_KEYS)[number];

export const BLEACH_WTM_CATEGORY_LABELS: Record<BleachWtmCategoryKey, string> = {
  physical: 'Физические',
  social: 'Социальные',
  mental: 'Ментальные',
};

export const BLEACH_WTM_ATTRIBUTE_DEFINITIONS = [
  { key: 'strength', label: 'Сила', category: 'physical' },
  { key: 'agility', label: 'Ловкость', category: 'physical' },
  { key: 'stamina', label: 'Выносливость', category: 'physical' },
  { key: 'charisma', label: 'Харизма', category: 'social' },
  { key: 'manipulation', label: 'Манипулирование', category: 'social' },
  { key: 'composure', label: 'Хладнокровие', category: 'social' },
  { key: 'intelligence', label: 'Интеллект', category: 'mental' },
  { key: 'wits', label: 'Смекалка', category: 'mental' },
  { key: 'resolve', label: 'Решимость', category: 'mental' },
] as const;

export type BleachWtmAttributeKey = (typeof BLEACH_WTM_ATTRIBUTE_DEFINITIONS)[number]['key'];

export const BLEACH_WTM_SKILL_DEFINITIONS = [
  // Физические (8)
  { key: 'athletics', label: 'Атлетика', category: 'physical' },
  { key: 'melee', label: 'Ближний бой', category: 'physical' },
  { key: 'craft', label: 'Ремесло', category: 'physical' },
  { key: 'hoho', label: 'Хохо', category: 'physical' },
  { key: 'ranged', label: 'Дальний бой', category: 'physical' },
  { key: 'sleightOfHand', label: 'Ловкость рук', category: 'physical' },
  { key: 'stealth', label: 'Скрытность', category: 'physical' },
  { key: 'block', label: 'Блок', category: 'physical' },
  // Социальные (8)
  { key: 'etiquette', label: 'Этикет', category: 'social' },
  { key: 'insight', label: 'Проницательность', category: 'social' },
  { key: 'intimidation', label: 'Запугивание', category: 'social' },
  { key: 'leadership', label: 'Лидерство', category: 'social' },
  { key: 'meditation', label: 'Медитация', category: 'social' },
  { key: 'persuasion', label: 'Убеждение', category: 'social' },
  { key: 'streetwise', label: 'Знание улиц', category: 'social' },
  { key: 'subterfuge', label: 'Хитрость', category: 'social' },
  // Ментальные (9)
  { key: 'reiatsuControl', label: 'Контроль Реяцу', category: 'mental' },
  { key: 'education', label: 'Образование', category: 'mental' },
  { key: 'perception', label: 'Внимательность', category: 'mental' },
  { key: 'worldLore', label: 'Знания миров', category: 'mental' },
  { key: 'analytics', label: 'Аналитика', category: 'mental' },
  { key: 'medicine', label: 'Медицина', category: 'mental' },
  { key: 'sensing', label: 'Сенсорика', category: 'mental' },
  { key: 'selfControl', label: 'Самоконтроль', category: 'mental' },
  { key: 'kidoLore', label: 'Знания Кидо', category: 'mental' },
] as const;

export type BleachWtmSkillKey = (typeof BLEACH_WTM_SKILL_DEFINITIONS)[number]['key'];

export const BLEACH_WTM_LIMITS = {
  statMax: 1000,
  modifierMin: -1000,
  modifierMax: 1000,
  resourceMin: -1_000_000,
  experienceMax: 1_000_000,
  abilityName: 80,
  abilityDescription: 8000,
  expenseName: 80,
  expenseDescription: 2000,
  effectName: 80,
  effectDescription: 2000,
  effectSource: 80,
  maxAbilities: 200,
  maxExpenses: 400,
  maxEffects: 100,
  maxGalleryImages: 50,
  presetName: 80,
  maxPresets: 50,
  maxLinkedAbilities: 20,
} as const;

export type BleachWtmAttributes = Record<BleachWtmAttributeKey, number>;
export type BleachWtmSkills = Record<BleachWtmSkillKey, number>;

export interface BleachWtmModifiers {
  hp: number;
  reiatsu: number;
  speed: number;
  strength: number;
}

export interface BleachWtmResources {
  hp: number;
  reiatsu: number;
}

export interface BleachWtmAbility {
  id: string;
  name: string;
  description: string;
  imageAssetId: string | null;
}

export interface BleachWtmExperienceExpense {
  id: string;
  name: string;
  description: string;
  amount: number;
}

export interface BleachWtmSpecialEffect {
  id: string;
  name: string;
  description: string;
  source: string;
}

/**
 * Read-only public projection of a GM-owned token sheet. When present, only
 * the allowed combat values are visible and the maximums are frozen here so
 * zeroed attributes cannot change what the viewer sees. Attributes, skills,
 * abilities, effects and notes never leave the server for such a sheet.
 */
export interface BleachWtmViewerStats {
  restricted: true;
  maxHp: number;
  maxReiatsu: number;
  speed: number;
}

export interface BleachWtmV3SheetData {
  schemaVersion: typeof BLEACH_WTM_V3_SHEET_SCHEMA_VERSION;
  images: BleachWtmImage[];
  reiryokuLevel: number;
  attributes: BleachWtmAttributes;
  skills: BleachWtmSkills;
  modifiers: BleachWtmModifiers;
  resources: BleachWtmResources;
  weaponDamageModifier: number;
  experienceAvailable: number;
  experienceExpenses: BleachWtmExperienceExpense[];
  abilities: BleachWtmAbility[];
  effects: BleachWtmSpecialEffect[];
  /** Present only in the server-side player projection of an NPC token. */
  viewer?: BleachWtmViewerStats;
}

export interface BleachWtmDerivedStats {
  highestMentalAttribute: number;
  maxHp: number;
  maxReiatsu: number;
  speed: number;
  effectiveStrength: number;
  weaponDamage: number;
  hpDamage: number;
  reiatsuSpent: number;
  experienceSpent: number;
}

export class BleachWtmSheetSchemaError extends Error {
  readonly code = 'SHEET_SCHEMA_UNSUPPORTED';

  constructor(
    readonly expectedVersion: number,
    readonly actualVersion: number | null,
    detail?: string,
  ) {
    super(
      `Схема листа Bleach-WTM несовместима: ожидается версия ${expectedVersion}, `
      + `в данных указана ${actualVersion === null ? 'неизвестная версия' : `версия ${actualVersion}`}. `
      + (detail ?? 'Исходные данные не изменены; выполните контролируемую миграцию листа.'),
    );
    this.name = 'BleachWtmSheetSchemaError';
  }
}

const ATTRIBUTE_SET = new Set<string>(BLEACH_WTM_ATTRIBUTE_DEFINITIONS.map((entry) => entry.key));
const SKILL_SET = new Set<string>(BLEACH_WTM_SKILL_DEFINITIONS.map((entry) => entry.key));

export function isBleachWtmAttributeKey(value: string): value is BleachWtmAttributeKey {
  return ATTRIBUTE_SET.has(value);
}

export function isBleachWtmSkillKey(value: string): value is BleachWtmSkillKey {
  return SKILL_SET.has(value);
}

export function attributeDefinition(key: BleachWtmAttributeKey) {
  return BLEACH_WTM_ATTRIBUTE_DEFINITIONS.find((entry) => entry.key === key)!;
}

export function skillDefinition(key: BleachWtmSkillKey) {
  return BLEACH_WTM_SKILL_DEFINITIONS.find((entry) => entry.key === key)!;
}

export function defaultBleachWtmV3Characteristics(): Record<SheetCharacteristicKey, number> {
  return { might: 0, insight: 0, glory: 0, will: 0 };
}

export function createDefaultAttributes(): BleachWtmAttributes {
  return Object.fromEntries(BLEACH_WTM_ATTRIBUTE_DEFINITIONS.map((entry) => [entry.key, 0])) as BleachWtmAttributes;
}

export function createDefaultSkills(): BleachWtmSkills {
  return Object.fromEntries(BLEACH_WTM_SKILL_DEFINITIONS.map((entry) => [entry.key, 0])) as BleachWtmSkills;
}

export function createDefaultBleachWtmV3SheetData(): BleachWtmV3SheetData {
  const base: BleachWtmV3SheetData = {
    schemaVersion: BLEACH_WTM_V3_SHEET_SCHEMA_VERSION,
    images: [],
    reiryokuLevel: 0,
    attributes: createDefaultAttributes(),
    skills: createDefaultSkills(),
    modifiers: { hp: 0, reiatsu: 0, speed: 0, strength: 0 },
    resources: { hp: 0, reiatsu: 0 },
    weaponDamageModifier: 0,
    experienceAvailable: 0,
    experienceExpenses: [],
    abilities: [],
    effects: [],
  };
  const derived = calculateBleachWtmDerived(base);
  base.resources.hp = Math.max(0, derived.maxHp);
  base.resources.reiatsu = derived.maxReiatsu;
  return base;
}

/**
 * Single source of truth for all Bleach-WTM derived stats and totals.
 */
export function calculateBleachWtmDerived(data: BleachWtmV3SheetData): BleachWtmDerivedStats {
  const highestMentalAttribute = Math.max(
    data.attributes.intelligence,
    data.attributes.wits,
    data.attributes.resolve,
  );
  const viewer = data.viewer?.restricted ? data.viewer : undefined;
  const maxHp = viewer
    ? viewer.maxHp
    : Math.max(0, 10 + (data.reiryokuLevel + data.attributes.stamina) * 2 + data.modifiers.hp);
  const maxReiatsu = viewer
    ? viewer.maxReiatsu
    : 5 + (data.reiryokuLevel + highestMentalAttribute) * 2 + data.modifiers.reiatsu;
  const speed = viewer ? viewer.speed : data.attributes.agility + data.modifiers.speed;
  const effectiveStrength = data.attributes.strength + data.modifiers.strength;
  const weaponDamage = effectiveStrength + data.weaponDamageModifier;
  const hpDamage = Math.max(0, maxHp - data.resources.hp);
  const reiatsuSpent = maxReiatsu - data.resources.reiatsu;
  const experienceSpent = data.experienceExpenses.reduce((sum, entry) => sum + entry.amount, 0);
  return {
    highestMentalAttribute,
    maxHp,
    maxReiatsu,
    speed,
    effectiveStrength,
    weaponDamage,
    hpDamage,
    reiatsuSpent,
    experienceSpent,
  };
}

/**
 * Clamps current resources when maximums drop without auto-restoring spent
 * resources when maximums rise. Negative Reiatsu is always preserved.
 */
export function clampBleachWtmResources(data: BleachWtmV3SheetData): BleachWtmV3SheetData {
  const derived = calculateBleachWtmDerived(data);
  const hp = Math.max(0, Math.min(data.resources.hp, derived.maxHp));
  const reiatsu = Math.min(data.resources.reiatsu, derived.maxReiatsu);
  data.resources.hp = hp;
  data.resources.reiatsu = reiatsu;
  return data;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function shortId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 64 ? value : null;
}

function str(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.slice(0, maxLength) : '';
}

function parseImages(raw: unknown): BleachWtmImage[] {
  if (!Array.isArray(raw)) return [];
  const images: BleachWtmImage[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const id = shortId(entry.id);
    const assetId = shortId(entry.assetId);
    if (!id || !assetId || seen.has(assetId)) continue;
    seen.add(assetId);
    images.push({ id, assetId });
  }
  return images;
}

function parseAttributes(raw: unknown): BleachWtmAttributes {
  const result = createDefaultAttributes();
  if (!isRecord(raw)) return result;
  for (const def of BLEACH_WTM_ATTRIBUTE_DEFINITIONS) {
    result[def.key] = clampInt(raw[def.key], 0, 0, BLEACH_WTM_LIMITS.statMax);
  }
  return result;
}

function parseSkills(raw: unknown): BleachWtmSkills {
  const result = createDefaultSkills();
  if (!isRecord(raw)) return result;
  for (const def of BLEACH_WTM_SKILL_DEFINITIONS) {
    // Missing or null skill values default to 0.
    result[def.key] = clampInt(raw[def.key], 0, 0, BLEACH_WTM_LIMITS.statMax);
  }
  return result;
}

function parseModifiers(raw: unknown): BleachWtmModifiers {
  if (!isRecord(raw)) return { hp: 0, reiatsu: 0, speed: 0, strength: 0 };
  return {
    hp: clampInt(raw.hp, 0, BLEACH_WTM_LIMITS.modifierMin, BLEACH_WTM_LIMITS.modifierMax),
    reiatsu: clampInt(raw.reiatsu, 0, BLEACH_WTM_LIMITS.modifierMin, BLEACH_WTM_LIMITS.modifierMax),
    speed: clampInt(raw.speed, 0, BLEACH_WTM_LIMITS.modifierMin, BLEACH_WTM_LIMITS.modifierMax),
    strength: clampInt(raw.strength, 0, BLEACH_WTM_LIMITS.modifierMin, BLEACH_WTM_LIMITS.modifierMax),
  };
}

function parseExpenses(raw: unknown): BleachWtmExperienceExpense[] {
  if (!Array.isArray(raw)) return [];
  const list: BleachWtmExperienceExpense[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const id = shortId(entry.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    list.push({
      id,
      name: str(entry.name, BLEACH_WTM_LIMITS.expenseName),
      description: str(entry.description, BLEACH_WTM_LIMITS.expenseDescription),
      amount: clampInt(entry.amount, 0, 0, BLEACH_WTM_LIMITS.experienceMax),
    });
  }
  return list;
}

function parseAbilities(raw: unknown): BleachWtmAbility[] {
  if (!Array.isArray(raw)) return [];
  const list: BleachWtmAbility[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const id = shortId(entry.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    list.push({
      id,
      name: str(entry.name, BLEACH_WTM_LIMITS.abilityName),
      description: str(entry.description, BLEACH_WTM_LIMITS.abilityDescription),
      imageAssetId: shortId(entry.imageAssetId),
    });
  }
  return list;
}

function parseEffects(raw: unknown): BleachWtmSpecialEffect[] {
  if (!Array.isArray(raw)) return [];
  const list: BleachWtmSpecialEffect[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const id = shortId(entry.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    list.push({
      id,
      name: str(entry.name, BLEACH_WTM_LIMITS.effectName),
      description: str(entry.description, BLEACH_WTM_LIMITS.effectDescription),
      source: str(entry.source, BLEACH_WTM_LIMITS.effectSource),
    });
  }
  return list;
}

/** A viewer projection is accepted only when explicitly marked as restricted. */
function parseViewer(raw: unknown): BleachWtmViewerStats | undefined {
  if (!isRecord(raw) || raw.restricted !== true) return undefined;
  return {
    restricted: true,
    maxHp: clampInt(raw.maxHp, 0, 0, 1_000_000),
    maxReiatsu: clampInt(raw.maxReiatsu, 0, 0, 1_000_000),
    speed: clampInt(raw.speed, 0, 0, 1_000_000),
  };
}

/**
 * Parses a Bleach-WTM 1.2.0 (schemaVersion 3) sheet payload strictly.
 */
export function parseBleachWtmV3SheetData(value: unknown): BleachWtmV3SheetData {
  if (value === null || value === undefined) return createDefaultBleachWtmV3SheetData();
  if (!isRecord(value)) {
    throw new BleachWtmSheetSchemaError(BLEACH_WTM_V3_SHEET_SCHEMA_VERSION, null, 'Данные листа повреждены.');
  }
  const version = typeof value.schemaVersion === 'number' && Number.isSafeInteger(value.schemaVersion)
    ? value.schemaVersion
    : null;
  if (version !== BLEACH_WTM_V3_SHEET_SCHEMA_VERSION) {
    throw new BleachWtmSheetSchemaError(BLEACH_WTM_V3_SHEET_SCHEMA_VERSION, version);
  }
  const viewer = parseViewer(value.viewer);
  const base: BleachWtmV3SheetData = {
    schemaVersion: BLEACH_WTM_V3_SHEET_SCHEMA_VERSION,
    images: parseImages(value.images),
    reiryokuLevel: clampInt(value.reiryokuLevel, 0, 0, BLEACH_WTM_LIMITS.statMax),
    attributes: parseAttributes(value.attributes),
    skills: parseSkills(value.skills),
    modifiers: parseModifiers(value.modifiers),
    resources: { hp: 0, reiatsu: 0 },
    weaponDamageModifier: clampInt(value.weaponDamageModifier, 0, BLEACH_WTM_LIMITS.modifierMin, BLEACH_WTM_LIMITS.modifierMax),
    experienceAvailable: clampInt(value.experienceAvailable, 0, 0, BLEACH_WTM_LIMITS.experienceMax),
    experienceExpenses: parseExpenses(value.experienceExpenses),
    abilities: parseAbilities(value.abilities),
    effects: parseEffects(value.effects),
    ...(viewer ? { viewer } : {}),
  };
  const derived = calculateBleachWtmDerived(base);
  const rawResources = isRecord(value.resources) ? value.resources : undefined;
  base.resources = {
    hp: clampInt(rawResources?.hp, derived.maxHp, 0, derived.maxHp),
    reiatsu: clampInt(rawResources?.reiatsu, derived.maxReiatsu, BLEACH_WTM_LIMITS.resourceMin, derived.maxReiatsu),
  };
  return clampBleachWtmResources(base);
}

/**
 * Additive migration from Bleach-WTM 1.0.0 (schemaVersion 1) or 1.1.0
 * (schemaVersion 2) to 1.2.0 (schemaVersion 3). Preserves the image gallery and
 * merges legacy portrait or token images. The removed Dodge skill is dropped
 * with its value instead of being carried into the new schema.
 */
export function migrateBleachWtmToV3(
  rawSystemData: unknown,
  portraitAssetId: string | null,
  tokenAssetId: string | null,
): BleachWtmV3SheetData {
  let parsedRaw = rawSystemData;
  if (typeof parsedRaw === 'string') {
    const trimmed = parsedRaw.trim();
    if (!trimmed) {
      parsedRaw = null;
    } else {
      try {
        parsedRaw = JSON.parse(trimmed) as unknown;
      } catch {
        throw new BleachWtmSheetSchemaError(BLEACH_WTM_V3_SHEET_SCHEMA_VERSION, null, 'Данные листа не являются корректным JSON.');
      }
    }
  }
  if (parsedRaw === null || parsedRaw === undefined) {
    const defaults = createDefaultBleachWtmV3SheetData();
    defaults.images = bleachWtmGallery({ schemaVersion: 1, images: [] }, portraitAssetId, tokenAssetId);
    return defaults;
  }
  if (!isRecord(parsedRaw)) {
    throw new BleachWtmSheetSchemaError(BLEACH_WTM_V3_SHEET_SCHEMA_VERSION, null, 'Данные листа повреждены.');
  }
  const version = typeof parsedRaw.schemaVersion === 'number' && Number.isSafeInteger(parsedRaw.schemaVersion)
    ? parsedRaw.schemaVersion
    : null;
  if (version === BLEACH_WTM_V3_SHEET_SCHEMA_VERSION) {
    const parsed = parseBleachWtmV3SheetData(parsedRaw);
    parsed.images = bleachWtmGallery({ schemaVersion: 1, images: parsed.images }, portraitAssetId, tokenAssetId);
    return parsed;
  }
  if (version === BLEACH_WTM_V2_SHEET_SCHEMA_VERSION) {
    let v2;
    try {
      v2 = parseBleachWtmV2SheetData(parsedRaw);
    } catch (error) {
      throw new BleachWtmSheetSchemaError(
        BLEACH_WTM_V3_SHEET_SCHEMA_VERSION,
        BLEACH_WTM_V2_SHEET_SCHEMA_VERSION,
        error instanceof Error ? error.message : 'Данные схемы 2 повреждены.',
      );
    }
    return {
      schemaVersion: BLEACH_WTM_V3_SHEET_SCHEMA_VERSION,
      images: bleachWtmGallery({ schemaVersion: 1, images: v2.images }, portraitAssetId, tokenAssetId),
      reiryokuLevel: v2.reiryokuLevel,
      attributes: { ...v2.attributes },
      // The removed Dodge skill is deliberately not copied.
      skills: Object.fromEntries(
        BLEACH_WTM_SKILL_DEFINITIONS.map((definition) => [definition.key, v2.skills[definition.key] ?? 0]),
      ) as BleachWtmSkills,
      modifiers: { ...v2.modifiers },
      resources: { ...v2.resources },
      weaponDamageModifier: v2.weaponDamageModifier,
      experienceAvailable: v2.experienceAvailable,
      experienceExpenses: v2.experienceExpenses.map((entry) => ({ ...entry })),
      abilities: v2.abilities.map((entry) => ({ ...entry })),
      effects: v2.effects.map((entry) => ({ ...entry })),
    };
  }
  if (version === 1) {
    let v1;
    try {
      v1 = parseBleachWtmSheetData(parsedRaw);
    } catch (error) {
      throw new BleachWtmSheetSchemaError(
        BLEACH_WTM_V3_SHEET_SCHEMA_VERSION,
        1,
        error instanceof Error ? error.message : 'Данные схемы 1 повреждены.',
      );
    }
    const defaults = createDefaultBleachWtmV3SheetData();
    defaults.images = bleachWtmGallery(v1, portraitAssetId, tokenAssetId);
    return defaults;
  }
  throw new BleachWtmSheetSchemaError(BLEACH_WTM_V3_SHEET_SCHEMA_VERSION, version);
}

export function effectiveBleachWtmV3Gallery(
  data: BleachWtmV3SheetData,
  portraitAssetId: string | null,
  tokenAssetId: string | null = null,
): BleachWtmImage[] {
  return bleachWtmGallery({ schemaVersion: 1, images: data.images }, portraitAssetId, tokenAssetId);
}

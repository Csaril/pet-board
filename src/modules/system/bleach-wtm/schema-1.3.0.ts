/**
 * Persisted Bleach-WTM 1.3.0 sheet shape (schemaVersion 4).
 *
 * Version 1.3.0 adds the room catalog copy metadata, personal ability tiers,
 * the separate Revancha resource and code-backed mechanic bindings. Manual
 * situational modifiers remain a strictly separate source of derived values.
 */
import type { SheetCharacteristicKey } from '../../../shared/board.js';
import {
  isBleachCatalogTier,
  type BleachCatalogTier,
} from '../../../shared/bleach-catalog.js';
import {
  BLEACH_WTM_V3_SHEET_SCHEMA_VERSION,
  BLEACH_WTM_V4_SHEET_SCHEMA_VERSION,
} from './module.js';
import {
  BLEACH_WTM_LIMITS,
  BleachWtmSheetSchemaError,
  calculateBleachWtmDerived as calculateV3Derived,
  createDefaultAttributes,
  createDefaultSkills,
  migrateBleachWtmToV3,
  parseBleachWtmV3SheetData,
  type BleachWtmAttributes,
  type BleachWtmExperienceExpense,
  type BleachWtmModifiers,
  type BleachWtmSkills,
  type BleachWtmSpecialEffect,
  type BleachWtmV3SheetData,
  type BleachWtmViewerStats,
} from './schema-1.2.0.js';
import { bleachWtmGallery, type BleachWtmImage } from './schema.js';
import {
  BLEACH_WTM_MECHANIC_IDS,
  bleachWtmDeriveStatEffects,
  bleachWtmHasMechanic,
  bleachWtmPrepareAttack,
  bleachWtmPrepareBlock,
  isBleachWtmMechanicId,
  type BleachWtmMechanicId,
} from './mechanics.js';

export type {
  BleachWtmAttributes,
  BleachWtmExperienceExpense,
  BleachWtmModifiers,
  BleachWtmSkills,
  BleachWtmSpecialEffect,
  BleachWtmViewerStats,
} from './schema-1.2.0.js';
export type { BleachWtmImage } from './schema.js';
export {
  BLEACH_WTM_ATTRIBUTE_DEFINITIONS,
  BLEACH_WTM_CATEGORY_KEYS,
  BLEACH_WTM_CATEGORY_LABELS,
  BLEACH_WTM_LIMITS,
  BLEACH_WTM_SKILL_DEFINITIONS,
  attributeDefinition,
  skillDefinition,
} from './schema-1.2.0.js';
export { BleachWtmSheetSchemaError } from './schema-1.2.0.js';
export { createDefaultAttributes, createDefaultSkills } from './schema-1.2.0.js';

export interface BleachWtmAbility {
  id: string;
  name: string;
  description: string;
  imageAssetId: string | null;
  /** Original catalog preset; null for a manually created ability. */
  catalogPresetId: string | null;
  /** Personal catalog tier; null for general entries and legacy abilities. */
  tier: BleachCatalogTier | null;
  /** Stable order inside the catalog bucket, copied into the sheet. */
  orderIndex: number;
  /** Registered mechanic binding; immutable through sheet commands. */
  mechanicId: BleachWtmMechanicId | null;
}

export interface BleachWtmResources {
  hp: number;
  reiatsu: number;
  /** Only meaningful while the Revancha mechanic is present in the sheet. */
  revancha: number;
  /** Manual combo counter for Ichigo's Furious Fighter ability. */
  combo: number;
  /** Manual dragon scales counter for Inoue's Dragon Princess ability. */
  dragonScales: number;
  /** Independent awakening toggles in the shared «Пробуждение» effect group. */
  firstTransformation: boolean;
  secondTransformation: boolean;
  /** Manual Ginto divisions for Uryu Ishida. */
  ginto: number;
}

export interface BleachWtmV4SheetData {
  schemaVersion: typeof BLEACH_WTM_V4_SHEET_SCHEMA_VERSION;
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
  /** Formula base before situational and ability modifiers. */
  baseMaxHp: number;
  hpModifier: number;
  abilityHpBonus: number;
  maxHp: number;
  baseMaxReiatsu: number;
  reiatsuModifier: number;
  maxReiatsu: number;
  baseSpeed: number;
  speedModifier: number;
  speed: number;
  effectiveStrength: number;
  /** Base weapon damage before manual and ability modifiers. */
  weaponDamageBase: number;
  /** Profile name when a code-backed weapon profile is active. */
  weaponProfileName: string | null;
  /** Additive weapon-damage bonus from abilities (separate from the manual modifier). */
  weaponDamageBonus: number;
  /** Additive block-dice bonus from abilities (separate from weapon damage). */
  blockDiceBonus: number;
  /** Final attack weapon damage including manual and ability modifiers. */
  weaponDamage: number;
  /** Own weapon damage used by the block dice pool. */
  blockWeaponDamage: number;
  hpDamage: number;
  reiatsuSpent: number;
  experienceSpent: number;
}

export type BleachWtmV4SheetSchemaError = BleachWtmSheetSchemaError;

const ATTRIBUTE_SET = new Set<string>(Object.keys(createDefaultAttributes()));
const SKILL_SET = new Set<string>(Object.keys(createDefaultSkills()));

export function isBleachWtmAttributeKey(value: string): value is keyof BleachWtmAttributes {
  return ATTRIBUTE_SET.has(value);
}

export function isBleachWtmSkillKey(value: string): value is keyof BleachWtmSkills {
  return SKILL_SET.has(value);
}

export function defaultBleachWtmV4Characteristics(): Record<SheetCharacteristicKey, number> {
  return { might: 0, insight: 0, glory: 0, will: 0 };
}

export function createDefaultBleachWtmV4SheetData(): BleachWtmV4SheetData {
  const base: BleachWtmV4SheetData = {
    schemaVersion: BLEACH_WTM_V4_SHEET_SCHEMA_VERSION,
    images: [],
    reiryokuLevel: 0,
    attributes: createDefaultAttributes(),
    skills: createDefaultSkills(),
    modifiers: { hp: 0, reiatsu: 0, speed: 0, strength: 0 },
    resources: { hp: 0, reiatsu: 0, revancha: 0, combo: 0, dragonScales: 0, ginto: 0, firstTransformation: false, secondTransformation: false },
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
 * Single source of truth for derived Bleach-WTM 1.3.0 stats.
 *
 * Ability effects are an independent source:
 *   final = base + manual situational modifier + ability effects.
 */
export function calculateBleachWtmDerived(data: BleachWtmV4SheetData): BleachWtmDerivedStats {
  const highestMentalAttribute = Math.max(
    data.attributes.intelligence,
    data.attributes.wits,
    data.attributes.resolve,
  );
  const viewer = data.viewer?.restricted ? data.viewer : undefined;
  const abilityHpBonus = bleachWtmDeriveStatEffects(data.abilities).hpBonus;

  const baseMaxHp = 10 + (data.reiryokuLevel + data.attributes.stamina) * 2;
  const hpModifier = data.modifiers.hp;
  const maxHp = viewer
    ? viewer.maxHp
    : Math.max(0, baseMaxHp + hpModifier + abilityHpBonus);

  const baseMaxReiatsu = 5 + (data.reiryokuLevel + highestMentalAttribute) * 2;
  const reiatsuModifier = data.modifiers.reiatsu;
  const firstTransformationBonus = data.resources.firstTransformation
    && bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.inoueFirstTransformation) ? 5 : 0;
  const secondTransformationBonus = data.resources.secondTransformation
    && bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.inoueSecondTransformation) ? 5 : 0;
  const transformationReiatsuBonus = firstTransformationBonus + secondTransformationBonus;
  const maxReiatsu = viewer ? viewer.maxReiatsu : baseMaxReiatsu + reiatsuModifier + transformationReiatsuBonus;

  const baseSpeed = data.attributes.agility;
  const speedModifier = data.modifiers.speed;
  const speed = viewer ? viewer.speed : baseSpeed + speedModifier;

  const effectiveStrength = data.attributes.strength + data.modifiers.strength;
  const weaponDamageBase = effectiveStrength;
  const weaponDamageBonus = bleachWtmPrepareAttack(data.abilities)
    + (data.resources.firstTransformation
      && bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.inoueFirstTransformation) ? 1 : 0);
  const blockDiceBonus = bleachWtmPrepareBlock(data.abilities)
    + (data.resources.firstTransformation
      && bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.inoueFirstTransformation) ? 1 : 0);
  const weaponDamage = weaponDamageBase + data.weaponDamageModifier + weaponDamageBonus;
  const blockWeaponDamage = weaponDamageBase + data.weaponDamageModifier + weaponDamageBonus;
  const hpDamage = Math.max(0, maxHp - data.resources.hp);
  const reiatsuSpent = maxReiatsu - data.resources.reiatsu;
  const experienceSpent = data.experienceExpenses.reduce((sum, entry) => sum + entry.amount, 0);

  return {
    highestMentalAttribute,
    baseMaxHp,
    hpModifier,
    abilityHpBonus,
    maxHp,
    baseMaxReiatsu,
    reiatsuModifier,
    maxReiatsu,
    baseSpeed,
    speedModifier,
    speed,
    effectiveStrength,
    weaponDamageBase,
    weaponProfileName: bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.chadTransformedArm)
      ? 'Трансформированная правая рука'
      : null,
    weaponDamageBonus,
    blockDiceBonus,
    weaponDamage,
    blockWeaponDamage,
    hpDamage,
    reiatsuSpent,
    experienceSpent,
  };
}

export function bleachWtmHasRevancha(data: BleachWtmV4SheetData): boolean {
  return bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.chadRevancha);
}

export function bleachWtmHasCombo(data: BleachWtmV4SheetData): boolean {
  return bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.ichigoFuriousFighter);
}

export function bleachWtmHasDragonScales(data: BleachWtmV4SheetData): boolean {
  return bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.inoueDragonPrincess);
}

export function bleachWtmHasGinto(data: BleachWtmV4SheetData): boolean {
  return bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.ishidaGinto);
}

/**
 * Clamps current resources when maximums drop. The Revancha counter exists
 * only while its ability is present and can never exceed max Reiatsu.
 */
export function clampBleachWtmResources(data: BleachWtmV4SheetData): BleachWtmV4SheetData {
  const derived = calculateBleachWtmDerived(data);
  data.resources.hp = Math.max(0, Math.min(data.resources.hp, derived.maxHp));
  data.resources.reiatsu = Math.min(data.resources.reiatsu, derived.maxReiatsu);
  data.resources.revancha = bleachWtmHasRevancha(data)
    ? Math.max(0, Math.min(data.resources.revancha, derived.maxReiatsu))
    : 0;
  data.resources.combo = bleachWtmHasCombo(data)
    ? Math.max(0, Math.min(data.resources.combo, 4))
    : 0;
  data.resources.dragonScales = bleachWtmHasDragonScales(data)
    ? Math.max(0, data.resources.dragonScales)
    : 0;
  data.resources.ginto = bleachWtmHasGinto(data)
    ? Math.max(0, data.resources.ginto)
    : 0;
  data.resources.firstTransformation = bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.inoueFirstTransformation)
    ? data.resources.firstTransformation
    : false;
  data.resources.secondTransformation = bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.inoueSecondTransformation)
    ? data.resources.secondTransformation
    : false;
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
  for (const key of Object.keys(result) as Array<keyof BleachWtmAttributes>) {
    result[key] = clampInt(raw[key], 0, 0, BLEACH_WTM_LIMITS.statMax);
  }
  return result;
}

function parseSkills(raw: unknown): BleachWtmSkills {
  const result = createDefaultSkills();
  if (!isRecord(raw)) return result;
  for (const key of Object.keys(result) as Array<keyof BleachWtmSkills>) {
    result[key] = clampInt(raw[key], 0, 0, BLEACH_WTM_LIMITS.statMax);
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
  for (const [index, entry] of raw.entries()) {
    if (!isRecord(entry)) continue;
    const id = shortId(entry.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const tier = isBleachCatalogTier(entry.tier) ? entry.tier : null;
    list.push({
      id,
      name: str(entry.name, BLEACH_WTM_LIMITS.abilityName),
      description: str(entry.description, BLEACH_WTM_LIMITS.abilityDescription),
      imageAssetId: shortId(entry.imageAssetId),
      catalogPresetId: shortId(entry.catalogPresetId),
      tier,
      orderIndex: clampInt(entry.orderIndex, index, 0, 1_000_000),
      mechanicId: isBleachWtmMechanicId(entry.mechanicId) ? entry.mechanicId : null,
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

function parseViewer(raw: unknown): BleachWtmViewerStats | undefined {
  if (!isRecord(raw) || raw.restricted !== true) return undefined;
  return {
    restricted: true,
    maxHp: clampInt(raw.maxHp, 0, 0, 1_000_000),
    maxReiatsu: clampInt(raw.maxReiatsu, 0, 0, 1_000_000),
    speed: clampInt(raw.speed, 0, 0, 1_000_000),
  };
}

export function parseBleachWtmV4SheetData(value: unknown): BleachWtmV4SheetData {
  if (value === null || value === undefined) return createDefaultBleachWtmV4SheetData();
  if (!isRecord(value)) {
    throw new BleachWtmSheetSchemaError(BLEACH_WTM_V4_SHEET_SCHEMA_VERSION, null, 'Данные листа повреждены.');
  }
  const version = typeof value.schemaVersion === 'number' && Number.isSafeInteger(value.schemaVersion)
    ? value.schemaVersion
    : null;
  if (version !== BLEACH_WTM_V4_SHEET_SCHEMA_VERSION) {
    throw new BleachWtmSheetSchemaError(BLEACH_WTM_V4_SHEET_SCHEMA_VERSION, version);
  }
  const viewer = parseViewer(value.viewer);
  const base: BleachWtmV4SheetData = {
    schemaVersion: BLEACH_WTM_V4_SHEET_SCHEMA_VERSION,
    images: parseImages(value.images),
    reiryokuLevel: clampInt(value.reiryokuLevel, 0, 0, BLEACH_WTM_LIMITS.statMax),
    attributes: parseAttributes(value.attributes),
    skills: parseSkills(value.skills),
    modifiers: parseModifiers(value.modifiers),
    resources: { hp: 0, reiatsu: 0, revancha: 0, combo: 0, dragonScales: 0, ginto: 0, firstTransformation: false, secondTransformation: false },
    weaponDamageModifier: clampInt(value.weaponDamageModifier, 0, BLEACH_WTM_LIMITS.modifierMin, BLEACH_WTM_LIMITS.modifierMax),
    experienceAvailable: clampInt(value.experienceAvailable, 0, 0, BLEACH_WTM_LIMITS.experienceMax),
    experienceExpenses: parseExpenses(value.experienceExpenses),
    abilities: parseAbilities(value.abilities),
    effects: parseEffects(value.effects),
    ...(viewer ? { viewer } : {}),
  };
  const rawResources = isRecord(value.resources) ? value.resources : undefined;
  base.resources = {
    hp: 0,
    reiatsu: 0,
    revancha: 0,
    combo: 0,
    dragonScales: typeof rawResources?.dragonScales === 'number'
      ? clampInt(rawResources.dragonScales, 0, 0, 1_000_000)
      : 0,
    ginto: typeof rawResources?.ginto === 'number'
      ? clampInt(rawResources.ginto, 0, 0, 1_000_000)
      : 0,
    firstTransformation: typeof rawResources?.firstTransformation === 'boolean'
      && bleachWtmHasMechanic(base.abilities, BLEACH_WTM_MECHANIC_IDS.inoueFirstTransformation)
      ? rawResources.firstTransformation
      : false,
    secondTransformation: typeof rawResources?.secondTransformation === 'boolean'
      && bleachWtmHasMechanic(base.abilities, BLEACH_WTM_MECHANIC_IDS.inoueSecondTransformation)
      ? rawResources.secondTransformation
      : false,
  };
  const derived = calculateBleachWtmDerived(base);
  base.resources = {
    hp: clampInt(rawResources?.hp, derived.maxHp, 0, derived.maxHp),
    reiatsu: clampInt(rawResources?.reiatsu, derived.maxReiatsu, BLEACH_WTM_LIMITS.resourceMin, derived.maxReiatsu),
    revancha: clampInt(rawResources?.revancha, 0, 0, Math.max(0, derived.maxReiatsu)),
    combo: clampInt(rawResources?.combo, 0, 0, 4),
    dragonScales: clampInt(rawResources?.dragonScales, 0, 0, 1_000_000),
    ginto: clampInt(rawResources?.ginto, 0, 0, 1_000_000),
    firstTransformation: typeof rawResources?.firstTransformation === 'boolean'
      && bleachWtmHasMechanic(base.abilities, BLEACH_WTM_MECHANIC_IDS.inoueFirstTransformation)
      ? rawResources.firstTransformation
      : false,
    secondTransformation: typeof rawResources?.secondTransformation === 'boolean'
      && bleachWtmHasMechanic(base.abilities, BLEACH_WTM_MECHANIC_IDS.inoueSecondTransformation)
      ? rawResources.secondTransformation
      : false,
  };
  return clampBleachWtmResources(base);
}

function fromV3(v3: BleachWtmV3SheetData): BleachWtmV4SheetData {
  return {
    schemaVersion: BLEACH_WTM_V4_SHEET_SCHEMA_VERSION,
    images: v3.images.map((entry) => ({ ...entry })),
    reiryokuLevel: v3.reiryokuLevel,
    attributes: { ...v3.attributes },
    skills: { ...v3.skills },
    modifiers: { ...v3.modifiers },
    resources: { hp: v3.resources.hp, reiatsu: v3.resources.reiatsu, revancha: 0, combo: 0, dragonScales: 0, ginto: 0, firstTransformation: false, secondTransformation: false },
    weaponDamageModifier: v3.weaponDamageModifier,
    experienceAvailable: v3.experienceAvailable,
    experienceExpenses: v3.experienceExpenses.map((entry) => ({ ...entry })),
    abilities: v3.abilities.map((entry, index) => ({
      id: entry.id,
      name: entry.name,
      description: entry.description,
      imageAssetId: entry.imageAssetId,
      catalogPresetId: null,
      tier: null,
      orderIndex: index,
      mechanicId: null,
    })),
    effects: v3.effects.map((entry) => ({ ...entry })),
  };
}

/**
 * Additive migration from any older Bleach-WTM schema to 1.3.0 (schema 4).
 * Existing abilities, images, effects and resources are preserved.
 */
export function migrateBleachWtmToV4(
  rawSystemData: unknown,
  portraitAssetId: string | null,
  tokenAssetId: string | null,
): BleachWtmV4SheetData {
  let parsedRaw = rawSystemData;
  if (typeof parsedRaw === 'string') {
    const trimmed = parsedRaw.trim();
    if (!trimmed) {
      parsedRaw = null;
    } else {
      try {
        parsedRaw = JSON.parse(trimmed) as unknown;
      } catch {
        throw new BleachWtmSheetSchemaError(BLEACH_WTM_V4_SHEET_SCHEMA_VERSION, null, 'Данные листа не являются корректным JSON.');
      }
    }
  }
  if (parsedRaw === null || parsedRaw === undefined) {
    const defaults = createDefaultBleachWtmV4SheetData();
    defaults.images = bleachWtmGalleryCompat([], portraitAssetId, tokenAssetId);
    return defaults;
  }
  if (!isRecord(parsedRaw)) {
    throw new BleachWtmSheetSchemaError(BLEACH_WTM_V4_SHEET_SCHEMA_VERSION, null, 'Данные листа повреждены.');
  }
  const version = typeof parsedRaw.schemaVersion === 'number' && Number.isSafeInteger(parsedRaw.schemaVersion)
    ? parsedRaw.schemaVersion
    : null;
  if (version === BLEACH_WTM_V4_SHEET_SCHEMA_VERSION) {
    const parsed = parseBleachWtmV4SheetData(parsedRaw);
    parsed.images = bleachWtmGalleryCompat(parsed.images, portraitAssetId, tokenAssetId);
    return parsed;
  }
  if (version === BLEACH_WTM_V3_SHEET_SCHEMA_VERSION) {
    const v3 = parseBleachWtmV3SheetData(parsedRaw);
    const next = fromV3(v3);
    next.images = bleachWtmGalleryCompat(next.images, portraitAssetId, tokenAssetId);
    return clampBleachWtmResources(next);
  }
  // Schema 1 and 2 are handled by the existing 1.2.0 migration first.
  const v3 = migrateBleachWtmToV3(parsedRaw, portraitAssetId, tokenAssetId);
  const next = fromV3(v3);
  next.images = bleachWtmGalleryCompat(next.images, portraitAssetId, tokenAssetId);
  return clampBleachWtmResources(next);
}

function bleachWtmGalleryCompat(
  images: readonly BleachWtmImage[],
  portraitAssetId: string | null,
  tokenAssetId: string | null,
): BleachWtmImage[] {
  // The legacy gallery helper adds a missing portrait/token image.
  return bleachWtmGallery({ schemaVersion: 1, images: images.map((entry) => ({ ...entry })) }, portraitAssetId, tokenAssetId);
}

export function effectiveBleachWtmV4Gallery(
  data: BleachWtmV4SheetData,
  portraitAssetId: string | null,
  tokenAssetId: string | null = null,
): BleachWtmImage[] {
  return bleachWtmGalleryCompat(data.images, portraitAssetId, tokenAssetId);
}

/** Kept for tests and migration checks that need the frozen 1.2.0 formula. */
export { calculateV3Derived };

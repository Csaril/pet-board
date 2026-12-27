/**
 * Persisted Bleach-WTM 1.3.0 sheet shape (schemaVersion 4).
 *
 * Version 1.3.0 adds the room catalog copy metadata, personal ability tiers,
 * the separate Revancha resource and code-backed mechanic bindings. Manual
 * situational modifiers remain a strictly separate source of derived values.
 */
import type { SheetCharacteristicKey } from '../../../shared/board.js';
import {
  BLEACH_ABILITY_REIATSU_NOTE_LENGTH,
  BLEACH_ABILITY_TAGS_MAX,
  BLEACH_ABILITY_TAG_LENGTH,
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
import { bleachWtmGallery, parseImageCrop, type BleachWtmImage } from './schema.js';
import { BLEACH_DICE_MODIFIER_LIMIT, type BleachStatRef } from './roll-1.2.0.js';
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

export const BLEACH_WTM_ABILITY_FOLDER_NAME_LIMIT = 80;
export const BLEACH_WTM_ABILITY_FOLDERS_MAX = 100;

export interface BleachWtmAbilityFolder {
  id: string;
  name: string;
  orderIndex: number;
}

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
  /** Secondary metadata tags; never a replacement for the type. */
  tags?: string[];
  /** Informational Reiatsu note; display-only and never spent automatically. */
  reiatsuCostNote?: string | null;
  /** Direct links used only for chat context; never executed as separate rolls. */
  linkedAbilityIds?: string[];
  /** Personal folder on this sheet; absent/null means unsorted. */
  folderId?: string | null;
}

export type BleachWtmRollType = 'check' | 'attack';

/** User-configured roll values persisted with a preset. */
export interface BleachWtmRollPresetOptions {
  diceModifier: number;
  attackDamageModifier: number;
  hadoEnabled: boolean;
  hadoDamage: number;
  heiligPfeil: number;
}

export function defaultBleachWtmRollPresetOptions(): BleachWtmRollPresetOptions {
  return {
    diceModifier: 0,
    attackDamageModifier: 0,
    hadoEnabled: false,
    hadoDamage: 0,
    heiligPfeil: 0,
  };
}

/**
 * Sheet resource counters exposed by the special-effects bar. These stable
 * keys are the only values a preset may spend; display labels never leak into
 * the saved preset, so renaming a counter cannot break the link.
 */
export type BleachWtmEffectCostResource = 'revancha' | 'combo' | 'dragonScales' | 'ginto';

export const BLEACH_WTM_EFFECT_COST_RESOURCES = [
  'revancha',
  'combo',
  'dragonScales',
  'ginto',
] as const satisfies readonly BleachWtmEffectCostResource[];

export const BLEACH_WTM_EFFECT_COST_LABELS: Record<BleachWtmEffectCostResource, string> = {
  revancha: 'Revancha',
  combo: 'Комбо',
  dragonScales: 'Чешуйки дракона',
  ginto: 'Гинто',
};

export function isBleachWtmEffectCostResource(value: unknown): value is BleachWtmEffectCostResource {
  return typeof value === 'string'
    && (BLEACH_WTM_EFFECT_COST_RESOURCES as readonly string[]).includes(value);
}

/**
 * One counter spent by a preset. Only the amount is stored; the current value
 * is always read from the live sheet at execution time.
 */
export interface BleachWtmPresetEffectCost {
  resource: BleachWtmEffectCostResource;
  amount: number;
}

export interface BleachWtmCustomCounter {
  id: string;
  name: string;
  current: number;
  max: number | null;
}

export interface BleachWtmPresetCustomCounterCost {
  counterId: string;
  amount: number;
}

/**
 * A saved way to launch the existing `dice:bleach` roll. The preset stores the
 * user-configured numeric modifiers and mechanic toggles; automatic bonuses,
 * penalties, resources and ability effects are recalculated by the server on
 * every execution.
 */
export interface BleachWtmRollPreset {
  id: string;
  name: string;
  /**
   * Abilities explicitly selected for the chat card. The first existing entry
   * becomes the main reference; the rest are listed as related abilities.
   */
  abilityIds?: string[];
  /** Legacy single-ability field, normalized to the first entry of abilityIds. */
  abilityId: string | null;
  mode: 'components';
  selection: BleachStatRef[];
  rollType: BleachWtmRollType;
  options: BleachWtmRollPresetOptions;
  /**
   * Reiatsu spent when the preset is executed. Absent in legacy saves and
   * defaults to zero so old presets keep working unchanged.
   */
  reiatsuCost?: number;
  /**
   * Special-effect counters spent when the preset is executed. Absent in
   * legacy saves, so old presets keep working without any counter cost.
   */
  effectCosts?: BleachWtmPresetEffectCost[];
  /** Custom sheet counters spent when the preset is executed. */
  customCounterCosts?: BleachWtmPresetCustomCounterCost[];
  /**
   * Quincy techniques selected for this preset's attack. Effects are resolved
   * by the same code-backed mechanic registry as a normal attack roll.
   */
  quincyTechniqueIds?: string[];
  orderIndex: number;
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
  /** Additive personal ability folders scoped strictly to this sheet. */
  abilityFolders?: BleachWtmAbilityFolder[];
  effects: BleachWtmSpecialEffect[];
  /** User-defined counters in the Special Effects bar. */
  customCounters?: BleachWtmCustomCounter[];
  /** Additive field; older sheets simply omit it. */
  presets?: BleachWtmRollPreset[];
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
    abilityFolders: [],
    effects: [],
    presets: [],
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
    const crop = parseImageCrop(entry.crop);
    images.push({ id, assetId, ...(crop ? { crop } : {}) });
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

function parseLinkedIds(raw: unknown, selfId: string): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    const id = shortId(value);
    if (!id || id === selfId || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    if (result.length >= BLEACH_WTM_LIMITS.maxLinkedAbilities) break;
  }
  return result;
}

function parsePresetSelection(raw: unknown): BleachStatRef[] {
  if (!Array.isArray(raw) || raw.length !== 2) return [];
  const result: BleachStatRef[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry)) return [];
    const kind = entry.kind === 'attribute' || entry.kind === 'skill' ? entry.kind : null;
    if (!kind || typeof entry.key !== 'string') return [];
    const key = entry.key;
    if (kind === 'attribute' ? !isBleachWtmAttributeKey(key) : !isBleachWtmSkillKey(key)) return [];
    const unique = `${kind}:${key}`;
    if (seen.has(unique)) return [];
    seen.add(unique);
    result.push({ kind, key });
  }
  return result;
}

function parsePresetAbilityIds(entry: Record<string, unknown>): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(entry.abilityIds)) {
    for (const value of entry.abilityIds) {
      const id = shortId(value);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      result.push(id);
    }
  }
  if (!result.length) {
    const legacyId = shortId(entry.abilityId);
    if (legacyId) result.push(legacyId);
  }
  return result;
}

function parseQuincyTechniqueIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    const id = shortId(value);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

function parsePresetOptions(raw: unknown): BleachWtmRollPresetOptions {
  const options = isRecord(raw) ? raw : {};
  return {
    diceModifier: clampInt(options.diceModifier, 0, -BLEACH_DICE_MODIFIER_LIMIT, BLEACH_DICE_MODIFIER_LIMIT),
    attackDamageModifier: clampInt(
      options.attackDamageModifier,
      0,
      BLEACH_WTM_LIMITS.modifierMin,
      BLEACH_WTM_LIMITS.modifierMax,
    ),
    hadoEnabled: options.hadoEnabled === true,
    hadoDamage: clampInt(options.hadoDamage, 0, BLEACH_WTM_LIMITS.modifierMin, BLEACH_WTM_LIMITS.modifierMax),
    heiligPfeil: clampInt(options.heiligPfeil, 0, 0, BLEACH_WTM_LIMITS.statMax),
  };
}

function parseCustomCounters(raw: unknown): BleachWtmCustomCounter[] {
  if (!Array.isArray(raw)) return [];
  const list: BleachWtmCustomCounter[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const id = shortId(entry.id);
    if (!id || seen.has(id)) continue;
    const name = str(entry.name, BLEACH_WTM_LIMITS.effectName).trim();
    if (!name) continue;
    const rawMax = entry.max;
    const max = rawMax === null || rawMax === undefined
      ? null
      : clampInt(rawMax, 1, 1, BLEACH_WTM_LIMITS.statMax);
    const current = max === null
      ? clampInt(entry.current, 0, 0, BLEACH_WTM_LIMITS.statMax)
      : clampInt(entry.current, 0, 0, max);
    seen.add(id);
    list.push({ id, name, current, max });
    if (list.length >= BLEACH_WTM_LIMITS.maxEffects) break;
  }
  return list;
}

function parsePresetCustomCounterCosts(raw: unknown): BleachWtmPresetCustomCounterCost[] {
  if (!Array.isArray(raw)) return [];
  const merged = new Map<string, number>();
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const counterId = shortId(entry.counterId);
    if (!counterId) continue;
    const amount = clampInt(entry.amount, 0, 0, BLEACH_WTM_LIMITS.statMax);
    if (amount < 1) continue;
    const next = Math.min(BLEACH_WTM_LIMITS.statMax, (merged.get(counterId) ?? 0) + amount);
    merged.set(counterId, next);
  }
  return [...merged].map(([counterId, amount]) => ({ counterId, amount }));
}

function parsePresetEffectCosts(raw: unknown): BleachWtmPresetEffectCost[] {
  if (!Array.isArray(raw)) return [];
  const merged = new Map<BleachWtmEffectCostResource, number>();
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    if (!isBleachWtmEffectCostResource(entry.resource)) continue;
    const amount = clampInt(entry.amount, 0, 0, BLEACH_WTM_LIMITS.statMax);
    if (amount < 1) continue;
    // Two rows may only appear in hand-edited data; merge them so a preset
    // never spends the same counter twice while bypassing validation.
    const next = Math.min(BLEACH_WTM_LIMITS.statMax, (merged.get(entry.resource) ?? 0) + amount);
    merged.set(entry.resource, next);
  }
  return [...merged].map(([resource, amount]) => ({ resource, amount }));
}

function parsePresets(raw: unknown): BleachWtmRollPreset[] {
  if (!Array.isArray(raw)) return [];
  const list: BleachWtmRollPreset[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    if (!isRecord(entry)) continue;
    const id = shortId(entry.id);
    if (!id || seen.has(id)) continue;
    const selection = parsePresetSelection(entry.selection);
    if (selection.length !== 2) continue;
    const rollType = entry.rollType === 'attack'
      ? 'attack'
      : entry.rollType === 'check' ? 'check' : null;
    if (!rollType) continue;
    const abilityIds = parsePresetAbilityIds(entry);
    const effectCosts = parsePresetEffectCosts(entry.effectCosts);
    const customCounterCosts = parsePresetCustomCounterCosts(entry.customCounterCosts);
    const quincyTechniqueIds = rollType === 'attack' ? parseQuincyTechniqueIds(entry.quincyTechniqueIds) : [];
    seen.add(id);
    list.push({
      id,
      name: str(entry.name, BLEACH_WTM_LIMITS.presetName),
      abilityIds,
      abilityId: abilityIds[0] ?? null,
      mode: 'components',
      selection,
      rollType,
      options: parsePresetOptions(entry.options),
      reiatsuCost: clampInt(entry.reiatsuCost, 0, 0, BLEACH_WTM_LIMITS.statMax),
      ...(effectCosts.length ? { effectCosts } : {}),
      ...(customCounterCosts.length ? { customCounterCosts } : {}),
      ...(quincyTechniqueIds.length ? { quincyTechniqueIds } : {}),
      orderIndex: clampInt(entry.orderIndex, index, 0, 1_000_000),
    });
    if (list.length >= BLEACH_WTM_LIMITS.maxPresets) break;
  }
  return list;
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

function parseAbilityFolders(raw: unknown): BleachWtmAbilityFolder[] {
  if (!Array.isArray(raw)) return [];
  const list: BleachWtmAbilityFolder[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    if (!isRecord(entry)) continue;
    const id = shortId(entry.id);
    if (!id || seen.has(id)) continue;
    const name = str(entry.name, BLEACH_WTM_ABILITY_FOLDER_NAME_LIMIT).trim();
    if (!name) continue;
    seen.add(id);
    list.push({
      id,
      name,
      orderIndex: clampInt(entry.orderIndex, index, 0, 1_000_000),
    });
    if (list.length >= BLEACH_WTM_ABILITY_FOLDERS_MAX) break;
  }
  return list.sort((left, right) => left.orderIndex - right.orderIndex || left.id.localeCompare(right.id));
}

function parseAbilityTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    if (typeof value !== 'string') continue;
    const tag = value.trim();
    if (!tag || tag.length > BLEACH_ABILITY_TAG_LENGTH) continue;
    if (tag.toLocaleLowerCase() === 'игромехан') continue;
    const unique = tag.toLowerCase();
    if (seen.has(unique)) continue;
    seen.add(unique);
    result.push(tag);
    if (result.length >= BLEACH_ABILITY_TAGS_MAX) break;
  }
  return result;
}

function parseReiatsuCostNote(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const note = raw.trim();
  if (!note || note.length > BLEACH_ABILITY_REIATSU_NOTE_LENGTH) return null;
  return note;
}

function parseAbilities(raw: unknown, validFolderIds?: ReadonlySet<string>): BleachWtmAbility[] {
  if (!Array.isArray(raw)) return [];
  const list: BleachWtmAbility[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    if (!isRecord(entry)) continue;
    const id = shortId(entry.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const tier = isBleachCatalogTier(entry.tier) ? entry.tier : null;
    const linkedAbilityIds = parseLinkedIds(entry.linkedAbilityIds, id);
    const rawFolderId = shortId(entry.folderId);
    const folderId = rawFolderId && (!validFolderIds || validFolderIds.has(rawFolderId)) ? rawFolderId : null;
    const tags = parseAbilityTags(entry.tags);
    const reiatsuCostNote = parseReiatsuCostNote(entry.reiatsuCostNote);
    list.push({
      id,
      name: str(entry.name, BLEACH_WTM_LIMITS.abilityName),
      description: str(entry.description, BLEACH_WTM_LIMITS.abilityDescription),
      imageAssetId: shortId(entry.imageAssetId),
      catalogPresetId: shortId(entry.catalogPresetId),
      tier,
      orderIndex: clampInt(entry.orderIndex, index, 0, 1_000_000),
      mechanicId: isBleachWtmMechanicId(entry.mechanicId) ? entry.mechanicId : null,
      tags,
      ...(reiatsuCostNote ? { reiatsuCostNote } : {}),
      ...(linkedAbilityIds ? { linkedAbilityIds } : {}),
      ...(folderId ? { folderId } : {}),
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
  const abilityFolders = parseAbilityFolders(value.abilityFolders);
  const validFolderIds = new Set(abilityFolders.map((folder) => folder.id));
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
    abilities: parseAbilities(value.abilities, validFolderIds),
    abilityFolders,
    effects: parseEffects(value.effects),
    customCounters: parseCustomCounters(value.customCounters),
    presets: parsePresets(value.presets),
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
    abilityFolders: [],
    effects: v3.effects.map((entry) => ({ ...entry })),
    presets: [],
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

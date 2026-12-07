import type { BleachCatalogEntry, BleachCatalogScope, BleachCatalogSectionId, BleachCatalogTier } from '../../../shared/bleach-catalog.js';
import { BLEACH_WTM_LIMITS } from './schema-1.2.0.js';

/**
 * Stable identifiers for every code-backed Bleach-WTM mechanic.
 *
 * Mechanics are resolved exclusively by these ids. Displayed names,
 * descriptions and images can be edited on a sheet copy without changing the
 * active effect.
 */
export const BLEACH_WTM_MECHANIC_IDS = {
  chadMightyPhysique: 'chad_mighty_physique',
  chadRevancha: 'chad_revancha',
  chadTransformedArm: 'chad_transformed_arm',
  ichigoZanpakuto: 'ichigo_zanpakuto',
  ichigoFuriousFighter: 'ichigo_furious_fighter',
  hado: 'hado_application',
  inoueDragonPrincess: 'inoue_dragon_princess',
  inoueFirstTransformation: 'inoue_first_transformation',
  inoueSecondTransformation: 'inoue_second_transformation',
  ishidaHeiligBogen: 'ishida_heilig_bogen',
  ishidaGinto: 'ishida_ginto',
  hollowHierro: 'hollow_hierro',
} as const;

export type BleachWtmMechanicId = (typeof BLEACH_WTM_MECHANIC_IDS)[keyof typeof BLEACH_WTM_MECHANIC_IDS];

export interface BleachWtmMechanicDefinition {
  id: BleachWtmMechanicId;
  name: string;
  description: string;
  scope: BleachCatalogScope;
  section: BleachCatalogSectionId;
  tier: BleachCatalogTier | null;
  orderIndex: number;
}

export const BLEACH_WTM_MECHANIC_CATALOG_ENTRY_PREFIX = 'bleach-mechanic:';

export const BLEACH_WTM_MECHANIC_DEFINITIONS: readonly BleachWtmMechanicDefinition[] = [
  {
    id: BLEACH_WTM_MECHANIC_IDS.chadMightyPhysique,
    name: 'Могучее телосложение',
    description: 'Садо всегда был невероятно развит физически, так что он имеет +5 к здоровью.',
    scope: 'player',
    section: 'personal_chad',
    tier: 0,
    orderIndex: 100,
  },
  {
    id: BLEACH_WTM_MECHANIC_IDS.chadRevancha,
    name: 'Revancha',
    description: 'Реванш, постепенно заполняемый источник энергии для способностей Чада, используемый вместе с Реяцу. Максимальное количество зарядов Revancha всегда равно вашему максимальному значению Реяцу. В начале боя у вас всегда 0 Revancha.',
    scope: 'player',
    section: 'personal_chad',
    tier: 0,
    orderIndex: 101,
  },
  {
    id: BLEACH_WTM_MECHANIC_IDS.chadTransformedArm,
    name: 'Трансформированная рука',
    description: 'Правая рука Чада покрывается похожей на жидкость Реяцу, которая затем затвердевает, создавая защитную оболочку и средство для атаки. Правая рука позволяет Чаду блокировать урон, поглощая как кинетическую энергию, так и Реяцу идущую следом, а затем выпускать её. Правая рука Чада считается оружием с уроном 1, однако для блока её урон считается на 1 выше. Когда Чад блокирует, весь заблокированный им урон превращается в заряды Revancha.',
    scope: 'player',
    section: 'personal_chad',
    tier: 0,
    orderIndex: 102,
  },
  {
    id: BLEACH_WTM_MECHANIC_IDS.hollowHierro,
    name: 'Иерро',
    description: 'Арранкарам свойственна невероятная прочность, отчего весь получаемый ими урон понижается на 1.',
    scope: 'npc',
    section: 'npc_hollow',
    tier: null,
    orderIndex: 100,
  },
  {
    id: BLEACH_WTM_MECHANIC_IDS.ichigoZanpakuto,
    name: 'Обладатель огромного Занпакто',
    description: 'Занпакто Ичиго пока и не имеет имени, но уже представляет собой грозное оружие, длиной с целого Ичиго. Базовый урон Занпакто Ичиго — 2.',
    scope: 'player',
    section: 'personal_ichigo',
    tier: 0,
    orderIndex: 103,
  },
  {
    id: BLEACH_WTM_MECHANIC_IDS.ichigoFuriousFighter,
    name: 'Неистовый боец',
    description: 'Ичиго получает ручной счётчик комбо от 0 до 4. В начале боя счётчик сбрасывается до 0.',
    scope: 'player',
    section: 'personal_ichigo',
    tier: 0,
    orderIndex: 104,
  },
  {
    id: BLEACH_WTM_MECHANIC_IDS.hado,
    name: 'Применение Хадо',
    description: 'Особые знания Шинигами позволяют применять заклинания, чья суть вписана в мироустройство.',
    scope: 'player',
    section: 'kido_hado',
    tier: null,
    orderIndex: 105,
  },
  {
    id: BLEACH_WTM_MECHANIC_IDS.inoueDragonPrincess,
    name: 'Принцесса-дракон',
    description: 'Сила, пробудившаяся в Орихимэ, желание быть сильной и помогать своим друзьям обрели образ дракона. Используя передачу пламени, на теле Орихимэ появляются чешуйки дракона.',
    scope: 'player',
    section: 'personal_inoue',
    tier: 0,
    orderIndex: 106,
  },
  {
    id: BLEACH_WTM_MECHANIC_IDS.inoueFirstTransformation,
    name: 'Первая трансформация',
    description: 'Поглощая крупицу накопившейся в ней энергии, Орихимэ пробуждает драконью силу внутри себя. Её руки до локтя, шея и голени покрываются бирюзовой чешуёй, а нежные пальцы становятся острыми когтями.\n\nПолным действием совершите превращение: ваш максимум Реяцу увеличивается на 5, после чего вы восстанавливаете 10 Реяцу. Чешуя на ваших руках позволяет вам лучше защищаться: вы получаете бонус +1 к блоку, а также можете совершать рукопашную атаку с уроном 1.',
    scope: 'player',
    section: 'personal_inoue',
    tier: 1,
    orderIndex: 107,
  },
  {
    id: BLEACH_WTM_MECHANIC_IDS.inoueSecondTransformation,
    name: 'Вторая трансформация',
    description: 'Из висков Орихимэ вырывается пара рогов, направленных вверх. Полным действием совершите превращение: максимум Реяцу увеличивается на 5 и восстанавливается 10 Реяцу.',
    scope: 'player',
    section: 'personal_inoue',
    tier: 1,
    orderIndex: 108,
  },
  {
    id: BLEACH_WTM_MECHANIC_IDS.ishidaHeiligBogen,
    name: 'Heilig Bogen',
    description: 'Священный лук квинси. Heilig Pfeil позволяет временно увеличить урон атаки ценой Реяцу.',
    scope: 'player',
    section: 'personal_ishida',
    tier: 0,
    orderIndex: 109,
  },
  {
    id: BLEACH_WTM_MECHANIC_IDS.ishidaGinto,
    name: 'Гинто',
    description: 'Ручной счётчик заполнения тонких трубок из Рейши. Значение изменяется только вручную и сохраняется между боями.',
    scope: 'player',
    section: 'personal_ishida',
    tier: 0,
    orderIndex: 110,
  },
] as const;

const MECHANIC_IDS = new Set<string>(BLEACH_WTM_MECHANIC_DEFINITIONS.map((definition) => definition.id));

export function isBleachWtmMechanicId(value: unknown): value is BleachWtmMechanicId {
  return typeof value === 'string' && MECHANIC_IDS.has(value);
}

export function bleachWtmMechanicDefinition(id: unknown): BleachWtmMechanicDefinition | undefined {
  return BLEACH_WTM_MECHANIC_DEFINITIONS.find((definition) => definition.id === id);
}

/** Structural shape shared by sheet abilities and catalog entries. */
interface MechanicCarrier {
  mechanicId?: string | null;
}

export function bleachWtmHasMechanic(
  carriers: readonly MechanicCarrier[],
  id: BleachWtmMechanicId,
): boolean {
  return carriers.some((carrier) => carrier.mechanicId === id);
}

/**
 * Declarative source of truth for optional roll-menu entries. Both the normal
 * attack menu and the preset editor read availability and field metadata from
 * here; the server re-checks the same mechanic ids before every roll.
 */
export interface BleachWtmRollOptionToggleField {
  key: 'hadoEnabled';
  label: string;
  kind: 'toggle';
  defaultValue: boolean;
}

export interface BleachWtmRollOptionNumberField {
  key: 'hadoDamage' | 'heiligPfeil';
  label: string;
  kind: 'integer';
  min: number;
  max: number;
  defaultValue: number;
  enabledBy?: 'hadoEnabled';
  maxFromSkill?: 'reiatsuControl';
  hint?: string;
}

export type BleachWtmRollOptionField =
  | BleachWtmRollOptionToggleField
  | BleachWtmRollOptionNumberField;

export interface BleachWtmRollOptionDefinition {
  id: 'hado' | 'heiligPfeil';
  label: string;
  /** Only attack rolls expose these mechanics today. */
  context: 'attack';
  mechanicId: BleachWtmMechanicId;
  fields: readonly BleachWtmRollOptionField[];
}

export const BLEACH_WTM_ROLL_OPTION_DEFINITIONS: readonly BleachWtmRollOptionDefinition[] = [
  {
    id: 'hado',
    label: 'Хадо',
    context: 'attack',
    mechanicId: BLEACH_WTM_MECHANIC_IDS.hado,
    fields: [
      { key: 'hadoEnabled', label: 'Хадо', kind: 'toggle', defaultValue: false },
      {
        key: 'hadoDamage',
        label: 'Урон Хадо',
        kind: 'integer',
        min: BLEACH_WTM_LIMITS.modifierMin,
        max: BLEACH_WTM_LIMITS.modifierMax,
        defaultValue: 0,
        enabledBy: 'hadoEnabled',
      },
    ],
  },
  {
    id: 'heiligPfeil',
    label: 'Heilig Pfeil',
    context: 'attack',
    mechanicId: BLEACH_WTM_MECHANIC_IDS.ishidaHeiligBogen,
    fields: [
      {
        key: 'heiligPfeil',
        label: 'Heilig Pfeil',
        kind: 'integer',
        min: 0,
        max: BLEACH_WTM_LIMITS.statMax,
        defaultValue: 0,
        maxFromSkill: 'reiatsuControl',
        hint: 'Расход Реяцу. Не больше Контроля Реяцу и текущего запаса Реяцу.',
      },
    ],
  },
];

export function bleachWtmRollOptions(
  carriers: readonly MechanicCarrier[],
): BleachWtmRollOptionDefinition[] {
  return BLEACH_WTM_ROLL_OPTION_DEFINITIONS.filter((definition) =>
    bleachWtmHasMechanic(carriers, definition.mechanicId));
}

/** Backwards-compatible named availability used by the existing attack menu. */
export function bleachWtmRollOptionAvailability(carriers: readonly MechanicCarrier[]): {
  hado: boolean;
  heiligPfeil: boolean;
} {
  const available = bleachWtmRollOptions(carriers);
  return {
    hado: available.some((definition) => definition.id === 'hado'),
    heiligPfeil: available.some((definition) => definition.id === 'heiligPfeil'),
  };
}

export function bleachWtmActiveMechanicIds(carriers: readonly MechanicCarrier[]): BleachWtmMechanicId[] {
  const result: BleachWtmMechanicId[] = [];
  const seen = new Set<string>();
  for (const carrier of carriers) {
    if (!isBleachWtmMechanicId(carrier.mechanicId) || seen.has(carrier.mechanicId)) continue;
    seen.add(carrier.mechanicId);
    result.push(carrier.mechanicId);
  }
  return result;
}

export function bleachWtmMechanicCatalogEntryId(id: BleachWtmMechanicId): string {
  return `${BLEACH_WTM_MECHANIC_CATALOG_ENTRY_PREFIX}${id}`;
}

export function bleachWtmMechanicIdFromCatalogEntryId(value: string): BleachWtmMechanicId | null {
  if (!value.startsWith(BLEACH_WTM_MECHANIC_CATALOG_ENTRY_PREFIX)) return null;
  const id = value.slice(BLEACH_WTM_MECHANIC_CATALOG_ENTRY_PREFIX.length);
  return isBleachWtmMechanicId(id) ? id : null;
}

/** Catalog rows for registered mechanics; these are never stored as presets. */
export function bleachWtmMechanicCatalogEntries(): BleachCatalogEntry[] {
  return BLEACH_WTM_MECHANIC_DEFINITIONS.map((definition) => ({
    id: bleachWtmMechanicCatalogEntryId(definition.id),
    scope: definition.scope,
    tab: definition.scope === 'player' ? 'personal' : 'races',
    section: definition.section,
    categoryId: null,
    tier: definition.tier,
    orderIndex: definition.orderIndex,
    name: definition.name,
    description: definition.description,
    imageAssetId: null,
    mechanicId: definition.id,
  }));
}

/* ---------- Effect registry ---------- */

/**
 * Explicit mechanic event surface. Every event receives the currently active
 * mechanic ids and returns only the delta of that event, so callers keep the
 * base formula, the manual situational modifiers and the ability effects as
 * three independent sources.
 */
export const BLEACH_WTM_MECHANIC_EVENTS = [
  'deriveStats',
  'prepareAttack',
  'prepareBlock',
  'finalizeIncomingDamage',
  'onBlockDamageAbsorbed',
  'onEncounterStart',
] as const;

export type BleachWtmMechanicEvent = (typeof BLEACH_WTM_MECHANIC_EVENTS)[number];

export interface BleachWtmDamageResult {
  damage: number;
  reduced: number;
}

/** deriveStats: flat maximum-health bonus. Never changes current HP. */
export function bleachWtmDeriveStatEffects(carriers: readonly MechanicCarrier[]): { hpBonus: number } {
  return {
    hpBonus: bleachWtmHasMechanic(carriers, BLEACH_WTM_MECHANIC_IDS.chadMightyPhysique) ? 5 : 0,
  };
}

/**
 * prepareAttack: additive weapon-damage bonus. The transformed arm adds +1 to
 * the ordinary Strength-based weapon formula; it never replaces that formula.
 */
export function bleachWtmPrepareAttack(carriers: readonly MechanicCarrier[]): number {
  let bonus = 0;
  if (bleachWtmHasMechanic(carriers, BLEACH_WTM_MECHANIC_IDS.chadTransformedArm)) bonus += 1;
  if (bleachWtmHasMechanic(carriers, BLEACH_WTM_MECHANIC_IDS.ichigoZanpakuto)) bonus += 2;
  return bonus;
}

/**
 * prepareBlock: additive block-dice bonus. This is a separate source from the
 * weapon-damage bonus above and applies only while preparing a block.
 */
export function bleachWtmPrepareBlock(carriers: readonly MechanicCarrier[]): number {
  return bleachWtmHasMechanic(carriers, BLEACH_WTM_MECHANIC_IDS.chadTransformedArm) ? 1 : 0;
}

/** finalizeIncomingDamage: Hierro reduces already-final damage by exactly 1. */
export function bleachWtmFinalizeIncomingDamage(
  carriers: readonly MechanicCarrier[],
  damage: number,
): BleachWtmDamageResult {
  if (!bleachWtmHasMechanic(carriers, BLEACH_WTM_MECHANIC_IDS.hollowHierro)) {
    return { damage, reduced: 0 };
  }
  const next = Math.max(0, damage - 1);
  return { damage: next, reduced: damage - next };
}

/**
 * onBlockDamageAbsorbed: with Revancha present, the pre-reduction blocked
 * damage becomes charges. The caller clamps the total to max Reiatsu.
 */
export function bleachWtmBlockDamageAbsorbed(
  carriers: readonly MechanicCarrier[],
  attackDamage: number,
  receivedDamage: number,
): number {
  if (!bleachWtmHasMechanic(carriers, BLEACH_WTM_MECHANIC_IDS.chadRevancha)) return 0;
  return Math.max(0, attackDamage - receivedDamage);
}

/** onEncounterStart: a new encounter always starts with zero Revancha. */
export function bleachWtmOnEncounterStart(carriers: readonly MechanicCarrier[]): number {
  return bleachWtmHasMechanic(carriers, BLEACH_WTM_MECHANIC_IDS.chadRevancha) ? 0 : 0;
}

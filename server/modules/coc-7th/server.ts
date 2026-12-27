import { randomUUID } from 'node:crypto';
import type {
  CocAttackDetails,
  CocCheckDetails,
  CocDamageRollDetails,
  CocMadnessDetails,
  CocMadnessManiaDetails,
  CocMadnessPhobiaDetails,
  CocMadnessPsychosomaticDetails,
  CocMadnessSummaryDetails,
  CocMadnessSummaryHealthDetails,
  CocMadnessSummaryLuckDetails,
  CocMadnessSummaryPlacement,
  CocRollDetails,
  CocSanityDamageDetails,
  DiceRollEntry,
  InitiativeEntry,
  RoomInitiative,
  SheetCharacteristicKey,
  SheetReferenceSnapshot,
} from '../../../src/shared/board.js';
import { BoardCommandError, SYSTEM_MISMATCH } from '../../board.js';
import type {
  SystemInitiativeCommandContext,
  SystemInitiativeSyncContext,
  SystemRoomMigrationContext,
  SystemRoomMigrationReport,
  SystemRoomVerificationContext,
  SystemRollContext,
  SystemServerModule,
  SystemSheetChanges,
  SystemSheetCommandContext,
} from '../../system-contract.js';
import {
  COC_CHECK_DIFFICULTY_MAX,
  COC_CHECK_DIFFICULTY_MIN,
  COC_DIFFICULTY_MAX,
  COC_DIFFICULTY_MIN,
  COC_MODIFIER_MAX,
  COC_MODIFIER_MIN,
  COC_ROLL_SIDES,
  isCocModifier,
  rollCocCheck,
  type CocModifier,
} from '../../../src/modules/system/coc-7th/roll.js';
import {
  isCocCheckKind,
  resolveCocCheck,
  type CocResolvedCheck,
} from '../../../src/modules/system/coc-7th/checks.js';
import {
  COC_7TH_SHEET_SCHEMA_VERSION,
} from '../../../src/modules/system/coc-7th/module.js';
import {
  COC_CHARACTERISTIC_KEYS,
  COC_CONDITION_KEYS,
  COC_CUSTOM_SKILL_LIMIT,
  COC_CUSTOM_SKILL_NAME_MAX,
  COC_GEAR_SPENDING_LEVEL_MAX,
  COC_GEAR_TEXT_MAX,
  COC_IMPORTANT_ITEM_LIMIT,
  COC_IMPORTANT_ITEM_NAME_MAX,
  COC_IMPORTANT_ITEM_SUMMARY_MAX,
  COC_IMPORTANT_ITEM_TEXT_MAX,
  COC_NOTES_TEXT_MAX,
  COC_CHANGE_LIMIT,
  COC_CHANGE_NAME_MAX,
  COC_CHANGE_SUMMARY_MAX,
  COC_CHANGE_TEXT_MAX,
  COC_QUICK_ACCESS_LIMIT,
  COC_SKILL_KEYS,
  COC_SKILL_LABELS,
  COC_SPELL_COST_MAX,
  COC_SPELL_LIMIT,
  COC_SPELL_NAME_MAX,
  COC_SPELL_SUMMARY_MAX,
  COC_SPELL_TEXT_MAX,
  COC_WEAPON_DAMAGE_MAX,
  COC_WEAPON_LIMIT,
  COC_WEAPON_MALFUNCTION_MAX,
  COC_WEAPON_NAME_MAX,
  COC_WEAPON_RANGE_MAX,
  COC_WEAPON_RATE_MAX,
  COC_WEAPON_SPECIAL_MAX,
  COC_WEAPON_SUBTYPE_MAX,
  COC_WEAPON_SUMMARY_MAX,
  COC_WEAPON_TEXT_MAX,
  Coc7thSheetSchemaError,
  defaultCoc7thSheetData,
  isCurrentCoc7thSheetData,
  parseCoc7thSheetData,
  type Coc7thSheetData,
  type CocConditionKey,
  type CocCustomSkill,
  type CocDamageBonusMode,
  type CocQuickAccessEntry,
  type CocSkillRefKind,
  type CocSpell,
  type CocWeapon,
  type CocWeaponKind,
} from '../../../src/modules/system/coc-7th/schema.js';
import {
  COC_SANITY_DAMAGE_BONUS_MAX,
  COC_SANITY_DAMAGE_COUNT_MAX,
  COC_SANITY_DAMAGE_SIDES,
  COC_SANITY_DAMAGE_VALUE_MAX,
  cocDamageGroupsTotal,
  cocSanityDamageFormula,
  parseCocDamageFormula,
  rollCocDamageGroups,
} from '../../../src/modules/system/coc-7th/damage.js';
import { cocApplyDamageBonusMode, cocDamageBonus, cocSanityMax } from '../../../src/modules/system/coc-7th/derived.js';
import {
  COC_MADNESS_MANIAS_COUNT,
  COC_MADNESS_PHOBIAS_COUNT,
  COC_MADNESS_SIDES,
  cocMadnessEffect,
  cocMania,
  cocPhobia,
} from '../../../src/modules/system/coc-7th/madness.js';
import { COC_MADNESS_SUMMARY_SIDES, cocMadnessSummaryEffect } from '../../../src/modules/system/coc-7th/summary.js';

const SYSTEM_ID = 'coc-7th';
const SYSTEM_VERSION = '1.0.0';
const FIELD_COMMAND = 'sheet:coc:field';
const REFERENCE_COMMAND = 'sheet:coc:reference';
const ATTACK_COMMAND = 'dice:coc:attack';
const SANITY_DAMAGE_COMMAND = 'dice:coc:sanity-damage';
const SANITY_DAMAGE_ALIASES = new Set([SANITY_DAMAGE_COMMAND, 'dice:coc:sanity']);
const MADNESS_COMMAND = 'dice:coc:madness';
const MADNESS_RESOLVE_COMMAND = 'dice:coc:madness-resolve';
const MADNESS_SUMMARY_COMMAND = 'dice:coc:madness-summary';
const MADNESS_SUMMARY_RESOLVE_COMMAND = 'dice:coc:madness-summary-resolve';
const MAX_VALUE = 9999;
const UNARMED_SKILL_KEY = 'fighting_brawl';
const UNARMED_DAMAGE = '1d3';
const UNARMED_NAME = 'Безоружен';
const INITIATIVE_TOP_SKILL_KEYS = ['fighting_brawl', 'firearms_handgun', 'firearms_rifle_shotgun'] as const;
const FIREARM_READY_BONUS = 50;

const WEAPON_FIELD_KEYS = new Set([
  'name', 'kind', 'skillKind', 'skillKey', 'damage', 'summary', 'description',
  'imageAssetId', 'special', 'dbMode', 'subtype', 'range', 'rateOfFire',
  'ammoCurrent', 'ammoMax', 'malfunction',
]);

const SPELL_FIELD_KEYS = new Set(['name', 'cost', 'summary', 'description', 'imageAssetId']);

const IMPORTANT_ITEM_FIELD_KEYS = new Set(['name', 'summary', 'description', 'imageAssetId']);
const CHANGE_FIELD_KEYS = new Set(['name', 'summary', 'description', 'imageAssetId']);

const NUMERIC_PATHS = new Set<string>([
  ...COC_CHARACTERISTIC_KEYS.map((key) => `characteristics.${key}`),
  ...COC_SKILL_KEYS.map((key) => `skills.${key}`),
  'health.current',
  'magic.current',
  'luck',
  'sanity.current',
  'baseSanity',
  'madness.current',
  'age',
  'cash',
]);

const TEXT_PATHS = new Set<string>(['madness.summary', 'state', 'spendingLevel']);

const GEAR_TEXT_LABELS: Record<string, string> = {
  assets: 'Активы',
  equipment: 'Снаряжение',
  property: 'Имущество',
};

const NOTES_TEXT_LABELS: Record<string, string> = {
  notesLeft: 'Заметка 1',
  notesRight: 'Заметка 2',
};

const CONDITION_PATHS = new Set<string>(
  COC_CONDITION_KEYS.map((key) => `conditions.${key}`),
);

const SKILL_MARK_PATHS = new Set<string>(
  COC_SKILL_KEYS.map((key) => `skillMarks.${key}`),
);

const DERIVED_RESOURCE_PATHS: Record<string, string> = {
  'health.max': 'Максимум очков здоровья рассчитывается автоматически по Телосложению и Выносливости.',
  'magic.max': 'Максимум очков магии рассчитывается автоматически по Мощи.',
  'sanity.max': 'Максимум рассудка рассчитывается автоматически: 99 − значение навыка «Мифы Ктулху».',
};

function readSheetData(sheetSystemData: unknown): Coc7thSheetData {
  try {
    return parseCoc7thSheetData(sheetSystemData);
  } catch (error) {
    throw new BoardCommandError(
      error instanceof Coc7thSheetSchemaError
        ? error.message
        : 'Данные листа CoC-7th повреждены.',
    );
  }
}

function numericValue(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > MAX_VALUE) {
    throw new BoardCommandError(`Значение должно быть целым числом от 0 до ${MAX_VALUE} или пустым.`);
  }
  return value;
}

function textValue(value: unknown): string {
  if (value === null) return '';
  if (typeof value !== 'string' || value.length > 240) {
    throw new BoardCommandError('Текст должен быть строкой не длиннее 240 символов.');
  }
  return value;
}

function booleanValue(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw new BoardCommandError('Состояние должно быть переключателем true или false.');
  }
  return value;
}

function customSkillName(value: unknown): string {
  if (typeof value !== 'string' || value.length > COC_CUSTOM_SKILL_NAME_MAX) {
    throw new BoardCommandError(`Название навыка должно быть строкой не длиннее ${COC_CUSTOM_SKILL_NAME_MAX} символов.`);
  }
  return value;
}

function customSkillIndex(data: Coc7thSheetData, id: string): number {
  const index = data.customSkills.findIndex((skill) => skill.id === id);
  if (index < 0) throw new BoardCommandError('Пользовательский навык не найден.');
  return index;
}

function limitedText(value: unknown, label: string, maxLength: number, allowEmpty = true): string {
  if (typeof value !== 'string' || value.length > maxLength || (!allowEmpty && value.length === 0)) {
    throw new BoardCommandError(`${label}: допустимо ${allowEmpty ? 'до' : 'от 1 до'} ${maxLength} символов.`);
  }
  return value;
}

/** Optional sheet-gallery image: the same ACL as every other sheet asset. */
function optionalImageAssetId(
  value: unknown,
  store: SystemSheetCommandContext['store'],
  identity: SystemSheetCommandContext['identity'],
  label: string,
): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !value || value.length > 64) {
    throw new BoardCommandError(`${label}: выберите изображение.`);
  }
  if (!store.getAsset(value) || !store.canReadAsset(value, identity)) {
    throw new BoardCommandError(`${label}: изображение недоступно.`);
  }
  return value;
}

function weaponKindValue(value: unknown): CocWeaponKind {
  if (value === 'melee' || value === 'ranged') return value;
  throw new BoardCommandError('Тип оружия должен быть «Рукопашное» или «Стрелковое».');
}

function dbModeValue(value: unknown): CocDamageBonusMode {
  if (value === 'full' || value === 'half' || value === 'none') return value;
  throw new BoardCommandError('Бонус к урону должен быть «Полный», «Половинчатый» или «Не применяется».');
}

function skillRefKindValue(value: unknown): CocSkillRefKind {
  if (value === 'skill' || value === 'custom-skill') return value;
  throw new BoardCommandError('Навык оружия должен быть стандартным или пользовательским.');
}

function skillKeyExists(data: Coc7thSheetData, kind: CocSkillRefKind, key: string): boolean {
  if (!key) return true;
  if (kind === 'custom-skill') return data.customSkills.some((skill) => skill.id === key);
  return (COC_SKILL_KEYS as readonly string[]).includes(key);
}

function validateDamageFormula(value: string): void {
  if (!value.trim()) return;
  const parsed = parseCocDamageFormula(value);
  if (!parsed.ok) throw new BoardCommandError(`Формула урона: ${parsed.error}.`);
}

function weaponIndex(data: Coc7thSheetData, id: string): number {
  const index = data.weapons.findIndex((weapon) => weapon.id === id);
  if (index < 0) throw new BoardCommandError('Оружие не найдено.');
  return index;
}

function spellIndex(data: Coc7thSheetData, id: string): number {
  const index = data.spells.findIndex((spell) => spell.id === id);
  if (index < 0) throw new BoardCommandError('Заклинание не найдено.');
  return index;
}

function importantItemIndex(data: Coc7thSheetData, id: string): number {
  const index = data.importantItems.findIndex((item) => item.id === id);
  if (index < 0) throw new BoardCommandError('Важный предмет не найден.');
  return index;
}

function changeIndex(data: Coc7thSheetData, id: string): number {
  const index = data.changes.findIndex((entry) => entry.id === id);
  if (index < 0) throw new BoardCommandError('Изменение не найдено.');
  return index;
}

function quickAccessKey(entry: Pick<CocQuickAccessEntry, 'kind' | 'id'>): string {
  return `${entry.kind}:${entry.id}`;
}

function quickAccessTarget(
  data: Coc7thSheetData,
  kind: unknown,
  id: unknown,
): CocQuickAccessEntry {
  if (kind !== 'weapon' && kind !== 'spell') {
    throw new BoardCommandError('В быстрый доступ можно добавить только оружие или заклинание.');
  }
  if (typeof id !== 'string' || !id || id.length > 64) {
    throw new BoardCommandError('Не указан элемент быстрого доступа.');
  }
  const exists = kind === 'weapon'
    ? data.weapons.some((weapon) => weapon.id === id)
    : data.spells.some((spell) => spell.id === id);
  if (!exists) throw new BoardCommandError('Элемент быстрого доступа не найден на листе.');
  return { kind, id };
}

/**
 * Weapon rows use the same field command:
 * - `weapons.add` with an optional partial object creates one server-id row;
 * - `weapons.<id>.<field>` edits one validated property;
 * - `weapons.<id>.remove` deletes the row and every quick-access link to it.
 */
function setWeaponField(
  next: Coc7thSheetData,
  field: string,
  rawValue: unknown,
  store: SystemSheetCommandContext['store'],
  identity: SystemSheetCommandContext['identity'],
): boolean {
  if (field === 'weapons.add') {
    if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
      throw new BoardCommandError('Некорректные данные нового оружия.');
    }
    const source = rawValue as Record<string, unknown>;
    if (Object.keys(source).some((key) => !WEAPON_FIELD_KEYS.has(key))) {
      throw new BoardCommandError('Некорректные данные нового оружия.');
    }
    if (next.weapons.length >= COC_WEAPON_LIMIT) {
      throw new BoardCommandError(`Нельзя добавить больше ${COC_WEAPON_LIMIT} единиц оружия.`);
    }
    const damage = source.damage === undefined ? '' : limitedText(source.damage, 'Формула урона', COC_WEAPON_DAMAGE_MAX);
    validateDamageFormula(damage);
    next.weapons.push({
      id: randomUUID(),
      name: source.name === undefined ? '' : limitedText(source.name, 'Название оружия', COC_WEAPON_NAME_MAX),
      kind: source.kind === undefined ? 'melee' : weaponKindValue(source.kind),
      skillKind: source.skillKind === undefined ? 'skill' : skillRefKindValue(source.skillKind),
      skillKey: source.skillKey === undefined ? '' : limitedText(source.skillKey, 'Навык оружия', 64),
      damage,
      summary: source.summary === undefined ? '' : limitedText(source.summary, 'Краткое описание', COC_WEAPON_SUMMARY_MAX),
      description: source.description === undefined ? '' : limitedText(source.description, 'Описание оружия', COC_WEAPON_TEXT_MAX),
      imageAssetId: optionalImageAssetId(source.imageAssetId, store, identity, 'Изображение оружия'),
      special: source.special === undefined ? '' : limitedText(source.special, 'Особое', COC_WEAPON_SPECIAL_MAX),
      dbMode: source.dbMode === undefined ? 'full' : dbModeValue(source.dbMode),
      subtype: source.subtype === undefined ? '' : limitedText(source.subtype, 'Подтип оружия', COC_WEAPON_SUBTYPE_MAX),
      range: source.range === undefined ? '' : limitedText(source.range, 'Радиус', COC_WEAPON_RANGE_MAX),
      rateOfFire: source.rateOfFire === undefined ? '' : limitedText(source.rateOfFire, 'Темп', COC_WEAPON_RATE_MAX),
      ammoCurrent: source.ammoCurrent === undefined ? null : numericValue(source.ammoCurrent),
      ammoMax: source.ammoMax === undefined ? null : numericValue(source.ammoMax),
      malfunction: source.malfunction === undefined ? '' : limitedText(source.malfunction, 'Осечка', COC_WEAPON_MALFUNCTION_MAX),
    });
    const added = next.weapons[next.weapons.length - 1]!;
    if (added.ammoMax !== null && added.ammoCurrent !== null) {
      added.ammoCurrent = Math.min(added.ammoCurrent, added.ammoMax);
    }
    return true;
  }

  const match = /^weapons\.([A-Za-z0-9-]{1,64})\.([A-Za-z]+)$/.exec(field);
  if (!match) return false;
  const index = weaponIndex(next, match[1]!);
  const weapon = next.weapons[index]!;
  const action = match[2]!;
  if (!WEAPON_FIELD_KEYS.has(action) && action !== 'remove') {
    throw new BoardCommandError('Неизвестное поле оружия.');
  }
  if (action === 'remove') {
    next.weapons.splice(index, 1);
    next.quickAccess = next.quickAccess.filter((entry) => !(entry.kind === 'weapon' && entry.id === weapon.id));
    return true;
  }
  switch (action) {
    case 'name': weapon.name = limitedText(rawValue, 'Название оружия', COC_WEAPON_NAME_MAX); break;
    case 'kind': weapon.kind = weaponKindValue(rawValue); break;
    case 'skillKind':
      weapon.skillKind = skillRefKindValue(rawValue);
      if (!skillKeyExists(next, weapon.skillKind, weapon.skillKey)) weapon.skillKey = '';
      break;
    case 'skillKey': {
      const key = limitedText(rawValue, 'Навык оружия', 64);
      if (!skillKeyExists(next, weapon.skillKind, key)) {
        throw new BoardCommandError('Выбранный навык отсутствует на листе.');
      }
      weapon.skillKey = key;
      break;
    }
    case 'damage': {
      const damage = limitedText(rawValue, 'Формула урона', COC_WEAPON_DAMAGE_MAX);
      validateDamageFormula(damage);
      weapon.damage = damage;
      break;
    }
    case 'summary': weapon.summary = limitedText(rawValue, 'Краткое описание', COC_WEAPON_SUMMARY_MAX); break;
    case 'description': weapon.description = limitedText(rawValue, 'Описание оружия', COC_WEAPON_TEXT_MAX); break;
    case 'imageAssetId': weapon.imageAssetId = optionalImageAssetId(rawValue, store, identity, 'Изображение оружия'); break;
    case 'special': weapon.special = limitedText(rawValue, 'Особое', COC_WEAPON_SPECIAL_MAX); break;
    case 'dbMode': weapon.dbMode = dbModeValue(rawValue); break;
    case 'subtype': weapon.subtype = limitedText(rawValue, 'Подтип оружия', COC_WEAPON_SUBTYPE_MAX); break;
    case 'range': weapon.range = limitedText(rawValue, 'Радиус', COC_WEAPON_RANGE_MAX); break;
    case 'rateOfFire': weapon.rateOfFire = limitedText(rawValue, 'Темп', COC_WEAPON_RATE_MAX); break;
    case 'ammoCurrent': {
      const value = numericValue(rawValue);
      weapon.ammoCurrent = value !== null && weapon.ammoMax !== null
        ? Math.min(value, weapon.ammoMax)
        : value;
      break;
    }
    case 'ammoMax': {
      const value = numericValue(rawValue);
      weapon.ammoMax = value;
      if (value !== null && weapon.ammoCurrent !== null && weapon.ammoCurrent > value) {
        weapon.ammoCurrent = value;
      }
      break;
    }
    case 'malfunction': weapon.malfunction = limitedText(rawValue, 'Осечка', COC_WEAPON_MALFUNCTION_MAX); break;
    default: throw new BoardCommandError('Неизвестное поле оружия.');
  }
  return true;
}

/** Spells are simple editable cards with the same id/quick-access cleanup. */
function setSpellField(
  next: Coc7thSheetData,
  field: string,
  rawValue: unknown,
  store: SystemSheetCommandContext['store'],
  identity: SystemSheetCommandContext['identity'],
): boolean {
  if (field === 'spells.add') {
    if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
      throw new BoardCommandError('Некорректные данные нового заклинания.');
    }
    const source = rawValue as Record<string, unknown>;
    if (Object.keys(source).some((key) => !SPELL_FIELD_KEYS.has(key))) {
      throw new BoardCommandError('Некорректные данные нового заклинания.');
    }
    if (next.spells.length >= COC_SPELL_LIMIT) {
      throw new BoardCommandError(`Нельзя добавить больше ${COC_SPELL_LIMIT} заклинаний.`);
    }
    next.spells.push({
      id: randomUUID(),
      name: source.name === undefined ? '' : limitedText(source.name, 'Название заклинания', COC_SPELL_NAME_MAX),
      cost: source.cost === undefined ? '' : limitedText(source.cost, 'Цена', COC_SPELL_COST_MAX),
      summary: source.summary === undefined ? '' : limitedText(source.summary, 'Краткое описание', COC_SPELL_SUMMARY_MAX),
      description: source.description === undefined ? '' : limitedText(source.description, 'Описание заклинания', COC_SPELL_TEXT_MAX),
      imageAssetId: optionalImageAssetId(source.imageAssetId, store, identity, 'Изображение заклинания'),
    });
    return true;
  }

  const match = /^spells\.([A-Za-z0-9-]{1,64})\.([A-Za-z]+)$/.exec(field);
  if (!match) return false;
  const index = spellIndex(next, match[1]!);
  const spell = next.spells[index]!;
  const action = match[2]!;
  if (!SPELL_FIELD_KEYS.has(action) && action !== 'remove') {
    throw new BoardCommandError('Неизвестное поле заклинания.');
  }
  if (action === 'remove') {
    next.spells.splice(index, 1);
    next.quickAccess = next.quickAccess.filter((entry) => !(entry.kind === 'spell' && entry.id === spell.id));
    return true;
  }
  switch (action) {
    case 'name': spell.name = limitedText(rawValue, 'Название заклинания', COC_SPELL_NAME_MAX); break;
    case 'cost': spell.cost = limitedText(rawValue, 'Цена', COC_SPELL_COST_MAX); break;
    case 'summary': spell.summary = limitedText(rawValue, 'Краткое описание', COC_SPELL_SUMMARY_MAX); break;
    case 'description': spell.description = limitedText(rawValue, 'Описание заклинания', COC_SPELL_TEXT_MAX); break;
    case 'imageAssetId': spell.imageAssetId = optionalImageAssetId(rawValue, store, identity, 'Изображение заклинания'); break;
    default: throw new BoardCommandError('Неизвестное поле заклинания.');
  }
  return true;
}

/**
 * Important item cards use the same field command:
 * - `importantItems.add` with an optional partial object creates one row;
 * - `importantItems.<id>.<field>` edits one validated property;
 * - `importantItems.<id>.remove` deletes the row.
 */
function setImportantItemField(
  next: Coc7thSheetData,
  field: string,
  rawValue: unknown,
  store: SystemSheetCommandContext['store'],
  identity: SystemSheetCommandContext['identity'],
): boolean {
  if (field === 'importantItems.add') {
    if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
      throw new BoardCommandError('Некорректные данные нового важного предмета.');
    }
    const source = rawValue as Record<string, unknown>;
    if (Object.keys(source).some((key) => !IMPORTANT_ITEM_FIELD_KEYS.has(key))) {
      throw new BoardCommandError('Некорректные данные нового важного предмета.');
    }
    if (next.importantItems.length >= COC_IMPORTANT_ITEM_LIMIT) {
      throw new BoardCommandError(`Нельзя добавить больше ${COC_IMPORTANT_ITEM_LIMIT} важных предметов.`);
    }
    next.importantItems.push({
      id: randomUUID(),
      name: source.name === undefined ? '' : limitedText(source.name, 'Название предмета', COC_IMPORTANT_ITEM_NAME_MAX),
      summary: source.summary === undefined ? '' : limitedText(source.summary, 'Краткое описание', COC_IMPORTANT_ITEM_SUMMARY_MAX),
      description: source.description === undefined ? '' : limitedText(source.description, 'Описание предмета', COC_IMPORTANT_ITEM_TEXT_MAX),
      imageAssetId: optionalImageAssetId(source.imageAssetId, store, identity, 'Изображение предмета'),
    });
    return true;
  }

  const match = /^importantItems\.([A-Za-z0-9-]{1,64})\.([A-Za-z]+)$/.exec(field);
  if (!match) return false;
  const index = importantItemIndex(next, match[1]!);
  const item = next.importantItems[index]!;
  const action = match[2]!;
  if (!IMPORTANT_ITEM_FIELD_KEYS.has(action) && action !== 'remove') {
    throw new BoardCommandError('Неизвестное поле важного предмета.');
  }
  if (action === 'remove') {
    next.importantItems.splice(index, 1);
    return true;
  }
  switch (action) {
    case 'name': item.name = limitedText(rawValue, 'Название предмета', COC_IMPORTANT_ITEM_NAME_MAX); break;
    case 'summary': item.summary = limitedText(rawValue, 'Краткое описание', COC_IMPORTANT_ITEM_SUMMARY_MAX); break;
    case 'description': item.description = limitedText(rawValue, 'Описание предмета', COC_IMPORTANT_ITEM_TEXT_MAX); break;
    case 'imageAssetId': item.imageAssetId = optionalImageAssetId(rawValue, store, identity, 'Изображение предмета'); break;
    default: throw new BoardCommandError('Неизвестное поле важного предмета.');
  }
  return true;
}

/**
 * «Изменения» use the same field command:
 * - `changes.add` with an optional partial object creates one row;
 * - `changes.<id>.<field>` edits one validated property;
 * - `changes.<id>.remove` deletes the row.
 */
function setChangeField(
  next: Coc7thSheetData,
  field: string,
  rawValue: unknown,
  store: SystemSheetCommandContext['store'],
  identity: SystemSheetCommandContext['identity'],
): boolean {
  if (field === 'changes.add') {
    if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
      throw new BoardCommandError('Некорректные данные нового изменения.');
    }
    const source = rawValue as Record<string, unknown>;
    if (Object.keys(source).some((key) => !CHANGE_FIELD_KEYS.has(key))) {
      throw new BoardCommandError('Некорректные данные нового изменения.');
    }
    if (next.changes.length >= COC_CHANGE_LIMIT) {
      throw new BoardCommandError(`Нельзя добавить больше ${COC_CHANGE_LIMIT} изменений.`);
    }
    next.changes.push({
      id: randomUUID(),
      name: source.name === undefined ? '' : limitedText(source.name, 'Название изменения', COC_CHANGE_NAME_MAX),
      summary: source.summary === undefined ? '' : limitedText(source.summary, 'Краткое описание', COC_CHANGE_SUMMARY_MAX),
      description: source.description === undefined ? '' : limitedText(source.description, 'Описание изменения', COC_CHANGE_TEXT_MAX),
      imageAssetId: optionalImageAssetId(source.imageAssetId, store, identity, 'Изображение изменения'),
    });
    return true;
  }

  const match = /^changes\.([A-Za-z0-9-]{1,64})\.([A-Za-z]+)$/.exec(field);
  if (!match) return false;
  const index = changeIndex(next, match[1]!);
  const entry = next.changes[index]!;
  const action = match[2]!;
  if (!CHANGE_FIELD_KEYS.has(action) && action !== 'remove') {
    throw new BoardCommandError('Неизвестное поле изменения.');
  }
  if (action === 'remove') {
    next.changes.splice(index, 1);
    return true;
  }
  switch (action) {
    case 'name': entry.name = limitedText(rawValue, 'Название изменения', COC_CHANGE_NAME_MAX); break;
    case 'summary': entry.summary = limitedText(rawValue, 'Краткое описание', COC_CHANGE_SUMMARY_MAX); break;
    case 'description': entry.description = limitedText(rawValue, 'Описание изменения', COC_CHANGE_TEXT_MAX); break;
    case 'imageAssetId': entry.imageAssetId = optionalImageAssetId(rawValue, store, identity, 'Изображение изменения'); break;
    default: throw new BoardCommandError('Неизвестное поле изменения.');
  }
  return true;
}

function setQuickAccessField(next: Coc7thSheetData, field: string, rawValue: unknown): boolean {
  if (field !== 'quickAccess.add' && field !== 'quickAccess.remove') return false;
  if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
    throw new BoardCommandError('Некорректные данные быстрого доступа.');
  }
  const source = rawValue as Record<string, unknown>;
  if (Object.keys(source).some((key) => key !== 'kind' && key !== 'id')) {
    throw new BoardCommandError('Некорректные данные быстрого доступа.');
  }
  const target = quickAccessTarget(next, source.kind, source.id);
  if (field === 'quickAccess.remove') {
    const key = quickAccessKey(target);
    next.quickAccess = next.quickAccess.filter((entry) => quickAccessKey(entry) !== key);
    return true;
  }
  if (next.quickAccess.some((entry) => quickAccessKey(entry) === quickAccessKey(target))) {
    throw new BoardCommandError('Этот элемент уже добавлен в быстрый доступ.');
  }
  if (next.quickAccess.length >= COC_QUICK_ACCESS_LIMIT) {
    throw new BoardCommandError(`В быстром доступе может быть не больше ${COC_QUICK_ACCESS_LIMIT} элементов.`);
  }
  next.quickAccess.push(target);
  return true;
}

/**
 * User skills use the same field command as the rest of the sheet:
 * - `customSkills.add` with `{ name?, value? }` creates one server-id row;
 * - `customSkills.<id>.name`, `.value` and `.marked` edit it;
 * - `customSkills.<id>.remove` deletes it.
 * The fixed CoC skill list is never touched.
 */
function setCustomSkillField(next: Coc7thSheetData, field: string, rawValue: unknown): boolean {
  if (field === 'customSkills.add') {
    if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
      throw new BoardCommandError('Некорректные данные нового навыка.');
    }
    const source = rawValue as Record<string, unknown>;
    if (Object.keys(source).some((key) => key !== 'name' && key !== 'value')) {
      throw new BoardCommandError('Некорректные данные нового навыка.');
    }
    if (next.customSkills.length >= COC_CUSTOM_SKILL_LIMIT) {
      throw new BoardCommandError(`Нельзя добавить больше ${COC_CUSTOM_SKILL_LIMIT} пользовательских навыков.`);
    }
    const skill: CocCustomSkill = {
      id: randomUUID(),
      name: source.name === undefined ? '' : customSkillName(source.name),
      value: source.value === undefined ? null : numericValue(source.value),
      marked: false,
    };
    next.customSkills.push(skill);
    return true;
  }

  const match = /^customSkills\.([A-Za-z0-9-]{1,64})\.(name|value|marked|remove)$/.exec(field);
  if (!match) return false;
  const index = customSkillIndex(next, match[1]!);
  const action = match[2];
  if (action === 'name') next.customSkills[index]!.name = customSkillName(rawValue);
  else if (action === 'value') next.customSkills[index]!.value = numericValue(rawValue);
  else if (action === 'marked') next.customSkills[index]!.marked = booleanValue(rawValue);
  else next.customSkills.splice(index, 1);
  return true;
}

/** Applies one validated structural field on top of the current payload. */
function setField(
  data: Coc7thSheetData,
  field: string,
  rawValue: unknown,
  store: SystemSheetCommandContext['store'],
  identity: SystemSheetCommandContext['identity'],
): Coc7thSheetData {
  const next: Coc7thSheetData = {
    ...data,
    characteristics: { ...data.characteristics },
    parameters: { ...data.parameters },
    health: { ...data.health },
    magic: { ...data.magic },
    sanity: { ...data.sanity },
    madness: { ...data.madness },
    skills: { ...data.skills },
    skillMarks: { ...data.skillMarks },
    customSkills: data.customSkills.map((skill) => ({ ...skill })),
    conditions: { ...data.conditions },
    weapons: data.weapons.map((weapon) => ({ ...weapon })),
    spells: data.spells.map((spell) => ({ ...spell })),
    quickAccess: data.quickAccess.map((entry) => ({ ...entry })),
    importantItems: data.importantItems.map((item) => ({ ...item })),
    changes: data.changes.map((entry) => ({ ...entry })),
  };

  // A legacy or brand-new sheet may not have an initialized Base Sanity yet.
  // Initialize it once, from the POW that exists before this patch; a brand
  // new sheet setting POW for the first time uses the incoming value. After
  // this write the field is independent and later POW changes never touch it.
  if (next.baseSanity === null) {
    const priorPow = data.characteristics.pow;
    if (priorPow !== null) next.baseSanity = priorPow;
    else if (field === 'characteristics.pow') {
      const incomingPow = numericValue(rawValue);
      if (incomingPow !== null) next.baseSanity = incomingPow;
    }
  }

  if (field === 'firearmReady') {
    next.firearmReady = booleanValue(rawValue);
    return next;
  }

  if (setCustomSkillField(next, field, rawValue)) return next;
  if (setWeaponField(next, field, rawValue, store, identity)) return next;
  if (setSpellField(next, field, rawValue, store, identity)) return next;
  if (setImportantItemField(next, field, rawValue, store, identity)) return next;
  if (setChangeField(next, field, rawValue, store, identity)) return next;
  if (setQuickAccessField(next, field, rawValue)) return next;

  if (CONDITION_PATHS.has(field)) {
    const key = field.slice('conditions.'.length) as CocConditionKey;
    next.conditions[key] = booleanValue(rawValue);
    return next;
  }

  if (SKILL_MARK_PATHS.has(field)) {
    const key = field.slice('skillMarks.'.length) as keyof Coc7thSheetData['skillMarks'];
    next.skillMarks[key] = booleanValue(rawValue);
    return next;
  }

  if (Object.prototype.hasOwnProperty.call(DERIVED_RESOURCE_PATHS, field)) {
    throw new BoardCommandError(DERIVED_RESOURCE_PATHS[field]!);
  }

  if (NUMERIC_PATHS.has(field)) {
    const value = numericValue(rawValue);
    if (field.startsWith('characteristics.')) {
      next.characteristics[field.slice('characteristics.'.length) as keyof Coc7thSheetData['characteristics']] = value;
    } else if (field.startsWith('skills.')) {
      next.skills[field.slice('skills.'.length) as keyof Coc7thSheetData['skills']] = value;
    } else if (field === 'health.current') next.health.current = value;
    else if (field === 'magic.current') next.magic.current = value;
    else if (field === 'luck') next.luck = value;
    else if (field === 'sanity.current') next.sanity.current = value;
    else if (field === 'baseSanity') next.baseSanity = value;
    else if (field === 'madness.current') next.madness.current = value;
    else if (field === 'age') next.age = value;
    else if (field === 'cash') next.cash = value;
    return next;
  }

  if (TEXT_PATHS.has(field)) {
    if (field === 'spendingLevel') {
      next.spendingLevel = limitedText(rawValue, 'Уровень затрат', COC_GEAR_SPENDING_LEVEL_MAX);
      return next;
    }
    const value = textValue(rawValue);
    if (field === 'state') next.state = value;
    else next.madness.summary = value;
    return next;
  }

  if (Object.prototype.hasOwnProperty.call(GEAR_TEXT_LABELS, field)) {
    const value = limitedText(rawValue, GEAR_TEXT_LABELS[field]!, COC_GEAR_TEXT_MAX);
    if (field === 'assets') next.assets = value;
    else if (field === 'equipment') next.equipment = value;
    else next.property = value;
    return next;
  }

  if (Object.prototype.hasOwnProperty.call(NOTES_TEXT_LABELS, field)) {
    const value = limitedText(rawValue, NOTES_TEXT_LABELS[field]!, COC_NOTES_TEXT_MAX);
    if (field === 'notesLeft') next.notesLeft = value;
    else next.notesRight = value;
    return next;
  }

  throw new BoardCommandError('Неизвестное поле листа CoC-7th.');
}

/** Frozen, self-contained snapshot of a weapon or spell for the shared history. */
function referenceSnapshot(
  sheet: { id: string },
  kind: 'weapon' | 'spell',
  data: Coc7thSheetData,
  id: string,
): SheetReferenceSnapshot {
  const base: SheetReferenceSnapshot = {
    type: kind,
    imageAssetId: null,
    name: '',
    source: null,
    timing: null,
    cost: null,
    range: null,
    target: null,
    fetter: null,
    madness: null,
    madnessSpent: null,
    description: '',
    sheetId: sheet.id,
    itemId: id,
  };
  if (kind === 'spell') {
    const spell = data.spells.find((entry) => entry.id === id);
    if (!spell) throw new BoardCommandError('Заклинание не найдено.');
    return {
      ...base,
      imageAssetId: spell.imageAssetId,
      name: spell.name || 'Без названия',
      cost: spell.cost || null,
      description: spell.summary || spell.description,
    };
  }
  const weapon = data.weapons.find((entry) => entry.id === id);
  if (!weapon) throw new BoardCommandError('Оружие не найдено.');
  return {
    ...base,
    imageAssetId: weapon.imageAssetId,
    name: weapon.name || 'Без названия',
    range: weapon.range || null,
    description: weapon.summary || weapon.description,
  };
}

/** Called by the sheet command path only; it never mutates `systemData`. */
function createReferenceCard(context: SystemSheetCommandContext): void {
  const { store, identity, command, sheet } = context;
  if (Object.keys(command).some((key) => !['type', 'requestId', 'sheetId', 'kind', 'id'].includes(key))) {
    throw new BoardCommandError('Некорректная команда карточки CoC-7th.');
  }
  if (command.kind !== 'weapon' && command.kind !== 'spell') {
    throw new BoardCommandError('Неизвестный тип карточки CoC-7th.');
  }
  if (typeof command.id !== 'string' || !command.id || command.id.length > 64) {
    throw new BoardCommandError('Не указан элемент карточки CoC-7th.');
  }
  const data = readSheetData(sheet.systemData);
  const snapshot = referenceSnapshot(sheet, command.kind, data, command.id);
  store.saveDiceRoll({
    id: randomUUID(),
    authorId: identity.participantId,
    authorName: identity.name,
    actorId: sheet.assignedPlayerId ?? identity.participantId,
    actorName: sheet.assignedPlayerName ?? identity.name,
    createdAt: new Date().toISOString(),
    kind: 'sheet-reference',
    systemId: SYSTEM_ID,
    systemVersion: SYSTEM_VERSION,
    dice: [],
    keptDice: [],
    discardedDie: null,
    characteristicName: null,
    characterId: sheet.id,
    characterOwnerId: sheet.assignedPlayerId,
    characteristicBonus: null,
    situationalModifier: 0,
    disadvantage: false,
    sides: null,
    total: 0,
    category: null,
    critical: null,
    rerollOf: null,
    abilityId: null,
    abilitySheetId: null,
    abilityCharacterName: null,
    abilityName: null,
    abilityAssetId: null,
    abilitySummary: null,
    abilityDescription: null,
    abilityFontFamily: null,
    reference: snapshot,
  });
  context.result = { posted: true };
}

/**
 * Validates one structural sheet field. This stage deliberately has no game
 * formulas: the server only stores the number or text the user entered.
 */
function executeSheetCommand(context: SystemSheetCommandContext): boolean {
  const { store, identity, command, sheet } = context;
  if (command.type === REFERENCE_COMMAND) {
    createReferenceCard(context);
    return true;
  }
  if (command.type !== FIELD_COMMAND) return false;
  if (Object.keys(command).some((key) => !['type', 'requestId', 'sheetId', 'field', 'value'].includes(key))) {
    throw new BoardCommandError('Некорректная команда листа CoC-7th.');
  }
  if (typeof command.field !== 'string' || !command.field || command.field.length > 80) {
    throw new BoardCommandError('Не указано поле листа CoC-7th.');
  }
  const data = readSheetData(sheet.systemData);
  const next = setField(data, command.field, command.value, store, identity);
  store.updateSheetSystemData(sheet.id, next);
  context.result = next;
  return true;
}

function migrateRoomSheets(context: SystemRoomMigrationContext): SystemRoomMigrationReport {
  const { store, target } = context;
  if (target.id !== SYSTEM_ID || target.version !== SYSTEM_VERSION) {
    throw new BoardCommandError('Модуль CoC-7th 1.0.0 не может мигрировать другую системную пару.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
  return store.migrateRoomSystemAndSheets({
    targetVersion: target.version,
    targetSchemaVersion: target.schemaVersion,
    migrateSheet(sheet, rawSystemData) {
      if (
        sheet.systemVersion === target.version
        && sheet.schemaVersion === target.schemaVersion
        && isCurrentCoc7thSheetData(sheet.systemData)
      ) {
        return null;
      }
      let data: Coc7thSheetData;
      try {
        // Raw storage is passed on purpose: null means "never written", while
        // corrupt JSON must abort the migration instead of being overwritten.
        data = parseCoc7thSheetData(rawSystemData);
      } catch (error) {
        throw new BoardCommandError(
          error instanceof Coc7thSheetSchemaError
            ? error.message
            : 'Не удалось подготовить данные листа CoC-7th к миграции.',
        );
      }
      return { schemaVersion: COC_7TH_SHEET_SCHEMA_VERSION, systemData: data };
    },
  });
}

function verifyRoomSheets(context: SystemRoomVerificationContext): string[] {
  const { store, target } = context;
  const problems: string[] = [];
  for (const sheet of store.getSheetsBySystem(SYSTEM_ID)) {
    const label = `Лист ${sheet.id} (${sheet.characterName || 'без имени'})`;
    if (sheet.systemVersion !== target.version) {
      problems.push(`${label}: версия системы ${sheet.systemVersion}, ожидается ${target.version}.`);
      continue;
    }
    if (sheet.schemaVersion !== target.schemaVersion) {
      problems.push(`${label}: схема ${sheet.schemaVersion}, ожидается ${target.schemaVersion}.`);
      continue;
    }
    if (sheet.systemData === null) {
      problems.push(`${label}: отсутствуют системные данные.`);
      continue;
    }
    try {
      const data = parseCoc7thSheetData(sheet.systemData);
      if (data.schemaVersion !== target.schemaVersion) {
        problems.push(`${label}: схема после разбора ${data.schemaVersion}, ожидается ${target.schemaVersion}.`);
      }
    } catch (error) {
      problems.push(`${label}: ${error instanceof Error ? error.message : 'не удалось разобрать данные.'}`);
    }
  }
  return problems;
}

/**
 * CoC-7th server module.
 *
 * The universal d100 check is unchanged. The sheet now persists the structural
 * fields of the user's sketch in `systemData`; there are still no derived
 * characteristics, resource formulas, sanity mechanics or skill rolls.
 */
/**
 * Resolves a check started from a sheet value. The client sends the check
 * reference and its current difficulty, but the server always recomputes the
 * value from `systemData` so stale snapshots and forged difficulties cannot
 * change the grade. Only the sheet owner and the GM may roll it.
 */
interface AutomaticCocCheck {
  check: CocCheckDetails;
  difficulty: number;
  sheetId: string;
  characterName: string;
  characterOwnerId: string;
}

function resolveAutomaticCocCheck(context: SystemRollContext): AutomaticCocCheck {
  const { store, identity, command, activeSystem } = context;
  const sheetId = command.sheetId;
  const kind = command.checkKind;
  const key = command.checkKey;
  if (typeof sheetId !== 'string' || !sheetId || sheetId.length > 64) {
    throw new BoardCommandError('Не указан лист для проверки.');
  }
  if (!isCocCheckKind(kind)) {
    throw new BoardCommandError('Неизвестный тип проверки CoC-7th.');
  }
  if (typeof key !== 'string' || !key || key.length > 64) {
    throw new BoardCommandError('Не указан показатель проверки CoC-7th.');
  }
  if (command.checkName !== undefined
    && (typeof command.checkName !== 'string' || command.checkName.length > 120)) {
    throw new BoardCommandError('Некорректное название проверки CoC-7th.');
  }

  const sheet = store.getSheet(sheetId);
  if (!sheet || sheet.systemId !== activeSystem.id || sheet.systemVersion !== activeSystem.version) {
    throw new BoardCommandError('Лист для проверки не найден в этой системе.');
  }
  if (!sheet.assignedPlayerId) {
    throw new BoardCommandError('Лист не назначен игроку — бросок недоступен.');
  }
  if (identity.role !== 'gm' && sheet.assignedPlayerId !== identity.participantId) {
    throw new BoardCommandError('Бросок по чужому листу доступен только ведущему.');
  }

  const data = readSheetData(sheet.systemData);
  const resolved: CocResolvedCheck | null = resolveCocCheck(data, { kind, key });
  if (!resolved) {
    throw new BoardCommandError('У выбранной проверки нет корректного значения.');
  }

  return {
    check: { kind: resolved.kind, key: resolved.key, name: resolved.name },
    difficulty: resolved.value,
    sheetId: sheet.id,
    characterName: sheet.characterName,
    characterOwnerId: sheet.assignedPlayerId,
  };
}

/**
 * Server-authoritative weapon attack.
 *
 * The client sends only the sheet and the chosen weapon (or the unarmed flag);
 * the skill, its value, the damage formula and the damage bonus are re-read
 * from the latest `systemData`. Every die is rolled here with the shared
 * generator, so a forged client cannot dictate either the check or the damage.
 */
interface ResolvedAttack {
  sheetId: string;
  characterName: string;
  characterOwnerId: string;
  weapon: CocWeapon | null;
  weaponName: string;
  weaponKind: 'melee' | 'ranged' | 'unarmed';
  skill: CocResolvedCheck;
  damageFormula: string;
  parsedDamage: { groups: { count: number; sides: number }[]; flat: number; usesDb: boolean };
  bonus: ReturnType<typeof cocApplyDamageBonusMode>;
  dbMode: CocDamageBonusMode;
}

function resolveAttack(context: SystemRollContext): ResolvedAttack {
  const { store, identity, command, activeSystem } = context;
  if (Object.keys(command).some((key) => !['type', 'requestId', 'sheetId', 'weaponId', 'unarmed', 'modifier'].includes(key))) {
    throw new BoardCommandError('Некорректная команда атаки CoC-7th.');
  }
  if (command.unarmed !== undefined && typeof command.unarmed !== 'boolean') {
    throw new BoardCommandError('Некорректный признак безоружной атаки.');
  }
  const unarmed = command.unarmed === true;
  if (unarmed && command.weaponId !== undefined) {
    throw new BoardCommandError('Нельзя указать оружие для безоружной атаки.');
  }
  if (typeof command.sheetId !== 'string' || !command.sheetId || command.sheetId.length > 64) {
    throw new BoardCommandError('Не указан лист для атаки.');
  }
  const sheet = store.getSheet(command.sheetId);
  if (!sheet || sheet.systemId !== activeSystem.id || sheet.systemVersion !== activeSystem.version) {
    throw new BoardCommandError('Лист для атаки не найден в этой системе.');
  }
  if (!sheet.assignedPlayerId) {
    throw new BoardCommandError('Лист не назначен игроку — атака недоступна.');
  }
  if (identity.role !== 'gm' && sheet.assignedPlayerId !== identity.participantId) {
    throw new BoardCommandError('Атака по чужому листу доступна только ведущему.');
  }

  const data = readSheetData(sheet.systemData);
  let weapon: CocWeapon | null = null;
  let weaponKind: ResolvedAttack['weaponKind'];
  if (unarmed) {
    weaponKind = 'unarmed';
  } else {
    if (typeof command.weaponId !== 'string' || !command.weaponId || command.weaponId.length > 64) {
      throw new BoardCommandError('Не указано оружие для атаки.');
    }
    weapon = data.weapons.find((entry) => entry.id === command.weaponId) ?? null;
    if (!weapon) throw new BoardCommandError('Оружие не найдено на листе.');
    weaponKind = weapon.kind;
  }

  const skillKind: CocSkillRefKind = unarmed ? 'skill' : weapon!.skillKind;
  const skillKey = unarmed ? UNARMED_SKILL_KEY : weapon!.skillKey;
  if (!skillKey) {
    throw new BoardCommandError('У оружия не выбран навык — атака недоступна.');
  }
  const skill = resolveCocCheck(data, { kind: skillKind, key: skillKey });
  if (!skill) {
    throw new BoardCommandError('У выбранного навыка нет корректного значения — атака недоступна.');
  }

  const damageFormula = unarmed ? UNARMED_DAMAGE : weapon!.damage;
  if (!damageFormula.trim()) {
    throw new BoardCommandError('У оружия не задана формула урона.');
  }
  const parsed = parseCocDamageFormula(damageFormula);
  if (!parsed.ok) {
    throw new BoardCommandError(`Формула урона некорректна: ${parsed.error}.`);
  }

  // Unarmed strikes are melee attacks and always carry the full damage bonus.
  const dbMode: CocDamageBonusMode = weaponKind === 'unarmed'
    ? 'full'
    : weaponKind === 'melee'
      ? weapon!.dbMode
      : 'none';
  let bonus: ResolvedAttack['bonus'] = null;
  if (dbMode !== 'none') {
    const outcome = cocDamageBonus(data);
    if (outcome.kind === 'missing') {
      throw new BoardCommandError('Для бонуса к урону заполните Силу и Телосложение.');
    }
    if (outcome.kind === 'invalid') {
      throw new BoardCommandError('Бонус к урону не определён: сумма Силы и Телосложения должна быть не меньше 2.');
    }
    bonus = cocApplyDamageBonusMode(outcome.bonus, dbMode);
  }

  return {
    sheetId: sheet.id,
    characterName: sheet.characterName,
    characterOwnerId: sheet.assignedPlayerId,
    weapon,
    weaponName: unarmed ? UNARMED_NAME : (weapon!.name.trim() || 'Оружие без названия'),
    weaponKind,
    skill,
    damageFormula,
    parsedDamage: parsed.value,
    bonus,
    dbMode,
  };
}

function createAttackRoll(context: SystemRollContext): DiceRollEntry {
  const { identity, command, activeSystem, randomInt } = context;
  const attack = resolveAttack(context);

  const modifier: CocModifier = command.modifier === undefined ? 0 : command.modifier as CocModifier;
  if (!isCocModifier(modifier)) {
    throw new BoardCommandError(`Бонус или штраф должен быть целым числом от ${COC_MODIFIER_MIN} до ${COC_MODIFIER_MAX}.`);
  }

  const rolled = rollCocCheck(attack.skill.value, modifier, randomInt, {
    minimumDifficulty: COC_CHECK_DIFFICULTY_MIN,
    maximumDifficulty: COC_CHECK_DIFFICULTY_MAX,
  });

  const baseGroups = rollCocDamageGroups(attack.parsedDamage.groups, randomInt);
  const baseDiceTotal = cocDamageGroupsTotal(baseGroups);
  const bonusGroups = attack.bonus?.dice
    ? rollCocDamageGroups([attack.bonus.dice], randomInt)
    : [];
  const bonusFlat = attack.bonus?.flat ?? 0;
  const bonusTotal = cocDamageGroupsTotal(bonusGroups) + bonusFlat;
  const damage: CocDamageRollDetails = {
    formula: attack.damageFormula,
    groups: baseGroups,
    flat: attack.parsedDamage.flat,
    diceTotal: baseDiceTotal,
    bonus: {
      mode: attack.dbMode,
      label: attack.bonus?.label ?? '0',
      groups: bonusGroups,
      flat: bonusFlat,
      total: bonusTotal,
    },
    total: baseDiceTotal + attack.parsedDamage.flat + bonusTotal,
  };
  const attackDetails: CocAttackDetails = {
    weaponId: attack.weapon?.id ?? null,
    weaponName: attack.weaponName,
    weaponKind: attack.weaponKind,
    skill: { kind: attack.skill.kind, key: attack.skill.key, name: attack.skill.name },
    damageFormula: attack.damageFormula,
    damage,
    dbMode: attack.dbMode,
  };
  const details = { ...rolled, check: attackDetails.skill, attack: attackDetails };
  const failed = details.degree === 'failure' || details.degree === 'critical-failure';

  return {
    id: randomUUID(),
    authorId: identity.participantId,
    authorName: identity.name,
    actorId: identity.participantId,
    actorName: identity.name,
    createdAt: new Date().toISOString(),
    kind: 'coc',
    systemId: activeSystem.id,
    systemVersion: activeSystem.version,
    dice: details.rolls,
    keptDice: [details.selected],
    discardedDie: null,
    characteristicName: attack.skill.name,
    characterId: attack.sheetId,
    characterOwnerId: attack.characterOwnerId,
    characteristicBonus: details.difficulty,
    situationalModifier: 0,
    disadvantage: false,
    sides: COC_ROLL_SIDES,
    total: details.selected,
    category: failed ? 'failure' : 'success',
    critical: details.degree === 'critical-failure' ? 'critical-failure' : null,
    rerollOf: null,
    abilityId: null,
    abilitySheetId: null,
    abilityCharacterName: attack.characterName,
    abilityName: null,
    abilityAssetId: null,
    abilitySummary: null,
    abilityDescription: null,
    abilityFontFamily: null,
    reference: null,
    cocRoll: details,
  };
}

const SANITY_DAMAGE_ALLOWED_KEYS = new Set([
  'type', 'requestId', 'sheetId', 'mode',
  'value', 'fixed', 'fixedValue', 'damage',
  'sides', 'diceSides', 'count', 'diceCount',
  'bonus', 'modifier',
]);

function readRollRequestId(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !value || value.length > 96) {
    throw new BoardCommandError('Некорректный идентификатор запроса.');
  }
  return value;
}

function pickDamageField(
  command: Record<string, unknown>,
  keys: readonly string[],
  label: string,
): { value: unknown } | undefined {
  let found: { value: unknown } | undefined;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(command, key) || command[key] === undefined) continue;
    if (found) throw new BoardCommandError(`Параметр «${label}» указан дважды.`);
    found = { value: command[key] };
  }
  return found;
}

function sanityDamageInteger(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new BoardCommandError(`${label}: целое число от ${min} до ${max}.`);
  }
  return value;
}

function isSanityDamageSides(value: number): boolean {
  return (COC_SANITY_DAMAGE_SIDES as readonly number[]).includes(value);
}

/**
 * Server-authoritative «Урон по разуму».
 *
 * The client supplies only the mode and the bounded inputs; dice are rolled
 * with the shared generator, the total is checked against negative damage,
 * current sanity is clamped at zero and the history entry carries the full
 * snapshot. A repeated `requestId` returns the existing entry untouched so
 * one event can never deduct sanity twice. `sanity.max` is never written.
 */
function createSanityDamageRoll(context: SystemRollContext): DiceRollEntry {
  const { store, identity, command, activeSystem, randomInt } = context;
  if (Object.keys(command).some((key) => !SANITY_DAMAGE_ALLOWED_KEYS.has(key))) {
    throw new BoardCommandError('Некорректная команда урона по разуму CoC-7th.');
  }
  const requestId = readRollRequestId(command.requestId);
  if (requestId) {
    const existing = store.findDiceRollByRequestId(requestId);
    if (existing) return existing;
  }

  const fixedField = pickDamageField(command, ['value', 'fixed', 'fixedValue', 'damage'], 'фиксированный урон');
  const sidesField = pickDamageField(command, ['sides', 'diceSides'], 'грани кубика');
  const countField = pickDamageField(command, ['count', 'diceCount'], 'количество кубиков');
  const bonusField = pickDamageField(command, ['bonus', 'modifier'], 'бонус или штраф');

  let mode: 'fixed' | 'dice';
  if (command.mode === undefined) {
    const hasDiceFields = sidesField !== undefined || countField !== undefined;
    if (hasDiceFields && fixedField !== undefined) {
      throw new BoardCommandError('Фиксированный урон не смешивается с кубиками.');
    }
    mode = hasDiceFields ? 'dice' : 'fixed';
  } else if (command.mode === 'fixed' || command.mode === 'dice') {
    mode = command.mode;
  } else {
    throw new BoardCommandError('Режим урона по разуму должен быть fixed или dice.');
  }

  let fixedValue: number | null = null;
  let sides: number | null = null;
  let count: number | null = null;
  if (mode === 'fixed') {
    if (sidesField !== undefined || countField !== undefined) {
      throw new BoardCommandError('Фиксированный урон не смешивается с кубиками.');
    }
    if (fixedField === undefined) {
      throw new BoardCommandError('Укажите фиксированный урон по разуму.');
    }
    fixedValue = sanityDamageInteger(fixedField.value, 'Фиксированный урон', 0, COC_SANITY_DAMAGE_VALUE_MAX);
  } else {
    if (fixedField !== undefined) {
      throw new BoardCommandError('Фиксированный урон не смешивается с кубиками.');
    }
    if (sidesField === undefined) {
      throw new BoardCommandError('Выберите грани кубика для урона по разуму.');
    }
    if (typeof sidesField.value !== 'number' || !Number.isSafeInteger(sidesField.value) || !isSanityDamageSides(sidesField.value)) {
      throw new BoardCommandError('Допустимые кубики урона по разуму: d1, d2, d3, d4, d10, d100.');
    }
    sides = sidesField.value;
    count = countField === undefined
      ? 1
      : sanityDamageInteger(countField.value, 'Количество кубиков', 1, COC_SANITY_DAMAGE_COUNT_MAX);
  }
  const bonus = bonusField === undefined
    ? 0
    : sanityDamageInteger(bonusField.value, 'Бонус или штраф', -COC_SANITY_DAMAGE_BONUS_MAX, COC_SANITY_DAMAGE_BONUS_MAX);

  if (typeof command.sheetId !== 'string' || !command.sheetId || command.sheetId.length > 64) {
    throw new BoardCommandError('Не указан лист для урона по разуму.');
  }
  const sheet = store.getSheet(command.sheetId);
  if (!sheet || sheet.systemId !== activeSystem.id || sheet.systemVersion !== activeSystem.version) {
    throw new BoardCommandError('Лист для урона по разуму не найден в этой системе.');
  }
  if (!sheet.assignedPlayerId) {
    throw new BoardCommandError('Лист не назначен игроку — урон по разуму недоступен.');
  }
  if (identity.role !== 'gm' && sheet.assignedPlayerId !== identity.participantId) {
    throw new BoardCommandError('Урон по чужому листу доступен только ведущему.');
  }

  const data = readSheetData(sheet.systemData);
  const before = data.sanity.current;
  if (before === null) {
    throw new BoardCommandError('Текущий рассудок не заполнен — урон нельзя применить.');
  }

  const groups = mode === 'dice'
    ? rollCocDamageGroups([{ count: count!, sides: sides! }], randomInt)
    : [];
  const diceTotal = mode === 'dice' ? cocDamageGroupsTotal(groups) : 0;
  const total = (mode === 'fixed' ? fixedValue! : diceTotal) + bonus;
  if (!Number.isSafeInteger(total) || total < 0) {
    throw new BoardCommandError('Урон по разуму не может быть отрицательным.');
  }
  const after = Math.max(0, before - total);
  const applied = before - after;
  const formula = cocSanityDamageFormula({ mode, fixed: fixedValue, count, sides, bonus });
  const sanityMax = cocSanityMax(data);

  const nextData: Coc7thSheetData = {
    ...data,
    sanity: { ...data.sanity, current: after },
  };
  store.updateSheetSystemData(sheet.id, nextData);

  const sanityDamage: CocSanityDamageDetails = {
    sheetId: sheet.id,
    characterName: sheet.characterName,
    mode,
    fixed: fixedValue,
    value: fixedValue,
    sides,
    count,
    bonus,
    formula,
    groups,
    diceTotal,
    total,
    applied,
    sanityBefore: before,
    sanityAfter: after,
    sanityMax,
  };
  const dice = groups.flatMap((group) => group.values);
  const details: CocRollDetails = {
    difficulty: 0,
    modifier: 0,
    rolls: dice,
    selected: total,
    degree: 'success',
    sanityDamage,
  };
  const entry: DiceRollEntry = {
    id: randomUUID(),
    authorId: identity.participantId,
    authorName: identity.name,
    actorId: identity.participantId,
    actorName: identity.name,
    createdAt: new Date().toISOString(),
    kind: 'coc',
    systemId: activeSystem.id,
    systemVersion: activeSystem.version,
    dice,
    keptDice: [...dice],
    discardedDie: null,
    characteristicName: 'Урон по разуму',
    characterId: sheet.id,
    characterOwnerId: sheet.assignedPlayerId,
    characteristicBonus: bonus,
    situationalModifier: 0,
    disadvantage: false,
    sides: mode === 'dice' ? sides : null,
    total,
    category: null,
    critical: null,
    rerollOf: null,
    abilityId: null,
    abilitySheetId: null,
    abilityCharacterName: sheet.characterName,
    abilityName: null,
    abilityAssetId: null,
    abilitySummary: null,
    abilityDescription: null,
    abilityFontFamily: null,
    reference: null,
    cocRoll: details,
    requestId: requestId ?? null,
  };
  // Persist here as well as in the WS dispatcher: direct module calls and
  // repeated submissions then share the same requestId guard.
  store.saveDiceRoll(entry);
  return entry;
}

/* ------------------------------ current madness ------------------------------ */

const MADNESS_ALLOWED_KEYS = new Set(['type', 'requestId', 'sheetId']);
const MADNESS_RESOLVE_ALLOWED_KEYS = new Set(['type', 'requestId', 'rollId', 'psychosomatic', 'significantPerson', 'phobia', 'mania']);
const MADNESS_LIMB_MAX = 60;
const MADNESS_PERSON_MAX = 120;

function rollMadnessDie(randomInt: SystemRollContext['randomInt'], sides: number, label: string): number {
  // The shared generator uses an exclusive upper bound (like crypto.randomInt),
  // so `sides` includes the last face only through `sides + 1`.
  const value = randomInt(1, sides + 1);
  if (!Number.isInteger(value) || value < 1 || value > sides) {
    throw new BoardCommandError(`Некорректный результат броска ${label}.`);
  }
  return value;
}

function isMadnessResolved(madness: CocMadnessDetails): boolean {
  return Boolean(
    madness.psychosomatic
    || madness.phobia
    || madness.mania
    || (madness.significantPerson !== null && madness.significantPerson !== undefined),
  );
}

function parseMadnessPsychosomatic(value: unknown): CocMadnessPsychosomaticDetails {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BoardCommandError('Некорректное проявление психосоматического расстройства.');
  }
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).some((key) => key !== 'manifestation' && key !== 'limb')) {
    throw new BoardCommandError('Некорректное проявление психосоматического расстройства.');
  }
  const manifestation = raw.manifestation;
  if (manifestation !== 'blindness' && manifestation !== 'deafness' && manifestation !== 'limb-paralysis') {
    throw new BoardCommandError('Выберите проявление: слепота, глухота или паралич конечности.');
  }
  if (manifestation === 'limb-paralysis') {
    if (typeof raw.limb !== 'string' || !raw.limb.trim() || raw.limb.trim().length > MADNESS_LIMB_MAX) {
      throw new BoardCommandError(`Укажите конкретную конечность (до ${MADNESS_LIMB_MAX} символов).`);
    }
    return { manifestation, limb: raw.limb.trim() };
  }
  if (raw.limb !== undefined) {
    throw new BoardCommandError('Конечность указывается только при параличе.');
  }
  return { manifestation, limb: null };
}

function parseMadnessPhobia(
  value: unknown,
  randomInt: SystemRollContext['randomInt'],
): CocMadnessPhobiaDetails {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BoardCommandError('Некорректный выбор фобии.');
  }
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).some((key) => key !== 'method' && key !== 'number')) {
    throw new BoardCommandError('Некорректный выбор фобии.');
  }
  if (raw.method === 'manual') {
    if (typeof raw.number !== 'number' || !Number.isInteger(raw.number)
      || raw.number < 1 || raw.number > COC_MADNESS_PHOBIAS_COUNT) {
      throw new BoardCommandError(`Номер фобии должен быть целым числом от 1 до ${COC_MADNESS_PHOBIAS_COUNT}.`);
    }
    const phobia = cocPhobia(raw.number);
    return { number: phobia.number, name: phobia.name, description: phobia.description, method: 'manual' };
  }
  if (raw.method === 'roll') {
    if (raw.number !== undefined) {
      throw new BoardCommandError('При броске d100 значение фобии определяет сервер.');
    }
    const rolled = rollMadnessDie(randomInt, COC_MADNESS_PHOBIAS_COUNT, 'd100');
    const phobia = cocPhobia(rolled);
    return { number: phobia.number, name: phobia.name, description: phobia.description, method: 'roll' };
  }
  throw new BoardCommandError('Способ выбора фобии должен быть manual или roll.');
}

function parseMadnessMania(
  value: unknown,
  randomInt: SystemRollContext['randomInt'],
): CocMadnessManiaDetails {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BoardCommandError('Некорректный выбор мании.');
  }
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).some((key) => key !== 'method' && key !== 'number')) {
    throw new BoardCommandError('Некорректный выбор мании.');
  }
  if (raw.method === 'manual') {
    if (typeof raw.number !== 'number' || !Number.isInteger(raw.number)
      || raw.number < 1 || raw.number > COC_MADNESS_MANIAS_COUNT) {
      throw new BoardCommandError(`Номер мании должен быть целым числом от 1 до ${COC_MADNESS_MANIAS_COUNT}.`);
    }
    const mania = cocMania(raw.number);
    return { number: mania.number, name: mania.name, description: mania.description, method: 'manual' };
  }
  if (raw.method === 'roll') {
    if (raw.number !== undefined) {
      throw new BoardCommandError('При броске d100 значение мании определяет сервер.');
    }
    const rolled = rollMadnessDie(randomInt, COC_MADNESS_MANIAS_COUNT, 'd100');
    const mania = cocMania(rolled);
    return { number: mania.number, name: mania.name, description: mania.description, method: 'roll' };
  }
  throw new BoardCommandError('Способ выбора мании должен быть manual или roll.');
}

/**
 * Server-authoritative «Текущее безумие».
 *
 * The client sends only the owner sheet. Both d10 rolls (effect and duration)
 * happen here with the shared generator, and the entry freezes the exact table
 * row and duration in the CoC dice pipeline. It never edits sanity, skills or
 * characteristics. A repeated `requestId` returns the existing history entry.
 */
function createMadnessRoll(context: SystemRollContext): DiceRollEntry {
  const { store, identity, command, activeSystem, randomInt } = context;
  if (Object.keys(command).some((key) => !MADNESS_ALLOWED_KEYS.has(key))) {
    throw new BoardCommandError('Некорректная команда текущего безумия CoC-7th.');
  }
  const requestId = readRollRequestId(command.requestId);
  if (requestId) {
    const existing = store.findDiceRollByRequestId(requestId);
    if (existing) return existing;
  }
  if (typeof command.sheetId !== 'string' || !command.sheetId || command.sheetId.length > 64) {
    throw new BoardCommandError('Не указан лист для текущего безумия.');
  }
  const sheet = store.getSheet(command.sheetId);
  if (!sheet || sheet.systemId !== activeSystem.id || sheet.systemVersion !== activeSystem.version) {
    throw new BoardCommandError('Лист для текущего безумия не найден в этой системе.');
  }
  if (!sheet.assignedPlayerId) {
    throw new BoardCommandError('Лист не назначен игроку — текущее безумие недоступно.');
  }
  if (identity.role !== 'gm' && sheet.assignedPlayerId !== identity.participantId) {
    throw new BoardCommandError('Текущее безумие по чужому листу доступно только ведущему.');
  }

  const roll = rollMadnessDie(randomInt, COC_MADNESS_SIDES, 'd10');
  const durationRoll = rollMadnessDie(randomInt, COC_MADNESS_SIDES, 'd10 длительности');
  const effect = cocMadnessEffect(roll);
  const madness: CocMadnessDetails = {
    sheetId: sheet.id,
    characterName: sheet.characterName,
    roll,
    effectKey: effect.key,
    effectName: effect.name,
    description: effect.description,
    durationRoll,
    durationRounds: durationRoll,
    psychosomatic: null,
    significantPerson: null,
    phobia: null,
    mania: null,
    resolutionRequestId: null,
  };
  const details: CocRollDetails = {
    difficulty: COC_MADNESS_SIDES,
    modifier: 0,
    rolls: [roll, durationRoll],
    selected: roll,
    degree: 'success',
    madness,
  };
  const entry: DiceRollEntry = {
    id: randomUUID(),
    authorId: identity.participantId,
    authorName: identity.name,
    actorId: identity.participantId,
    actorName: identity.name,
    createdAt: new Date().toISOString(),
    kind: 'coc',
    systemId: activeSystem.id,
    systemVersion: activeSystem.version,
    dice: [roll, durationRoll],
    keptDice: [roll, durationRoll],
    discardedDie: null,
    characteristicName: 'Текущее безумие',
    characterId: sheet.id,
    characterOwnerId: sheet.assignedPlayerId,
    characteristicBonus: null,
    situationalModifier: 0,
    disadvantage: false,
    sides: COC_MADNESS_SIDES,
    total: roll,
    category: null,
    critical: null,
    rerollOf: null,
    abilityId: null,
    abilitySheetId: null,
    abilityCharacterName: sheet.characterName,
    abilityName: null,
    abilityAssetId: null,
    abilitySummary: null,
    abilityDescription: null,
    abilityFontFamily: null,
    reference: null,
    cocRoll: details,
    requestId: requestId ?? null,
  };
  // Persist here as well as in the WS dispatcher so direct module calls and
  // repeated submissions share the same requestId guard.
  store.saveDiceRoll(entry);
  return entry;
}

/**
 * Adds the chosen detail (manifestation, significant person, phobia or mania)
 * to the same history entry. Duration, sheet sanity, characteristics and skills
 * stay untouched. A repeated `requestId` returns the already updated entry.
 */
function resolveMadnessRoll(context: SystemRollContext): DiceRollEntry {
  const { store, identity, command, activeSystem, randomInt } = context;
  if (Object.keys(command).some((key) => !MADNESS_RESOLVE_ALLOWED_KEYS.has(key))) {
    throw new BoardCommandError('Некорректная команда уточнения текущего безумия CoC-7th.');
  }
  const requestId = readRollRequestId(command.requestId);
  if (typeof command.rollId !== 'string' || !command.rollId || command.rollId.length > 96) {
    throw new BoardCommandError('Не указан результат текущего безумия.');
  }
  const entry = store.getDiceRoll(command.rollId);
  if (!entry || entry.kind !== 'coc'
    || entry.systemId !== activeSystem.id || entry.systemVersion !== activeSystem.version
    || !entry.cocRoll?.madness) {
    throw new BoardCommandError('Результат текущего безумия не найден.');
  }
  if (identity.role !== 'gm' && entry.characterOwnerId !== identity.participantId) {
    throw new BoardCommandError('Уточнение текущего безумия по чужому листу доступно только ведущему.');
  }
  const madness = entry.cocRoll.madness;
  if (isMadnessResolved(madness)) {
    if (requestId && madness.resolutionRequestId === requestId) return entry;
    throw new BoardCommandError('Уточнение для этого результата уже применено.');
  }
  const provided = ['psychosomatic', 'significantPerson', 'phobia', 'mania']
    .filter((key) => command[key] !== undefined);
  if (provided.length !== 1) {
    throw new BoardCommandError('Укажите ровно одно уточнение текущего безумия.');
  }
  const expected = madness.effectKey === 'psychosomatic'
    ? 'psychosomatic'
    : madness.effectKey === 'significant-person'
      ? 'significantPerson'
      : madness.effectKey === 'phobia'
        ? 'phobia'
        : madness.effectKey === 'mania'
          ? 'mania'
          : null;
  if (!expected) {
    throw new BoardCommandError('Для этого эффекта уточнение не предусмотрено.');
  }
  if (provided[0] !== expected) {
    throw new BoardCommandError('Это уточнение не подходит к выбранному эффекту.');
  }

  const next: CocMadnessDetails = { ...madness, resolutionRequestId: requestId };
  if (expected === 'psychosomatic') {
    next.psychosomatic = parseMadnessPsychosomatic(command.psychosomatic);
  } else if (expected === 'significantPerson') {
    if (typeof command.significantPerson !== 'string') {
      throw new BoardCommandError('Некорректный значимый человек.');
    }
    const person = command.significantPerson.trim();
    if (!person || person.length > MADNESS_PERSON_MAX) {
      throw new BoardCommandError(`Укажите значимого человека (до ${MADNESS_PERSON_MAX} символов).`);
    }
    next.significantPerson = person;
  } else if (expected === 'phobia') {
    next.phobia = parseMadnessPhobia(command.phobia, randomInt);
  } else {
    next.mania = parseMadnessMania(command.mania, randomInt);
  }

  const details: CocRollDetails = { ...entry.cocRoll, madness: next };
  if (!store.updateDiceRollCocDetails(entry.id, details)) {
    throw new BoardCommandError('Не удалось сохранить уточнение текущего безумия.');
  }
  return { ...entry, cocRoll: details };
}

/* ------------------------------ madness summary ------------------------------ */

const MADNESS_SUMMARY_ALLOWED_KEYS = new Set(['type', 'requestId', 'sheetId']);
const MADNESS_SUMMARY_RESOLVE_ALLOWED_KEYS = new Set([
  'type', 'requestId', 'rollId',
  'luckCheck', 'applyHealth', 'ideal', 'significantPerson', 'durationHours',
  'placement', 'flightLocation', 'phobia', 'mania',
]);
const MADNESS_SUMMARY_IDEAL_MAX = 240;
const MADNESS_SUMMARY_LOCATION_MAX = 120;

function hasSummaryValuableProperty(data: Coc7thSheetData): boolean {
  return data.importantItems.some((item) =>
    item.name.trim().length > 0
    || item.summary.trim().length > 0
    || item.description.trim().length > 0)
    || data.assets.trim().length > 0
    || data.property.trim().length > 0;
}

function summaryText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string') {
    throw new BoardCommandError(`Некорректное значение: ${label}.`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) {
    throw new BoardCommandError(`Укажите ${label} (до ${max} символов).`);
  }
  return trimmed;
}

function summaryPlacement(value: unknown): CocMadnessSummaryPlacement {
  if (value === 'hospital' || value === 'police') return value;
  throw new BoardCommandError('Укажите место заключения: психиатрическая больница или полицейский участок.');
}

/**
 * True after the effect-specific clarification/confirmation has been stored.
 * This is independent of `requestId`, so even a direct call without one can
 * never apply the same result twice.
 */
function isMadnessSummaryResolved(summary: CocMadnessSummaryDetails): boolean {
  if (summary.resolutionRequestId) return true;
  switch (summary.effectKey) {
    case 'robbed': return summary.luck !== null;
    case 'beaten': return summary.health?.applied === true;
    case 'ideals': return summary.ideal !== null;
    case 'significant-people': return summary.significantPerson !== null;
    case 'incarceration': return summary.placement !== null;
    case 'panic-flight': return summary.flightLocation !== null;
    case 'phobia': return summary.phobia !== null;
    case 'mania': return summary.mania !== null;
    default: return false;
  }
}

/**
 * Server-authoritative «Сводка безумия».
 *
 * Uses its own 10-row table and only rolls 1d10 hours for results 2, 3, 6, 9
 * and 10. Results 9 and 10 reuse the existing phobia/mania tables during the
 * clarification command. The entry lives in the same CoC dice history.
 */
function createMadnessSummaryRoll(context: SystemRollContext): DiceRollEntry {
  const { store, identity, command, activeSystem, randomInt } = context;
  if (Object.keys(command).some((key) => !MADNESS_SUMMARY_ALLOWED_KEYS.has(key))) {
    throw new BoardCommandError('Некорректная команда сводки безумия CoC-7th.');
  }
  const requestId = readRollRequestId(command.requestId);
  if (requestId) {
    const existing = store.findDiceRollByRequestId(requestId);
    if (existing) return existing;
  }
  if (typeof command.sheetId !== 'string' || !command.sheetId || command.sheetId.length > 64) {
    throw new BoardCommandError('Не указан лист для сводки безумия.');
  }
  const sheet = store.getSheet(command.sheetId);
  if (!sheet || sheet.systemId !== activeSystem.id || sheet.systemVersion !== activeSystem.version) {
    throw new BoardCommandError('Лист для сводки безумия не найден в этой системе.');
  }
  if (!sheet.assignedPlayerId) {
    throw new BoardCommandError('Лист не назначен игроку — сводка безумия недоступна.');
  }
  if (identity.role !== 'gm' && sheet.assignedPlayerId !== identity.participantId) {
    throw new BoardCommandError('Сводка безумия по чужому листу доступна только ведущему.');
  }

  const data = readSheetData(sheet.systemData);
  const roll = rollMadnessDie(randomInt, COC_MADNESS_SUMMARY_SIDES, 'd10 сводки безумия');
  const effect = cocMadnessSummaryEffect(roll);
  const durationRoll = effect.durationHoursRoll
    ? rollMadnessDie(randomInt, COC_MADNESS_SUMMARY_SIDES, 'd10 длительности сводки безумия')
    : null;

  let health: CocMadnessSummaryHealthDetails | null = null;
  if (effect.key === 'beaten') {
    const before = data.health.current;
    const after = before === null ? null : Math.floor(before / 2);
    health = {
      before,
      after,
      loss: before === null || after === null ? null : before - after,
      applied: false,
    };
  }

  const summary: CocMadnessSummaryDetails = {
    sheetId: sheet.id,
    characterName: sheet.characterName,
    roll,
    effectKey: effect.key,
    effectName: effect.name,
    description: effect.description,
    durationRoll,
    durationHours: effect.durationHoursRoll ? durationRoll : null,
    isMinimumDuration: effect.minimumDuration,
    hasValuableProperty: effect.key === 'robbed' ? hasSummaryValuableProperty(data) : false,
    luck: null,
    health,
    ideal: null,
    significantPerson: null,
    placement: null,
    flightLocation: null,
    phobia: null,
    mania: null,
    resolutionRequestId: null,
  };
  const dice = durationRoll === null ? [roll] : [roll, durationRoll];
  const details: CocRollDetails = {
    difficulty: COC_MADNESS_SUMMARY_SIDES,
    modifier: 0,
    rolls: dice,
    selected: roll,
    degree: 'success',
    madnessSummary: summary,
  };
  const entry: DiceRollEntry = {
    id: randomUUID(),
    authorId: identity.participantId,
    authorName: identity.name,
    actorId: identity.participantId,
    actorName: identity.name,
    createdAt: new Date().toISOString(),
    kind: 'coc',
    systemId: activeSystem.id,
    systemVersion: activeSystem.version,
    dice,
    keptDice: [...dice],
    discardedDie: null,
    characteristicName: 'Сводка безумия',
    characterId: sheet.id,
    characterOwnerId: sheet.assignedPlayerId,
    characteristicBonus: null,
    situationalModifier: 0,
    disadvantage: false,
    sides: COC_MADNESS_SUMMARY_SIDES,
    total: roll,
    category: null,
    critical: null,
    rerollOf: null,
    abilityId: null,
    abilitySheetId: null,
    abilityCharacterName: sheet.characterName,
    abilityName: null,
    abilityAssetId: null,
    abilitySummary: null,
    abilityDescription: null,
    abilityFontFamily: null,
    reference: null,
    cocRoll: details,
    requestId: requestId ?? null,
  };
  store.saveDiceRoll(entry);
  return entry;
}

/**
 * Adds the chosen detail/confirmation to the same summary card. Health is
 * written only by the explicit result-3 confirmation and only once; every
 * other result keeps the sheet untouched.
 */
function resolveMadnessSummaryRoll(context: SystemRollContext): DiceRollEntry {
  const { store, identity, command, activeSystem, randomInt } = context;
  if (Object.keys(command).some((key) => !MADNESS_SUMMARY_RESOLVE_ALLOWED_KEYS.has(key))) {
    throw new BoardCommandError('Некорректная команда уточнения сводки безумия CoC-7th.');
  }
  const requestId = readRollRequestId(command.requestId);
  if (typeof command.rollId !== 'string' || !command.rollId || command.rollId.length > 96) {
    throw new BoardCommandError('Не указан результат сводки безумия.');
  }
  const entry = store.getDiceRoll(command.rollId);
  if (!entry || entry.kind !== 'coc'
    || entry.systemId !== activeSystem.id || entry.systemVersion !== activeSystem.version
    || !entry.cocRoll?.madnessSummary) {
    throw new BoardCommandError('Результат сводки безумия не найден.');
  }
  if (identity.role !== 'gm' && entry.characterOwnerId !== identity.participantId) {
    throw new BoardCommandError('Уточнение сводки безумия по чужому листу доступно только ведущему.');
  }
  const summary = entry.cocRoll.madnessSummary;
  if (isMadnessSummaryResolved(summary)) {
    if (requestId && summary.resolutionRequestId === requestId) return entry;
    throw new BoardCommandError('Уточнение для этого результата уже применено.');
  }

  const mutationKeys = [
    'luckCheck', 'applyHealth', 'ideal', 'significantPerson', 'durationHours',
    'placement', 'flightLocation', 'phobia', 'mania',
  ] as const;
  const provided = mutationKeys.filter((key) => command[key] !== undefined);
  const expected = summary.effectKey;
  const only = (key: (typeof mutationKeys)[number]): boolean =>
    provided.length === 1 && provided[0] === key;

  if (expected === 'robbed') {
    if (!only('luckCheck') || command.luckCheck !== true) {
      throw new BoardCommandError('Для результата «Ограблен» доступна только проверка Удачи.');
    }
    if (!summary.hasValuableProperty) {
      throw new BoardCommandError('В листе не отмечено ценное имущество из биографии — проверка Удачи не требуется.');
    }
  } else if (expected === 'beaten') {
    if (!only('applyHealth') || command.applyHealth !== true) {
      throw new BoardCommandError('Для результата «Избит» доступно только подтверждение уменьшения ОЗ.');
    }
  } else if (expected === 'ideals') {
    if (!only('ideal')) {
      throw new BoardCommandError('Для результата «Идеалы и принципы» укажите одну черту.');
    }
  } else if (expected === 'significant-people') {
    const valid = provided.includes('significantPerson')
      && provided.every((key) => key === 'significantPerson' || key === 'durationHours');
    if (!valid) {
      throw new BoardCommandError('Для результата «Значимые люди» укажите человека и при необходимости длительность.');
    }
  } else if (expected === 'incarceration') {
    if (!only('placement')) {
      throw new BoardCommandError('Для результата «Заключение» выберите место заключения.');
    }
  } else if (expected === 'panic-flight') {
    if (!only('flightLocation')) {
      throw new BoardCommandError('Для результата «Паническое бегство» укажите место.');
    }
  } else if (expected === 'phobia') {
    if (!only('phobia')) {
      throw new BoardCommandError('Для результата «Фобия» укажите новую фобию.');
    }
  } else if (expected === 'mania') {
    if (!only('mania')) {
      throw new BoardCommandError('Для результата «Мания» укажите новую манию.');
    }
  } else {
    throw new BoardCommandError('Для этого эффекта уточнение не предусмотрено.');
  }

  const next: CocMadnessSummaryDetails = { ...summary, resolutionRequestId: requestId };

  if (expected === 'robbed') {
    const sheet = store.getSheet(summary.sheetId);
    if (!sheet || sheet.systemId !== activeSystem.id || sheet.systemVersion !== activeSystem.version) {
      throw new BoardCommandError('Лист для проверки Удачи не найден в этой системе.');
    }
    const data = readSheetData(sheet.systemData);
    const resolved = resolveCocCheck(data, { kind: 'luck', key: 'luck' });
    if (!resolved) {
      throw new BoardCommandError('Значение Удачи не заполнено — проверка невозможна.');
    }
    const rolled = rollCocCheck(resolved.value, 0, randomInt, {
      minimumDifficulty: COC_CHECK_DIFFICULTY_MIN,
      maximumDifficulty: COC_CHECK_DIFFICULTY_MAX,
    });
    const luck: CocMadnessSummaryLuckDetails = {
      check: { kind: resolved.kind, key: resolved.key, name: resolved.name },
      target: resolved.value,
      rolls: rolled.rolls,
      selected: rolled.selected,
      degree: rolled.degree,
      success: rolled.degree !== 'failure' && rolled.degree !== 'critical-failure',
    };
    next.luck = luck;
  } else if (expected === 'beaten') {
    const sheet = store.getSheet(summary.sheetId);
    if (!sheet || sheet.systemId !== activeSystem.id || sheet.systemVersion !== activeSystem.version) {
      throw new BoardCommandError('Лист для уменьшения ОЗ не найден в этой системе.');
    }
    const snapshot = summary.health;
    if (!snapshot || snapshot.before === null || snapshot.after === null) {
      throw new BoardCommandError('Текущие ОЗ не были заполнены при броске — уменьшение нельзя применить.');
    }
    const data = readSheetData(sheet.systemData);
    const nextData: Coc7thSheetData = {
      ...data,
      health: { ...data.health, current: snapshot.after },
    };
    store.updateSheetSystemData(sheet.id, nextData);
    next.health = { ...snapshot, applied: true };
  } else if (expected === 'ideals') {
    next.ideal = summaryText(command.ideal, 'черту из идеалов и принципов', MADNESS_SUMMARY_IDEAL_MAX);
  } else if (expected === 'significant-people') {
    next.significantPerson = summaryText(command.significantPerson, 'значимого человека', MADNESS_PERSON_MAX);
    if (command.durationHours !== undefined) {
      if (typeof command.durationHours !== 'number' || !Number.isSafeInteger(command.durationHours)) {
        throw new BoardCommandError('Продолжительность должна быть целым числом часов.');
      }
      const minimum = summary.durationRoll ?? 1;
      if (command.durationHours < minimum || command.durationHours > MAX_VALUE) {
        throw new BoardCommandError(`Продолжительность должна быть не меньше ${minimum} ч. и не больше ${MAX_VALUE} ч.`);
      }
      next.durationHours = command.durationHours;
    }
  } else if (expected === 'incarceration') {
    next.placement = summaryPlacement(command.placement);
  } else if (expected === 'panic-flight') {
    next.flightLocation = summaryText(command.flightLocation, 'место, где сыщик пришёл в себя', MADNESS_SUMMARY_LOCATION_MAX);
  } else if (expected === 'phobia') {
    next.phobia = parseMadnessPhobia(command.phobia, randomInt);
  } else if (expected === 'mania') {
    next.mania = parseMadnessMania(command.mania, randomInt);
  }

  const details: CocRollDetails = { ...entry.cocRoll, madnessSummary: next };
  if (!store.updateDiceRollCocDetails(entry.id, details)) {
    throw new BoardCommandError('Не удалось сохранить уточнение сводки безумия.');
  }
  return { ...entry, cocRoll: details };
}

function createRoll(context: SystemRollContext): DiceRollEntry {
  const { identity, command, activeSystem, randomInt } = context;
  if (activeSystem.id !== SYSTEM_ID || activeSystem.version !== SYSTEM_VERSION) {
    throw new BoardCommandError('Бросок d100 доступен только в комнате CoC-7th 1.0.0.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
  if (command.type === ATTACK_COMMAND) {
    return createAttackRoll(context);
  }
  if (typeof command.type === 'string' && SANITY_DAMAGE_ALIASES.has(command.type)) {
    return createSanityDamageRoll(context);
  }
  if (command.type === MADNESS_COMMAND) {
    return createMadnessRoll(context);
  }
  if (command.type === MADNESS_RESOLVE_COMMAND) {
    return resolveMadnessRoll(context);
  }
  if (command.type === MADNESS_SUMMARY_COMMAND) {
    return createMadnessSummaryRoll(context);
  }
  if (command.type === MADNESS_SUMMARY_RESOLVE_COMMAND) {
    return resolveMadnessSummaryRoll(context);
  }
  if (command.type !== 'dice:coc') {
    throw new BoardCommandError('Неизвестная команда броска CoC-7th.');
  }
  if (Object.keys(command).some((key) => !['type', 'requestId', 'difficulty', 'modifier', 'sheetId', 'checkKind', 'checkKey', 'checkName'].includes(key))) {
    throw new BoardCommandError('Некорректная команда броска CoC-7th.');
  }

  const automatic = command.sheetId !== undefined || command.checkKind !== undefined || command.checkKey !== undefined;
  const check = automatic ? resolveAutomaticCocCheck(context) : undefined;

  const difficulty = check
    ? check.difficulty
    : command.difficulty;
  if (!check) {
    if (typeof difficulty !== 'number' || !Number.isInteger(difficulty)
      || difficulty < COC_DIFFICULTY_MIN || difficulty > COC_DIFFICULTY_MAX) {
      throw new BoardCommandError(`Сложность должна быть целым числом от ${COC_DIFFICULTY_MIN} до ${COC_DIFFICULTY_MAX}.`);
    }
  } else if (command.difficulty !== undefined
    && (typeof command.difficulty !== 'number'
      || !Number.isInteger(command.difficulty)
      || command.difficulty < COC_CHECK_DIFFICULTY_MIN
      || command.difficulty > COC_CHECK_DIFFICULTY_MAX)) {
    throw new BoardCommandError(`Сложность должна быть целым числом от ${COC_CHECK_DIFFICULTY_MIN} до ${COC_CHECK_DIFFICULTY_MAX}.`);
  }

  const modifier: CocModifier = command.modifier === undefined ? 0 : command.modifier as CocModifier;
  if (!isCocModifier(modifier)) {
    throw new BoardCommandError(`Бонус или штраф должен быть целым числом от ${COC_MODIFIER_MIN} до ${COC_MODIFIER_MAX}.`);
  }

  const rolled = rollCocCheck(difficulty as number, modifier, randomInt, check
    ? { minimumDifficulty: COC_CHECK_DIFFICULTY_MIN, maximumDifficulty: COC_CHECK_DIFFICULTY_MAX }
    : {});
  const details = check ? { ...rolled, check: check.check } : rolled;
  const failed = details.degree === 'failure' || details.degree === 'critical-failure';

  return {
    id: randomUUID(),
    authorId: identity.participantId,
    authorName: identity.name,
    actorId: identity.participantId,
    actorName: identity.name,
    createdAt: new Date().toISOString(),
    kind: 'coc',
    systemId: activeSystem.id,
    systemVersion: activeSystem.version,
    dice: details.rolls,
    keptDice: [details.selected],
    discardedDie: null,
    characteristicName: details.check?.name ?? null,
    characterId: check?.sheetId ?? null,
    characterOwnerId: check?.characterOwnerId ?? null,
    characteristicBonus: check ? details.difficulty : null,
    situationalModifier: 0,
    disadvantage: false,
    sides: COC_ROLL_SIDES,
    total: details.selected,
    category: failed ? 'failure' : 'success',
    critical: details.degree === 'critical-failure' ? 'critical-failure' : null,
    rerollOf: null,
    abilityId: null,
    abilitySheetId: null,
    abilityCharacterName: check?.characterName ?? null,
    abilityName: null,
    abilityAssetId: null,
    abilitySummary: null,
    abilityDescription: null,
    abilityFontFamily: null,
    reference: null,
    cocRoll: details,
  };
}


/* ------------------------------ initiative ------------------------------ */

function assertInitiativeKeys(
  command: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const allowedSet = new Set(['type', 'requestId', ...allowed]);
  if (Object.keys(command).some((key) => !allowedSet.has(key))) {
    throw new BoardCommandError(`${label} содержит недопустимые поля.`);
  }
}

interface CocInitiativeStats {
  dexterity: number;
  topSkill: number;
  firearmReady: boolean;
  speed: number;
}

/** Computes the initiative values without writing anything back to the sheet. */
function cocInitiativeStats(data: Coc7thSheetData): CocInitiativeStats {
  const dexterity = data.characteristics.dex ?? 0;
  const topSkill = Math.max(
    0,
    ...INITIATIVE_TOP_SKILL_KEYS.map((key) => data.skills[key] ?? 0),
  );
  const firearmReady = data.firearmReady === true;
  return {
    dexterity,
    topSkill,
    firearmReady,
    speed: dexterity + (firearmReady ? FIREARM_READY_BONUS : 0),
  };
}

function assignInitiativeLabels(entries: InitiativeEntry[]): void {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.name, (counts.get(entry.name) ?? 0) + 1);
  const ordinals = new Map<string, number>();
  for (const entry of entries) {
    if ((counts.get(entry.name) ?? 0) < 2) continue;
    const next = (ordinals.get(entry.name) ?? 0) + 1;
    ordinals.set(entry.name, next);
    entry.instanceLabel = next;
  }
}

function sortCocInitiativeEntries(entries: InitiativeEntry[]): InitiativeEntry[] {
  return entries.sort((left, right) => {
    if (left.speed !== right.speed) return right.speed - left.speed;
    const leftSkill = left.topSkill ?? 0;
    const rightSkill = right.topSkill ?? 0;
    if (leftSkill !== rightSkill) return rightSkill - leftSkill;
    if (left.kind !== right.kind) return left.kind === 'player' ? -1 : 1;
    return 0;
  });
}

/**
 * Composition: every active player character sheet assigned to a player of the
 * room (even without a placement) plus every NPC token placement on the active
 * scene. Each NPC placement is a separate participant; unplaced NPC tokens are
 * excluded. A player character placement is never treated as an NPC duplicate.
 */
function buildCocInitiativeEntries(store: SystemInitiativeCommandContext['store']): InitiativeEntry[] {
  const entries: InitiativeEntry[] = [];
  const seenPlayerSheets = new Set<string>();
  for (const sheet of store.getSheets()) {
    if (sheet.systemId !== SYSTEM_ID || sheet.systemVersion !== SYSTEM_VERSION) continue;
    if (sheet.kind !== 'character' || sheet.assignedPlayerId === null) continue;
    const player = store.getParticipant(sheet.assignedPlayerId);
    if (!player || player.role !== 'player') continue;
    if (seenPlayerSheets.has(sheet.id)) continue;
    seenPlayerSheets.add(sheet.id);
    let data: Coc7thSheetData;
    try {
      data = readSheetData(sheet.systemData);
    } catch {
      continue;
    }
    const stats = cocInitiativeStats(data);
    entries.push({
      id: `player:${sheet.id}`,
      placementId: `sheet:${sheet.id}`,
      tokenId: null,
      sheetId: sheet.id,
      name: sheet.characterName || sheet.assignedPlayerName || player.name || 'Без имени',
      assetId: sheet.tokenAssetId ?? sheet.portraitAssetId ?? null,
      speed: stats.speed,
      kind: 'player',
      instanceLabel: null,
      dexterity: stats.dexterity,
      topSkill: stats.topSkill,
      firearmReady: stats.firearmReady,
    });
  }

  for (const token of store.getBoardTokens(store.activeScene)) {
    if (!token.sheetId) continue;
    const sheet = store.getSheet(token.sheetId);
    if (!sheet || sheet.kind !== 'token') continue;
    if (sheet.systemId !== SYSTEM_ID || sheet.systemVersion !== SYSTEM_VERSION) continue;
    let data: Coc7thSheetData;
    try {
      data = readSheetData(sheet.systemData);
    } catch {
      continue;
    }
    const stats = cocInitiativeStats(data);
    entries.push({
      id: `placement:${token.id}`,
      placementId: token.id,
      tokenId: token.tokenId,
      sheetId: sheet.id,
      name: token.name || sheet.characterName || 'Без имени',
      assetId: token.assetId ?? sheet.tokenAssetId ?? sheet.portraitAssetId ?? null,
      speed: stats.speed,
      kind: 'npc',
      instanceLabel: null,
      dexterity: stats.dexterity,
      topSkill: stats.topSkill,
      firearmReady: stats.firearmReady,
    });
  }

  attachInitiativeLabels(entries);
  return sortCocInitiativeEntries(entries);
}

function attachInitiativeLabels(entries: InitiativeEntry[]): void {
  for (const entry of entries) entry.instanceLabel = null;
  assignInitiativeLabels(entries);
}

function sameInitiativeOrderingValues(left: InitiativeEntry, right: InitiativeEntry): boolean {
  return left.speed === right.speed
    && (left.topSkill ?? 0) === (right.topSkill ?? 0)
    && (left.dexterity ?? 0) === (right.dexterity ?? 0)
    && (left.firearmReady === true) === (right.firearmReady === true)
    && left.kind === right.kind;
}

/**
 * Refreshes an already generated CoC-7th initiative after sheet or token
 * changes. A changed ordering input (or participant set) resorts the list; an
 * unrelated edit (notes, name, image) keeps a GM's manual order while updating
 * the displayed fields. Deterministic participant ids keep the current turn.
 */
function reconcileCocInitiative(store: SystemInitiativeCommandContext['store']): RoomInitiative {
  const current = store.getInitiative();
  if (current.round <= 0) return current;
  const fresh = buildCocInitiativeEntries(store);
  if (fresh.length === 0) return store.clearInitiative();
  const previousById = new Map(current.entries.map((entry) => [entry.id, entry]));
  const freshIds = new Set(fresh.map((entry) => entry.id));
  const sameParticipantSet = current.entries.length === fresh.length
    && current.entries.every((entry) => freshIds.has(entry.id));
  const orderingChanged = !sameParticipantSet || fresh.some((entry) => {
    const previous = previousById.get(entry.id);
    return !previous || !sameInitiativeOrderingValues(previous, entry);
  });
  if (orderingChanged) return store.updateInitiativeEntries(fresh);
  const freshById = new Map(fresh.map((entry) => [entry.id, entry]));
  return store.updateInitiativeEntries(current.entries.map((entry) => freshById.get(entry.id)!));
}

function currentInitiativeEntry(initiative: RoomInitiative): InitiativeEntry | undefined {
  return initiative.entries.find((entry) => entry.id === initiative.currentEntryId);
}

function executeInitiativeCommand(context: SystemInitiativeCommandContext): unknown {
  const { store, identity, command } = context;
  if (identity.role !== 'gm') {
    throw new BoardCommandError('Управлять инициативой может только ведущий.', { statusCode: 403 });
  }
  switch (command.type) {
    case 'initiative:generate': {
      assertInitiativeKeys(command, [], 'Команда генерации инициативы');
      const initiative = store.setInitiative(buildCocInitiativeEntries(store));
      context.result = initiative;
      return initiative;
    }
    case 'initiative:clear': {
      assertInitiativeKeys(command, [], 'Команда очистки инициативы');
      const initiative = store.clearInitiative();
      context.result = initiative;
      return initiative;
    }
    case 'initiative:reorder': {
      assertInitiativeKeys(command, ['order'], 'Команда порядка инициативы');
      const order = command.order;
      if (!Array.isArray(order) || order.length > 500 || order.some((id) => typeof id !== 'string' || !id || id.length > 80)) {
        throw new BoardCommandError('Некорректный порядок инициативы.');
      }
      let initiative: RoomInitiative;
      try {
        initiative = store.reorderInitiative(order as string[]);
      } catch {
        throw new BoardCommandError('Некорректный порядок инициативы.');
      }
      context.result = initiative;
      return initiative;
    }
    case 'initiative:end-round': {
      assertInitiativeKeys(command, [], 'Команда завершения раунда');
      const requestId = typeof command.requestId === 'string' && command.requestId ? command.requestId.slice(0, 64) : undefined;
      let outcome;
      try {
        outcome = store.advanceInitiativeRound(requestId, () => 0);
      } catch (error) {
        if (error instanceof Error && error.message === 'Инициатива не сгенерирована.') {
          throw new BoardCommandError(error.message);
        }
        throw new BoardCommandError('Не удалось завершить раунд.');
      }
      context.result = {
        round: outcome.initiative.round,
        applied: outcome.applied,
        restored: 0,
      };
      return context.result;
    }
    case 'initiative:next-turn':
    case 'initiative:next':
    case 'initiative:advance-turn':
    case 'initiative:end-turn': {
      assertInitiativeKeys(command, [], 'Команда продвижения хода');
      const requestId = typeof command.requestId === 'string' && command.requestId ? command.requestId.slice(0, 64) : undefined;
      let outcome;
      try {
        outcome = store.advanceInitiativeTurn(requestId);
      } catch (error) {
        if (error instanceof Error && error.message === 'Инициатива не сгенерирована.') {
          throw new BoardCommandError(error.message);
        }
        throw new BoardCommandError('Не удалось продвинуть ход.');
      }
      const active = currentInitiativeEntry(outcome.initiative);
      context.result = {
        round: outcome.initiative.round,
        applied: outcome.applied,
        wrapped: outcome.wrapped,
        currentEntryId: outcome.initiative.currentEntryId,
        currentName: active
          ? (active.instanceLabel === null ? active.name : `${active.name} · ${active.instanceLabel}`)
          : null,
      };
      return context.result;
    }
    case 'initiative:set-current': {
      assertInitiativeKeys(command, ['entryId'], 'Команда текущего хода');
      if (typeof command.entryId !== 'string' || !command.entryId || command.entryId.length > 80) {
        throw new BoardCommandError('Не указан участник инициативы.');
      }
      let initiative: RoomInitiative;
      try {
        initiative = store.setCurrentInitiativeEntry(command.entryId);
      } catch (error) {
        throw new BoardCommandError(error instanceof Error ? error.message : 'Не удалось изменить текущий ход.');
      }
      context.result = initiative;
      return initiative;
    }
    default:
      throw new BoardCommandError('Неизвестная команда инициативы.');
  }
}

function reconcileInitiative(context: SystemInitiativeSyncContext): RoomInitiative {
  return reconcileCocInitiative(context.store);
}

export const systemServerModule: SystemServerModule = {
  id: SYSTEM_ID,
  version: SYSTEM_VERSION,
  advancedSheet: true,
  sheetDefaults() {
    return {
      characteristics: {} as Record<SheetCharacteristicKey, number>,
      fate: 0,
      systemData: defaultCoc7thSheetData(),
    };
  },
  applySheetChanges(_sheet, changes): SystemSheetChanges {
    if (Object.prototype.hasOwnProperty.call(changes, 'characteristics') || Object.prototype.hasOwnProperty.call(changes, 'fate')) {
      throw new BoardCommandError('Лист CoC-7th не использует общие характеристики PbtA.');
    }
    return {};
  },
  executeSheetCommand,
  executeInitiativeCommand,
  reconcileInitiative,
  migrateRoomSheets,
  verifyRoomSheets,
  handlesRollCommand(type) {
    return type === 'dice:coc'
      || type === ATTACK_COMMAND
      || SANITY_DAMAGE_ALIASES.has(type)
      || type === MADNESS_COMMAND
      || type === MADNESS_RESOLVE_COMMAND
      || type === MADNESS_SUMMARY_COMMAND
      || type === MADNESS_SUMMARY_RESOLVE_COMMAND;
  },
  createRoll,
};

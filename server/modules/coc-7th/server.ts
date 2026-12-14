import { randomUUID } from 'node:crypto';
import type {
  CocAttackDetails,
  CocCheckDetails,
  CocDamageRollDetails,
  DiceRollEntry,
  SheetCharacteristicKey,
  SheetReferenceSnapshot,
} from '../../../src/shared/board.js';
import { BoardCommandError, SYSTEM_MISMATCH } from '../../board.js';
import type {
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
  cocDamageGroupsTotal,
  parseCocDamageFormula,
  rollCocDamageGroups,
} from '../../../src/modules/system/coc-7th/damage.js';
import { cocApplyDamageBonusMode, cocDamageBonus } from '../../../src/modules/system/coc-7th/derived.js';

const SYSTEM_ID = 'coc-7th';
const SYSTEM_VERSION = '1.0.0';
const FIELD_COMMAND = 'sheet:coc:field';
const REFERENCE_COMMAND = 'sheet:coc:reference';
const ATTACK_COMMAND = 'dice:coc:attack';
const MAX_VALUE = 9999;
const UNARMED_SKILL_KEY = 'fighting_brawl';
const UNARMED_DAMAGE = '1d3';
const UNARMED_NAME = 'Безоружен';

const WEAPON_FIELD_KEYS = new Set([
  'name', 'kind', 'skillKind', 'skillKey', 'damage', 'summary', 'description',
  'imageAssetId', 'special', 'dbMode', 'subtype', 'range', 'rateOfFire',
  'ammoCurrent', 'ammoMax', 'malfunction',
]);

const SPELL_FIELD_KEYS = new Set(['name', 'cost', 'summary', 'description', 'imageAssetId']);

const NUMERIC_PATHS = new Set<string>([
  ...COC_CHARACTERISTIC_KEYS.map((key) => `characteristics.${key}`),
  ...COC_SKILL_KEYS.map((key) => `skills.${key}`),
  'health.current', 'health.max',
  'magic.current', 'magic.max',
  'luck',
  'sanity.current', 'sanity.max',
  'baseSanity',
  'madness.current',
  'age',
]);

const TEXT_PATHS = new Set<string>(['madness.summary', 'state']);

const CONDITION_PATHS = new Set<string>(
  COC_CONDITION_KEYS.map((key) => `conditions.${key}`),
);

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
    case 'ammoCurrent': weapon.ammoCurrent = numericValue(rawValue); break;
    case 'ammoMax': weapon.ammoMax = numericValue(rawValue); break;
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
 * - `customSkills.<id>.name` and `.value` edit it;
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
    };
    next.customSkills.push(skill);
    return true;
  }

  const match = /^customSkills\.([A-Za-z0-9-]{1,64})\.(name|value|remove)$/.exec(field);
  if (!match) return false;
  const index = customSkillIndex(next, match[1]!);
  const action = match[2];
  if (action === 'name') next.customSkills[index]!.name = customSkillName(rawValue);
  else if (action === 'value') next.customSkills[index]!.value = numericValue(rawValue);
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
    customSkills: data.customSkills.map((skill) => ({ ...skill })),
    conditions: { ...data.conditions },
    weapons: data.weapons.map((weapon) => ({ ...weapon })),
    spells: data.spells.map((spell) => ({ ...spell })),
    quickAccess: data.quickAccess.map((entry) => ({ ...entry })),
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

  if (setCustomSkillField(next, field, rawValue)) return next;
  if (setWeaponField(next, field, rawValue, store, identity)) return next;
  if (setSpellField(next, field, rawValue, store, identity)) return next;
  if (setQuickAccessField(next, field, rawValue)) return next;

  if (CONDITION_PATHS.has(field)) {
    const key = field.slice('conditions.'.length) as CocConditionKey;
    next.conditions[key] = booleanValue(rawValue);
    return next;
  }

  if (NUMERIC_PATHS.has(field)) {
    const value = numericValue(rawValue);
    if (field.startsWith('characteristics.')) {
      next.characteristics[field.slice('characteristics.'.length) as keyof Coc7thSheetData['characteristics']] = value;
    } else if (field.startsWith('skills.')) {
      next.skills[field.slice('skills.'.length) as keyof Coc7thSheetData['skills']] = value;
    } else if (field === 'health.current') next.health.current = value;
    else if (field === 'health.max') next.health.max = value;
    else if (field === 'magic.current') next.magic.current = value;
    else if (field === 'magic.max') next.magic.max = value;
    else if (field === 'luck') next.luck = value;
    else if (field === 'sanity.current') next.sanity.current = value;
    else if (field === 'sanity.max') next.sanity.max = value;
    else if (field === 'baseSanity') next.baseSanity = value;
    else if (field === 'madness.current') next.madness.current = value;
    else if (field === 'age') next.age = value;
    return next;
  }

  if (TEXT_PATHS.has(field)) {
    const value = textValue(rawValue);
    if (field === 'state') next.state = value;
    else next.madness.summary = value;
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

function createRoll(context: SystemRollContext): DiceRollEntry {
  const { identity, command, activeSystem, randomInt } = context;
  if (activeSystem.id !== SYSTEM_ID || activeSystem.version !== SYSTEM_VERSION) {
    throw new BoardCommandError('Бросок d100 доступен только в комнате CoC-7th 1.0.0.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
  if (command.type === ATTACK_COMMAND) {
    return createAttackRoll(context);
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
  migrateRoomSheets,
  verifyRoomSheets,
  handlesRollCommand(type) {
    return type === 'dice:coc' || type === ATTACK_COMMAND;
  },
  createRoll,
};

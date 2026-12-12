/**
 * Persisted CoC-7th sheet shape, schema 1.
 *
 * The sheet stores only user-entered numbers and text. No characteristic,
 * health, magic, luck, sanity or skill formula is evaluated here: this stage
 * defines the structure of the sketch and keeps every value as entered.
 * Unknown top-level keys are left untouched by reads so a future additive
 * field never destroys data written by a newer compatible release.
 */

export const COC_7TH_SHEET_SCHEMA_VERSION = 1;

export const COC_CHARACTERISTIC_KEYS = ['str', 'con', 'siz', 'int', 'pow', 'dex', 'app', 'edu'] as const;
export type CocCharacteristicKey = (typeof COC_CHARACTERISTIC_KEYS)[number];

export const COC_CHARACTERISTIC_LABELS: Record<CocCharacteristicKey, string> = {
  str: 'Сила',
  con: 'Выносливость',
  siz: 'Телосложение',
  int: 'Интеллект',
  pow: 'Мощь разума',
  dex: 'Ловкость',
  app: 'Наружность',
  edu: 'Образование',
};

/**
 * Skills exactly as the user's sketch lists them. The order inside every
 * column is meaningful and must not be sorted or extended automatically.
 */
export const COC_SKILL_COLUMNS = [
  [
    { key: 'accounting', label: 'Бух. учет' },
    { key: 'anthropology', label: 'Антропология' },
    { key: 'appraisal', label: 'Оценка' },
    { key: 'archaeology', label: 'Археология' },
    { key: 'charm', label: 'Обаяние' },
    { key: 'climb', label: 'Лазание' },
    { key: 'credit_rating', label: 'Кредитоспособность' },
    { key: 'cthulhu_mythos', label: 'Мифы Ктулху' },
    { key: 'disguise', label: 'Маскировка' },
    { key: 'dodge', label: 'Уворот' },
    { key: 'drive_auto', label: 'Управление Авто' },
    { key: 'electrical_repair', label: 'Электрика' },
    { key: 'fast_talk', label: 'Красноречие' },
    { key: 'fighting_brawl', label: 'Ближний бой(драка)' },
    { key: 'firearms_handgun', label: 'Стрельба(пистолет)' },
    { key: 'firearms_rifle_shotgun', label: 'Стрельба(винт/дроб)' },
    { key: 'first_aid', label: 'Первая помощь' },
    { key: 'history', label: 'История' },
  ],
  [
    { key: 'intimidate', label: 'Запугивание' },
    { key: 'jump', label: 'Прыжки' },
    { key: 'language_own', label: 'Язык(Родной)' },
    { key: 'law', label: 'Юриспруденция' },
    { key: 'library_use', label: 'Библиотечное дело' },
    { key: 'listen', label: 'Слух' },
    { key: 'locksmith', label: 'Взлом' },
    { key: 'mechanical_repair', label: 'Механика' },
    { key: 'medicine', label: 'Медицина' },
    { key: 'natural_world', label: 'Естествознание' },
    { key: 'navigate', label: 'Ориентирование' },
    { key: 'occult', label: 'Оккультизм' },
    { key: 'operate_heavy_machinery', label: 'Упр. Тяж. Машинами' },
    { key: 'persuade', label: 'Убеждение' },
    { key: 'psychoanalysis', label: 'Психоанализ' },
    { key: 'psychology', label: 'Психология' },
    { key: 'ride', label: 'Верховая езда' },
    { key: 'sleight_of_hand', label: 'Ловкость рук' },
  ],
  [
    { key: 'spot_hidden', label: 'Внимание' },
    { key: 'stealth', label: 'Скрытность' },
    { key: 'swim', label: 'Плавание' },
    { key: 'throw', label: 'Метание' },
    { key: 'track', label: 'Чтение следов' },
  ],
] as const;

export type CocSkillKey = (typeof COC_SKILL_COLUMNS)[number][number]['key'];

export const COC_SKILL_KEYS: readonly CocSkillKey[] = COC_SKILL_COLUMNS
  .flatMap((column) => column.map((skill) => skill.key));

export const COC_SKILL_LABELS: Record<CocSkillKey, string> = Object.fromEntries(
  COC_SKILL_COLUMNS.flatMap((column) => column.map((skill) => [skill.key, skill.label])),
) as Record<CocSkillKey, string>;

export type CocCharacteristicValues = Record<CocCharacteristicKey, number | null>;
export type CocSkillValues = Record<CocSkillKey, number | null>;

export interface CocPair {
  current: number | null;
  max: number | null;
}

/**
 * A skill added by the user through the sheet editor. Custom skills live next
 * to the fixed CoC list, never replace or reorder it, and stay attached to one
 * character sheet. The id is assigned by the server and is only used to
 * address the row in later updates.
 */
export interface CocCustomSkill {
  id: string;
  name: string;
  value: number | null;
}

/**
 * Manual condition switches from the sheet settings window. They are stored
 * as plain booleans and deliberately have no mechanical effect yet: no
 * penalties, rolls, damage or sanity loss are derived from them.
 */
export const COC_CONDITION_KEYS = ['wounded', 'dying', 'temporaryInsanity', 'indefiniteInsanity'] as const;
export type CocConditionKey = (typeof COC_CONDITION_KEYS)[number];
export type CocConditions = Record<CocConditionKey, boolean>;

export interface Coc7thSheetData {
  schemaVersion: typeof COC_7TH_SHEET_SCHEMA_VERSION;
  characteristics: CocCharacteristicValues;
  /** Reserved for the sketch's «Параметры» area; no invented stats yet. */
  parameters: Record<string, number | null>;
  health: CocPair;
  magic: CocPair;
  luck: number | null;
  sanity: CocPair;
  /**
   * Manually tracked starting Sanity («Баз. Рассудок»). It is stored on its
   * own and no longer follows POW. `null` means «not initialized yet» so a
   * legacy sheet can fall back to POW until it is first written.
   */
  baseSanity: number | null;
  madness: { current: number | null; summary: string };
  state: string;
  skills: CocSkillValues;
  /** Additive user-entered skills; old sheets simply have an empty list. */
  customSkills: CocCustomSkill[];
  /** Manual physical/mental state switches; additive and never derived. */
  conditions: CocConditions;
}

export const COC_CUSTOM_SKILL_LIMIT = 100;
export const COC_CUSTOM_SKILL_NAME_MAX = 120;

/** Top-level keys the sheet owns; everything else is preserved verbatim. */
const SHEET_KEYS = new Set<string>([
  'schemaVersion', 'characteristics', 'parameters', 'health', 'magic',
  'luck', 'sanity', 'baseSanity', 'madness', 'state', 'skills', 'customSkills', 'conditions',
]);

export class Coc7thSheetSchemaError extends Error {
  constructor(readonly expectedVersion: number, readonly actualVersion: number | null, message?: string) {
    super(message ?? `Неподдерживаемая схема листа CoC-7th: ожидается ${expectedVersion}, получена ${actualVersion ?? 'неизвестная'}.`);
    this.name = 'Coc7thSheetSchemaError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function numericOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 9999) return null;
  return value;
}

function textOrEmpty(value: unknown, max = 240): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function emptyCharacteristics(): CocCharacteristicValues {
  const values = {} as CocCharacteristicValues;
  for (const key of COC_CHARACTERISTIC_KEYS) values[key] = null;
  return values;
}

function emptySkills(): CocSkillValues {
  const values = {} as CocSkillValues;
  for (const key of COC_SKILL_KEYS) values[key] = null;
  return values;
}

function pairFrom(value: unknown): CocPair {
  const source = isRecord(value) ? value : {};
  return { current: numericOrNull(source.current), max: numericOrNull(source.max) };
}

/** Strict booleans only: malformed or missing switches mean «off». */
function conditionsFrom(value: unknown): CocConditions {
  const source = isRecord(value) ? value : {};
  const conditions = {} as CocConditions;
  for (const key of COC_CONDITION_KEYS) conditions[key] = source[key] === true;
  return conditions;
}

/**
 * Custom skills are read defensively: malformed rows are dropped, duplicate
 * ids keep their first occurrence, and storage order is preserved. Missing
 * `customSkills` (every pre-existing sheet) means an empty list.
 */
function customSkillsFrom(value: unknown): CocCustomSkill[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const skills: CocCustomSkill[] = [];
  for (const entry of value) {
    if (skills.length >= COC_CUSTOM_SKILL_LIMIT) break;
    if (!isRecord(entry)) continue;
    const id = typeof entry.id === 'string' ? entry.id.slice(0, 64) : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    skills.push({
      id,
      name: textOrEmpty(entry.name, COC_CUSTOM_SKILL_NAME_MAX),
      value: numericOrNull(entry.value),
    });
  }
  return skills;
}

export function defaultCoc7thSheetData(): Coc7thSheetData {
  return {
    schemaVersion: COC_7TH_SHEET_SCHEMA_VERSION,
    characteristics: emptyCharacteristics(),
    parameters: {},
    health: { current: null, max: null },
    magic: { current: null, max: null },
    luck: null,
    sanity: { current: null, max: null },
    baseSanity: null,
    madness: { current: null, summary: '' },
    state: '',
    skills: emptySkills(),
    customSkills: [],
    conditions: conditionsFrom(undefined),
  };
}

function parseSource(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return typeof parsed === 'string' && !parsed.trim() ? null : parsed;
  } catch {
    throw new Coc7thSheetSchemaError(
      COC_7TH_SHEET_SCHEMA_VERSION,
      null,
      'Данные листа CoC-7th содержат некорректный JSON. Исходные данные не изменены.',
    );
  }
}

/**
 * Defensive normalization used by reads, server patches and room migration.
 * Missing values become `null`/empty text, never a guessed game value. A future
 * schema is rejected explicitly instead of being shown as an empty sheet.
 */
export function parseCoc7thSheetData(value: unknown): Coc7thSheetData {
  const source = parseSource(value);
  if (source === null || source === undefined) return defaultCoc7thSheetData();
  if (!isRecord(source)) {
    throw new Coc7thSheetSchemaError(
      COC_7TH_SHEET_SCHEMA_VERSION,
      null,
      'Данные листа CoC-7th не являются объектом JSON. Исходные данные не изменены.',
    );
  }
  const actualVersion = typeof source.schemaVersion === 'number' && Number.isInteger(source.schemaVersion)
    ? source.schemaVersion
    : COC_7TH_SHEET_SCHEMA_VERSION;
  if (actualVersion > COC_7TH_SHEET_SCHEMA_VERSION) {
    throw new Coc7thSheetSchemaError(COC_7TH_SHEET_SCHEMA_VERSION, actualVersion);
  }

  const rawCharacteristics = isRecord(source.characteristics) ? source.characteristics : {};
  const characteristics = emptyCharacteristics();
  for (const key of COC_CHARACTERISTIC_KEYS) {
    characteristics[key] = numericOrNull(rawCharacteristics[key]);
  }

  const rawSkills = isRecord(source.skills) ? source.skills : {};
  const skills = emptySkills();
  for (const key of COC_SKILL_KEYS) {
    skills[key] = numericOrNull(rawSkills[key]);
  }

  const parameters: Record<string, number | null> = {};
  if (isRecord(source.parameters)) {
    for (const [key, entry] of Object.entries(source.parameters)) {
      if (key.length > 0 && key.length <= 48) parameters[key] = numericOrNull(entry);
    }
  }

  const rawMadness = isRecord(source.madness) ? source.madness : {};
  const parsed: Coc7thSheetData = {
    schemaVersion: COC_7TH_SHEET_SCHEMA_VERSION,
    characteristics,
    parameters,
    health: pairFrom(source.health),
    magic: pairFrom(source.magic),
    luck: numericOrNull(source.luck),
    sanity: pairFrom(source.sanity),
    baseSanity: numericOrNull(source.baseSanity),
    madness: {
      current: numericOrNull(rawMadness.current),
      summary: textOrEmpty(rawMadness.summary, 240),
    },
    state: textOrEmpty(source.state, 240),
    skills,
    customSkills: customSkillsFrom(source.customSkills),
    conditions: conditionsFrom(source.conditions),
  };
  // Preserve additive top-level fields written by a future compatible release.
  for (const [key, entry] of Object.entries(source)) {
    if (!SHEET_KEYS.has(key)) (parsed as unknown as Record<string, unknown>)[key] = entry;
  }
  return parsed;
}

/** True when the stored payload is already a current-schema object. */
export function isCurrentCoc7thSheetData(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.schemaVersion !== COC_7TH_SHEET_SCHEMA_VERSION) return false;
  try {
    parseCoc7thSheetData(value);
    return true;
  } catch {
    return false;
  }
}

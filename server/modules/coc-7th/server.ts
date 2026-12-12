import { randomUUID } from 'node:crypto';
import type { CocCheckDetails, DiceRollEntry, SheetCharacteristicKey } from '../../../src/shared/board.js';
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
  COC_SKILL_KEYS,
  Coc7thSheetSchemaError,
  defaultCoc7thSheetData,
  isCurrentCoc7thSheetData,
  parseCoc7thSheetData,
  type Coc7thSheetData,
  type CocConditionKey,
  type CocCustomSkill,
} from '../../../src/modules/system/coc-7th/schema.js';

const SYSTEM_ID = 'coc-7th';
const SYSTEM_VERSION = '1.0.0';
const FIELD_COMMAND = 'sheet:coc:field';
const MAX_VALUE = 9999;

const NUMERIC_PATHS = new Set<string>([
  ...COC_CHARACTERISTIC_KEYS.map((key) => `characteristics.${key}`),
  ...COC_SKILL_KEYS.map((key) => `skills.${key}`),
  'health.current', 'health.max',
  'magic.current', 'magic.max',
  'luck',
  'sanity.current', 'sanity.max',
  'baseSanity',
  'madness.current',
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
function setField(data: Coc7thSheetData, field: string, rawValue: unknown): Coc7thSheetData {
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

/**
 * Validates one structural sheet field. This stage deliberately has no game
 * formulas: the server only stores the number or text the user entered.
 */
function executeSheetCommand(context: SystemSheetCommandContext): boolean {
  const { store, command, sheet } = context;
  if (command.type !== FIELD_COMMAND) return false;
  if (Object.keys(command).some((key) => !['type', 'requestId', 'sheetId', 'field', 'value'].includes(key))) {
    throw new BoardCommandError('Некорректная команда листа CoC-7th.');
  }
  if (typeof command.field !== 'string' || !command.field || command.field.length > 80) {
    throw new BoardCommandError('Не указано поле листа CoC-7th.');
  }
  const data = readSheetData(sheet.systemData);
  const next = setField(data, command.field, command.value);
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

function createRoll(context: SystemRollContext): DiceRollEntry {
  const { identity, command, activeSystem, randomInt } = context;
  if (activeSystem.id !== SYSTEM_ID || activeSystem.version !== SYSTEM_VERSION) {
    throw new BoardCommandError('Бросок d100 доступен только в комнате CoC-7th 1.0.0.', { code: SYSTEM_MISMATCH, statusCode: 409 });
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
    return type === 'dice:coc';
  },
  createRoll,
};

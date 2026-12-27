import { randomInt, randomUUID } from 'node:crypto';
import type {
  BleachAttackSnapshot,
  BleachReactionKind,
  BleachReactionSnapshot,
  CharacterSheet,
  DiceRollEntry,
  InitiativeEntry,
  SheetReferenceSnapshot,
} from '../../../src/shared/board.js';
import { BoardCommandError, SYSTEM_MISMATCH } from '../../board.js';
import type { Identity, RoomStore } from '../../store.js';
import type {
  SystemInitiativeCommandContext,
  SystemRollContext,
  SystemRoomMigrationContext,
  SystemRoomMigrationReport,
  SystemRoomVerificationContext,
  SystemServerModule,
  SystemSheetChanges,
  SystemSheetCommandContext,
  SystemSheetDefaults,
  SystemTokenImageChanges,
  SystemTokenSheetDefaults,
} from '../../system-contract.js';
import {
  BLEACH_WTM_LATEST_VERSION,
  BLEACH_WTM_SYSTEM_ID,
  BLEACH_WTM_V4_SHEET_SCHEMA_VERSION,
} from '../../../src/modules/system/bleach-wtm/module.js';
import {
  BLEACH_WTM_ABILITY_FOLDER_NAME_LIMIT,
  BLEACH_WTM_ABILITY_FOLDERS_MAX,
  BLEACH_WTM_EFFECT_COST_LABELS,
  BLEACH_WTM_EFFECT_COST_RESOURCES,
  BLEACH_WTM_LIMITS,
  BleachWtmSheetSchemaError,
  bleachWtmHasCombo,
  bleachWtmHasDragonScales,
  bleachWtmHasGinto,
  bleachWtmHasRevancha,
  calculateBleachWtmDerived,
  clampBleachWtmResources,
  createDefaultBleachWtmV4SheetData,
  defaultBleachWtmV4Characteristics,
  effectiveBleachWtmV4Gallery,
  isBleachWtmAttributeKey,
  isBleachWtmEffectCostResource,
  isBleachWtmSkillKey,
  migrateBleachWtmToV4,
  parseBleachWtmV4SheetData,
  defaultBleachWtmRollPresetOptions,
  type BleachWtmAbility,
  type BleachWtmAbilityFolder,
  type BleachWtmCustomCounter,
  type BleachWtmEffectCostResource,
  type BleachWtmPresetCustomCounterCost,
  type BleachWtmExperienceExpense,
  type BleachWtmPresetEffectCost,
  type BleachWtmRollPreset,
  type BleachWtmRollPresetOptions,
  type BleachWtmSpecialEffect,
  type BleachWtmV4SheetData,
} from '../../../src/modules/system/bleach-wtm/schema-1.3.0.js';
import { bleachWtmSelectedAssetId, parseImageCrop, type BleachWtmImage } from '../../../src/modules/system/bleach-wtm/schema.js';
import {
  bleachWtmBlockDamageAbsorbed,
  bleachWtmFinalizeIncomingDamage,
  bleachWtmHasMechanic,
  bleachWtmHasQuincyCombatStyle,
  bleachWtmOnEncounterStart,
  bleachWtmQuincyTechniques,
  bleachWtmResolveQuincyEffects,
  bleachWtmRollOptions,
  BLEACH_WTM_MECHANIC_IDS,
  BLEACH_WTM_QUINCY_TECHNIQUE_LIMIT,
  BLEACH_WTM_ROLL_OPTION_DEFINITIONS,
} from '../../../src/modules/system/bleach-wtm/mechanics.js';
import {
  BLEACH_ABILITY_REIATSU_NOTE_LENGTH,
  BLEACH_ABILITY_TAGS_MAX,
  BLEACH_ABILITY_TAG_LENGTH,
} from '../../../src/shared/bleach-catalog.js';
import { resolveBleachCatalogAdditions } from '../../bleach-catalog.js';
import {
  BLEACH_DICE_MODIFIER_LIMIT,
  BLEACH_DICE_SIDES,
  BLEACH_MAX_DICE_COUNT,
  bleachBlockBaseDiceCount,
  bleachDodgeBaseDiceCount,
  calculateBleachRoll,
  resolveBleachAcceptDamage,
  resolveBleachBlockDamage,
  resolveBleachDodgeDamage,
  rollBleachReactionDice,
  validateBleachRollSelection,
  type BleachStatRef,
} from '../../../src/modules/system/bleach-wtm/roll-1.2.0.js';

const owns = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertKeys(command: Record<string, unknown>, allowed: readonly string[], label = 'Команда'): void {
  const allowedSet = new Set(['type', 'requestId', 'sheetId', ...allowed]);
  if (Object.keys(command).some((key) => !allowedSet.has(key))) {
    throw new BoardCommandError(`${label} содержит недопустимые поля.`);
  }
}

function objectValue(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new BoardCommandError(`${label} должен быть объектом.`);
  return value;
}

function text(value: unknown, label: string, maxLength: number, allowEmpty = true): string {
  if (typeof value !== 'string') throw new BoardCommandError(`${label}: ожидается текст.`);
  const trimmed = value.trim();
  if ((!allowEmpty && trimmed.length < 1) || trimmed.length > maxLength) {
    throw new BoardCommandError(`${label}: допустимо ${allowEmpty ? 'до' : 'от 1 до'} ${maxLength} символов.`);
  }
  return trimmed;
}

function integer(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new BoardCommandError(`Недопустимое значение ${label} (допустимо от ${min} до ${max}).`);
  }
  return value;
}

function accessibleAssetId(value: unknown, store: RoomStore, identity: Identity, label: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !value || value.length > 64) {
    throw new BoardCommandError(`${label}: выберите изображение.`);
  }
  if (!store.getAsset(value) || !store.canReadAsset(value, identity)) {
    throw new BoardCommandError(`${label}: изображение недоступно.`);
  }
  return value;
}

function requireBleachV4Sheet(sheet: { systemId: string; systemVersion: string }): void {
  if (sheet.systemId !== BLEACH_WTM_SYSTEM_ID || sheet.systemVersion !== BLEACH_WTM_LATEST_VERSION) {
    throw new BoardCommandError('Действие доступно только для листов Bleach-WTM 1.3.0.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
}

function readSheetData(sheet: CharacterSheet): BleachWtmV4SheetData {
  try {
    return parseBleachWtmV4SheetData(sheet.systemData);
  } catch (error) {
    if (error instanceof BleachWtmSheetSchemaError) {
      throw new BoardCommandError(error.message, { code: error.code, statusCode: 409 });
    }
    throw new BoardCommandError('Данные листа Bleach-WTM повреждены. Обратитесь к ведущему.');
  }
}

function readAssetIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > BLEACH_WTM_LIMITS.maxGalleryImages) {
    throw new BoardCommandError('Галерея изображений Bleach-WTM содержит недопустимый список.');
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string' || !entry || entry.length > 64) {
      throw new BoardCommandError('Галерея изображений Bleach-WTM содержит недопустимый ресурс.');
    }
    if (seen.has(entry)) throw new BoardCommandError('Одно и то же изображение нельзя добавить в галерею дважды.');
    seen.add(entry);
    result.push(entry);
  }
  return result;
}

function readSelectedImage(value: unknown, assetIds: readonly string[]): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !value || value.length > 64) {
    throw new BoardCommandError('Выберите активное изображение из галереи листа.');
  }
  if (!assetIds.includes(value)) {
    throw new BoardCommandError('Активное изображение отсутствует в галерее листа.');
  }
  return value;
}

function readRequestId(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !value || value.length > 96) {
    throw new BoardCommandError('Некорректный идентификатор запроса.');
  }
  return value;
}

/**
 * Resolves a placed token for a sheet. A client-supplied token is only accepted
 * when it actually points at the requested sheet; otherwise the server picks a
 * placement itself.
 */
function resolveSheetTokenId(store: RoomStore, sheetId: string, requested: unknown): string | null {
  if (requested !== undefined && requested !== null) {
    const tokenId = text(requested, 'ID токена', 64, false);
    const token = store.getBoardToken(tokenId);
    if (!token || token.sheetId !== sheetId) {
      throw new BoardCommandError('Токен не связан с выбранным листом.');
    }
    return token.id;
  }
  return store.getBoardTokensForSheet(sheetId)[0]?.id ?? null;
}

function saveData(store: RoomStore, sheetId: string, data: BleachWtmV4SheetData): void {
  // A viewer projection is never persisted: the database always keeps the
  // full GM-owned sheet.
  const persisted = { ...data };
  delete persisted.viewer;
  store.updateSheet(sheetId, { systemData: persisted });
}

function findAbility(data: BleachWtmV4SheetData, idValue: unknown): BleachWtmAbility {
  const id = text(idValue, 'ID способности', 64, false);
  const ability = data.abilities.find((entry) => entry.id === id);
  if (!ability) throw new BoardCommandError('Способность не найдена.');
  return ability;
}

function findAbilityFolder(data: BleachWtmV4SheetData, idValue: unknown): BleachWtmAbilityFolder {
  const id = text(idValue, 'ID папки', 64, false);
  const folder = (data.abilityFolders ?? []).find((entry) => entry.id === id);
  if (!folder) throw new BoardCommandError('Папка не найдена.');
  return folder;
}

function readAbilityTags(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > BLEACH_ABILITY_TAGS_MAX) {
    throw new BoardCommandError(`Теги способности: допустимо не более ${BLEACH_ABILITY_TAGS_MAX} значений.`);
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (typeof raw !== 'string') throw new BoardCommandError('Тег способности должен быть текстом.');
    const tag = raw.trim();
    if (!tag || tag.length > BLEACH_ABILITY_TAG_LENGTH) {
      throw new BoardCommandError(`Тег способности: допустимо от 1 до ${BLEACH_ABILITY_TAG_LENGTH} символов.`);
    }
    if (tag.toLocaleLowerCase() === 'игромехан') continue;
    const unique = tag.toLowerCase();
    if (seen.has(unique)) continue;
    seen.add(unique);
    result.push(tag);
  }
  return result;
}

function readReiatsuCostNote(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new BoardCommandError('Стоимость Реяцу должна быть текстом.');
  const note = value.trim();
  if (!note) return null;
  if (note.length > BLEACH_ABILITY_REIATSU_NOTE_LENGTH) {
    throw new BoardCommandError(`Стоимость Реяцу: допустимо до ${BLEACH_ABILITY_REIATSU_NOTE_LENGTH} символов.`);
  }
  return note;
}

/**
 * Validates an explicit Quincy technique selection. Only abilities that are
 * currently eligible (type «Игромехан» + tag «Прием Квинси») are accepted, and
 * the style ability itself is never a technique.
 */
function readQuincyTechniqueSelection(
  data: BleachWtmV4SheetData,
  value: unknown,
  rollType: 'check' | 'attack',
): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new BoardCommandError('Приёмы Квинси должны быть списком.');
  if (!value.length) return [];
  if (rollType !== 'attack') {
    throw new BoardCommandError('Приёмы Квинси доступны только для атаки.');
  }
  if (!bleachWtmHasQuincyCombatStyle(data.abilities)) {
    throw new BoardCommandError('Способность «Стиль боя Квинси» отсутствует на листе.');
  }
  const available = new Map(
    bleachWtmQuincyTechniques(data.abilities).map((technique) => [technique.id, technique]),
  );
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    const id = text(raw, 'ID приёма Квинси', 64, false);
    if (seen.has(id)) continue;
    if (!available.has(id)) throw new BoardCommandError('Приём Квинси недоступен на листе.');
    if (result.length >= BLEACH_WTM_QUINCY_TECHNIQUE_LIMIT) {
      throw new BoardCommandError('Выбрано слишком много приёмов Квинси.');
    }
    seen.add(id);
    result.push(id);
  }
  return result;
}

function bleachAbilityReference(sheet: CharacterSheet, ability: BleachWtmAbility): SheetReferenceSnapshot {
  return {
    type: 'ability',
    imageAssetId: ability.imageAssetId,
    name: ability.name || 'Способность',
    source: sheet.characterName || null,
    timing: null,
    cost: null,
    range: null,
    target: null,
    fetter: null,
    madness: null,
    madnessSpent: null,
    description: ability.description,
    sheetId: sheet.id,
    itemId: ability.id,
  };
}

function findPreset(data: BleachWtmV4SheetData, idValue: unknown): BleachWtmRollPreset {
  const id = text(idValue, 'ID пресета', 64, false);
  const preset = (data.presets ?? []).find((entry) => entry.id === id);
  if (!preset) throw new BoardCommandError('Пресет не найден.');
  return preset;
}

function readPresetSelection(data: BleachWtmV4SheetData, value: unknown): BleachStatRef[] {
  const selection = parseSelection(value).map((entry) => ({ ...entry }));
  const validation = validateBleachRollSelection(selection, data);
  if (!validation.ok) {
    throw new BoardCommandError(validation.error || 'Недопустимая комбинация показателей пресета.');
  }
  return selection;
}

function readPresetRollType(value: unknown): 'check' | 'attack' {
  if (value === 'check' || value === 'attack') return value;
  throw new BoardCommandError('Тип броска пресета должен быть check или attack.');
}

function readPresetReiatsuCost(value: unknown): number {
  if (value === undefined) return 0;
  return integer(value, 'стоимость Реяцу', 0, BLEACH_WTM_LIMITS.statMax);
}

function effectCostResourceAvailable(
  data: BleachWtmV4SheetData,
  resource: BleachWtmEffectCostResource,
): boolean {
  switch (resource) {
    case 'revancha': return bleachWtmHasRevancha(data);
    case 'combo': return bleachWtmHasCombo(data);
    case 'dragonScales': return bleachWtmHasDragonScales(data);
    case 'ginto': return bleachWtmHasGinto(data);
  }
}

/**
 * Validates the saved counter costs against the current sheet. Only stable
 * resource keys and positive amounts are kept; current counter values are
 * deliberately not part of the preset.
 */
function readPresetCustomCounterCosts(
  data: BleachWtmV4SheetData,
  value: unknown,
): BleachWtmPresetCustomCounterCost[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new BoardCommandError('Расход пользовательских счётчиков должен быть списком.');
  }
  const counters = data.customCounters ?? [];
  if (value.length > Math.max(1, counters.length)) {
    throw new BoardCommandError('В пресете указано слишком много пользовательских счётчиков.');
  }
  const byId = new Map(counters.map((entry) => [entry.id, entry]));
  const result: BleachWtmPresetCustomCounterCost[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!isRecord(entry)) {
      throw new BoardCommandError('Некорректная настройка расхода пользовательских счётчиков.');
    }
    if (Object.keys(entry).some((key) => key !== 'counterId' && key !== 'amount')) {
      throw new BoardCommandError('Настройка расхода пользовательских счётчиков содержит недопустимые поля.');
    }
    const counterId = text(entry.counterId, 'ID счётчика', 64, false);
    const counter = byId.get(counterId);
    if (!counter) {
      throw new BoardCommandError('Пользовательский счётчик отсутствует на листе персонажа.');
    }
    if (seen.has(counterId)) {
      throw new BoardCommandError(`Счётчик «${counter.name}» указан в пресете более одного раза.`);
    }
    seen.add(counterId);
    result.push({
      counterId,
      amount: integer(entry.amount, `количество для «${counter.name}»`, 1, BLEACH_WTM_LIMITS.statMax),
    });
  }
  return result;
}

function readPresetEffectCosts(
  data: BleachWtmV4SheetData,
  value: unknown,
): BleachWtmPresetEffectCost[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new BoardCommandError('Расход особых эффектов должен быть списком.');
  }
  if (value.length > BLEACH_WTM_EFFECT_COST_RESOURCES.length) {
    throw new BoardCommandError('В пресете указано слишком много счётчиков особых эффектов.');
  }
  const result: BleachWtmPresetEffectCost[] = [];
  const seen = new Set<BleachWtmEffectCostResource>();
  for (const entry of value) {
    if (!isRecord(entry)) {
      throw new BoardCommandError('Некорректная настройка расхода особых эффектов.');
    }
    if (Object.keys(entry).some((key) => key !== 'resource' && key !== 'amount')) {
      throw new BoardCommandError('Настройка расхода особых эффектов содержит недопустимые поля.');
    }
    if (!isBleachWtmEffectCostResource(entry.resource)) {
      throw new BoardCommandError('Неизвестный счётчик особого эффекта.');
    }
    const label = BLEACH_WTM_EFFECT_COST_LABELS[entry.resource];
    if (!effectCostResourceAvailable(data, entry.resource)) {
      throw new BoardCommandError(`Счётчик «${label}» отсутствует на листе персонажа.`);
    }
    if (seen.has(entry.resource)) {
      throw new BoardCommandError(`Счётчик «${label}» указан в пресете более одного раза.`);
    }
    seen.add(entry.resource);
    result.push({
      resource: entry.resource,
      amount: integer(entry.amount, `количество для «${label}»`, 1, BLEACH_WTM_LIMITS.statMax),
    });
  }
  return result;
}

function readPresetOptions(
  data: BleachWtmV4SheetData,
  rollType: 'check' | 'attack',
  value: unknown,
  base: BleachWtmRollPresetOptions = defaultBleachWtmRollPresetOptions(),
): BleachWtmRollPresetOptions {
  const next = { ...base };
  const options = value === undefined ? {} : objectValue(value, 'Опции пресета');
  const allowed = new Set(['diceModifier', 'attackDamageModifier', 'hadoEnabled', 'hadoDamage', 'heiligPfeil']);
  if (Object.keys(options).some((key) => !allowed.has(key))) {
    throw new BoardCommandError('Опции пресета содержат недопустимые поля.');
  }

  if (owns(options, 'diceModifier')) {
    next.diceModifier = integer(
      options.diceModifier,
      'модификатор количества кубиков',
      -BLEACH_DICE_MODIFIER_LIMIT,
      BLEACH_DICE_MODIFIER_LIMIT,
    );
  }
  if (owns(options, 'attackDamageModifier')) {
    next.attackDamageModifier = integer(
      options.attackDamageModifier,
      'модификатор урона оружия',
      BLEACH_WTM_LIMITS.modifierMin,
      BLEACH_WTM_LIMITS.modifierMax,
    );
  }

  const availableIds = new Set(bleachWtmRollOptions(data.abilities).map((definition) => definition.id));
  const fieldDefinitions = new Map(
    BLEACH_WTM_ROLL_OPTION_DEFINITIONS.flatMap((definition) =>
      definition.fields.map((field) => [field.key, { definition, field }] as const)),
  );
  for (const key of ['hadoEnabled', 'hadoDamage', 'heiligPfeil'] as const) {
    if (!owns(options, key)) continue;
    const entry = fieldDefinitions.get(key);
    if (!entry) throw new BoardCommandError('Опция пресета содержит недопустимое поле.');
    const raw = options[key];
    const active = typeof raw === 'boolean' ? raw : raw !== 0;
    if (active && !availableIds.has(entry.definition.id)) {
      throw new BoardCommandError(`Опция «${entry.definition.label}» недоступна на листе.`);
    }
    if (entry.field.kind === 'toggle') {
      if (typeof raw !== 'boolean') throw new BoardCommandError('Недопустимое значение флажка Хадо.');
      next.hadoEnabled = raw;
      continue;
    }
    const max = entry.field.maxFromSkill
      ? Math.min(entry.field.max, data.skills[entry.field.maxFromSkill])
      : entry.field.max;
    const parsed = integer(raw, entry.field.label, entry.field.min, max);
    if (key === 'hadoDamage') next.hadoDamage = parsed;
    else next.heiligPfeil = parsed;
  }

  if (rollType !== 'attack') {
    const explicitAttackOption = (
      (owns(options, 'attackDamageModifier') && next.attackDamageModifier !== 0)
      || (owns(options, 'hadoEnabled') && next.hadoEnabled)
      || (owns(options, 'hadoDamage') && next.hadoDamage !== 0)
      || (owns(options, 'heiligPfeil') && next.heiligPfeil !== 0)
    );
    if (explicitAttackOption) {
      throw new BoardCommandError('Параметры атаки доступны только для типа броска «Атака».');
    }
    next.attackDamageModifier = 0;
    next.hadoEnabled = false;
    next.hadoDamage = 0;
    next.heiligPfeil = 0;
  } else {
    if (!next.hadoEnabled) {
      if (owns(options, 'hadoDamage') && next.hadoDamage !== 0) {
        throw new BoardCommandError('Урон Хадо указывается только при включённом Хадо.');
      }
      next.hadoDamage = 0;
    }
    if (next.heiligPfeil > 0 && !availableIds.has('heiligPfeil')) {
      throw new BoardCommandError('Опция «Heilig Pfeil» недоступна на листе.');
    }
  }
  return next;
}

function readPresetAbilityId(data: BleachWtmV4SheetData, value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const id = text(value, 'ID основной способности', 64, false);
  if (!data.abilities.some((entry) => entry.id === id)) {
    throw new BoardCommandError('Основная способность пресета не найдена.');
  }
  return id;
}

function presetAbilityIds(preset: BleachWtmRollPreset): string[] {
  if (preset.abilityIds?.length) return preset.abilityIds;
  return preset.abilityId ? [preset.abilityId] : [];
}

function readPresetAbilityIds(data: BleachWtmV4SheetData, value: unknown): string[] {
  if (!Array.isArray(value)) throw new BoardCommandError('Способности для чата должны быть списком.');
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const id = text(entry, 'ID способности для чата', 64, false);
    if (seen.has(id)) throw new BoardCommandError('Способности для чата не должны повторяться.');
    if (!data.abilities.some((ability) => ability.id === id)) {
      throw new BoardCommandError('Способность для чата не найдена.');
    }
    seen.add(id);
    result.push(id);
  }
  return result;
}

function readPresetChatAbilityIds(
  data: BleachWtmV4SheetData,
  command: Record<string, unknown>,
): string[] {
  if (command.abilityIds !== undefined) {
    const ids = readPresetAbilityIds(data, command.abilityIds);
    if (command.abilityId !== undefined && command.abilityId !== null) {
      const legacy = readPresetAbilityId(data, command.abilityId);
      if (legacy && ids[0] !== legacy) {
        throw new BoardCommandError('Основная способность должна быть первой в списке способностей для чата.');
      }
    }
    return ids;
  }
  const legacy = readPresetAbilityId(data, command.abilityId);
  return legacy ? [legacy] : [];
}

function readLinkedAbilityIds(
  data: BleachWtmV4SheetData,
  abilityId: string,
  value: unknown,
): string[] {
  if (!Array.isArray(value)) throw new BoardCommandError('Связанные способности должны быть списком.');
  if (value.length > BLEACH_WTM_LIMITS.maxLinkedAbilities) {
    throw new BoardCommandError(`Можно связать не более ${BLEACH_WTM_LIMITS.maxLinkedAbilities} способностей.`);
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const id = text(entry, 'ID связанной способности', 64, false);
    if (id === abilityId) throw new BoardCommandError('Способность не может ссылаться на саму себя.');
    if (seen.has(id)) throw new BoardCommandError('Связанные способности не должны повторяться.');
    if (!data.abilities.some((ability) => ability.id === id)) {
      throw new BoardCommandError('Связанная способность не найдена.');
    }
    seen.add(id);
    result.push(id);
  }

  // A new cycle can only appear through the edited ability's outgoing links.
  const graph = new Map<string, string[]>();
  for (const ability of data.abilities) {
    graph.set(ability.id, ability.id === abilityId ? result : (ability.linkedAbilityIds ?? []));
  }
  const visiting = new Set<string>();
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return true;
    visiting.add(id);
    for (const next of graph.get(id) ?? []) {
      if (visit(next)) return true;
    }
    visiting.delete(id);
    return false;
  };
  if (visit(abilityId)) throw new BoardCommandError('Связанные способности образуют цикл.');
  return result;
}

function findExpense(data: BleachWtmV4SheetData, idValue: unknown): BleachWtmExperienceExpense {
  const id = text(idValue, 'ID записи опыта', 64, false);
  const expense = data.experienceExpenses.find((entry) => entry.id === id);
  if (!expense) throw new BoardCommandError('Запись расхода опыта не найдена.');
  return expense;
}

function findEffect(data: BleachWtmV4SheetData, idValue: unknown): BleachWtmSpecialEffect {
  const id = text(idValue, 'ID эффекта', 64, false);
  const effect = data.effects.find((entry) => entry.id === id);
  if (!effect) throw new BoardCommandError('Эффект не найден.');
  return effect;
}

/**
 * Builds the initiative list from current placements on the active scene.
 * Speed is frozen here; later sheet edits never reorder the generated list.
 */
function buildInitiativeEntries(store: RoomStore): InitiativeEntry[] {
  const entries: InitiativeEntry[] = [];
  for (const token of store.getBoardTokens(store.activeScene)) {
    if (!token.sheetId) continue;
    const sheet = store.getSheet(token.sheetId);
    if (!sheet || sheet.systemId !== BLEACH_WTM_SYSTEM_ID || sheet.systemVersion !== BLEACH_WTM_LATEST_VERSION) continue;
    let speed: number;
    try {
      speed = calculateBleachWtmDerived(readSheetData(sheet)).speed;
    } catch {
      continue;
    }
    entries.push({
      id: randomUUID(),
      placementId: token.id,
      tokenId: token.tokenId,
      sheetId: sheet.id,
      name: token.name || sheet.characterName || 'Без имени',
      assetId: token.assetId,
      speed,
      kind: sheet.assignedPlayerId ? 'player' : 'npc',
      instanceLabel: null,
    });
  }

  // Same-name copies remain separate entries but get a compact ordinal so the
  // GM can tell them apart.
  const sameName = new Map<string, number>();
  for (const entry of entries) sameName.set(entry.name, (sameName.get(entry.name) ?? 0) + 1);
  const ordinals = new Map<string, number>();
  for (const entry of entries) {
    if ((sameName.get(entry.name) ?? 0) < 2) continue;
    const next = (ordinals.get(entry.name) ?? 0) + 1;
    ordinals.set(entry.name, next);
    entry.instanceLabel = next;
  }

  // JavaScript sort is stable: equal Speed inside one category keeps the
  // board placement order. Players win ties against NPCs.
  return entries.sort((left, right) => {
    if (left.speed !== right.speed) return right.speed - left.speed;
    if (left.kind === right.kind) return 0;
    return left.kind === 'player' ? -1 : 1;
  });
}

/** Adds exactly one current Reiatsu to every unique sheet placed on the scene. */
function restoreRoundReiatsu(store: RoomStore, sheetIds: readonly string[]): number {
  let restored = 0;
  for (const sheetId of sheetIds) {
    const sheet = store.getSheet(sheetId);
    if (!sheet || sheet.systemId !== BLEACH_WTM_SYSTEM_ID || sheet.systemVersion !== BLEACH_WTM_LATEST_VERSION) continue;
    let data: BleachWtmV4SheetData;
    try {
      data = readSheetData(sheet);
    } catch {
      continue;
    }
    const max = calculateBleachWtmDerived(data).maxReiatsu;
    const next = Math.min(data.resources.reiatsu + 1, max);
    if (next === data.resources.reiatsu) continue;
    data.resources.reiatsu = next;
    store.updateSheetSystemData(sheetId, data);
    restored += 1;
  }
  return restored;
}

/**
 * onEncounterStart: a freshly generated initiative is the only place that
 * resets Revancha. Unique sheet ids mean two placements of one token cannot
 * reset (or otherwise touch) the same sheet twice. Panel opens, round ends and
 * reordering never call this.
 */
function resetEncounterResources(store: RoomStore): number {
  const sheetIds = new Set<string>();
  for (const token of store.getBoardTokens(store.activeScene)) {
    if (token.sheetId) sheetIds.add(token.sheetId);
  }
  let reset = 0;
  for (const sheetId of sheetIds) {
    const sheet = store.getSheet(sheetId);
    if (!sheet || sheet.systemId !== BLEACH_WTM_SYSTEM_ID || sheet.systemVersion !== BLEACH_WTM_LATEST_VERSION) continue;
    let data: BleachWtmV4SheetData;
    try {
      data = readSheetData(sheet);
    } catch {
      continue;
    }
    let changed = false;
    if (bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.chadRevancha)) {
      const next = bleachWtmOnEncounterStart(data.abilities);
      if (data.resources.revancha !== next) {
        data.resources.revancha = next;
        changed = true;
      }
    }
    if (bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.ichigoFuriousFighter)) {
      if (data.resources.combo !== 0) {
        data.resources.combo = 0;
        changed = true;
      }
    }
    if (bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.inoueDragonPrincess)) {
      if (data.resources.dragonScales !== 0) {
        data.resources.dragonScales = 0;
        changed = true;
      }
    }
    if (data.resources.firstTransformation) {
      data.resources.firstTransformation = false;
      changed = true;
    }
    if (data.resources.secondTransformation) {
      data.resources.secondTransformation = false;
      changed = true;
    }
    if (!changed) continue;
    store.updateSheetSystemData(sheetId, data);
    reset += 1;
  }
  return reset;
}

function executeInitiativeCommand(context: SystemInitiativeCommandContext): unknown {
  const { store, identity, command } = context;
  if (identity.role !== 'gm') {
    throw new BoardCommandError('Управлять инициативой может только ведущий.', { statusCode: 403 });
  }

  switch (command.type) {
    case 'initiative:generate': {
      assertKeys(command, [], 'Команда генерации инициативы');
      // New encounter: reset Revancha once per unique placed sheet.
      resetEncounterResources(store);
      const initiative = store.setInitiative(buildInitiativeEntries(store));
      context.result = initiative;
      return initiative;
    }
    case 'initiative:clear': {
      assertKeys(command, [], 'Команда очистки инициативы');
      const initiative = store.clearInitiative();
      context.result = initiative;
      return initiative;
    }
    case 'initiative:reorder': {
      assertKeys(command, ['order'], 'Команда порядка инициативы');
      const order = command.order;
      if (!Array.isArray(order) || order.length > 500 || order.some((id) => typeof id !== 'string' || !id || id.length > 64)) {
        throw new BoardCommandError('Некорректный порядок инициативы.');
      }
      let initiative;
      try {
        initiative = store.reorderInitiative(order as string[]);
      } catch {
        throw new BoardCommandError('Некорректный порядок инициативы.');
      }
      context.result = initiative;
      return initiative;
    }
    case 'initiative:end-round': {
      assertKeys(command, [], 'Команда завершения раунда');
      const requestId = typeof command.requestId === 'string' && command.requestId ? command.requestId.slice(0, 64) : undefined;
      let outcome;
      try {
        outcome = store.advanceInitiativeRound(requestId, (sheetIds) => restoreRoundReiatsu(store, sheetIds));
      } catch (error) {
        if (error instanceof Error && error.message === 'Инициатива не сгенерирована.') {
          throw new BoardCommandError(error.message);
        }
        throw new BoardCommandError('Не удалось завершить раунд.');
      }
      context.result = {
        round: outcome.initiative.round,
        applied: outcome.applied,
        restored: outcome.restoredCount,
      };
      return context.result;
    }
    default:
      throw new BoardCommandError('Неизвестная команда инициативы.');
  }
}

function executeSheetCommand(context: SystemSheetCommandContext): boolean {
  const { command, sheet, store, identity } = context;
  requireBleachV4Sheet(sheet);

  switch (command.type) {
    case 'sheet:bleach:images:set': {
      assertKeys(command, ['assetIds', 'selectedAssetId'], 'Команда галереи Bleach-WTM');
      if (!owns(command, 'assetIds') || !owns(command, 'selectedAssetId')) {
        throw new BoardCommandError('Команда галереи должна содержать список изображений и активное изображение.');
      }
      const assetIds = readAssetIds(command.assetIds);
      for (const assetId of assetIds) {
        if (!store.getAsset(assetId) || !store.canReadAsset(assetId, identity)) {
          throw new BoardCommandError('Изображение недоступно в этой комнате.');
        }
      }
      const selectedAssetId = readSelectedImage(command.selectedAssetId, assetIds);
      if (sheet.kind === 'token' && !selectedAssetId) {
        throw new BoardCommandError('У токена должно оставаться активное изображение.');
      }
      const data = readSheetData(sheet);
      const byAssetId = new Map(data.images.map((image) => [image.assetId, image]));
      const images: BleachWtmImage[] = assetIds.map((assetId) => {
        const existing = byAssetId.get(assetId);
        return {
          id: existing?.id ?? randomUUID(),
          assetId,
          ...(existing?.crop ? { crop: existing.crop } : {}),
        };
      });
      const nextData: BleachWtmV4SheetData = { ...data, images };
      store.updateSheet(sheet.id, { systemData: nextData, portraitAssetId: selectedAssetId, tokenAssetId: null });
      context.result = { images, selectedAssetId };
      return true;
    }

    case 'sheet:bleach:image:crop': {
      assertKeys(command, ['assetId', 'crop'], 'Команда кадрирования Bleach-WTM');
      const assetId = accessibleAssetId(command.assetId, store, identity, 'Изображение');
      if (!assetId) throw new BoardCommandError('Укажите изображение для кадрирования.');
      const data = readSheetData(sheet);
      const gallery = effectiveBleachWtmV4Gallery(data, sheet.portraitAssetId, sheet.tokenAssetId);
      if (!gallery.some((image) => image.assetId === assetId)) {
        throw new BoardCommandError('Изображение не входит в галерею этого листа.');
      }
      let nextCrop: ReturnType<typeof parseImageCrop> = undefined;
      if (command.crop !== null) {
        nextCrop = parseImageCrop(command.crop);
        if (!nextCrop) throw new BoardCommandError('Некорректные параметры кадрирования.');
      }
      const images: BleachWtmImage[] = gallery.map((image) => {
        if (image.assetId !== assetId) return image;
        return nextCrop ? { id: image.id, assetId: image.assetId, crop: nextCrop } : { id: image.id, assetId: image.assetId };
      });
      const nextData: BleachWtmV4SheetData = { ...data, images };
      store.updateSheet(sheet.id, { systemData: nextData });
      context.result = { assetId, crop: nextCrop ?? null };
      return true;
    }

    case 'sheet:bleach:resource:set': {
      assertKeys(command, ['hp', 'reiatsu', 'revancha', 'combo', 'dragonScales', 'ginto', 'firstTransformation', 'secondTransformation'], 'Команда ресурсов Bleach-WTM');
      if (!owns(command, 'hp') && !owns(command, 'reiatsu') && !owns(command, 'revancha') && !owns(command, 'combo')
        && !owns(command, 'dragonScales') && !owns(command, 'ginto') && !owns(command, 'firstTransformation') && !owns(command, 'secondTransformation')) {
        throw new BoardCommandError('Укажите значение ресурса Bleach-WTM.');
      }
      const data = readSheetData(sheet);
      if (owns(command, 'revancha') && !bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.chadRevancha)) {
        throw new BoardCommandError('Счётчик Revancha доступен только при способности Revancha.');
      }
      if (owns(command, 'combo') && !bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.ichigoFuriousFighter)) {
        throw new BoardCommandError('Счётчик Комбо доступен только при способности «Неистовый боец».');
      }
      if (owns(command, 'dragonScales') && !bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.inoueDragonPrincess)) {
        throw new BoardCommandError('Счётчик Чешуек дракона доступен только при способности «Принцесса-дракон».');
      }
      if (owns(command, 'ginto') && !bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.ishidaGinto)) {
        throw new BoardCommandError('Счётчик Гинто доступен только при способности «Гинто».');
      }
      if (owns(command, 'firstTransformation') && !bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.inoueFirstTransformation)) {
        throw new BoardCommandError('Первая трансформация доступна только при соответствующей способности.');
      }
      if (owns(command, 'secondTransformation') && !bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.inoueSecondTransformation)) {
        throw new BoardCommandError('Вторая трансформация доступна только при соответствующей способности.');
      }
      if (owns(command, 'hp')) {
        data.resources.hp = integer(command.hp, 'здоровье', 0, BLEACH_WTM_LIMITS.experienceMax);
      }
      if (owns(command, 'reiatsu')) {
        data.resources.reiatsu = integer(command.reiatsu, 'Реяцу', BLEACH_WTM_LIMITS.resourceMin, BLEACH_WTM_LIMITS.experienceMax);
      }
      if (owns(command, 'revancha')) {
        data.resources.revancha = integer(command.revancha, 'Revancha', 0, BLEACH_WTM_LIMITS.experienceMax);
      }
      if (owns(command, 'combo')) {
        data.resources.combo = integer(command.combo, 'Комбо', 0, 4);
      }
      if (owns(command, 'dragonScales')) {
        data.resources.dragonScales = integer(command.dragonScales, 'Чешуйки дракона', 0, 1_000_000);
      }
      if (owns(command, 'ginto')) {
        data.resources.ginto = integer(command.ginto, 'Гинто', 0, 1_000_000);
      }
      if (owns(command, 'firstTransformation')) {
        if (typeof command.firstTransformation !== 'boolean') throw new BoardCommandError('Недопустимое состояние первой трансформации.');
        if (!data.resources.firstTransformation && command.firstTransformation) {
          data.resources.firstTransformation = true;
          const nextMax = calculateBleachWtmDerived(data).maxReiatsu;
          data.resources.reiatsu = Math.max(
            BLEACH_WTM_LIMITS.resourceMin,
            Math.min(data.resources.reiatsu + 10, nextMax),
          );
        } else {
          data.resources.firstTransformation = command.firstTransformation;
        }
      }
      if (owns(command, 'secondTransformation')) {
        if (typeof command.secondTransformation !== 'boolean') throw new BoardCommandError('Недопустимое состояние второй трансформации.');
        if (!data.resources.secondTransformation && command.secondTransformation) {
          data.resources.secondTransformation = true;
          const nextMax = calculateBleachWtmDerived(data).maxReiatsu;
          data.resources.reiatsu = Math.max(
            BLEACH_WTM_LIMITS.resourceMin,
            Math.min(data.resources.reiatsu + 10, nextMax),
          );
        } else {
          data.resources.secondTransformation = command.secondTransformation;
        }
      }
      clampBleachWtmResources(data);
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:stats:update': {
      assertKeys(
        command,
        ['reiryokuLevel', 'attributes', 'skills', 'modifiers', 'weaponDamageModifier', 'experienceAvailable'],
        'Команда параметров Bleach-WTM',
      );
      const data = readSheetData(sheet);
      let changed = false;

      if (owns(command, 'reiryokuLevel')) {
        data.reiryokuLevel = integer(command.reiryokuLevel, 'уровень Рейреку', 0, BLEACH_WTM_LIMITS.statMax);
        changed = true;
      }
      if (owns(command, 'attributes')) {
        const attrs = objectValue(command.attributes, 'Атрибуты');
        for (const [key, value] of Object.entries(attrs)) {
          if (!isBleachWtmAttributeKey(key)) throw new BoardCommandError(`Неизвестный атрибут «${key}».`);
          data.attributes[key] = integer(value, `атрибута «${key}»`, 0, BLEACH_WTM_LIMITS.statMax);
          changed = true;
        }
      }
      if (owns(command, 'skills')) {
        const skills = objectValue(command.skills, 'Навыки');
        for (const [key, value] of Object.entries(skills)) {
          if (!isBleachWtmSkillKey(key)) throw new BoardCommandError(`Неизвестный навык «${key}».`);
          data.skills[key] = integer(value, `навыка «${key}»`, 0, BLEACH_WTM_LIMITS.statMax);
          changed = true;
        }
      }
      if (owns(command, 'modifiers')) {
        const modifiers = objectValue(command.modifiers, 'Ситуационные модификаторы');
        for (const [key, value] of Object.entries(modifiers)) {
          if (key !== 'hp' && key !== 'reiatsu' && key !== 'speed' && key !== 'strength') {
            throw new BoardCommandError(`Неизвестный модификатор «${key}».`);
          }
          data.modifiers[key] = integer(value, `модификатора «${key}»`, BLEACH_WTM_LIMITS.modifierMin, BLEACH_WTM_LIMITS.modifierMax);
          changed = true;
        }
      }
      if (owns(command, 'weaponDamageModifier')) {
        data.weaponDamageModifier = integer(
          command.weaponDamageModifier,
          'модификатор урона оружия',
          BLEACH_WTM_LIMITS.modifierMin,
          BLEACH_WTM_LIMITS.modifierMax,
        );
        changed = true;
      }
      if (owns(command, 'experienceAvailable')) {
        data.experienceAvailable = integer(command.experienceAvailable, 'имеющийся опыт', 0, BLEACH_WTM_LIMITS.experienceMax);
        changed = true;
      }

      if (!changed) throw new BoardCommandError('Не переданы изменения параметров.');
      clampBleachWtmResources(data);
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:preset:create': {
      assertKeys(command, ['name', 'abilityId', 'abilityIds', 'selection', 'rollType', 'options', 'reiatsuCost', 'effectCosts', 'customCounterCosts', 'quincyTechniqueIds'], 'Команда создания пресета');
      const data = readSheetData(sheet);
      const presets = data.presets ?? [];
      if (presets.length >= BLEACH_WTM_LIMITS.maxPresets) {
        throw new BoardCommandError(`Достигнут лимит пресетов (${BLEACH_WTM_LIMITS.maxPresets}).`);
      }
      const rollType = readPresetRollType(command.rollType);
      const abilityIds = readPresetChatAbilityIds(data, command);
      const effectCosts = readPresetEffectCosts(data, command.effectCosts);
      const customCounterCosts = readPresetCustomCounterCosts(data, command.customCounterCosts);
      const quincyTechniqueIds = readQuincyTechniqueSelection(data, command.quincyTechniqueIds, rollType);
      const preset: BleachWtmRollPreset = {
        id: randomUUID(),
        name: text(command.name, 'Название пресета', BLEACH_WTM_LIMITS.presetName, false),
        abilityIds,
        abilityId: abilityIds[0] ?? null,
        mode: 'components',
        selection: readPresetSelection(data, command.selection),
        rollType,
        options: readPresetOptions(data, rollType, command.options),
        reiatsuCost: readPresetReiatsuCost(command.reiatsuCost),
        ...(effectCosts.length ? { effectCosts } : {}),
        ...(customCounterCosts.length ? { customCounterCosts } : {}),
        ...(quincyTechniqueIds.length ? { quincyTechniqueIds } : {}),
        orderIndex: presets.reduce((max, entry) => Math.max(max, entry.orderIndex), -1) + 1,
      };
      data.presets = [...presets, preset];
      saveData(store, sheet.id, data);
      context.result = { id: preset.id };
      return true;
    }

    case 'sheet:bleach:preset:update': {
      assertKeys(command, ['id', 'changes'], 'Команда обновления пресета');
      const data = readSheetData(sheet);
      const preset = findPreset(data, command.id);
      const changes = objectValue(command.changes, 'Изменения пресета');
      const allowed = new Set(['name', 'abilityId', 'abilityIds', 'selection', 'rollType', 'options', 'reiatsuCost', 'effectCosts', 'customCounterCosts', 'quincyTechniqueIds']);
      if (!Object.keys(changes).length || Object.keys(changes).some((key) => !allowed.has(key))) {
        throw new BoardCommandError('Изменения пресета содержат недопустимые поля.');
      }
      if (owns(changes, 'name')) {
        preset.name = text(changes.name, 'Название пресета', BLEACH_WTM_LIMITS.presetName, false);
      }
      if (owns(changes, 'abilityIds')) {
        const abilityIds = readPresetChatAbilityIds(data, changes);
        preset.abilityIds = abilityIds;
        preset.abilityId = abilityIds[0] ?? null;
      } else if (owns(changes, 'abilityId')) {
        const legacy = readPresetAbilityId(data, changes.abilityId);
        preset.abilityIds = legacy ? [legacy] : [];
        preset.abilityId = legacy;
      }
      if (owns(changes, 'rollType')) {
        preset.rollType = readPresetRollType(changes.rollType);
        if (preset.rollType !== 'attack') {
          preset.options = {
            ...preset.options,
            attackDamageModifier: 0,
            hadoEnabled: false,
            hadoDamage: 0,
            heiligPfeil: 0,
          };
          delete preset.quincyTechniqueIds;
        }
      }
      if (owns(changes, 'selection')) {
        preset.selection = readPresetSelection(data, changes.selection);
      }
      if (owns(changes, 'options')) {
        preset.options = readPresetOptions(data, preset.rollType, changes.options, preset.options);
      }
      if (owns(changes, 'reiatsuCost')) {
        preset.reiatsuCost = readPresetReiatsuCost(changes.reiatsuCost);
      }
      if (owns(changes, 'effectCosts')) {
        const effectCosts = readPresetEffectCosts(data, changes.effectCosts);
        if (effectCosts.length) preset.effectCosts = effectCosts;
        else delete preset.effectCosts;
      }
      if (owns(changes, 'customCounterCosts')) {
        const customCounterCosts = readPresetCustomCounterCosts(data, changes.customCounterCosts);
        if (customCounterCosts.length) preset.customCounterCosts = customCounterCosts;
        else delete preset.customCounterCosts;
      }
      if (owns(changes, 'quincyTechniqueIds')) {
        const ids = readQuincyTechniqueSelection(data, changes.quincyTechniqueIds, preset.rollType);
        if (ids.length) preset.quincyTechniqueIds = ids;
        else delete preset.quincyTechniqueIds;
      }
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:custom-counter:create': {
      assertKeys(command, ['name', 'current', 'max'], 'Команда создания пользовательского счётчика');
      const data = readSheetData(sheet);
      const counters = [...(data.customCounters ?? [])];
      if (counters.length >= BLEACH_WTM_LIMITS.maxEffects) {
        throw new BoardCommandError(`Достигнут лимит пользовательских счётчиков (${BLEACH_WTM_LIMITS.maxEffects}).`);
      }
      const name = text(command.name, 'Название счётчика', BLEACH_WTM_LIMITS.effectName, false);
      const max = command.max === undefined || command.max === null
        ? null
        : integer(command.max, 'максимум счётчика', 1, BLEACH_WTM_LIMITS.statMax);
      const rawCurrent = command.current === undefined
        ? (max ?? 0)
        : integer(command.current, 'значение счётчика', 0, BLEACH_WTM_LIMITS.statMax);
      const current = max === null ? rawCurrent : Math.min(max, rawCurrent);
      const counter: BleachWtmCustomCounter = { id: randomUUID(), name, current, max };
      data.customCounters = [...counters, counter];
      saveData(store, sheet.id, data);
      context.result = { id: counter.id };
      return true;
    }

    case 'sheet:bleach:custom-counter:update': {
      assertKeys(command, ['id', 'name', 'current', 'max'], 'Команда обновления пользовательского счётчика');
      const data = readSheetData(sheet);
      const id = text(command.id, 'ID счётчика', 64, false);
      const counter = (data.customCounters ?? []).find((entry) => entry.id === id);
      if (!counter) throw new BoardCommandError('Пользовательский счётчик не найден.');
      if (!owns(command, 'name') && !owns(command, 'current') && !owns(command, 'max')) {
        throw new BoardCommandError('Укажите изменения пользовательского счётчика.');
      }
      if (owns(command, 'name')) {
        counter.name = text(command.name, 'Название счётчика', BLEACH_WTM_LIMITS.effectName, false);
      }
      if (owns(command, 'max')) {
        counter.max = command.max === null
          ? null
          : integer(command.max, 'максимум счётчика', 1, BLEACH_WTM_LIMITS.statMax);
      }
      if (owns(command, 'current')) {
        counter.current = integer(command.current, 'значение счётчика', 0, BLEACH_WTM_LIMITS.statMax);
      }
      if (counter.max !== null) {
        counter.current = Math.min(counter.max, counter.current);
      }
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:custom-counter:delete': {
      assertKeys(command, ['id'], 'Команда удаления пользовательского счётчика');
      const data = readSheetData(sheet);
      const id = text(command.id, 'ID счётчика', 64, false);
      const counters = data.customCounters ?? [];
      if (!counters.some((entry) => entry.id === id)) {
        throw new BoardCommandError('Пользовательский счётчик не найден.');
      }
      data.customCounters = counters.filter((entry) => entry.id !== id);
      if (data.presets?.length) {
        data.presets = data.presets.map((preset) => {
          const nextCosts = (preset.customCounterCosts ?? []).filter((cost) => cost.counterId !== id);
          const next = { ...preset };
          if (nextCosts.length) next.customCounterCosts = nextCosts;
          else delete next.customCounterCosts;
          return next;
        });
      }
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:preset:delete': {
      assertKeys(command, ['id'], 'Команда удаления пресета');
      const data = readSheetData(sheet);
      const preset = findPreset(data, command.id);
      data.presets = (data.presets ?? []).filter((entry) => entry.id !== preset.id);
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:preset:reorder': {
      assertKeys(command, ['orderedIds'], 'Команда сортировки пресетов');
      if (!Array.isArray(command.orderedIds)) {
        throw new BoardCommandError('Укажите порядок пресетов.');
      }
      const data = readSheetData(sheet);
      const presets = data.presets ?? [];
      if (command.orderedIds.length !== presets.length) {
        throw new BoardCommandError('Список пресетов для сортировки неполный.');
      }
      const byId = new Map(presets.map((entry) => [entry.id, entry]));
      const nextPresets: BleachWtmRollPreset[] = [];
      const seen = new Set<string>();
      for (const rawId of command.orderedIds) {
        if (typeof rawId !== 'string' || seen.has(rawId)) {
          throw new BoardCommandError('Некорректный порядок пресетов.');
        }
        const entry = byId.get(rawId);
        if (!entry) throw new BoardCommandError('Пресет не найден.');
        seen.add(rawId);
        nextPresets.push({ ...entry, orderIndex: nextPresets.length });
      }
      data.presets = nextPresets;
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:ability:create': {
      assertKeys(command, ['name', 'description', 'imageAssetId', 'linkedAbilityIds', 'folderId', 'tags', 'reiatsuCostNote'], 'Команда создания способности');
      const data = readSheetData(sheet);
      if (data.abilities.length >= BLEACH_WTM_LIMITS.maxAbilities) {
        throw new BoardCommandError(`Достигнут лимит способностей (${BLEACH_WTM_LIMITS.maxAbilities}).`);
      }
      const reiatsuCostNote = command.reiatsuCostNote === undefined
        ? null
        : readReiatsuCostNote(command.reiatsuCostNote);
      const ability: BleachWtmAbility = {
        id: randomUUID(),
        name: command.name === undefined ? 'Новая способность' : text(command.name, 'Название способности', BLEACH_WTM_LIMITS.abilityName, false),
        description: command.description === undefined ? '' : text(command.description, 'Описание способности', BLEACH_WTM_LIMITS.abilityDescription, true),
        imageAssetId: accessibleAssetId(command.imageAssetId, store, identity, 'Изображение способности'),
        // Manual abilities never bind a mechanic; only catalog copies can.
        catalogPresetId: null,
        tier: null,
        orderIndex: data.abilities.length,
        mechanicId: null,
        tags: readAbilityTags(command.tags),
        ...(reiatsuCostNote ? { reiatsuCostNote } : {}),
      };
      if (command.folderId !== undefined && command.folderId !== null && command.folderId !== '') {
        ability.folderId = findAbilityFolder(data, command.folderId).id;
      }
      if (command.linkedAbilityIds !== undefined) {
        ability.linkedAbilityIds = readLinkedAbilityIds(data, ability.id, command.linkedAbilityIds);
      }
      data.abilities.push(ability);
      saveData(store, sheet.id, data);
      context.result = { id: ability.id };
      return true;
    }

    case 'sheet:bleach:ability:update': {
      assertKeys(command, ['id', 'changes'], 'Команда обновления способности');
      const data = readSheetData(sheet);
      const ability = findAbility(data, command.id);
      const changes = objectValue(command.changes, 'Изменения способности');
      const allowed = new Set(['name', 'description', 'imageAssetId', 'linkedAbilityIds', 'folderId', 'tags', 'reiatsuCostNote']);
      if (!Object.keys(changes).length || Object.keys(changes).some((key) => !allowed.has(key))) {
        throw new BoardCommandError('Изменения способности содержат недопустимые поля.');
      }
      if (owns(changes, 'name')) ability.name = text(changes.name, 'Название способности', BLEACH_WTM_LIMITS.abilityName, false);
      if (owns(changes, 'description')) ability.description = text(changes.description, 'Описание способности', BLEACH_WTM_LIMITS.abilityDescription, true);
      if (owns(changes, 'imageAssetId')) ability.imageAssetId = accessibleAssetId(changes.imageAssetId, store, identity, 'Изображение способности');
      if (owns(changes, 'tags')) ability.tags = readAbilityTags(changes.tags);
      if (owns(changes, 'folderId')) {
        if (changes.folderId === null || changes.folderId === '') delete ability.folderId;
        else ability.folderId = findAbilityFolder(data, changes.folderId).id;
      }
      if (owns(changes, 'reiatsuCostNote')) {
        const note = readReiatsuCostNote(changes.reiatsuCostNote);
        if (note) ability.reiatsuCostNote = note;
        else delete ability.reiatsuCostNote;
      }
      if (owns(changes, 'linkedAbilityIds')) {
        ability.linkedAbilityIds = readLinkedAbilityIds(data, ability.id, changes.linkedAbilityIds);
      }
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:ability:delete': {
      assertKeys(command, ['id'], 'Команда удаления способности');
      const data = readSheetData(sheet);
      const ability = findAbility(data, command.id);
      data.abilities = data.abilities
        .filter((entry) => entry.id !== ability.id)
        .map((entry) => entry.linkedAbilityIds
          ? { ...entry, linkedAbilityIds: entry.linkedAbilityIds.filter((id) => id !== ability.id) }
          : entry);
      if (data.presets?.some((preset) => presetAbilityIds(preset).includes(ability.id))) {
        data.presets = data.presets.map((preset) => {
          const abilityIds = presetAbilityIds(preset).filter((id) => id !== ability.id);
          return {
            ...preset,
            abilityIds,
            abilityId: abilityIds[0] ?? null,
          };
        });
      }
      // Removing Mighty Physique lowers max HP; removing Revancha removes the
      // counter entirely. Both current values must follow the new maximum.
      clampBleachWtmResources(data);
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:ability-folder:create': {
      assertKeys(command, ['name'], 'Команда создания папки');
      const data = readSheetData(sheet);
      const folders = [...(data.abilityFolders ?? [])];
      if (folders.length >= BLEACH_WTM_ABILITY_FOLDERS_MAX) {
        throw new BoardCommandError(`Достигнут лимит папок (${BLEACH_WTM_ABILITY_FOLDERS_MAX}).`);
      }
      const nextOrder = folders.reduce((max, entry) => Math.max(max, entry.orderIndex + 1), 0);
      const folder: BleachWtmAbilityFolder = {
        id: randomUUID(),
        name: text(command.name, 'Название папки', BLEACH_WTM_ABILITY_FOLDER_NAME_LIMIT, false),
        orderIndex: nextOrder,
      };
      folders.push(folder);
      data.abilityFolders = folders;
      saveData(store, sheet.id, data);
      context.result = { id: folder.id };
      return true;
    }

    case 'sheet:bleach:ability-folder:rename': {
      assertKeys(command, ['id', 'name'], 'Команда переименования папки');
      const data = readSheetData(sheet);
      const folder = findAbilityFolder(data, command.id);
      folder.name = text(command.name, 'Название папки', BLEACH_WTM_ABILITY_FOLDER_NAME_LIMIT, false);
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:ability-folder:delete': {
      assertKeys(command, ['id'], 'Команда удаления папки');
      const data = readSheetData(sheet);
      const folder = findAbilityFolder(data, command.id);
      data.abilityFolders = (data.abilityFolders ?? []).filter((entry) => entry.id !== folder.id);
      // Deleting a folder always preserves every ability and returns it to unsorted.
      data.abilities = data.abilities.map((entry) => {
        if (entry.folderId !== folder.id) return entry;
        const next = { ...entry };
        delete next.folderId;
        return next;
      });
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:ability:move': {
      assertKeys(command, ['id', 'folderId'], 'Команда перемещения способности');
      const data = readSheetData(sheet);
      const ability = findAbility(data, command.id);
      if (command.folderId === null) {
        delete ability.folderId;
      } else {
        const folder = findAbilityFolder(data, command.folderId);
        ability.folderId = folder.id;
      }
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:ability:reorder': {
      assertKeys(command, ['orderedIds'], 'Команда сортировки способностей');
      if (!Array.isArray(command.orderedIds)) {
        throw new BoardCommandError('Укажите порядок способностей.');
      }
      const data = readSheetData(sheet);
      if (command.orderedIds.length !== data.abilities.length) {
        throw new BoardCommandError('Список способностей для сортировки неполный.');
      }
      const byId = new Map(data.abilities.map((entry) => [entry.id, entry]));
      const nextAbilities: BleachWtmAbility[] = [];
      const seen = new Set<string>();
      for (const rawId of command.orderedIds) {
        if (typeof rawId !== 'string' || seen.has(rawId)) {
          throw new BoardCommandError('Некорректный порядок способностей.');
        }
        const entry = byId.get(rawId);
        if (!entry) throw new BoardCommandError('Способность не найдена.');
        seen.add(rawId);
        nextAbilities.push({ ...entry, orderIndex: nextAbilities.length });
      }
      data.abilities = nextAbilities;
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:quincy-nature:absorb': {
      assertKeys(command, [], 'Команда поглощения Реяцу');
      const data = readSheetData(sheet);
      const ability = data.abilities.find((entry) => entry.mechanicId === BLEACH_WTM_MECHANIC_IDS.ishidaQuincyNature);
      if (!ability) {
        throw new BoardCommandError('Способность «Природа Квинси» отсутствует на листе.');
      }
      const derived = calculateBleachWtmDerived(data);
      const missing = Math.max(0, derived.maxReiatsu - data.resources.reiatsu);
      const restored = Math.min(Math.max(0, data.skills.reiatsuControl), missing);
      if (restored > 0) {
        data.resources.reiatsu = Math.min(derived.maxReiatsu, data.resources.reiatsu + restored);
        saveData(store, sheet.id, data);
      }
      const reference = bleachAbilityReference(sheet, ability);
      const actor = sheet.assignedPlayerId ? store.getParticipant(sheet.assignedPlayerId) : undefined;
      store.saveDiceRoll({
        id: randomUUID(),
        authorId: identity.participantId,
        authorName: identity.name,
        actorId: actor?.participantId ?? identity.participantId,
        actorName: actor?.name ?? (sheet.kind === 'token' ? sheet.characterName || identity.name : identity.name),
        createdAt: new Date().toISOString(),
        kind: 'sheet-reference',
        systemId: BLEACH_WTM_SYSTEM_ID,
        systemVersion: BLEACH_WTM_LATEST_VERSION,
        dice: [],
        keptDice: [],
        discardedDie: null,
        characteristicName: 'Поглощение Реяцу',
        characterId: sheet.id,
        characterOwnerId: sheet.assignedPlayerId,
        characteristicBonus: restored,
        situationalModifier: 0,
        disadvantage: false,
        sides: null,
        total: restored,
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
        reference,
      });
      context.result = { restored, reiatsu: data.resources.reiatsu, maxReiatsu: derived.maxReiatsu };
      return true;
    }

    case 'sheet:bleach:ability:reference': {
      assertKeys(command, ['id'], 'Команда ссылки на способность');
      const data = readSheetData(sheet);
      const ability = findAbility(data, command.id);
      const reference = bleachAbilityReference(sheet, ability);
      const actor = sheet.assignedPlayerId ? store.getParticipant(sheet.assignedPlayerId) : undefined;
      store.saveDiceRoll({
        id: randomUUID(),
        authorId: identity.participantId,
        authorName: identity.name,
        actorId: actor?.participantId ?? identity.participantId,
        actorName: actor?.name ?? (sheet.kind === 'token' ? sheet.characterName || identity.name : identity.name),
        createdAt: new Date().toISOString(),
        kind: 'sheet-reference',
        systemId: BLEACH_WTM_SYSTEM_ID,
        systemVersion: BLEACH_WTM_LATEST_VERSION,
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
        reference,
      });
      return true;
    }

    case 'sheet:bleach:experience:create': {
      assertKeys(command, ['name', 'description', 'amount'], 'Команда расхода опыта');
      const data = readSheetData(sheet);
      if (data.experienceExpenses.length >= BLEACH_WTM_LIMITS.maxExpenses) {
        throw new BoardCommandError(`Достигнут лимит записей опыта (${BLEACH_WTM_LIMITS.maxExpenses}).`);
      }
      const expense: BleachWtmExperienceExpense = {
        id: randomUUID(),
        name: text(command.name, 'Название расхода опыта', BLEACH_WTM_LIMITS.expenseName, false),
        description: command.description === undefined ? '' : text(command.description, 'Описание расхода опыта', BLEACH_WTM_LIMITS.expenseDescription, true),
        amount: integer(command.amount, 'количество опыта', 0, BLEACH_WTM_LIMITS.experienceMax),
      };
      data.experienceExpenses.push(expense);
      saveData(store, sheet.id, data);
      context.result = { id: expense.id };
      return true;
    }

    case 'sheet:bleach:experience:update': {
      assertKeys(command, ['id', 'changes'], 'Команда обновления расхода опыта');
      const data = readSheetData(sheet);
      const expense = findExpense(data, command.id);
      const changes = objectValue(command.changes, 'Изменения расхода опыта');
      const allowed = new Set(['name', 'description', 'amount']);
      if (!Object.keys(changes).length || Object.keys(changes).some((key) => !allowed.has(key))) {
        throw new BoardCommandError('Изменения расхода опыта содержат недопустимые поля.');
      }
      if (owns(changes, 'name')) expense.name = text(changes.name, 'Название расхода опыта', BLEACH_WTM_LIMITS.expenseName, false);
      if (owns(changes, 'description')) expense.description = text(changes.description, 'Описание расхода опыта', BLEACH_WTM_LIMITS.expenseDescription, true);
      if (owns(changes, 'amount')) expense.amount = integer(changes.amount, 'количество опыта', 0, BLEACH_WTM_LIMITS.experienceMax);
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:experience:delete': {
      assertKeys(command, ['id'], 'Команда удаления расхода опыта');
      const data = readSheetData(sheet);
      const expense = findExpense(data, command.id);
      data.experienceExpenses = data.experienceExpenses.filter((entry) => entry.id !== expense.id);
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:effect:create': {
      assertKeys(command, ['name', 'description', 'source'], 'Команда создания эффекта');
      const data = readSheetData(sheet);
      if (data.effects.length >= BLEACH_WTM_LIMITS.maxEffects) {
        throw new BoardCommandError(`Достигнут лимит особых эффектов (${BLEACH_WTM_LIMITS.maxEffects}).`);
      }
      const effect: BleachWtmSpecialEffect = {
        id: randomUUID(),
        name: text(command.name, 'Название эффекта', BLEACH_WTM_LIMITS.effectName, false),
        description: command.description === undefined ? '' : text(command.description, 'Описание эффекта', BLEACH_WTM_LIMITS.effectDescription, true),
        source: command.source === undefined ? '' : text(command.source, 'Источник эффекта', BLEACH_WTM_LIMITS.effectSource, true),
      };
      data.effects.push(effect);
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:effect:update': {
      assertKeys(command, ['id', 'changes'], 'Команда обновления эффекта');
      const data = readSheetData(sheet);
      const effect = findEffect(data, command.id);
      const changes = objectValue(command.changes, 'Изменения эффекта');
      const allowed = new Set(['name', 'description', 'source']);
      if (!Object.keys(changes).length || Object.keys(changes).some((key) => !allowed.has(key))) {
        throw new BoardCommandError('Изменения эффекта содержат недопустимые поля.');
      }
      if (owns(changes, 'name')) effect.name = text(changes.name, 'Название эффекта', BLEACH_WTM_LIMITS.effectName, false);
      if (owns(changes, 'description')) effect.description = text(changes.description, 'Описание эффекта', BLEACH_WTM_LIMITS.effectDescription, true);
      if (owns(changes, 'source')) effect.source = text(changes.source, 'Источник эффекта', BLEACH_WTM_LIMITS.effectSource, true);
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:effect:delete': {
      assertKeys(command, ['id'], 'Команда удаления эффекта');
      const data = readSheetData(sheet);
      const effect = findEffect(data, command.id);
      data.effects = data.effects.filter((entry) => entry.id !== effect.id);
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:catalog:add': {
      assertKeys(command, ['entries'], 'Команда добавления из каталога');
      const data = readSheetData(sheet);
      const { additions, skipped } = resolveBleachCatalogAdditions(store, identity, sheet, command.entries);
      if (data.abilities.length + additions.length > BLEACH_WTM_LIMITS.maxAbilities) {
        throw new BoardCommandError(`Достигнут лимит способностей (${BLEACH_WTM_LIMITS.maxAbilities}).`);
      }
      for (const { entry } of additions) {
        data.abilities.push({
          id: randomUUID(),
          name: entry.name,
          description: entry.description,
          imageAssetId: entry.imageAssetId,
          catalogPresetId: entry.id,
          tier: entry.tier,
          orderIndex: entry.orderIndex,
          mechanicId: entry.mechanicId as BleachWtmAbility['mechanicId'],
          tags: [...(entry.tags ?? [])],
          ...(entry.reiatsuCostNote ? { reiatsuCostNote: entry.reiatsuCostNote } : {}),
        });
      }
      clampBleachWtmResources(data);
      saveData(store, sheet.id, data);
      context.result = { added: additions.length, skipped };
      return true;
    }

    case 'sheet:bleach:reaction:create':
      createReaction(context);
      return true;

    case 'sheet:bleach:reaction:cancel':
      cancelReaction(context);
      return true;

    default:
      return false;
  }
}

const DEFENDER_REQUIRED_MESSAGE = 'Откройте лист своего персонажа или подходящего токена, чтобы выполнить защитную реакцию';

function createReaction(context: SystemSheetCommandContext): void {
  const { store, identity, command, sheet } = context;
  assertKeys(command, ['attackId', 'kind', 'tokenId', 'diceModifier'], 'Команда защитной реакции');
  const requestId = readRequestId(command.requestId);
  if (requestId) {
    const existing = store.findDiceRollByRequestId(requestId);
    if (existing) {
      context.result = { reactionId: existing.id };
      return;
    }
  }

  if (identity.role !== 'gm' && (sheet.kind !== 'character' || sheet.assignedPlayerId !== identity.participantId)) {
    throw new BoardCommandError(DEFENDER_REQUIRED_MESSAGE);
  }

  const attackId = text(command.attackId, 'ID атаки', 64, false);
  const attack = store.getDiceRoll(attackId);
  if (!attack || !attack.bleachAttack) {
    throw new BoardCommandError('Атака не найдена или больше недоступна.');
  }
  if (attack.systemId !== BLEACH_WTM_SYSTEM_ID || attack.systemVersion !== BLEACH_WTM_LATEST_VERSION) {
    throw new BoardCommandError('Атака относится к другой версии Bleach-WTM.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }

  const kind: BleachReactionKind = command.kind === 'block' || command.kind === 'dodge' || command.kind === 'accept'
    ? command.kind
    : (() => { throw new BoardCommandError('Укажите защитную реакцию: Блок, Уклонение или Принять.'); })();
  // Durchschlag is stored on the attack snapshot, so the lock is scoped to that
  // exact attack and disappears with it. Other reactions stay available.
  if (kind === 'block' && attack.bleachAttack.unblockable === true) {
    throw new BoardCommandError('Эту атаку нельзя заблокировать: применён Durchschlag.');
  }
  if (kind === 'dodge' && attack.bleachAttack.undodgeable === true) {
    throw new BoardCommandError('От этой атаки нельзя уклониться.');
  }
  if (attack.bleachAttack.fixedDamage === true) {
    const alreadyReacted = store.getDiceRolls().some((entry) =>
      entry.bleachReaction?.attackId === attackId
      && entry.bleachReaction.sheetId === sheet.id
      && entry.bleachReaction.status !== 'cancelled');
    if (alreadyReacted) {
      throw new BoardCommandError('Защитная реакция для этого листа на данную атаку уже выполнена.');
    }
  }
  const diceModifier = command.diceModifier === undefined
    ? 0
    : integer(command.diceModifier, 'модификатор количества кубиков', -BLEACH_DICE_MODIFIER_LIMIT, BLEACH_DICE_MODIFIER_LIMIT);

  const data = readSheetData(sheet);
  const derived = calculateBleachWtmDerived(data);
  const tokenId = resolveSheetTokenId(store, sheet.id, command.tokenId);
  const placedToken = tokenId ? store.getBoardToken(tokenId) : undefined;
  const statusList = placedToken?.statuses ?? [];
  const entangled = statusList.includes('entangled');
  const stunned = statusList.includes('stunned');
  const statusSpeedPenalty = (entangled ? 1 : 0) + (stunned ? 2 : 0);
  const defensiveSpeed = Math.max(0, derived.speed - statusSpeedPenalty);
  const characterName = sheet.characterName || (sheet.kind === 'token' ? 'NPC' : sheet.assignedPlayerName || sheet.creatorName || 'Без имени');
  const assignedParticipant = sheet.assignedPlayerId ? store.getParticipant(sheet.assignedPlayerId) : undefined;

  let baseDiceCount = 0;
  let rolled: ReturnType<typeof rollBleachReactionDice> | null = null;
  let incomingDamage = 0;
  let reactionSpeed = derived.speed;
  if (kind === 'block') {
    baseDiceCount = bleachBlockBaseDiceCount({
      weaponDamage: derived.blockWeaponDamage,
      block: data.skills.block,
      blockDiceBonus: derived.blockDiceBonus,
    });
    rolled = rollBleachReactionDice(baseDiceCount, diceModifier, data.reiryokuLevel, randomInt);
    incomingDamage = resolveBleachBlockDamage(attack.bleachAttack.successes, attack.bleachAttack.weaponDamage, rolled.successes);
  } else if (kind === 'dodge') {
    baseDiceCount = bleachDodgeBaseDiceCount({ agility: data.attributes.agility, hoho: data.skills.hoho });
    if (entangled) baseDiceCount -= 2;
    baseDiceCount = Math.max(0, baseDiceCount);
    rolled = rollBleachReactionDice(baseDiceCount, diceModifier, data.reiryokuLevel, randomInt);
    reactionSpeed = defensiveSpeed;
    const resolved = resolveBleachDodgeDamage(
      attack.bleachAttack.successes,
      attack.bleachAttack.weaponDamage,
      rolled.successes,
      defensiveSpeed,
    );
    incomingDamage = resolved.damage;
  } else {
    reactionSpeed = defensiveSpeed;
    incomingDamage = attack.bleachAttack.fixedDamage === true
      ? Math.max(0, attack.bleachAttack.weaponDamage)
      : resolveBleachAcceptDamage(attack.bleachAttack.successes, attack.bleachAttack.weaponDamage, defensiveSpeed);
  }

  // The absorbed amount is the pre-reduction blocked damage: Hierro is applied
  // only afterwards, so the two effects never overwrite each other.
  const rawIncomingDamage = incomingDamage;
  let revanchaGained = 0;
  if (kind === 'block') {
    const attackDamage = attack.bleachAttack.successes + attack.bleachAttack.weaponDamage;
    const receivedDamage = rawIncomingDamage;
    const absorbed = bleachWtmBlockDamageAbsorbed(data.abilities, attackDamage, receivedDamage);
    if (absorbed > 0) {
      const before = data.resources.revancha;
      data.resources.revancha = Math.max(0, Math.min(before + absorbed, derived.maxReiatsu));
      revanchaGained = data.resources.revancha - before;
      if (revanchaGained !== 0) saveData(store, sheet.id, data);
    }
  }
  const finalizedDamage = bleachWtmFinalizeIncomingDamage(data.abilities, rawIncomingDamage);
  incomingDamage = finalizedDamage.damage;

  const createdAt = new Date().toISOString();
  const reaction: BleachReactionSnapshot = {
    attackId: attack.id,
    kind,
    status: 'active',
    userId: identity.participantId,
    userName: identity.name,
    characterName,
    sheetId: sheet.id,
    tokenId,
    isNpc: sheet.kind === 'token',
    diceModifier,
    baseDiceCount,
    diceCount: rolled?.diceCount ?? 0,
    dice: rolled?.dice.map((entry) => ({ ...entry })) ?? [],
    successes: rolled?.successes ?? 0,
    criticalFailures: rolled?.criticalFailures ?? 0,
    criticalSuccesses: rolled?.criticalSuccesses ?? 0,
    reiryokuLevel: rolled?.reiryokuLevel ?? data.reiryokuLevel,
    reiryokuUsed: rolled?.reiryokuUsed ?? 0,
    reiryokuRemaining: rolled?.reiryokuRemaining ?? data.reiryokuLevel,
    agility: data.attributes.agility,
    hoho: data.skills.hoho,
    block: data.skills.block,
    strength: data.attributes.strength,
    strengthModifier: data.modifiers.strength,
    weaponDamageModifier: data.weaponDamageModifier,
    weaponDamage: kind === 'block' ? derived.blockWeaponDamage : derived.weaponDamage,
    speed: reactionSpeed,
    attackSuccesses: attack.bleachAttack.successes,
    attackWeaponDamage: attack.bleachAttack.weaponDamage,
    rawIncomingDamage,
    incomingDamage,
    revanchaGained,
    hierroReduced: finalizedDamage.reduced,
    createdAt,
    cancelledAt: null,
    cancelledByUserId: null,
    cancelledByName: null,
  };

  const reactionLabel = kind === 'block' ? 'Блок' : kind === 'dodge' ? 'Уклонение' : 'Принять';
  const entry: DiceRollEntry = {
    id: randomUUID(),
    authorId: identity.participantId,
    authorName: identity.name,
    actorId: assignedParticipant?.participantId ?? sheet.assignedPlayerId ?? identity.participantId,
    actorName: assignedParticipant?.name ?? characterName,
    createdAt,
    kind: 'bleach',
    systemId: BLEACH_WTM_SYSTEM_ID,
    systemVersion: BLEACH_WTM_LATEST_VERSION,
    dice: rolled?.dice.map((die) => die.natural) ?? [],
    keptDice: rolled?.dice.map((die) => die.final) ?? [],
    discardedDie: null,
    characteristicName: reactionLabel,
    characterId: sheet.id,
    characterOwnerId: sheet.assignedPlayerId,
    characteristicBonus: 0,
    situationalModifier: 0,
    disadvantage: false,
    sides: kind === 'accept' ? null : BLEACH_DICE_SIDES,
    total: rolled?.successes ?? 0,
    category: kind === 'accept' ? null : (rolled?.successes ?? 0) > 0 ? 'success' : 'failure',
    critical: rolled && rolled.criticalSuccesses > 0
      ? 'critical-success'
      : rolled && rolled.criticalFailures > 0 ? 'critical-failure' : null,
    rerollOf: null,
    abilityId: null,
    abilitySheetId: null,
    abilityCharacterName: null,
    abilityName: null,
    abilityAssetId: null,
    abilitySummary: null,
    abilityDescription: null,
    abilityFontFamily: null,
    reference: null,
    bleachRoll: null,
    requestId,
    bleachReaction: reaction,
  };
  store.saveDiceRoll(entry);
  context.result = { reactionId: entry.id, incomingDamage };
}

function cancelReaction(context: SystemSheetCommandContext): void {
  const { store, identity, command } = context;
  assertKeys(command, ['reactionId'], 'Команда отмены реакции');
  const reactionId = text(command.reactionId, 'ID реакции', 64, false);
  const entry = store.getDiceRoll(reactionId);
  if (!entry || !entry.bleachReaction) {
    throw new BoardCommandError('Реакция не найдена.');
  }
  const reaction = entry.bleachReaction;
  if (identity.role !== 'gm' && reaction.userId !== identity.participantId) {
    throw new BoardCommandError('Отменить можно только свою защитную реакцию.');
  }
  if (reaction.status !== 'cancelled') {
    store.updateDiceRollReaction(entry.id, {
      ...reaction,
      status: 'cancelled',
      cancelledAt: new Date().toISOString(),
      cancelledByUserId: identity.participantId,
      cancelledByName: identity.name,
    });
  }
  context.result = { reactionId: entry.id };
}

function parseSelection(raw: unknown): BleachStatRef[] {
  if (!Array.isArray(raw)) throw new BoardCommandError('Укажите выбранные показатели броска.');
  return raw.map((entry) => {
    if (!isRecord(entry) || (entry.kind !== 'attribute' && entry.kind !== 'skill') || typeof entry.key !== 'string') {
      throw new BoardCommandError('Некорректный формат выбранного показателя.');
    }
    return { kind: entry.kind, key: entry.key };
  });
}

function createRoll(context: SystemRollContext): DiceRollEntry {
  const { store, identity, command, activeSystem, randomInt } = context;
  if (activeSystem.id !== BLEACH_WTM_SYSTEM_ID || activeSystem.version !== BLEACH_WTM_LATEST_VERSION) {
    throw new BoardCommandError('Бросок Bleach-WTM доступен только в комнате Bleach-WTM 1.3.0.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
  if (command.type !== 'dice:bleach') {
    throw new BoardCommandError('Неизвестная команда броска Bleach-WTM.');
  }
  const allowedKeys = new Set(['type', 'requestId', 'sheetId', 'tokenId', 'mode', 'selection', 'count', 'diceModifier', 'reiryokuLevel', 'rollType', 'attackDamageModifier', 'hadoEnabled', 'hadoDamage', 'heiligPfeil', 'quincyTechniqueIds', 'presetId', 'damage']);
  if (Object.keys(command).some((key) => !allowedKeys.has(key))) {
    throw new BoardCommandError('Некорректная команда броска Bleach-WTM.');
  }
  const requestId = readRequestId(command.requestId);
  if (requestId) {
    const existing = store.findDiceRollByRequestId(requestId);
    if (existing) return existing;
  }
  if (command.mode === 'fixed-damage') {
    for (const key of ['selection', 'count', 'diceModifier', 'reiryokuLevel', 'rollType', 'attackDamageModifier', 'hadoEnabled', 'hadoDamage', 'heiligPfeil', 'quincyTechniqueIds', 'presetId']) {
      if (owns(command, key)) {
        throw new BoardCommandError('Фиксированный урон не смешивается с параметрами обычного броска.');
      }
    }
    const damage = integer(command.damage, 'урон', 1, 10_000);
    let sourceSheet: CharacterSheet | undefined;
    if (command.sheetId !== undefined) {
      const sheetId = text(command.sheetId, 'ID листа', 64, false);
      sourceSheet = store.getSheet(sheetId);
      if (!sourceSheet) throw new BoardCommandError('Лист персонажа не найден.');
      if (sourceSheet.systemId !== activeSystem.id || sourceSheet.systemVersion !== activeSystem.version) {
        throw new BoardCommandError('Лист относится к другой игровой системе.', { code: SYSTEM_MISMATCH, statusCode: 409 });
      }
      if (identity.role !== 'gm' && (sourceSheet.kind !== 'character' || sourceSheet.assignedPlayerId !== identity.participantId)) {
        throw new BoardCommandError('Вы можете выполнять броски только от имени назначенного вам персонажа.');
      }
    } else if (identity.role !== 'gm') {
      sourceSheet = store.getSheetsFor(identity).find((entry) => entry.kind === 'character' && entry.assignedPlayerId === identity.participantId);
      if (!sourceSheet) throw new BoardCommandError('Нет назначенного листа персонажа.');
    }
    const actorName = identity.role === 'gm'
      ? 'Неизбежная опасность'
      : sourceSheet?.characterName || identity.name;
    const attack: BleachAttackSnapshot = {
      userId: identity.participantId,
      userName: identity.name,
      characterName: actorName,
      sheetId: sourceSheet?.id ?? '',
      tokenId: null,
      isNpc: false,
      label: 'Неизбежная опасность',
      components: [],
      baseDiceCount: 0,
      diceModifier: 0,
      diceCount: 0,
      reiryokuLevel: 0,
      reiryokuUsed: 0,
      reiryokuRemaining: 0,
      successes: 0,
      criticalFailures: 0,
      criticalSuccesses: 0,
      dice: [],
      strength: 0,
      strengthModifier: 0,
      weaponDamageModifier: 0,
      attackDamageModifier: 0,
      weaponDamage: damage,
      undodgeable: true,
      fixedDamage: true,
    };
    return {
      id: randomUUID(),
      authorId: identity.participantId,
      authorName: identity.name,
      actorId: identity.participantId,
      actorName,
      createdAt: new Date().toISOString(),
      kind: 'bleach',
      systemId: BLEACH_WTM_SYSTEM_ID,
      systemVersion: BLEACH_WTM_LATEST_VERSION,
      dice: [],
      keptDice: [],
      discardedDie: null,
      characteristicName: 'Фиксированный урон',
      characterId: sourceSheet?.id ?? null,
      characterOwnerId: sourceSheet?.assignedPlayerId ?? null,
      characteristicBonus: 0,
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
      reference: null,
      bleachRoll: null,
      requestId,
      bleachAttack: attack,
    };
  }
  const presetId = command.presetId === undefined
    ? undefined
    : text(command.presetId, 'ID пресета', 64, false);
  if (presetId) {
    // The saved preset owns the whole user-configured roll. A client may only
    // provide the request id and token; every other value comes from storage.
    for (const key of [
      'selection',
      'rollType',
      'mode',
      'count',
      'reiryokuLevel',
      'diceModifier',
      'attackDamageModifier',
      'hadoEnabled',
      'hadoDamage',
      'heiligPfeil',
    ]) {
      if (owns(command, key)) {
        throw new BoardCommandError('Пресет сам задаёт комбинацию, тип и сохранённые параметры броска.');
      }
    }
  }
  let rollType: 'check' | 'attack' = command.rollType === undefined || command.rollType === 'check'
    ? 'check'
    : command.rollType === 'attack' ? 'attack' : (() => {
      throw new BoardCommandError('Неизвестный тип броска.');
    })();
  let mode: 'components' | 'custom' = command.mode === 'components' ? 'components' : command.mode === 'custom' ? 'custom' : (() => {
    if (presetId) return 'components' as const;
    throw new BoardCommandError('Укажите режим броска (components или custom).');
  })();
  if (rollType === 'attack' && mode !== 'components') {
    throw new BoardCommandError('Атака выполняется только по характеристикам персонажа.');
  }
  let manualReiryoku: number | undefined;
  if (command.reiryokuLevel !== undefined) {
    if (identity.role !== 'gm') {
      throw new BoardCommandError('Ручной уровень Рейреку доступен только ведущему.');
    }
    if (mode !== 'custom') {
      throw new BoardCommandError('Ручной уровень Рейреку доступен только для свободного броска.');
    }
    manualReiryoku = integer(command.reiryokuLevel, 'уровень Рейреку', 0, BLEACH_WTM_LIMITS.statMax);
  }

  const manualFreeRoll = manualReiryoku !== undefined;
  // A GM free roll is sheet-independent; every other roll must reference a
  // concrete sheet so the server can read the authoritative Reiryoku value.
  let sheet: CharacterSheet | undefined;
  let data: ReturnType<typeof readSheetData> | undefined;
  if (manualFreeRoll && identity.role === 'gm' && command.sheetId === undefined) {
    sheet = undefined;
  } else {
    const sheetId = text(command.sheetId, 'ID листа', 64, false);
    sheet = store.getSheet(sheetId);
    if (!sheet) throw new BoardCommandError('Лист персонажа не найден.');
    if (sheet.systemId !== activeSystem.id || sheet.systemVersion !== activeSystem.version) {
      throw new BoardCommandError('Лист относится к другой игровой системе.', { code: SYSTEM_MISMATCH, statusCode: 409 });
    }
    if (identity.role !== 'gm' && (sheet.kind !== 'character' || sheet.assignedPlayerId !== identity.participantId)) {
      throw new BoardCommandError('Вы можете выполнять броски только от имени назначенного вам персонажа.');
    }
    data = readSheetData(sheet);
  }
  if (mode === 'components' && !data) {
    throw new BoardCommandError('Для броска по характеристикам нужен лист персонажа.');
  }

  let preset: BleachWtmRollPreset | undefined;
  if (presetId) {
    preset = (data?.presets ?? []).find((entry) => entry.id === presetId);
    if (!preset) throw new BoardCommandError('Пресет не найден.');
    rollType = preset.rollType;
    mode = 'components';
  }

  const diceModifier = preset
    ? integer(preset.options.diceModifier, 'модификатор количества кубиков', -BLEACH_DICE_MODIFIER_LIMIT, BLEACH_DICE_MODIFIER_LIMIT)
    : command.diceModifier === undefined
      ? 0
      : integer(command.diceModifier, 'модификатор количества кубиков', -BLEACH_DICE_MODIFIER_LIMIT, BLEACH_DICE_MODIFIER_LIMIT);
  const attackDamageModifier = preset
    ? rollType === 'attack'
      ? integer(preset.options.attackDamageModifier, 'модификатор урона оружия', BLEACH_WTM_LIMITS.modifierMin, BLEACH_WTM_LIMITS.modifierMax)
      : 0
    : command.attackDamageModifier === undefined
      ? 0
      : integer(command.attackDamageModifier, 'модификатор урона оружия', BLEACH_WTM_LIMITS.modifierMin, BLEACH_WTM_LIMITS.modifierMax);
  if (rollType !== 'attack' && attackDamageModifier !== 0) {
    throw new BoardCommandError('Модификатор урона оружия доступен только для атаки.');
  }
  const hadoEnabled = preset
    ? preset.options.hadoEnabled
    : command.hadoEnabled === undefined ? false : command.hadoEnabled;
  if (typeof hadoEnabled !== 'boolean') throw new BoardCommandError('Недопустимое значение флажка Хадо.');
  if (hadoEnabled && rollType !== 'attack') throw new BoardCommandError('Хадо доступно только для атаки.');
  let hadoDamage = 0;
  if (hadoEnabled) {
    if (!bleachWtmHasMechanic(data?.abilities ?? [], BLEACH_WTM_MECHANIC_IDS.hado)) {
      throw new BoardCommandError('Способность «Применение Хадо» отсутствует на листе.');
    }
    hadoDamage = integer(
      preset ? preset.options.hadoDamage : command.hadoDamage,
      'урон Хадо',
      BLEACH_WTM_LIMITS.modifierMin,
      BLEACH_WTM_LIMITS.modifierMax,
    );
  } else if (!preset && command.hadoDamage !== undefined) {
    throw new BoardCommandError('Урон Хадо указывается только при включённом Хадо.');
  }
  const heiligPfeil = preset
    ? integer(preset.options.heiligPfeil, 'Heilig Pfeil', 0, BLEACH_WTM_LIMITS.statMax)
    : command.heiligPfeil === undefined
      ? 0
      : integer(command.heiligPfeil, 'Heilig Pfeil', 0, BLEACH_WTM_LIMITS.statMax);
  const presetReiatsuCost = preset ? Math.max(0, Math.trunc(preset.reiatsuCost ?? 0)) : 0;
  const totalReiatsuCost = presetReiatsuCost + heiligPfeil;
  if (heiligPfeil > 0) {
    if (rollType !== 'attack') throw new BoardCommandError('Heilig Pfeil доступен только для атаки.');
    if (!bleachWtmHasMechanic(data?.abilities ?? [], BLEACH_WTM_MECHANIC_IDS.ishidaHeiligBogen)) {
      throw new BoardCommandError('Способность «Heilig Bogen» отсутствует на листе.');
    }
    if (heiligPfeil > data!.skills.reiatsuControl) {
      throw new BoardCommandError(`Heilig Pfeil не может превышать Контроль Реяцу (${data!.skills.reiatsuControl}).`);
    }
    if (heiligPfeil > data!.resources.reiatsu) {
      throw new BoardCommandError('Недостаточно текущего Реяцу для Heilig Pfeil. Уменьшите значение.');
    }
  }
  if (totalReiatsuCost > 0 && data && totalReiatsuCost > data.resources.reiatsu) {
    throw new BoardCommandError(`Недостаточно текущего Реяцу для применения пресета (требуется ${totalReiatsuCost}).`);
  }

  // Validate every configured counter against the authoritative server state
  // before touching anything. A single insufficient counter aborts the whole
  // preset, so Reiatsu is never spent on a failed execution.
  const presetEffectCosts = preset ? readPresetEffectCosts(data!, preset.effectCosts) : [];
  for (const cost of presetEffectCosts) {
    const available = data!.resources[cost.resource];
    if (available < cost.amount) {
      const label = BLEACH_WTM_EFFECT_COST_LABELS[cost.resource];
      throw new BoardCommandError(
        `Недостаточно «${label}» для применения пресета (требуется ${cost.amount}, доступно ${Math.max(0, available)}).`,
      );
    }
  }
  const presetCustomCosts = preset ? readPresetCustomCounterCosts(data!, preset.customCounterCosts) : [];
  for (const cost of presetCustomCosts) {
    const counter = (data!.customCounters ?? []).find((entry) => entry.id === cost.counterId);
    if (!counter) {
      throw new BoardCommandError('Пользовательский счётчик из пресета отсутствует на листе.');
    }
    if (counter.current < cost.amount) {
      throw new BoardCommandError(
        `Недостаточно «${counter.name}» для применения пресета (требуется ${cost.amount}, доступно ${Math.max(0, counter.current)}).`,
      );
    }
  }

  // Quincy techniques share one resolver for normal and preset attacks. The
  // preset-linked abilities are included as well, so a technique can never be
  // applied twice when it is both linked and explicitly selected.
  let quincyEffect: ReturnType<typeof bleachWtmResolveQuincyEffects> = {
    diceBonus: 0,
    unblockable: false,
    rangeBonus: 0,
    appliedTechniqueIds: [],
  };
  if (rollType === 'attack' && data) {
    if (preset) {
      if (bleachWtmHasQuincyCombatStyle(data.abilities)) {
        const availableIds = new Set(bleachWtmQuincyTechniques(data.abilities).map((entry) => entry.id));
        const linkedIds = presetAbilityIds(preset).filter((id) => availableIds.has(id));
        const requestedIds = command.quincyTechniqueIds === undefined
          ? []
          : readQuincyTechniqueSelection(data, command.quincyTechniqueIds, rollType);
        const ids = readQuincyTechniqueSelection(
          data,
          [...(preset.quincyTechniqueIds ?? []), ...linkedIds, ...requestedIds],
          rollType,
        );
        quincyEffect = bleachWtmResolveQuincyEffects(data.abilities, ids);
      }
    } else {
      const ids = readQuincyTechniqueSelection(data, command.quincyTechniqueIds, rollType);
      quincyEffect = bleachWtmResolveQuincyEffects(data.abilities, ids);
    }
  } else if (!preset && command.quincyTechniqueIds !== undefined) {
    const raw = command.quincyTechniqueIds;
    if (!Array.isArray(raw) || raw.length > 0) {
      throw new BoardCommandError('Приёмы Квинси доступны только для атаки.');
    }
  }

  let baseDiceCount: number;
  let label: string;
  let components: ReturnType<typeof validateBleachRollSelection>['components'] = [];

  if (mode === 'components') {
    const selection = preset
      ? preset.selection.map((entry) => ({ ...entry }))
      : parseSelection(command.selection);
    const validation = validateBleachRollSelection(selection, data!);
    if (!validation.ok) throw new BoardCommandError(validation.error || 'Недопустимая комбинация показателей.');
    baseDiceCount = validation.baseDiceCount;
    label = validation.label;
    components = validation.components;
  } else {
    baseDiceCount = integer(command.count, 'количество кубиков', 1, BLEACH_MAX_DICE_COUNT);
    label = manualReiryoku === undefined ? 'Базовый бросок' : 'Свободный бросок ведущего';
  }

  const characterName = manualFreeRoll
    ? 'Свободный бросок ведущего'
    : sheet!.characterName || (sheet!.kind === 'token' ? 'NPC' : sheet!.assignedPlayerName || sheet!.creatorName || 'Без имени');
  let details: ReturnType<typeof calculateBleachRoll>;
  try {
    details = calculateBleachRoll({
      mode,
      label,
      characterName,
      isNpc: manualFreeRoll ? false : sheet!.kind === 'token',
      components,
      baseDiceCount,
      diceModifier: diceModifier + quincyEffect.diceBonus,
      reiryokuLevel: manualReiryoku ?? data!.reiryokuLevel,
    }, randomInt);
  } catch (error) {
    throw new BoardCommandError(error instanceof Error ? error.message : 'Не удалось выполнить бросок.');
  }
  if (manualFreeRoll) details = { ...details, manualReiryoku: true };

  const assignedParticipant = manualFreeRoll
    ? undefined
    : sheet!.assignedPlayerId ? store.getParticipant(sheet!.assignedPlayerId) : undefined;
  const actorId = manualFreeRoll
    ? identity.participantId
    : assignedParticipant?.participantId ?? sheet!.assignedPlayerId ?? identity.participantId;
  const actorName = manualFreeRoll
    ? identity.name
    : assignedParticipant?.name ?? sheet!.assignedPlayerName ?? identity.name;

  let bleachAttack: BleachAttackSnapshot | null = null;
  if (rollType === 'attack') {
    const derived = calculateBleachWtmDerived(data!);
    bleachAttack = {
      userId: identity.participantId,
      userName: identity.name,
      characterName,
      sheetId: sheet!.id,
      tokenId: resolveSheetTokenId(store, sheet!.id, command.tokenId),
      isNpc: sheet!.kind === 'token',
      label: details.label,
      components: details.components.map((entry) => ({ ...entry })),
      baseDiceCount: details.baseDiceCount,
      diceModifier: details.diceModifier,
      diceCount: details.diceCount,
      reiryokuLevel: details.reiryokuLevel,
      reiryokuUsed: details.reiryokuUsed,
      reiryokuRemaining: details.reiryokuRemaining,
      successes: details.successes,
      criticalFailures: details.criticalFailures,
      criticalSuccesses: details.criticalSuccesses,
      dice: details.dice.map((entry) => ({ ...entry })),
      strength: data!.attributes.strength,
      strengthModifier: data!.modifiers.strength,
      weaponDamageModifier: data!.weaponDamageModifier,
      attackDamageModifier,
      hadoEnabled,
      hadoDamage,
      heiligPfeil,
      ...(quincyEffect.appliedTechniqueIds.length
        ? {
          quincyTechniqueIds: [...quincyEffect.appliedTechniqueIds],
          quincyDiceBonus: quincyEffect.diceBonus,
          unblockable: quincyEffect.unblockable,
          rangeBonus: quincyEffect.rangeBonus,
        }
        : {}),
      weaponDamage: bleachWtmHasMechanic(data!.abilities, BLEACH_WTM_MECHANIC_IDS.ishidaHeiligBogen)
        ? (hadoEnabled ? hadoDamage : 0) + heiligPfeil + data!.weaponDamageModifier + attackDamageModifier
        : hadoEnabled ? hadoDamage : derived.weaponDamage + attackDamageModifier,
    };
  }

  // Reiatsu and every counter are written in one save, i.e. one transaction.
  // Either the whole preset is paid for or nothing changes at all.
  if ((totalReiatsuCost > 0 || presetEffectCosts.length > 0 || presetCustomCosts.length > 0) && sheet) {
    if (totalReiatsuCost > 0) {
      data!.resources.reiatsu = Math.max(BLEACH_WTM_LIMITS.resourceMin, data!.resources.reiatsu - totalReiatsuCost);
    }
    for (const cost of presetEffectCosts) {
      data!.resources[cost.resource] = Math.max(0, data!.resources[cost.resource] - cost.amount);
    }
    for (const cost of presetCustomCosts) {
      const counter = (data!.customCounters ?? []).find((entry) => entry.id === cost.counterId);
      if (counter) counter.current = Math.max(0, counter.current - cost.amount);
    }
    saveData(store, sheet.id, data!);
  }

  let reference: SheetReferenceSnapshot | null = null;
  let abilityReferences: SheetReferenceSnapshot[] | undefined;
  let linkedAbilities: Array<{ id: string; name: string }> | undefined;
  let presetName: string | undefined;
  if (preset && sheet) {
    presetName = preset.name;
    const selected = presetAbilityIds(preset)
      .map((id) => data!.abilities.find((entry) => entry.id === id))
      .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
    const main = selected[0];
    if (main) {
      // Every ability selected in the preset is frozen as its own reference
      // card so the history can show all descriptions and deep links.
      abilityReferences = selected.map((ability) => bleachAbilityReference(sheet, ability));
      reference = abilityReferences[0] ?? null;
      const links: Array<{ id: string; name: string }> = [];
      const seen = new Set<string>([main.id]);
      for (const linked of [...selected.slice(1), ...(main.linkedAbilityIds ?? [])
        .map((id) => data!.abilities.find((entry) => entry.id === id))
        .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))]) {
        if (seen.has(linked.id)) continue;
        seen.add(linked.id);
        links.push({ id: linked.id, name: linked.name || 'Способность' });
      }
      if (links.length) linkedAbilities = links;
    }
  }
  const bleachRoll = {
    ...details,
    ...(presetName ? { presetName } : {}),
    ...(abilityReferences?.length ? { abilityReferences } : {}),
    ...(linkedAbilities ? { linkedAbilities } : {}),
  };

  return {
    id: randomUUID(),
    authorId: identity.participantId,
    authorName: identity.name,
    actorId,
    actorName,
    createdAt: new Date().toISOString(),
    kind: 'bleach',
    systemId: activeSystem.id,
    systemVersion: activeSystem.version,
    dice: details.dice.map((entry) => entry.natural),
    keptDice: details.dice.map((entry) => entry.final),
    discardedDie: null,
    characteristicName: details.label,
    characterId: sheet?.id ?? null,
    characterOwnerId: manualFreeRoll ? null : sheet!.assignedPlayerId,
    characteristicBonus: details.reiryokuLevel,
    situationalModifier: 0,
    disadvantage: false,
    sides: BLEACH_DICE_SIDES,
    total: details.successes,
    category: details.successes > 0 ? 'success' : 'failure',
    critical: details.criticalSuccesses > 0 ? 'critical-success' : details.criticalFailures > 0 ? 'critical-failure' : null,
    rerollOf: null,
    abilityId: null,
    abilitySheetId: null,
    abilityCharacterName: null,
    abilityName: null,
    abilityAssetId: null,
    abilitySummary: null,
    abilityDescription: null,
    abilityFontFamily: null,
    reference,
    bleachRoll,
    requestId,
    bleachAttack,
  };
}

function migrateRoomSheets(context: SystemRoomMigrationContext): SystemRoomMigrationReport {
  const { store, target } = context;
  if (target.id !== BLEACH_WTM_SYSTEM_ID || target.version !== BLEACH_WTM_LATEST_VERSION) {
    throw new BoardCommandError('Модуль Bleach-WTM 1.3.0 не может мигрировать другую системную пару.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
  const report = store.migrateRoomSystemAndSheets({
    targetVersion: target.version,
    targetSchemaVersion: target.schemaVersion,
    migrateSheet(sheet, rawSystemData) {
      if (
        sheet.systemVersion === target.version
        && sheet.schemaVersion === target.schemaVersion
        && sheet.tokenAssetId === null
        && sheet.systemData !== null
      ) {
        try {
          parseBleachWtmV4SheetData(sheet.systemData);
          return null;
        } catch {
          // Fall through to strict migration/error below.
        }
      }
      const next = migrateBleachWtmToV4(rawSystemData, sheet.portraitAssetId, sheet.tokenAssetId);
      const validImages = next.images.filter((image) => store.getAsset(image.assetId));
      next.images = validImages;
      return {
        schemaVersion: BLEACH_WTM_V4_SHEET_SCHEMA_VERSION,
        systemData: next,
      };
    },
  });
  // Normalize any legacy tokenAssetId into portraitAssetId after the room pair
  // has been updated to 1.3.0 so old 1.0.0 rooms never keep a split token image.
  for (const sheet of store.getSheetsBySystem(BLEACH_WTM_SYSTEM_ID)) {
    if (sheet.tokenAssetId !== null) {
      const selected = sheet.portraitAssetId ?? (store.getAsset(sheet.tokenAssetId) ? sheet.tokenAssetId : null);
      store.updateSheet(sheet.id, { portraitAssetId: selected, tokenAssetId: null });
    }
  }
  return report;
}

function verifyRoomSheets(context: SystemRoomVerificationContext): string[] {
  const { store, target } = context;
  const problems: string[] = [];
  for (const sheet of store.getSheetsBySystem(BLEACH_WTM_SYSTEM_ID)) {
    const label = `Лист ${sheet.id} (${sheet.characterName || 'без имени'})`;
    if (sheet.systemVersion !== target.version) {
      problems.push(`${label}: версия системы ${sheet.systemVersion}, ожидается ${target.version}.`);
      continue;
    }
    if (sheet.schemaVersion !== target.schemaVersion) {
      problems.push(`${label}: схема ${sheet.schemaVersion}, ожидается ${target.schemaVersion}.`);
      continue;
    }
    try {
      const data = parseBleachWtmV4SheetData(sheet.systemData);
      const selected = bleachWtmSelectedAssetId(sheet);
      if (selected && !data.images.some((image) => image.assetId === selected)) {
        problems.push(`${label}: активное изображение отсутствует в галерее.`);
      }
      if (sheet.kind === 'token' && !selected) {
        problems.push(`${label}: у токена нет активного изображения.`);
      }
    } catch (error) {
      problems.push(`${label}: ${error instanceof Error ? error.message : 'не удалось разобрать данные.'}`);
    }
  }
  return problems;
}

export const systemServerModule: SystemServerModule = {
  id: BLEACH_WTM_SYSTEM_ID,
  version: BLEACH_WTM_LATEST_VERSION,
  advancedSheet: true,

  sheetDefaults(): SystemSheetDefaults {
    return {
      characteristics: defaultBleachWtmV4Characteristics(),
      fate: 0,
      systemData: createDefaultBleachWtmV4SheetData(),
    };
  },

  prepareTokenSheet(defaults: SystemSheetDefaults, assetId: string): SystemTokenSheetDefaults {
    const data = parseBleachWtmV4SheetData(defaults.systemData);
    return {
      systemData: {
        ...data,
        images: [{ id: randomUUID(), assetId }],
      } satisfies BleachWtmV4SheetData,
      portraitAssetId: assetId,
      tokenAssetId: null,
    };
  },

  validatePortraitAsset(sheet, assetId): void {
    requireBleachV4Sheet(sheet);
    if (sheet.portraitAssetId === assetId) return;
    const gallery = effectiveBleachWtmV4Gallery(readSheetData(sheet), sheet.portraitAssetId, sheet.tokenAssetId);
    if (!gallery.some((image) => image.assetId === assetId)) {
      throw new BoardCommandError('Сначала добавьте изображение в галерею листа, затем выберите его активным.');
    }
  },

  applyTokenImage(sheet, assetId): SystemTokenImageChanges {
    requireBleachV4Sheet(sheet);
    const gallery = effectiveBleachWtmV4Gallery(readSheetData(sheet), sheet.portraitAssetId, sheet.tokenAssetId);
    if (!gallery.some((image) => image.assetId === assetId)) {
      throw new BoardCommandError('Выберите изображение токена из галереи связанного листа.');
    }
    return { tokenAssetId: null, portraitAssetId: assetId };
  },

  duplicateSheetData(value: unknown): unknown {
    const data = parseBleachWtmV4SheetData(value);
    const folderIds = new Map<string, string>();
    const abilityFolders = (data.abilityFolders ?? []).map((entry) => {
      const id = randomUUID();
      folderIds.set(entry.id, id);
      return { ...entry, id };
    });
    const abilityIds = new Map<string, string>();
    const abilities = data.abilities.map((entry) => {
      const id = randomUUID();
      abilityIds.set(entry.id, id);
      return { ...entry, id };
    });
    const remappedAbilities = abilities.map((entry) => {
      const mappedFolderId = entry.folderId ? folderIds.get(entry.folderId) : undefined;
      const next: BleachWtmAbility = {
        ...entry,
        ...(entry.linkedAbilityIds
          ? {
              linkedAbilityIds: entry.linkedAbilityIds
                .map((id) => abilityIds.get(id))
                .filter((id): id is string => Boolean(id)),
            }
          : {}),
      };
      if (mappedFolderId) next.folderId = mappedFolderId;
      else delete next.folderId;
      return next;
    });
    const customCounterIds = new Map<string, string>();
    const customCounters = (data.customCounters ?? []).map((entry) => {
      const nextId = randomUUID();
      customCounterIds.set(entry.id, nextId);
      return { ...entry, id: nextId };
    });
    const presets = (data.presets ?? []).map((preset) => {
      const remapped = presetAbilityIds(preset)
        .map((id) => abilityIds.get(id))
        .filter((id): id is string => Boolean(id));
      const remappedCustomCosts = (preset.customCounterCosts ?? [])
        .map((cost) => {
          const nextCounterId = customCounterIds.get(cost.counterId);
          return nextCounterId ? { counterId: nextCounterId, amount: cost.amount } : undefined;
        })
        .filter((cost): cost is BleachWtmPresetCustomCounterCost => Boolean(cost));
      return {
        ...preset,
        id: randomUUID(),
        abilityIds: remapped,
        abilityId: remapped[0] ?? null,
        ...(remappedCustomCosts.length ? { customCounterCosts: remappedCustomCosts } : {}),
      };
    });
    return {
      ...data,
      images: data.images.map((entry) => ({ ...entry, id: randomUUID() })),
      abilities: remappedAbilities,
      abilityFolders,
      experienceExpenses: data.experienceExpenses.map((entry) => ({ ...entry, id: randomUUID() })),
      effects: data.effects.map((entry) => ({ ...entry, id: randomUUID() })),
      customCounters,
      presets,
    } satisfies BleachWtmV4SheetData;
  },

  applySheetChanges(sheet, changes): SystemSheetChanges {
    requireBleachV4Sheet(sheet);
    if (owns(changes, 'characteristics') || owns(changes, 'fate')) {
      throw new BoardCommandError('Bleach-WTM не использует поля PbtA.');
    }
    return {};
  },

  executeSheetCommand,
  executeInitiativeCommand,
  migrateRoomSheets,
  verifyRoomSheets,

  handlesRollCommand(type) {
    return type === 'dice:bleach';
  },

  createRoll,
};

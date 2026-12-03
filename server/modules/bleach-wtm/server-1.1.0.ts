import { randomUUID } from 'node:crypto';
import type { CharacterSheet, DiceRollEntry, SheetReferenceSnapshot } from '../../../src/shared/board.js';
import { BoardCommandError, SYSTEM_MISMATCH } from '../../board.js';
import type { Identity, RoomStore } from '../../store.js';
import type {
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
  BLEACH_WTM_V1_1_VERSION,
  BLEACH_WTM_SYSTEM_ID,
  BLEACH_WTM_V2_SHEET_SCHEMA_VERSION,
} from '../../../src/modules/system/bleach-wtm/module.js';
import {
  BLEACH_WTM_LIMITS,
  BleachWtmSheetSchemaError,
  clampBleachWtmResources,
  createDefaultBleachWtmV2SheetData,
  defaultBleachWtmV2Characteristics,
  effectiveBleachWtmV2Gallery,
  isBleachWtmAttributeKey,
  isBleachWtmSkillKey,
  migrateBleachWtmToV2,
  parseBleachWtmV2SheetData,
  type BleachWtmAbility,
  type BleachWtmExperienceExpense,
  type BleachWtmSpecialEffect,
  type BleachWtmV2SheetData,
} from '../../../src/modules/system/bleach-wtm/schema-1.1.0.js';
import { bleachWtmSelectedAssetId, type BleachWtmImage } from '../../../src/modules/system/bleach-wtm/schema.js';
import {
  BLEACH_DICE_MODIFIER_LIMIT,
  BLEACH_DICE_SIDES,
  BLEACH_MAX_DICE_COUNT,
  calculateBleachRoll,
  validateBleachRollSelection,
  type BleachStatRef,
} from '../../../src/modules/system/bleach-wtm/roll.js';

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

function requireBleachV2Sheet(sheet: { systemId: string; systemVersion: string }): void {
  if (sheet.systemId !== BLEACH_WTM_SYSTEM_ID || sheet.systemVersion !== BLEACH_WTM_V1_1_VERSION) {
    throw new BoardCommandError('Действие доступно только для листов Bleach-WTM 1.1.0.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
}

function readSheetData(sheet: CharacterSheet): BleachWtmV2SheetData {
  try {
    return parseBleachWtmV2SheetData(sheet.systemData);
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

function saveData(store: RoomStore, sheetId: string, data: BleachWtmV2SheetData): void {
  store.updateSheet(sheetId, { systemData: data });
}

function findAbility(data: BleachWtmV2SheetData, idValue: unknown): BleachWtmAbility {
  const id = text(idValue, 'ID способности', 64, false);
  const ability = data.abilities.find((entry) => entry.id === id);
  if (!ability) throw new BoardCommandError('Способность не найдена.');
  return ability;
}

function findExpense(data: BleachWtmV2SheetData, idValue: unknown): BleachWtmExperienceExpense {
  const id = text(idValue, 'ID записи опыта', 64, false);
  const expense = data.experienceExpenses.find((entry) => entry.id === id);
  if (!expense) throw new BoardCommandError('Запись расхода опыта не найдена.');
  return expense;
}

function findEffect(data: BleachWtmV2SheetData, idValue: unknown): BleachWtmSpecialEffect {
  const id = text(idValue, 'ID эффекта', 64, false);
  const effect = data.effects.find((entry) => entry.id === id);
  if (!effect) throw new BoardCommandError('Эффект не найден.');
  return effect;
}

function executeSheetCommand(context: SystemSheetCommandContext): boolean {
  const { command, sheet, store, identity } = context;
  requireBleachV2Sheet(sheet);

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
      const byAssetId = new Map(data.images.map((image) => [image.assetId, image.id]));
      const images: BleachWtmImage[] = assetIds.map((assetId) => ({ id: byAssetId.get(assetId) ?? randomUUID(), assetId }));
      const nextData: BleachWtmV2SheetData = { ...data, images };
      store.updateSheet(sheet.id, { systemData: nextData, portraitAssetId: selectedAssetId, tokenAssetId: null });
      context.result = { images, selectedAssetId };
      return true;
    }

    case 'sheet:bleach:resource:set': {
      assertKeys(command, ['hp', 'reiatsu'], 'Команда ресурсов Bleach-WTM');
      if (!owns(command, 'hp') && !owns(command, 'reiatsu')) {
        throw new BoardCommandError('Укажите значение здоровья или Реяцу.');
      }
      const data = readSheetData(sheet);
      if (owns(command, 'hp')) {
        data.resources.hp = integer(command.hp, 'здоровье', 0, BLEACH_WTM_LIMITS.experienceMax);
      }
      if (owns(command, 'reiatsu')) {
        data.resources.reiatsu = integer(command.reiatsu, 'Реяцу', BLEACH_WTM_LIMITS.resourceMin, BLEACH_WTM_LIMITS.experienceMax);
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

    case 'sheet:bleach:ability:create': {
      assertKeys(command, ['name', 'description', 'imageAssetId'], 'Команда создания способности');
      const data = readSheetData(sheet);
      if (data.abilities.length >= BLEACH_WTM_LIMITS.maxAbilities) {
        throw new BoardCommandError(`Достигнут лимит способностей (${BLEACH_WTM_LIMITS.maxAbilities}).`);
      }
      const ability: BleachWtmAbility = {
        id: randomUUID(),
        name: command.name === undefined ? 'Новая способность' : text(command.name, 'Название способности', BLEACH_WTM_LIMITS.abilityName, false),
        description: command.description === undefined ? '' : text(command.description, 'Описание способности', BLEACH_WTM_LIMITS.abilityDescription, true),
        imageAssetId: accessibleAssetId(command.imageAssetId, store, identity, 'Изображение способности'),
      };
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
      const allowed = new Set(['name', 'description', 'imageAssetId']);
      if (!Object.keys(changes).length || Object.keys(changes).some((key) => !allowed.has(key))) {
        throw new BoardCommandError('Изменения способности содержат недопустимые поля.');
      }
      if (owns(changes, 'name')) ability.name = text(changes.name, 'Название способности', BLEACH_WTM_LIMITS.abilityName, false);
      if (owns(changes, 'description')) ability.description = text(changes.description, 'Описание способности', BLEACH_WTM_LIMITS.abilityDescription, true);
      if (owns(changes, 'imageAssetId')) ability.imageAssetId = accessibleAssetId(changes.imageAssetId, store, identity, 'Изображение способности');
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:ability:delete': {
      assertKeys(command, ['id'], 'Команда удаления способности');
      const data = readSheetData(sheet);
      const ability = findAbility(data, command.id);
      data.abilities = data.abilities.filter((entry) => entry.id !== ability.id);
      saveData(store, sheet.id, data);
      return true;
    }

    case 'sheet:bleach:ability:reference': {
      assertKeys(command, ['id'], 'Команда ссылки на способность');
      const data = readSheetData(sheet);
      const ability = findAbility(data, command.id);
      const reference: SheetReferenceSnapshot = {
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
        systemVersion: BLEACH_WTM_V1_1_VERSION,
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

    default:
      return false;
  }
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
  if (activeSystem.id !== BLEACH_WTM_SYSTEM_ID || activeSystem.version !== BLEACH_WTM_V1_1_VERSION) {
    throw new BoardCommandError('Бросок Bleach-WTM доступен только в комнате Bleach-WTM 1.1.0.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
  if (command.type !== 'dice:bleach') {
    throw new BoardCommandError('Неизвестная команда броска Bleach-WTM.');
  }
  const allowedKeys = new Set(['type', 'requestId', 'sheetId', 'mode', 'selection', 'count', 'diceModifier', 'reiryokuLevel']);
  if (Object.keys(command).some((key) => !allowedKeys.has(key))) {
    throw new BoardCommandError('Некорректная команда броска Bleach-WTM.');
  }
  const mode = command.mode === 'components' ? 'components' : command.mode === 'custom' ? 'custom' : (() => {
    throw new BoardCommandError('Укажите режим броска (components или custom).');
  })();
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

  const diceModifier = command.diceModifier === undefined
    ? 0
    : integer(command.diceModifier, 'модификатор количества кубиков', -BLEACH_DICE_MODIFIER_LIMIT, BLEACH_DICE_MODIFIER_LIMIT);

  let baseDiceCount: number;
  let label: string;
  let components: ReturnType<typeof validateBleachRollSelection>['components'] = [];

  if (mode === 'components') {
    const selection = parseSelection(command.selection);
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
      diceModifier,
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
    reference: null,
    bleachRoll: details,
  };
}

function migrateRoomSheets(context: SystemRoomMigrationContext): SystemRoomMigrationReport {
  const { store, target } = context;
  if (target.id !== BLEACH_WTM_SYSTEM_ID || target.version !== BLEACH_WTM_V1_1_VERSION) {
    throw new BoardCommandError('Модуль Bleach-WTM 1.1.0 не может мигрировать другую системную пару.', { code: SYSTEM_MISMATCH, statusCode: 409 });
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
          parseBleachWtmV2SheetData(sheet.systemData);
          return null;
        } catch {
          // Fall through to strict migration/error below.
        }
      }
      const next = migrateBleachWtmToV2(rawSystemData, sheet.portraitAssetId, sheet.tokenAssetId);
      const validImages = next.images.filter((image) => store.getAsset(image.assetId));
      next.images = validImages;
      return {
        schemaVersion: BLEACH_WTM_V2_SHEET_SCHEMA_VERSION,
        systemData: next,
      };
    },
  });
  // Normalize any legacy tokenAssetId into portraitAssetId after the room pair
  // has been updated to 1.1.0 so old 1.0.0 rooms never keep a split token image.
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
      const data = parseBleachWtmV2SheetData(sheet.systemData);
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
  version: BLEACH_WTM_V1_1_VERSION,
  advancedSheet: true,

  sheetDefaults(): SystemSheetDefaults {
    return {
      characteristics: defaultBleachWtmV2Characteristics(),
      fate: 0,
      systemData: createDefaultBleachWtmV2SheetData(),
    };
  },

  prepareTokenSheet(defaults: SystemSheetDefaults, assetId: string): SystemTokenSheetDefaults {
    const data = parseBleachWtmV2SheetData(defaults.systemData);
    return {
      systemData: {
        ...data,
        images: [{ id: randomUUID(), assetId }],
      } satisfies BleachWtmV2SheetData,
      portraitAssetId: assetId,
      tokenAssetId: null,
    };
  },

  validatePortraitAsset(sheet, assetId): void {
    requireBleachV2Sheet(sheet);
    if (sheet.portraitAssetId === assetId) return;
    const gallery = effectiveBleachWtmV2Gallery(readSheetData(sheet), sheet.portraitAssetId, sheet.tokenAssetId);
    if (!gallery.some((image) => image.assetId === assetId)) {
      throw new BoardCommandError('Сначала добавьте изображение в галерею листа, затем выберите его активным.');
    }
  },

  applyTokenImage(sheet, assetId): SystemTokenImageChanges {
    requireBleachV2Sheet(sheet);
    const gallery = effectiveBleachWtmV2Gallery(readSheetData(sheet), sheet.portraitAssetId, sheet.tokenAssetId);
    if (!gallery.some((image) => image.assetId === assetId)) {
      throw new BoardCommandError('Выберите изображение токена из галереи связанного листа.');
    }
    return { tokenAssetId: null, portraitAssetId: assetId };
  },

  duplicateSheetData(value: unknown): unknown {
    const data = parseBleachWtmV2SheetData(value);
    return {
      ...data,
      images: data.images.map((entry) => ({ ...entry, id: randomUUID() })),
      abilities: data.abilities.map((entry) => ({ ...entry, id: randomUUID() })),
      experienceExpenses: data.experienceExpenses.map((entry) => ({ ...entry, id: randomUUID() })),
      effects: data.effects.map((entry) => ({ ...entry, id: randomUUID() })),
    } satisfies BleachWtmV2SheetData;
  },

  applySheetChanges(sheet, changes): SystemSheetChanges {
    requireBleachV2Sheet(sheet);
    if (owns(changes, 'characteristics') || owns(changes, 'fate')) {
      throw new BoardCommandError('Bleach-WTM не использует поля PbtA.');
    }
    return {};
  },

  executeSheetCommand,
  migrateRoomSheets,
  verifyRoomSheets,

  handlesRollCommand(type) {
    return type === 'dice:bleach';
  },

  createRoll,
};

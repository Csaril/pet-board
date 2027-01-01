import { randomUUID } from 'node:crypto';
import type { BoardFontFamily, CharacterSheet, DiceRollEntry, SheetCharacteristicKey, SheetReferenceSnapshot } from '../../../src/shared/board.js';
import { isBoardFontFamily } from '../../../src/shared/fonts.js';
import { BoardCommandError, SYSTEM_MISMATCH } from '../../board.js';
import type { Identity, RoomStore } from '../../store.js';
import {
  createDefaultNechronicaSheetData,
  effectiveNechronicaGallery,
  isCurrentNechronicaSheetData,
  isNechronicaBodyZone,
  isNechronicaDeployment,
  migrateNechronicaSheetData,
  nechronicaSelectedAssetId,
  NECHRONICA_DEFAULT_ABILITY_EFFECT_FONT,
  NECHRONICA_DEFAULT_ABILITY_NAME_FONT,
  NECHRONICA_DEFAULT_BODY_NAME_FONT,
  NECHRONICA_DEFAULT_FETTER_NAME_FONT,
  NECHRONICA_DEFAULT_MEMORY_FONT,
  NECHRONICA_BODY_ZONES,
  NECHRONICA_LIMITS,
  NECHRONICA_SHEET_SCHEMA_VERSION,
  type NechronicaImage,
  NechronicaSheetSchemaError,
  parseNechronicaSheetData,
  type NechronicaAbility,
  type NechronicaBodyPart,
  type NechronicaBodyZone,
  type NechronicaDeployment,
  type NechronicaFetter,
  type NechronicaMemory,
  type NechronicaSheetData,
} from '../../../src/modules/system/nechronica/schema.js';
import { parseImageCrop } from '../../../src/modules/system/bleach-wtm/schema.js';
import {
  calculateNechronicaRoll,
  classifyNechronicaAttack,
  nechronicaAttackOutcome,
  NECHRONICA_BONUS_LIMIT,
  NECHRONICA_ROLL_SIDES,
} from '../../../src/modules/system/nechronica/roll.js';
import type { NechronicaRollDetails, NechronicaRollType } from '../../../src/shared/board.js';
import type {
  SystemRollContext,
  SystemRoomMigrationContext,
  SystemRoomMigrationReport,
  SystemRoomVerificationContext,
  SystemServerModule,
  SystemSheetChanges,
  SystemSheetCommandContext,
} from '../../system-contract.js';
import { takeRandomMemoryFragment } from './memory-fragments.js';
import { resolveCatalogAdditions } from '../../nechronica-catalog.js';
import {
  commitNechronicaRoll,
  executeNechronicaInitiativeCommand,
  reconcileNechronicaInitiative,
} from './initiative.js';
import {
  processedRandomMemory,
  randomMemoryRequestKey,
  referenceForMemory,
  rememberRandomMemory,
} from './memory-links.js';

const SYSTEM_ID = 'nechronica';
const SYSTEM_VERSION = '1.3.0';
const MAX_VALUE = 1_000_000_000;
const owns = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

type Collection = 'abilities' | 'body' | 'fetters' | 'memories';
const COLLECTIONS: readonly Collection[] = ['abilities', 'body', 'fetters', 'memories'];

function objectValue(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BoardCommandError(`${label} должен быть объектом.`);
  return value as Record<string, unknown>;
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
    throw new BoardCommandError(`Недопустимое значение ${label}.`);
  }
  return value;
}

function boolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new BoardCommandError(`Недопустимое значение ${label}.`);
  return value;
}

function fontFamily(value: unknown, fallback: BoardFontFamily, label: string): BoardFontFamily {
  if (value === undefined || value === null) return fallback;
  if (!isBoardFontFamily(value)) throw new BoardCommandError(`${label}: недопустимый шрифт.`);
  return value;
}

function assertKeys(command: Record<string, unknown>, allowed: readonly string[]): void {
  const allowedSet = new Set(['type', 'requestId', 'sheetId', ...allowed]);
  if (Object.keys(command).some((key) => !allowedSet.has(key))) {
    throw new BoardCommandError('Некорректная команда листа Nechronica.');
  }
}

function changesObject(value: unknown, allowed: ReadonlySet<string>, label: string): Record<string, unknown> {
  const changes = objectValue(value, label);
  if (!Object.keys(changes).length) throw new BoardCommandError(`${label}: нет изменений.`);
  if (Object.keys(changes).some((key) => !allowed.has(key))) throw new BoardCommandError(`${label}: неизвестное поле.`);
  return changes;
}

function requireNechronicaSheet(sheet: CharacterSheet): void {
  if (sheet.systemId !== SYSTEM_ID || sheet.systemVersion !== SYSTEM_VERSION) {
    throw new BoardCommandError('Действие доступно только для листов Nechronica 1.3.0.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
}

function readData(sheet: CharacterSheet): NechronicaSheetData {
  try {
    return parseNechronicaSheetData(sheet.systemData);
  } catch (error) {
    if (error instanceof NechronicaSheetSchemaError) {
      throw new BoardCommandError(error.message, { code: error.code, statusCode: 409 });
    }
    throw error;
  }
}

function saveData(context: SystemSheetCommandContext, data: NechronicaSheetData): void {
  context.store.updateSheetSystemData(context.sheet.id, data);
}

function collectionValue(value: unknown): Collection {
  if (typeof value !== 'string' || !(COLLECTIONS as readonly string[]).includes(value)) {
    throw new BoardCommandError('Неизвестная коллекция листа Nechronica.');
  }
  return value as Collection;
}

function nechronicaNumericCost(cost: unknown): number {
  if (typeof cost !== 'string') return 0;
  const text = cost.trim();
  if (!/^\d+$/.test(text)) return 0;
  const value = Number(text);
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_VALUE ? value : 0;
}

function zoneValue(value: unknown): NechronicaBodyZone {
  if (!isNechronicaBodyZone(value)) throw new BoardCommandError('Неизвестная зона тела.');
  return value;
}

function assetIdValue(value: unknown, store: RoomStore, identity: Identity, label: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !value || value.length > 64) throw new BoardCommandError(`${label}: выберите изображение.`);
  if (!store.getAsset(value) || !store.canReadAsset(value, identity)) {
    throw new BoardCommandError(`${label}: изображение недоступно.`);
  }
  return value;
}

function orderedIds(value: unknown, currentIds: string[], label: string): string[] {
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string')) throw new BoardCommandError(`${label}: некорректный порядок.`);
  const ids = value as string[];
  if (ids.length !== currentIds.length || new Set(ids).size !== ids.length || ids.some((id) => !currentIds.includes(id))) {
    throw new BoardCommandError(`${label}: укажите каждый элемент ровно один раз.`);
  }
  return ids;
}

function itemId(value: unknown): string {
  return text(value, 'ID элемента', 64, false);
}

function requireAbility(data: NechronicaSheetData, value: unknown): NechronicaAbility {
  const id = itemId(value);
  const ability = data.abilities.find((entry) => entry.id === id);
  if (!ability) throw new BoardCommandError('Способность не найдена.');
  return ability;
}

function requireBodyPart(data: NechronicaSheetData, zone: NechronicaBodyZone, value: unknown): NechronicaBodyPart {
  const id = itemId(value);
  const part = data.bodyParts[zone].find((entry) => entry.id === id);
  if (!part) throw new BoardCommandError('Часть тела не найдена в выбранной зоне.');
  return part;
}

function requireFetter(data: NechronicaSheetData, value: unknown): NechronicaFetter {
  const id = itemId(value);
  const fetter = data.fetters.find((entry) => entry.id === id);
  if (!fetter) throw new BoardCommandError('Уза не найдена.');
  return fetter;
}

function requireMemory(data: NechronicaSheetData, value: unknown): NechronicaMemory {
  const id = itemId(value);
  const memory = data.memories.find((entry) => entry.id === id);
  if (!memory) throw new BoardCommandError('Воспоминание не найдено.');
  return memory;
}

/* ---------- Item validation ---------- */

function newAbility(input: Record<string, unknown>, store: RoomStore, identity: Identity, hidden = false): NechronicaAbility {
  return {
    id: randomUUID(),
    imageAssetId: assetIdValue(input.imageAssetId, store, identity, 'Изображение способности'),
    name: text(input.name ?? '', 'Название способности', NECHRONICA_LIMITS.name),
    source: text(input.source ?? '', 'Источник способности', NECHRONICA_LIMITS.source),
    type: text(input.type ?? '', 'Тип способности', NECHRONICA_LIMITS.type),
    timing: text(input.timing ?? '', 'Тайминг способности', NECHRONICA_LIMITS.timing),
    cost: text(input.cost ?? '', 'Цена способности', NECHRONICA_LIMITS.cost),
    range: text(input.range ?? '', 'Дистанция способности', NECHRONICA_LIMITS.range),
    effect: text(input.effect ?? '', 'Эффект способности', NECHRONICA_LIMITS.effect),
    nameFontFamily: fontFamily(input.nameFontFamily, NECHRONICA_DEFAULT_ABILITY_NAME_FONT, 'Шрифт названия способности'),
    effectFontFamily: fontFamily(input.effectFontFamily, NECHRONICA_DEFAULT_ABILITY_EFFECT_FONT, 'Шрифт эффекта способности'),
    used: false,
    hidden,
  };
}

function applyAbilityChanges(
  ability: NechronicaAbility,
  changes: Record<string, unknown>,
  store: RoomStore,
  identity: Identity,
): NechronicaAbility {
  const next = { ...ability };
  if (owns(changes, 'imageAssetId')) next.imageAssetId = assetIdValue(changes.imageAssetId, store, identity, 'Изображение способности');
  if (owns(changes, 'name')) next.name = text(changes.name, 'Название способности', NECHRONICA_LIMITS.name);
  if (owns(changes, 'source')) next.source = text(changes.source, 'Источник способности', NECHRONICA_LIMITS.source);
  if (owns(changes, 'type')) next.type = text(changes.type, 'Тип способности', NECHRONICA_LIMITS.type);
  if (owns(changes, 'timing')) next.timing = text(changes.timing, 'Тайминг способности', NECHRONICA_LIMITS.timing);
  if (owns(changes, 'cost')) next.cost = text(changes.cost, 'Цена способности', NECHRONICA_LIMITS.cost);
  if (owns(changes, 'range')) next.range = text(changes.range, 'Дистанция способности', NECHRONICA_LIMITS.range);
  if (owns(changes, 'effect')) next.effect = text(changes.effect, 'Эффект способности', NECHRONICA_LIMITS.effect);
  if (owns(changes, 'nameFontFamily')) next.nameFontFamily = fontFamily(changes.nameFontFamily, NECHRONICA_DEFAULT_ABILITY_NAME_FONT, 'Шрифт названия способности');
  if (owns(changes, 'effectFontFamily')) next.effectFontFamily = fontFamily(changes.effectFontFamily, NECHRONICA_DEFAULT_ABILITY_EFFECT_FONT, 'Шрифт эффекта способности');
  if (owns(changes, 'hidden')) next.hidden = boolean(changes.hidden, 'Скрытие способности');
  return next;
}

function newBodyPart(input: Record<string, unknown>, store: RoomStore, identity: Identity, hidden = false): NechronicaBodyPart {
  return {
    id: randomUUID(),
    imageAssetId: assetIdValue(input.imageAssetId, store, identity, 'Изображение части тела'),
    name: text(input.name ?? '', 'Название части тела', NECHRONICA_LIMITS.name),
    timing: text(input.timing ?? '', 'Тайминг части тела', NECHRONICA_LIMITS.timing),
    cost: text(input.cost ?? '', 'Цена части тела', NECHRONICA_LIMITS.cost),
    range: text(input.range ?? '', 'Дистанция части тела', NECHRONICA_LIMITS.range),
    effect: text(input.effect ?? '', 'Эффект части тела', NECHRONICA_LIMITS.effect),
    nameFontFamily: fontFamily(input.nameFontFamily, NECHRONICA_DEFAULT_BODY_NAME_FONT, 'Шрифт названия части тела'),
    used: false,
    destroyed: false,
    hidden,
  };
}

function applyBodyPartChanges(
  part: NechronicaBodyPart,
  changes: Record<string, unknown>,
  store: RoomStore,
  identity: Identity,
): NechronicaBodyPart {
  const next = { ...part };
  if (owns(changes, 'imageAssetId')) next.imageAssetId = assetIdValue(changes.imageAssetId, store, identity, 'Изображение части тела');
  if (owns(changes, 'name')) next.name = text(changes.name, 'Название части тела', NECHRONICA_LIMITS.name);
  if (owns(changes, 'timing')) next.timing = text(changes.timing, 'Тайминг части тела', NECHRONICA_LIMITS.timing);
  if (owns(changes, 'cost')) next.cost = text(changes.cost, 'Цена части тела', NECHRONICA_LIMITS.cost);
  if (owns(changes, 'range')) next.range = text(changes.range, 'Дистанция части тела', NECHRONICA_LIMITS.range);
  if (owns(changes, 'effect')) next.effect = text(changes.effect, 'Эффект части тела', NECHRONICA_LIMITS.effect);
  if (owns(changes, 'nameFontFamily')) next.nameFontFamily = fontFamily(changes.nameFontFamily, NECHRONICA_DEFAULT_BODY_NAME_FONT, 'Шрифт названия части тела');
  if (owns(changes, 'hidden')) next.hidden = boolean(changes.hidden, 'Скрытие части тела');
  return next;
}

function newFetter(input: Record<string, unknown>, store: RoomStore, identity: Identity): NechronicaFetter {
  return {
    id: randomUUID(),
    imageAssetId: assetIdValue(input.imageAssetId, store, identity, 'Изображение узы'),
    target: text(input.target ?? '', 'Имя или цель узы', NECHRONICA_LIMITS.target),
    fetter: text(input.fetter ?? '', 'Уза', NECHRONICA_LIMITS.fetter),
    madness: text(input.madness ?? '', 'Безумие', NECHRONICA_LIMITS.madness),
    description: text(input.description ?? '', 'Описание узы', NECHRONICA_LIMITS.description),
    nameFontFamily: fontFamily(input.nameFontFamily, NECHRONICA_DEFAULT_FETTER_NAME_FONT, 'Шрифт названия узы'),
    spentMadness: [false, false, false, false],
  };
}

function applyFetterChanges(
  fetter: NechronicaFetter,
  changes: Record<string, unknown>,
  store: RoomStore,
  identity: Identity,
): NechronicaFetter {
  const next = { ...fetter };
  if (owns(changes, 'imageAssetId')) next.imageAssetId = assetIdValue(changes.imageAssetId, store, identity, 'Изображение узы');
  if (owns(changes, 'target')) next.target = text(changes.target, 'Имя или цель узы', NECHRONICA_LIMITS.target);
  if (owns(changes, 'fetter')) next.fetter = text(changes.fetter, 'Уза', NECHRONICA_LIMITS.fetter);
  if (owns(changes, 'madness')) next.madness = text(changes.madness, 'Безумие', NECHRONICA_LIMITS.madness);
  if (owns(changes, 'description')) next.description = text(changes.description, 'Описание узы', NECHRONICA_LIMITS.description);
  if (owns(changes, 'nameFontFamily')) next.nameFontFamily = fontFamily(changes.nameFontFamily, NECHRONICA_DEFAULT_FETTER_NAME_FONT, 'Шрифт названия узы');
  return next;
}

function newMemory(input: Record<string, unknown>, store: RoomStore, identity: Identity): NechronicaMemory {
  return {
    id: randomUUID(),
    imageAssetId: assetIdValue(input.imageAssetId, store, identity, 'Изображение воспоминания'),
    name: text(input.name ?? '', 'Название воспоминания', NECHRONICA_LIMITS.memoryName),
    number: integer(input.number ?? 0, 'Номер воспоминания', 0, NECHRONICA_LIMITS.number),
    content: text(input.content ?? '', 'Описание воспоминания', NECHRONICA_LIMITS.memoryContent),
    fontFamily: fontFamily(input.fontFamily, NECHRONICA_DEFAULT_MEMORY_FONT, 'Шрифт воспоминания'),
  };
}

function applyMemoryChanges(
  memory: NechronicaMemory,
  changes: Record<string, unknown>,
  store: RoomStore,
  identity: Identity,
): NechronicaMemory {
  const next = { ...memory };
  if (owns(changes, 'imageAssetId')) next.imageAssetId = assetIdValue(changes.imageAssetId, store, identity, 'Изображение воспоминания');
  if (owns(changes, 'name')) next.name = text(changes.name, 'Название воспоминания', NECHRONICA_LIMITS.memoryName);
  if (owns(changes, 'number')) next.number = integer(changes.number, 'Номер воспоминания', 0, NECHRONICA_LIMITS.number);
  if (owns(changes, 'content')) next.content = text(changes.content, 'Описание воспоминания', NECHRONICA_LIMITS.memoryContent);
  if (owns(changes, 'fontFamily')) next.fontFamily = fontFamily(changes.fontFamily, NECHRONICA_DEFAULT_MEMORY_FONT, 'Шрифт воспоминания');
  return next;
}

function readAssetIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > NECHRONICA_LIMITS.maxGalleryImages) {
    throw new BoardCommandError('Галерея изображений Nechronica содержит недопустимый список.');
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string' || !entry || entry.length > 64) {
      throw new BoardCommandError('Галерея изображений Nechronica содержит недопустимый ресурс.');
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

/* ---------- History reference cards ---------- */

function referenceForAbility(ability: NechronicaAbility): SheetReferenceSnapshot {
  return {
    type: 'ability',
    imageAssetId: ability.imageAssetId,
    name: ability.name,
    source: ability.source || null,
    timing: ability.timing || null,
    cost: ability.cost || null,
    range: ability.range || null,
    target: null,
    fetter: null,
    madness: null,
    madnessSpent: null,
    description: ability.effect,
  };
}

function referenceForBodyPart(part: NechronicaBodyPart): SheetReferenceSnapshot {
  return {
    type: 'body',
    imageAssetId: part.imageAssetId,
    name: part.name,
    source: null,
    timing: part.timing || null,
    cost: part.cost || null,
    range: part.range || null,
    target: null,
    fetter: null,
    madness: null,
    madnessSpent: null,
    description: part.effect,
  };
}

function referenceForFetter(fetter: NechronicaFetter): SheetReferenceSnapshot {
  return {
    type: 'fetter',
    imageAssetId: fetter.imageAssetId,
    name: fetter.target || fetter.fetter || 'Уза',
    source: null,
    timing: null,
    cost: null,
    range: null,
    target: fetter.target || null,
    fetter: fetter.fetter || null,
    madness: fetter.madness || null,
    madnessSpent: fetter.spentMadness.filter(Boolean).length,
    description: fetter.description,
  };
}

function saveReferenceCard(
  store: RoomStore,
  identity: Identity,
  sheet: CharacterSheet,
  snapshot: SheetReferenceSnapshot,
): void {
  const entry: DiceRollEntry = {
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
  };
  store.saveDiceRoll(entry);
}

/* ---------- Command dispatch ---------- */

/** Token sheets use the same editor but hide the memory and info sections. */
function rejectTokenSheetCommand(sheet: CharacterSheet, command: Record<string, unknown> & { type?: string }): void {
  if (sheet.kind !== 'token') return;
  const type = command.type;
  if (type === 'sheet:nechronica:info') throw new BoardCommandError('Раздел «Инфо» недоступен для токена.');
  if (type === 'sheet:nechronica:random-memory') throw new BoardCommandError('Раздел «Память» недоступен для токена.');
  if ((type === 'sheet:nechronica:create' || type === 'sheet:nechronica:update' || type === 'sheet:nechronica:delete' || type === 'sheet:nechronica:reorder') && command.collection === 'memories') {
    throw new BoardCommandError('Раздел «Память» недоступен для токена.');
  }
}

function revealTokenEntry(sheet: CharacterSheet, entry: { hidden?: boolean }): boolean {
  if (sheet.kind !== 'token' || entry.hidden === false) return false;
  entry.hidden = false;
  return true;
}

function executeSheetCommand(context: SystemSheetCommandContext): boolean {
  const { store, identity, command, sheet } = context;
  rejectTokenSheetCommand(sheet, command);
  const data = readData(sheet);
  switch (command.type) {
    case 'sheet:nechronica:ap': {
      assertKeys(command, ['maxAp', 'currentAp', 'currentApDelta']);
      if (!owns(command, 'maxAp') && !owns(command, 'currentAp') && !owns(command, 'currentApDelta')) {
        throw new BoardCommandError('Укажите Maximum AP или Current AP.');
      }
      if (owns(command, 'currentAp') && owns(command, 'currentApDelta')) {
        throw new BoardCommandError('Укажите либо Current AP, либо изменение Current AP.');
      }
      if (owns(command, 'maxAp')) data.profile.maxAp = integer(command.maxAp, 'Maximum AP', 0, MAX_VALUE);
      if (owns(command, 'currentApDelta')) {
        const delta = integer(command.currentApDelta, 'Изменение Current AP', -MAX_VALUE, MAX_VALUE);
        data.profile.currentAp = Math.max(-MAX_VALUE, Math.min(MAX_VALUE, data.profile.currentAp + delta));
      } else if (owns(command, 'currentAp')) {
        // AP may go below zero inside a round; reconciliation carries the
        // negative overspend into the following round automatically.
        data.profile.currentAp = integer(command.currentAp, 'Current AP', -MAX_VALUE, MAX_VALUE);
      }
      saveData(context, data);
      return true;
    }
    case 'sheet:nechronica:profile': {
      assertKeys(command, ['deployment', 'approval']);
      if (!owns(command, 'deployment') && !owns(command, 'approval')) throw new BoardCommandError('Укажите Deployment или Одобрение.');
      if (owns(command, 'deployment')) {
        if (command.deployment !== null && !isNechronicaDeployment(command.deployment)) throw new BoardCommandError('Неизвестное значение Deployment.');
        data.profile.deployment = command.deployment as NechronicaDeployment | null;
      }
      if (owns(command, 'approval')) data.profile.approval = integer(command.approval, 'Одобрение', 0, MAX_VALUE);
      saveData(context, data);
      return true;
    }
    case 'sheet:nechronica:info': {
      assertKeys(command, ['changes']);
      const changes = changesObject(command.changes, new Set(['position', 'mainClass', 'secondaryClass', 'premonition', 'armaments', 'mutations', 'enhancements', 'notes']), 'Информация персонажа');
      if (owns(changes, 'position')) data.info.position = text(changes.position, 'Позиция', NECHRONICA_LIMITS.position);
      if (owns(changes, 'mainClass')) data.info.mainClass = text(changes.mainClass, 'Основной класс', NECHRONICA_LIMITS.className);
      if (owns(changes, 'secondaryClass')) data.info.secondaryClass = text(changes.secondaryClass, 'Побочный класс', NECHRONICA_LIMITS.className);
      if (owns(changes, 'premonition')) data.info.premonition = text(changes.premonition, 'Предчувствие', NECHRONICA_LIMITS.premonition);
      if (owns(changes, 'armaments')) data.info.armaments = integer(changes.armaments, 'Вооружение', 0, MAX_VALUE);
      if (owns(changes, 'mutations')) data.info.mutations = integer(changes.mutations, 'Мутации', 0, MAX_VALUE);
      if (owns(changes, 'enhancements')) data.info.enhancements = integer(changes.enhancements, 'Улучшения', 0, MAX_VALUE);
      if (owns(changes, 'notes')) data.info.notes = text(changes.notes, 'Заметки персонажа', NECHRONICA_LIMITS.notes);
      saveData(context, data);
      return true;
    }
    case 'sheet:nechronica:apply': {
      assertKeys(command, ['sheetId', 'collection', 'zone', 'id']);
      const collection = collectionValue(command.collection);
      if (collection === 'body') {
        const zone = zoneValue(command.zone);
        const part = requireBodyPart(data, zone, command.id);
        if (part.used) {
          context.result = { applied: false, timing: part.timing, apCost: 0, used: true };
          return true;
        }
        const timing = part.timing.trim();
        const apCost = nechronicaNumericCost(part.cost);
        if (!/^Action$/i.test(timing) && !/^Auto$/i.test(timing)) part.used = true;
        if (/^Auto$/i.test(timing)) part.used = true;
        if (/^Action$/i.test(timing) || !/^Auto$/i.test(timing)) {
          data.profile.currentAp = Math.max(-MAX_VALUE, Math.min(MAX_VALUE, data.profile.currentAp - apCost));
        }
        if (part.used) revealTokenEntry(sheet, part);
        saveData(context, data);
        context.result = { applied: true, timing, apCost, used: part.used };
        return true;
      }
      if (collection === 'abilities') {
        const ability = requireAbility(data, command.id);
        if (ability.used) {
          context.result = { applied: false, timing: ability.timing, apCost: 0, used: true };
          return true;
        }
        const timing = ability.timing.trim();
        const apCost = nechronicaNumericCost(ability.cost);
        if (!/^Action$/i.test(timing) && !/^Auto$/i.test(timing)) ability.used = true;
        if (/^Auto$/i.test(timing)) ability.used = true;
        if (/^Action$/i.test(timing) || !/^Auto$/i.test(timing)) {
          data.profile.currentAp = Math.max(-MAX_VALUE, Math.min(MAX_VALUE, data.profile.currentAp - apCost));
        }
        if (ability.used) revealTokenEntry(sheet, ability);
        saveData(context, data);
        context.result = { applied: true, timing, apCost, used: ability.used };
        return true;
      }
      throw new BoardCommandError('Применение доступно только для способностей и частей тела.');
    }
    case 'sheet:nechronica:used': {
      assertKeys(command, ['collection', 'zone', 'id', 'used']);
      const collection = collectionValue(command.collection);
      const used = boolean(command.used, 'Used');
      if (collection === 'body') {
        const zone = zoneValue(command.zone);
        const part = requireBodyPart(data, zone, command.id);
        part.used = used;
        if (used) revealTokenEntry(sheet, part);
      } else if (collection === 'abilities') {
        const ability = requireAbility(data, command.id);
        ability.used = used;
        if (used) revealTokenEntry(sheet, ability);
      } else {
        throw new BoardCommandError('Used относится только к способностям и частям тела.');
      }
      saveData(context, data);
      return true;
    }
    case 'sheet:nechronica:destroyed': {
      assertKeys(command, ['zone', 'id', 'destroyed']);
      const zone = zoneValue(command.zone);
      const part = requireBodyPart(data, zone, command.id);
      part.destroyed = boolean(command.destroyed, 'Destroyed');
      if (part.destroyed) revealTokenEntry(sheet, part);
      saveData(context, data);
      return true;
    }
    case 'sheet:nechronica:madness': {
      assertKeys(command, ['id', 'index', 'checked']);
      const fetter = requireFetter(data, command.id);
      const index = integer(command.index, 'ячейка безумия', 0, 3);
      fetter.spentMadness[index] = boolean(command.checked, 'ячейка безумия');
      saveData(context, data);
      return true;
    }
    case 'sheet:nechronica:reset-used': {
      assertKeys(command, ['collection', 'zone']);
      const collection = collectionValue(command.collection);
      if (collection === 'abilities') {
        for (const ability of data.abilities) ability.used = false;
      } else if (collection === 'body') {
        const zones: NechronicaBodyZone[] = owns(command, 'zone') ? [zoneValue(command.zone)] : ['head', 'arms', 'torso', 'legs'];
        for (const zone of zones) for (const part of data.bodyParts[zone]) part.used = false;
      } else {
        throw new BoardCommandError('Сброс Used относится только к способностям и частям тела.');
      }
      saveData(context, data);
      return true;
    }
    case 'sheet:nechronica:random-memory': {
      assertKeys(command, []);
      // Re-read the sheet immediately before choosing. The handler is
      // synchronous from here to the save, so two concurrent requests cannot
      // observe the same free number and both append it.
      const fresh = store.getSheet(sheet.id);
      if (!fresh) throw new BoardCommandError('Лист персонажа не найден.');
      requireNechronicaSheet(fresh);
      if (identity.role !== 'gm' && fresh.assignedPlayerId !== identity.participantId) {
        throw new BoardCommandError('Можно изменять только назначенный вам лист персонажа.');
      }
      const requestKey = randomMemoryRequestKey(store, fresh.id, command.requestId);
      if (processedRandomMemory(requestKey)) return true;
      const current = readData(fresh);
      const fragment = takeRandomMemoryFragment(new Set(current.memories.map((memory) => memory.number)));
      if (!fragment) throw new BoardCommandError('Все доступные фрагменты воспоминаний уже получены.');
      const memory: NechronicaMemory = {
        id: randomUUID(),
        imageAssetId: null,
        name: fragment.name,
        number: fragment.number,
        content: fragment.content,
        fontFamily: NECHRONICA_DEFAULT_MEMORY_FONT,
      };
      current.memories.push(memory);
      store.updateSheetSystemData(fresh.id, current);
      // The shared card is created only after the sheet write succeeded, so a
      // failed save can never announce a memory that is not actually there.
      saveReferenceCard(store, identity, fresh, referenceForMemory(memory, fresh.id));
      rememberRandomMemory(requestKey, memory.id);
      return true;
    }
    case 'sheet:nechronica:catalog:add': {
      assertKeys(command, ['entries']);
      const existingBasicCounts = new Map<string, number>();
      for (const zone of NECHRONICA_BODY_ZONES) {
        for (const part of data.bodyParts[zone]) {
          if (typeof part.catalogPresetId === 'string') {
            existingBasicCounts.set(part.catalogPresetId, (existingBasicCounts.get(part.catalogPresetId) ?? 0) + 1);
          }
        }
      }
      const { additions, skipped } = resolveCatalogAdditions(store, identity, sheet, command.entries, existingBasicCounts);
      for (const addition of additions) {
        if (addition.kind === 'ability') {
          data.abilities.push(newAbility(addition.preset, store, identity, sheet.kind === 'token'));
          continue;
        }
        const part = newBodyPart(addition.preset, store, identity, sheet.kind === 'token');
        if (addition.basicPresetId) part.catalogPresetId = addition.basicPresetId;
        data.bodyParts[addition.zone].push(part);
      }
      if (additions.length > 0) saveData(context, data);
      context.result = { added: additions.length, skipped };
      return true;
    }
    case 'sheet:nechronica:images:set': {
      assertKeys(command, ['assetIds', 'selectedAssetId']);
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
      const byAssetId = new Map(
        effectiveNechronicaGallery(data, sheet.portraitAssetId, sheet.tokenAssetId)
          .map((image) => [image.assetId, image]),
      );
      const images: NechronicaImage[] = assetIds.map((assetId) => {
        const existing = byAssetId.get(assetId);
        return existing ? { ...existing, assetId } : { id: randomUUID(), assetId };
      });
      store.updateSheet(sheet.id, { systemData: { ...data, images }, portraitAssetId: selectedAssetId, tokenAssetId: null });
      context.result = { images, selectedAssetId };
      return true;
    }
    case 'sheet:nechronica:image:crop': {
      assertKeys(command, ['assetId', 'crop']);
      const assetId = assetIdValue(command.assetId, store, identity, 'Изображение');
      if (!assetId) throw new BoardCommandError('Укажите изображение для кадрирования.');
      const gallery = effectiveNechronicaGallery(data, sheet.portraitAssetId, sheet.tokenAssetId);
      if (!gallery.some((image) => image.assetId === assetId)) {
        throw new BoardCommandError('Изображение не входит в галерею этого листа.');
      }
      let nextCrop: ReturnType<typeof parseImageCrop> = undefined;
      if (command.crop !== null) {
        nextCrop = parseImageCrop(command.crop);
        if (!nextCrop) throw new BoardCommandError('Некорректные параметры кадрирования.');
      }
      const images: NechronicaImage[] = gallery.map((image) => {
        if (image.assetId !== assetId) return image;
        const { crop: _previousCrop, ...rest } = image;
        return nextCrop ? { ...rest, id: image.id, assetId: image.assetId, crop: nextCrop } : { ...rest, id: image.id, assetId: image.assetId };
      });
      store.updateSheet(sheet.id, { systemData: { ...data, images } });
      context.result = { assetId, crop: nextCrop ?? null };
      return true;
    }
    case 'sheet:nechronica:create': {
      assertKeys(command, ['collection', 'zone', 'item']);
      const collection = collectionValue(command.collection);
      const item = objectValue(command.item, 'Элемент');
      if (collection === 'abilities') {
        data.abilities.push(newAbility(item, store, identity, sheet.kind === 'token'));
      } else if (collection === 'body') {
        const zone = zoneValue(command.zone);
        data.bodyParts[zone].push(newBodyPart(item, store, identity, sheet.kind === 'token'));
      } else if (collection === 'fetters') {
        data.fetters.push(newFetter(item, store, identity));
      } else {
        data.memories.push(newMemory(item, store, identity));
      }
      saveData(context, data);
      return true;
    }
    case 'sheet:nechronica:update': {
      assertKeys(command, ['collection', 'zone', 'id', 'changes']);
      const collection = collectionValue(command.collection);
      const changes = objectValue(command.changes, 'Изменения элемента');
      if (collection === 'abilities') {
        const ability = requireAbility(data, command.id);
        const allowed = new Set(['imageAssetId', 'name', 'source', 'type', 'timing', 'cost', 'range', 'effect', 'nameFontFamily', 'effectFontFamily', 'hidden']);
        if (Object.keys(changes).some((key) => !allowed.has(key))) throw new BoardCommandError('Изменения способности содержат неизвестное поле.');
        Object.assign(ability, applyAbilityChanges(ability, changes, store, identity));
      } else if (collection === 'body') {
        const zone = zoneValue(command.zone);
        const part = requireBodyPart(data, zone, command.id);
        const allowed = new Set(['imageAssetId', 'name', 'timing', 'cost', 'range', 'effect', 'nameFontFamily', 'hidden']);
        if (Object.keys(changes).some((key) => !allowed.has(key))) throw new BoardCommandError('Изменения части тела содержат неизвестное поле.');
        Object.assign(part, applyBodyPartChanges(part, changes, store, identity));
      } else if (collection === 'fetters') {
        const fetter = requireFetter(data, command.id);
        const allowed = new Set(['imageAssetId', 'target', 'fetter', 'madness', 'description', 'nameFontFamily']);
        if (Object.keys(changes).some((key) => !allowed.has(key))) throw new BoardCommandError('Изменения узы содержат неизвестное поле.');
        Object.assign(fetter, applyFetterChanges(fetter, changes, store, identity));
      } else {
        const memory = requireMemory(data, command.id);
        const allowed = new Set(['imageAssetId', 'name', 'number', 'content', 'fontFamily']);
        if (Object.keys(changes).some((key) => !allowed.has(key))) throw new BoardCommandError('Изменения воспоминания содержат неизвестное поле.');
        Object.assign(memory, applyMemoryChanges(memory, changes, store, identity));
      }
      saveData(context, data);
      return true;
    }
    case 'sheet:nechronica:delete': {
      assertKeys(command, ['collection', 'zone', 'id']);
      const collection = collectionValue(command.collection);
      if (collection === 'abilities') {
        const ability = requireAbility(data, command.id);
        data.abilities = data.abilities.filter((entry) => entry.id !== ability.id);
      } else if (collection === 'body') {
        const zone = zoneValue(command.zone);
        const part = requireBodyPart(data, zone, command.id);
        data.bodyParts[zone] = data.bodyParts[zone].filter((entry) => entry.id !== part.id);
      } else if (collection === 'fetters') {
        const fetter = requireFetter(data, command.id);
        data.fetters = data.fetters.filter((entry) => entry.id !== fetter.id);
      } else {
        const memory = requireMemory(data, command.id);
        data.memories = data.memories.filter((entry) => entry.id !== memory.id);
      }
      saveData(context, data);
      return true;
    }
    case 'sheet:nechronica:reorder': {
      assertKeys(command, ['collection', 'zone', 'ids']);
      const collection = collectionValue(command.collection);
      if (collection === 'abilities') {
        const ids = orderedIds(command.ids, data.abilities.map((entry) => entry.id), 'Порядок способностей');
        const byId = new Map(data.abilities.map((entry) => [entry.id, entry]));
        data.abilities = ids.map((id) => byId.get(id)!);
      } else if (collection === 'body') {
        const zone = zoneValue(command.zone);
        const ids = orderedIds(command.ids, data.bodyParts[zone].map((entry) => entry.id), 'Порядок частей тела');
        const byId = new Map(data.bodyParts[zone].map((entry) => [entry.id, entry]));
        data.bodyParts[zone] = ids.map((id) => byId.get(id)!);
      } else if (collection === 'fetters') {
        const ids = orderedIds(command.ids, data.fetters.map((entry) => entry.id), 'Порядок уз');
        const byId = new Map(data.fetters.map((entry) => [entry.id, entry]));
        data.fetters = ids.map((id) => byId.get(id)!);
      } else {
        const ids = orderedIds(command.ids, data.memories.map((entry) => entry.id), 'Порядок воспоминаний');
        const byId = new Map(data.memories.map((entry) => [entry.id, entry]));
        data.memories = ids.map((id) => byId.get(id)!);
      }
      saveData(context, data);
      return true;
    }
    case 'sheet:ability:apply': {
      assertKeys(command, ['id']);
      const ability = requireAbility(data, command.id);
      if (revealTokenEntry(sheet, ability)) saveData(context, data);
      saveReferenceCard(store, identity, sheet, referenceForAbility(ability));
      return true;
    }
    case 'sheet:nechronica:reference': {
      assertKeys(command, ['kind', 'zone', 'id']);
      const kind = command.kind;
      if (kind === 'ability') {
        const ability = requireAbility(data, command.id);
        if (revealTokenEntry(sheet, ability)) saveData(context, data);
        saveReferenceCard(store, identity, sheet, referenceForAbility(ability));
      } else if (kind === 'body') {
        const zone = zoneValue(command.zone);
        const part = requireBodyPart(data, zone, command.id);
        if (revealTokenEntry(sheet, part)) saveData(context, data);
        saveReferenceCard(store, identity, sheet, referenceForBodyPart(part));
      } else if (kind === 'fetter') {
        saveReferenceCard(store, identity, sheet, referenceForFetter(requireFetter(data, command.id)));
      } else if (kind === 'memory') {
        saveReferenceCard(store, identity, sheet, referenceForMemory(requireMemory(data, command.id), sheet.id));
      } else {
        throw new BoardCommandError('Неизвестный тип справочной карточки.');
      }
      return true;
    }
    default:
      return false;
  }
}

function applySheetChanges(sheet: CharacterSheet, changes: Record<string, unknown>): SystemSheetChanges {
  requireNechronicaSheet(sheet);
  if (owns(changes, 'characteristics') || owns(changes, 'fate')) {
    throw new BoardCommandError('Nechronica не использует характеристики и Силу Судьбы PbtA.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
  return {};
}

/**
 * Room-level migration for the exact target pair. Sheets already on the target
 * schema are left byte-identical; a future schema aborts the whole transaction.
 */
function migrateRoomSheets(context: SystemRoomMigrationContext): SystemRoomMigrationReport {
  const { store, target } = context;
  if (target.id !== SYSTEM_ID || target.version !== SYSTEM_VERSION) {
    throw new BoardCommandError('Модуль Nechronica 1.3.0 не может мигрировать другую системную пару.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
  return store.migrateRoomSystemAndSheets({
    targetVersion: target.version,
    targetSchemaVersion: target.schemaVersion,
    migrateSheet(sheet, rawSystemData) {
      if (
        sheet.systemVersion === target.version
        && sheet.schemaVersion === target.schemaVersion
        && isCurrentNechronicaSheetData(sheet.systemData)
      ) {
        return null;
      }
      return {
        schemaVersion: NECHRONICA_SHEET_SCHEMA_VERSION,
        // Use the exact stored JSON: `null` means "never written", while corrupt
        // JSON must abort the migration instead of being replaced with defaults.
        systemData: migrateNechronicaSheetData(rawSystemData),
      };
    },
  });
}

/** Read-only post-migration check used on a staged database copy. */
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
      const data = parseNechronicaSheetData(sheet.systemData);
      if (data.schemaVersion !== target.schemaVersion) {
        problems.push(`${label}: схема после разбора ${data.schemaVersion}, ожидается ${target.schemaVersion}.`);
      }
      const selected = nechronicaSelectedAssetId(sheet);
      const gallery = effectiveNechronicaGallery(data, sheet.portraitAssetId, sheet.tokenAssetId);
      if (selected && !gallery.some((image) => image.assetId === selected)) {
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

/**
 * Server-side 1d10 roll and reroll. The client sends only the bonus (and, for
 * a GM opening the menu from a concrete NPC sheet, that NPC sheet id) for a
 * new roll, or the original roll id for a reroll. The die, total, category,
 * critical flag, actor and reroll link are computed here.
 *
 * A reroll deliberately does not touch the sheet: paying the Madness cost is a
 * manual player decision in "Узы и безумие".
 */
function readRollRequestId(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !value || value.length > 96) {
    throw new BoardCommandError('Некорректный идентификатор запроса.');
  }
  return value;
}

function createRoll(context: SystemRollContext): DiceRollEntry {
  const { store, identity, command, activeSystem, randomInt } = context;
  if (activeSystem.id !== SYSTEM_ID || activeSystem.version !== SYSTEM_VERSION) {
    throw new BoardCommandError('Бросок 1d10 доступен только в комнате Nechronica 1.3.0.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }

  const requestId = readRollRequestId(command.requestId);
  if (requestId) {
    const existing = store.findDiceRollByRequestId(requestId);
    if (existing) return existing;
  }

  let original: DiceRollEntry | undefined;
  let bonus: unknown;
  let actor: Identity;
  let rollType: NechronicaRollType = 'normal';
  let payerSheetId: string | null = null;
  let apCost = 0;

  if (command.type === 'dice:reroll') {
    if (Object.keys(command).some((key) => !['type', 'requestId', 'rollId'].includes(key))
      || typeof command.rollId !== 'string' || !command.rollId) {
      throw new BoardCommandError('Некорректная команда повторного броска.');
    }
    // The room store is the authority: the client cannot submit a result,
    // bonus, actor or system pair, only the id of an existing event.
    original = store.getDiceRolls().find((roll) => roll.id === command.rollId);
    if (!original || original.kind !== 'nechronica') {
      throw new BoardCommandError('Этот бросок нельзя повторить.');
    }
    if (original.systemId !== activeSystem.id || original.systemVersion !== activeSystem.version) {
      throw new BoardCommandError('Историческую запись нельзя повторить через текущую системную механику.', { code: SYSTEM_MISMATCH, statusCode: 409 });
    }
    if (identity.role !== 'gm' && original.actorId !== identity.participantId) {
      throw new BoardCommandError('Повторный бросок может выполнить его автор или ведущий.');
    }
    bonus = original.characteristicBonus;
    rollType = original.nechronicaRoll?.rollType === 'attack' ? 'attack' : 'normal';
    // The actor is fixed by the stored event, so a GM reroll cannot silently
    // switch the character and a player cannot claim someone else's result.
    actor = { participantId: original.actorId, name: original.actorName, role: 'player' };
  } else if (command.type === 'dice:nechronica') {
    if (Object.keys(command).some((key) => !['type', 'requestId', 'bonus', 'actorId', 'sheetId', 'rollType', 'apCost'].includes(key))) {
      throw new BoardCommandError('Некорректная команда броска Nechronica.');
    }
    if (command.rollType !== undefined && command.rollType !== 'normal' && command.rollType !== 'attack') {
      throw new BoardCommandError('Некорректный тип броска Nechronica.');
    }
    const rawApCost = command.apCost === undefined ? 0 : command.apCost;
    if (typeof rawApCost !== 'number' || !Number.isSafeInteger(rawApCost) || rawApCost < 0 || rawApCost > MAX_VALUE) {
      throw new BoardCommandError('Стоимость AP должна быть целым неотрицательным числом.');
    }
    apCost = rawApCost;
    bonus = command.bonus;
    rollType = command.rollType === 'attack' ? 'attack' : 'normal';
    if (identity.role === 'gm') {
      // No actorId means the menu was opened from a general entry point, so
      // the GM acts as themselves. A concrete NPC sheet id is the only other
      // valid context; the server validates that sheet and its system pair.
      if (command.actorId === undefined || command.actorId === null) {
        actor = identity;
      } else if (typeof command.actorId !== 'string' || !command.actorId) {
        throw new BoardCommandError('Выберите NPC-лист для броска.');
      } else {
        const npc = store.getSheet(command.actorId);
        if (!npc || npc.kind !== 'token'
          || npc.systemId !== activeSystem.id || npc.systemVersion !== activeSystem.version) {
          throw new BoardCommandError('Выберите NPC-лист для броска.');
        }
        actor = { participantId: npc.id, name: npc.characterName || 'NPC', role: 'player' };
        payerSheetId = npc.id;
      }
      if (command.sheetId !== undefined) {
        throw new BoardCommandError('Некорректная команда броска Nechronica.');
      }
    } else {
      if (command.actorId !== undefined && command.actorId !== null && command.actorId !== identity.participantId) {
        throw new BoardCommandError('Игрок может совершать бросок только за себя.');
      }
      actor = identity;
      if (command.sheetId !== undefined) {
        if (typeof command.sheetId !== 'string' || !command.sheetId) {
          throw new BoardCommandError('Выберите свой лист для оплаты AP.');
        }
        const payer = store.getSheet(command.sheetId);
        if (!payer || payer.systemId !== activeSystem.id || payer.systemVersion !== activeSystem.version
          || payer.kind !== 'character' || payer.assignedPlayerId !== identity.participantId) {
          throw new BoardCommandError('Оплата AP доступна только с собственного листа персонажа.');
        }
        payerSheetId = payer.id;
      }
    }
    if (apCost > 0 && !payerSheetId) {
      throw new BoardCommandError('Стоимость AP доступна только при броске от конкретного листа.');
    }
  } else {
    throw new BoardCommandError('Неизвестная команда броска Nechronica.');
  }

  if (typeof bonus !== 'number' || !Number.isSafeInteger(bonus) || Math.abs(bonus) > NECHRONICA_BONUS_LIMIT) {
    throw new BoardCommandError('Бонус броска должен быть безопасным целым числом.');
  }

  let result: ReturnType<typeof calculateNechronicaRoll>;
  try {
    result = calculateNechronicaRoll(bonus, randomInt);
  } catch (error) {
    throw new BoardCommandError(error instanceof Error ? error.message : 'Некорректный бросок.');
  }

  let category = result.category;
  let critical = result.critical;
  let nechronicaRoll: NechronicaRollDetails | null = null;
  if (rollType === 'attack') {
    const attack = classifyNechronicaAttack(result.total);
    const outcome = nechronicaAttackOutcome(attack);
    category = outcome.category;
    critical = outcome.critical;
    nechronicaRoll = { rollType: 'attack', attack };
  }

  const entry: DiceRollEntry = {
    id: randomUUID(),
    authorId: identity.participantId,
    authorName: identity.name,
    actorId: actor.participantId,
    actorName: actor.name,
    createdAt: new Date().toISOString(),
    kind: 'nechronica',
    systemId: activeSystem.id,
    systemVersion: activeSystem.version,
    dice: [result.natural],
    keptDice: [result.natural],
    discardedDie: null,
    characteristicName: null,
    characterId: null,
    characterOwnerId: null,
    characteristicBonus: result.bonus,
    situationalModifier: 0,
    disadvantage: false,
    sides: NECHRONICA_ROLL_SIDES,
    total: result.total,
    category,
    critical,
    rerollOf: original?.id ?? null,
    abilityId: null,
    abilitySheetId: null,
    abilityCharacterName: null,
    abilityName: null,
    abilityAssetId: null,
    abilitySummary: null,
    abilityDescription: null,
    abilityFontFamily: null,
    reference: null,
    nechronicaRoll,
    requestId: requestId ?? null,
  };
  return commitNechronicaRoll(store, entry, payerSheetId, apCost);
}

const serverModule: SystemServerModule = {
  id: SYSTEM_ID,
  version: SYSTEM_VERSION,
  advancedSheet: true,
  sheetDefaults() {
    return {
      characteristics: {} as Record<SheetCharacteristicKey, number>,
      fate: 0,
      systemData: createDefaultNechronicaSheetData(),
    };
  },

  prepareTokenSheet(defaults, assetId) {
    const data = parseNechronicaSheetData(defaults.systemData);
    return {
      systemData: { ...data, images: [{ id: randomUUID(), assetId }] } satisfies NechronicaSheetData,
      portraitAssetId: assetId,
      tokenAssetId: null,
    };
  },

  validatePortraitAsset(sheet) {
    requireNechronicaSheet(sheet);
    // The core already checked that the asset is accessible. The effective
    // gallery shows the selected portrait even when it predates `images`, so
    // old sheets and the direct portrait picker remain compatible.
  },

  applyTokenImage(sheet, assetId) {
    requireNechronicaSheet(sheet);
    const data = readData(sheet);
    const gallery = effectiveNechronicaGallery(data, sheet.portraitAssetId, sheet.tokenAssetId);
    const images = gallery.some((image) => image.assetId === assetId)
      ? gallery
      : [...gallery, { id: randomUUID(), assetId }];
    return {
      tokenAssetId: null,
      portraitAssetId: assetId,
      systemData: { ...data, images } satisfies NechronicaSheetData,
    };
  },

  duplicateSheetData(value) {
    const data = parseNechronicaSheetData(value);
    const bodyParts = Object.fromEntries(NECHRONICA_BODY_ZONES.map((zone) => [
      zone,
      data.bodyParts[zone].map((entry) => ({
        ...entry,
        id: randomUUID(),
        used: false,
        destroyed: false,
        hidden: true,
      })),
    ])) as NechronicaSheetData['bodyParts'];
    return {
      ...data,
      profile: { ...data.profile, currentAp: data.profile.maxAp },
      images: data.images.map((entry) => ({ ...entry, id: randomUUID() })),
      abilities: data.abilities.map((entry) => ({ ...entry, id: randomUUID(), used: false, hidden: true })),
      bodyParts,
      fetters: data.fetters.map((entry) => ({ ...entry, id: randomUUID() })),
      memories: data.memories.map((entry) => ({ ...entry, id: randomUUID() })),
    } satisfies NechronicaSheetData;
  },

  applySheetChanges,
  executeSheetCommand,
  executeInitiativeCommand: executeNechronicaInitiativeCommand,
  reconcileInitiative(context) {
    return reconcileNechronicaInitiative(context.store);
  },
  migrateRoomSheets,
  verifyRoomSheets,
  handlesRollCommand(type) {
    return type === 'dice:nechronica' || type === 'dice:reroll';
  },
  createRoll,
};

export const systemServerModule = serverModule;
export default serverModule;

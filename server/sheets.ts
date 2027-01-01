import { randomUUID } from 'node:crypto';
import type { BoardFontFamily, CharacterSheet, SheetCharacteristicKey } from '../src/shared/board.js';
import { isBoardFontFamily } from '../src/shared/fonts.js';
import { findSystemMetadata, type SystemMetadata } from '../src/modules/manifest.js';
import { BoardCommandError, SYSTEM_MISMATCH } from './board.js';
import type { RoomStore, Identity } from './store.js';
import { loadSystemServer } from './system-registry.js';
import { reconcileSystemInitiative } from './initiative-sync.js';
import type { SystemServerModule, SystemSheetCommandContext } from './system-contract.js';
import { objectValue, owns, text } from './validation.js';

type Command = Record<string, unknown> & { type?: string; requestId?: unknown };

const ADVANCED_COMMAND = /^sheet:(?:fate|counter|ability|pbta|nechronica|bleach|coc):/;

function fontFamilyValue(value: unknown): BoardFontFamily {
  if (!isBoardFontFamily(value)) throw new BoardCommandError('Недопустимый шрифт. Доступны «Стандартный», «Caveat» и «Amatic SC».');
  return value;
}

function changesObject(value: unknown, allowed: ReadonlySet<string>, label: string): Record<string, unknown> {
  const changes = objectValue(value, label);
  if (!Object.keys(changes).length) throw new BoardCommandError(`${label}: нет изменений.`);
  if (Object.keys(changes).some((key) => !allowed.has(key))) throw new BoardCommandError(`${label}: неизвестное поле.`);
  return changes;
}

/** Metadata only; resolving the implementation is a separate lazy step. */
export function activeSystemMetadata(store: RoomStore): SystemMetadata {
  const active = store.fixedSystem;
  const metadata = active ? findSystemMetadata(active.id, active.version) : undefined;
  if (!metadata) throw new BoardCommandError('Игровая система комнаты не закреплена.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  return metadata;
}

function requireSheetSystem(sheet: CharacterSheet, active: SystemMetadata): void {
  if (sheet.systemId !== active.id || sheet.systemVersion !== active.version) {
    throw new BoardCommandError('Лист относится к другой игровой системе.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
}

function editableSheet(
  store: RoomStore,
  identity: Identity,
  value: unknown,
  active: SystemMetadata = activeSystemMetadata(store),
): CharacterSheet {
  const id = text(value, 'ID листа', 64);
  const sheet = store.getSheet(id);
  if (!sheet) throw new BoardCommandError('Лист персонажа не найден.');
  requireSheetSystem(sheet, active);
  if (identity.role !== 'gm' && sheet.assignedPlayerId !== identity.participantId) {
    throw new BoardCommandError('Можно изменять только назначенный вам лист персонажа.');
  }
  return sheet;
}

function accessibleAssetId(value: unknown, store: RoomStore, identity: Identity, label: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !value || value.length > 64) throw new BoardCommandError(`${label}: выберите изображение.`);
  if (!store.getAsset(value) || !store.canReadAsset(value, identity)) {
    throw new BoardCommandError(`${label}: изображение недоступно.`);
  }
  return value;
}

function requireAdvanced(module: SystemServerModule, active: SystemMetadata): SystemServerModule {
  if (!module.advancedSheet) {
    throw new BoardCommandError(`Действие недоступно для системы ${active.name}: расширенный лист не поддерживается.`, { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
  return module;
}

/**
 * Core sheet CRUD plus delegation of system-specific fields and commands.
 *
 * The implementation is loaded lazily by the exact room pair. Common fields
 * (name, portrait, font, assignment, deletion) stay in the core.
 */
async function executeSheetCommandInner(store: RoomStore, identity: Identity, raw: unknown): Promise<unknown> {
  const command = objectValue(raw, 'Команда') as Command;
  const active = activeSystemMetadata(store);
  switch (command.type) {
    case 'sheet:create': {
      if (Object.keys(command).some((key) => !['type', 'requestId', 'characterName'].includes(key))) throw new BoardCommandError('Некорректная команда создания листа.');
      const module = await loadSystemServer(active.id, active.version);
      const characterName = command.characterName === undefined ? '' : text(command.characterName, 'Имя персонажа', 80, true);
      const assignedPlayerId = identity.role === 'player' ? identity.participantId : null;
      const defaults = module.sheetDefaults();
      store.createSheet({
        id: randomUUID(), creatorId: identity.participantId, creatorName: identity.name,
        assignedPlayerId, assignedPlayerName: assignedPlayerId ? identity.name : null,
        systemId: active.id, systemVersion: active.version, schemaVersion: active.sheetSchemaVersion,
        characterName, portraitAssetId: null, characteristics: defaults.characteristics as Record<SheetCharacteristicKey, number>,
        fate: defaults.fate, systemData: defaults.systemData,
      });
      return;
    }
    case 'sheet:delete': {
      if (identity.role !== 'gm') throw new BoardCommandError('Удалять листы может только ведущий.');
      if (Object.keys(command).some((key) => !['type', 'requestId', 'id'].includes(key))) throw new BoardCommandError('Некорректная команда удаления листа.');
      const sheet = store.getSheet(text(command.id, 'ID листа', 64));
      if (!sheet) throw new BoardCommandError('Лист персонажа не найден.');
      requireSheetSystem(sheet, active);
      if (sheet.kind === 'token') throw new BoardCommandError('Лист токена удаляется из библиотеки токенов.');
      if (sheet.assignedPlayerId !== null) throw new BoardCommandError('Нельзя удалить лист, назначенный игроку. Сначала снимите назначение.');
      if (!store.deleteUnassignedSheet(sheet.id)) throw new BoardCommandError('Лист не удалось удалить: он уже назначен или отсутствует.');
      return;
    }
    case 'sheet:assign': {
      if (identity.role !== 'gm') throw new BoardCommandError('Назначать листы может только ведущий.');
      if (Object.keys(command).some((key) => !['type', 'requestId', 'id', 'playerId'].includes(key))) throw new BoardCommandError('Некорректная команда назначения листа.');
      const sheet = store.getSheet(text(command.id, 'ID листа', 64));
      if (!sheet) throw new BoardCommandError('Лист персонажа не найден.');
      requireSheetSystem(sheet, active);
      if (sheet.kind === 'token') throw new BoardCommandError('Лист токена нельзя назначить игроку.');
      if (command.playerId === null) {
        store.assignSheet(sheet.id, null, null);
        return;
      }
      if (typeof command.playerId !== 'string' || command.playerId.length > 128) throw new BoardCommandError('Выберите игрока для назначения.');
      const player = store.getParticipant(command.playerId);
      if (!player || player.role !== 'player') throw new BoardCommandError('Выбранный участник не является игроком комнаты.');
      store.assignSheet(sheet.id, player.participantId, player.name);
      return;
    }
    case 'sheet:update': {
      const sheet = editableSheet(store, identity, command.id);
      const changes = changesObject(command.changes, new Set(['characterName', 'portraitAssetId', 'characteristics', 'fate', 'fontFamily']), 'Изменения листа');
      const patch: Parameters<RoomStore['updateSheet']>[1] = {};
      if (owns(changes, 'characterName')) patch.characterName = text(changes.characterName, 'Имя персонажа', 80, true);
      if (owns(changes, 'portraitAssetId')) {
        if (sheet.kind === 'token' && changes.portraitAssetId === null) throw new BoardCommandError('У токена должно оставаться изображение.');
        const portraitAssetId = accessibleAssetId(changes.portraitAssetId, store, identity, 'Портрет');
        if (portraitAssetId !== null) {
          const module = await loadSystemServer(active.id, active.version);
          module.validatePortraitAsset?.(sheet, portraitAssetId);
        }
        patch.portraitAssetId = portraitAssetId;
      }
      if (owns(changes, 'fontFamily')) patch.fontFamily = fontFamilyValue(changes.fontFamily);
      if (owns(changes, 'characteristics') || owns(changes, 'fate')) {
        const module = requireAdvanced(await loadSystemServer(active.id, active.version), active);
        if (!module.applySheetChanges) {
          throw new BoardCommandError(`Действие недоступно для системы ${active.name}: расширенный лист не поддерживается.`, { code: SYSTEM_MISMATCH, statusCode: 409 });
        }
        Object.assign(patch, module.applySheetChanges(sheet, changes));
      }
      store.updateSheet(sheet.id, patch);
      return;
    }
    default: {
      if (command.type && ADVANCED_COMMAND.test(command.type)) {
        // Load the module before reading the sheet. The dynamic import is the
        // only suspension point in this path; once it resolves, the sheet is
        // read and written synchronously, so two concurrent commands can no
        // longer overwrite each other with stale system_data_json copies.
        const loaded = await loadSystemServer(active.id, active.version);
        const sheet = editableSheet(store, identity, command.sheetId, active);
        const module = requireAdvanced(loaded, active);
        const context: SystemSheetCommandContext = { store, identity, command, sheet };
        if (!module.executeSheetCommand || !module.executeSheetCommand(context)) {
          throw new BoardCommandError('Неизвестная команда листа персонажа.');
        }
        return context.result;
      }
      throw new BoardCommandError('Неизвестная команда листа персонажа.');
    }
  }
}

/**
 * Public entry point: every successful sheet mutation is followed by the
 * pinned system's optional initiative reconciliation. No-op for systems that
 * freeze initiative or have none.
 */
export async function executeSheetCommand(store: RoomStore, identity: Identity, raw: unknown): Promise<unknown> {
  const result = await executeSheetCommandInner(store, identity, raw);
  await reconcileSystemInitiative(store);
  return result;
}

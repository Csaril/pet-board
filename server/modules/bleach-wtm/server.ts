import { randomUUID } from 'node:crypto';
import type { CharacterSheet } from '../../../src/shared/board.js';
import { BoardCommandError, SYSTEM_MISMATCH } from '../../board.js';
import type {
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
  BLEACH_WTM_SYSTEM_ID,
  BLEACH_WTM_SHEET_SCHEMA_VERSION,
  BLEACH_WTM_SYSTEM_VERSION,
} from '../../../src/modules/system/bleach-wtm/module.js';
import {
  bleachWtmGallery,
  bleachWtmSelectedAssetId,
  defaultBleachWtmCharacteristics,
  defaultBleachWtmSheetData,
  parseBleachWtmSheetData,
  type BleachWtmImage,
  type BleachWtmSheetData,
} from '../../../src/modules/system/bleach-wtm/schema.js';

const MAX_GALLERY_IMAGES = 50;
const IMAGES_COMMAND = 'sheet:bleach:images:set';
const IMAGE_COMMAND_KEYS = new Set(['type', 'requestId', 'sheetId', 'assetIds', 'selectedAssetId']);

const owns = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

function requireBleachSheet(sheet: { systemId: string; systemVersion: string }): void {
  if (sheet.systemId !== BLEACH_WTM_SYSTEM_ID || sheet.systemVersion !== BLEACH_WTM_SYSTEM_VERSION) {
    throw new BoardCommandError('Действие доступно только для листов Bleach-WTM.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
}

function readGallery(sheet: CharacterSheet): BleachWtmSheetData {
  try {
    return parseBleachWtmSheetData(sheet.systemData);
  } catch {
    throw new BoardCommandError('Галерея изображений Bleach-WTM повреждена. Обратитесь к ведущему.');
  }
}

function readAssetIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_GALLERY_IMAGES) {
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

/**
 * Bleach-WTM server implementation.
 *
 * The core owns creation, assignment and the single active image stored in
 * `portraitAssetId`. This module owns the sheet gallery inside
 * `system_data_json` and validates every image against the current room before
 * it is attached. The same active image feeds the sheet header and the token.
 * No game mechanics are exposed yet.
 */
export const systemServerModule: SystemServerModule = {
  id: BLEACH_WTM_SYSTEM_ID,
  version: BLEACH_WTM_SYSTEM_VERSION,
  advancedSheet: true,

  sheetDefaults() {
    return {
      characteristics: defaultBleachWtmCharacteristics(),
      fate: 0,
      systemData: defaultBleachWtmSheetData(),
    };
  },

  prepareTokenSheet(defaults: SystemSheetDefaults, assetId: string): SystemTokenSheetDefaults {
    // Parse first so a corrupt or future payload is never overwritten by a
    // newly created token.
    parseBleachWtmSheetData(defaults.systemData);
    return {
      systemData: {
        schemaVersion: BLEACH_WTM_SHEET_SCHEMA_VERSION,
        images: [{ id: randomUUID(), assetId }],
      } satisfies BleachWtmSheetData,
      portraitAssetId: assetId,
      tokenAssetId: null,
    };
  },

  validatePortraitAsset(sheet, assetId): void {
    requireBleachSheet(sheet);
    if (sheet.portraitAssetId === assetId) return;
    const gallery = bleachWtmGallery(readGallery(sheet), sheet.portraitAssetId, sheet.tokenAssetId);
    if (!gallery.some((image) => image.assetId === assetId)) {
      throw new BoardCommandError('Сначала добавьте изображение в галерею листа, затем выберите его активным.');
    }
  },

  applyTokenImage(sheet, assetId): SystemTokenImageChanges {
    requireBleachSheet(sheet);
    const gallery = bleachWtmGallery(readGallery(sheet), sheet.portraitAssetId, sheet.tokenAssetId);
    if (!gallery.some((image) => image.assetId === assetId)) {
      throw new BoardCommandError('Выберите изображение токена из галереи связанного листа.');
    }
    return { tokenAssetId: null, portraitAssetId: assetId };
  },

  applySheetChanges(sheet, changes): SystemSheetChanges {
    requireBleachSheet(sheet);
    // Gallery changes go through the dedicated command so the server can check
    // every asset and the active selection together.
    if (owns(changes, 'systemData')) {
      parseBleachWtmSheetData(changes.systemData);
      throw new BoardCommandError('Bleach-WTM: галерея изменяется отдельной командой.');
    }
    if (owns(changes, 'characteristics') || owns(changes, 'fate')) {
      throw new BoardCommandError('Bleach-WTM: характеристики будут добавлены на следующем этапе.');
    }
    return {};
  },

  executeSheetCommand(context: SystemSheetCommandContext): boolean {
    const { command, sheet, store, identity } = context;
    if (command.type !== IMAGES_COMMAND) return false;
    requireBleachSheet(sheet);
    if (Object.keys(command).some((key) => !IMAGE_COMMAND_KEYS.has(key))) {
      throw new BoardCommandError('Некорректная команда галереи Bleach-WTM.');
    }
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

    const current = readGallery(sheet);
    const byAssetId = new Map(current.images.map((image) => [image.assetId, image.id]));
    const images = assetIds.map((assetId) => ({ id: byAssetId.get(assetId) ?? randomUUID(), assetId }));
    const systemData: BleachWtmSheetData = { schemaVersion: BLEACH_WTM_SHEET_SCHEMA_VERSION, images };
    store.updateSheet(sheet.id, { systemData, portraitAssetId: selectedAssetId, tokenAssetId: null });
    context.result = { images, selectedAssetId };
    return true;
  },

  migrateRoomSheets(context: SystemRoomMigrationContext): SystemRoomMigrationReport {
    const { store, target } = context;
    if (target.id !== BLEACH_WTM_SYSTEM_ID || target.version !== BLEACH_WTM_SYSTEM_VERSION) {
      throw new BoardCommandError('Модуль Bleach-WTM 1.0.0 не может мигрировать другую системную пару.', { code: SYSTEM_MISMATCH, statusCode: 409 });
    }
    const migratedSheetIds: string[] = [];
    const unchangedSheetIds: string[] = [];
    for (const sheet of store.getSheetsBySystem(BLEACH_WTM_SYSTEM_ID)) {
      const data = parseBleachWtmSheetData(sheet.systemData);
      const legacyPortrait = sheet.portraitAssetId && store.getAsset(sheet.portraitAssetId) ? sheet.portraitAssetId : null;
      const legacyToken = sheet.tokenAssetId && store.getAsset(sheet.tokenAssetId) ? sheet.tokenAssetId : null;
      const selected = legacyPortrait ?? legacyToken
        ?? bleachWtmGallery(data, sheet.portraitAssetId, sheet.tokenAssetId)
          .map((image) => image.assetId)
          .find((assetId) => store.getAsset(assetId))
        ?? null;

      const images: BleachWtmImage[] = [];
      const add = (assetId: string, id?: string): void => {
        if (!store.getAsset(assetId) || images.some((image) => image.assetId === assetId)) return;
        images.push({ id: id ?? randomUUID(), assetId });
      };
      // The previous portrait was the sheet face, so it stays first when the
      // legacy token image has to be merged. A gallery that already exists
      // keeps its user-defined order.
      if (legacyToken && legacyToken !== legacyPortrait) {
        if (legacyPortrait) add(legacyPortrait);
        add(legacyToken);
      }
      for (const image of data.images) add(image.assetId, image.id);
      if (selected && !images.some((image) => image.assetId === selected)) {
        images.unshift({ id: randomUUID(), assetId: selected });
      }

      const unchanged = sheet.tokenAssetId === null
        && sheet.portraitAssetId === selected
        && JSON.stringify(data.images) === JSON.stringify(images);
      if (unchanged) {
        unchangedSheetIds.push(sheet.id);
        continue;
      }
      store.updateSheet(sheet.id, {
        systemData: { schemaVersion: BLEACH_WTM_SHEET_SCHEMA_VERSION, images } satisfies BleachWtmSheetData,
        portraitAssetId: selected,
        tokenAssetId: null,
      });
      migratedSheetIds.push(sheet.id);
    }
    return {
      fromVersion: target.version,
      toVersion: target.version,
      migratedSheetIds,
      unchangedSheetIds,
    };
  },

  verifyRoomSheets(context: SystemRoomVerificationContext): string[] {
    const { store, target } = context;
    const problems: string[] = [];
    for (const sheet of store.getSheetsBySystem(BLEACH_WTM_SYSTEM_ID)) {
      const label = `Лист ${sheet.id} (${sheet.characterName || 'без имени'})`;
      if (sheet.systemVersion !== target.version) {
        problems.push(`${label}: версия системы ${sheet.systemVersion}, ожидается ${target.version}.`);
        continue;
      }
      try {
        const data = parseBleachWtmSheetData(sheet.systemData);
        const selected = bleachWtmSelectedAssetId(sheet);
        if (sheet.tokenAssetId !== null) {
          problems.push(`${label}: независимое изображение токена не перенесено в галерею.`);
        }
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
  },
};

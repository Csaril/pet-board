import { BoardCommandError, SYSTEM_MISMATCH } from '../../board.js';
import type { SystemServerModule, SystemSheetChanges } from '../../system-contract.js';
import {
  BLEACH_WTM_SYSTEM_ID,
  BLEACH_WTM_SYSTEM_VERSION,
} from '../../../src/modules/system/bleach-wtm/module.js';
import {
  defaultBleachWtmCharacteristics,
  defaultBleachWtmSheetData,
  parseBleachWtmSheetData,
} from '../../../src/modules/system/bleach-wtm/schema.js';

const owns = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

function requireBleachSheet(sheet: { systemId: string; systemVersion: string }): void {
  if (sheet.systemId !== BLEACH_WTM_SYSTEM_ID || sheet.systemVersion !== BLEACH_WTM_SYSTEM_VERSION) {
    throw new BoardCommandError('Действие доступно только для листов Bleach-WTM.', { code: SYSTEM_MISMATCH, statusCode: 409 });
  }
}

/**
 * Bleach-WTM server implementation.
 *
 * The core owns creation, assignment, name and portrait. Only the persisted
 * system envelope is validated here; no game mechanics are exposed yet.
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

  applySheetChanges(sheet, changes): SystemSheetChanges {
    requireBleachSheet(sheet);
    // The current sheet only supports the common name/portrait fields, which
    // the core handles before delegating here. Any system-specific payload is
    // rejected so future fields cannot be written by accident.
    if (owns(changes, 'systemData')) {
      parseBleachWtmSheetData(changes.systemData);
      throw new BoardCommandError('Bleach-WTM: системные данные пока нельзя изменять.');
    }
    if (owns(changes, 'characteristics') || owns(changes, 'fate')) {
      throw new BoardCommandError('Bleach-WTM: характеристики будут добавлены на следующем этапе.');
    }
    return {};
  },

  executeSheetCommand() {
    return false;
  },
};

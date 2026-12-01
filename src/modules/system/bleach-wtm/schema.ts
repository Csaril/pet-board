import type { SheetCharacteristicKey } from '../../../shared/board.js';
import { BLEACH_WTM_SHEET_SCHEMA_VERSION } from './module.js';

/**
 * Persisted Bleach-WTM sheet shape.
 *
 * Only the envelope is defined at this stage. The real sheet structure,
 * characteristics and resources will be added in a separate, agreed step, so
 * this module deliberately keeps the payload minimal and neutral.
 */
export interface BleachWtmSheetData {
  schemaVersion: typeof BLEACH_WTM_SHEET_SCHEMA_VERSION;
}

export const bleachWtmSheetSchema = {
  version: BLEACH_WTM_SHEET_SCHEMA_VERSION,
} as const;

/** Neutral storage values for the core's typed fields; not game mechanics. */
export function defaultBleachWtmCharacteristics(): Record<SheetCharacteristicKey, number> {
  return { might: 0, insight: 0, glory: 0, will: 0 };
}

export function defaultBleachWtmSheetData(): BleachWtmSheetData {
  return { schemaVersion: BLEACH_WTM_SHEET_SCHEMA_VERSION };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Reads the opaque persisted payload and returns a normalized envelope.
 * Unknown shapes are rejected instead of being silently reinterpreted.
 */
export function parseBleachWtmSheetData(value: unknown): BleachWtmSheetData {
  if (value === null || value === undefined) return defaultBleachWtmSheetData();
  if (!isRecord(value) || value.schemaVersion !== BLEACH_WTM_SHEET_SCHEMA_VERSION) {
    throw new Error('Неизвестная версия данных листа Bleach-WTM.');
  }
  return defaultBleachWtmSheetData();
}

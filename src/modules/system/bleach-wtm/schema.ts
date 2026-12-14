import type { ImageCrop, SheetCharacteristicKey } from '../../../shared/board.js';
import { BLEACH_WTM_SHEET_SCHEMA_VERSION } from './module.js';

export interface BleachWtmImage {
  id: string;
  assetId: string;
  crop?: ImageCrop;
}

export function parseImageCrop(raw: unknown): ImageCrop | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const candidate = raw as { x?: unknown; y?: unknown; zoom?: unknown };
  if (typeof candidate.x !== 'number' || typeof candidate.y !== 'number' || typeof candidate.zoom !== 'number') {
    return undefined;
  }
  if (!Number.isFinite(candidate.x) || !Number.isFinite(candidate.y) || !Number.isFinite(candidate.zoom)) {
    return undefined;
  }
  return {
    x: Math.round(Math.max(0, Math.min(1, candidate.x)) * 1000) / 1000,
    y: Math.round(Math.max(0, Math.min(1, candidate.y)) * 1000) / 1000,
    zoom: Math.round(Math.max(1, Math.min(4, candidate.zoom)) * 1000) / 1000,
  };
}

/**
 * Persisted Bleach-WTM sheet shape.
 *
 * `images` is the room-asset gallery attached to one sheet. One of them is the
 * active image, stored in the core `portraitAssetId` field so the shared sheet
 * list, token resolver and every placement keep working. `tokenAssetId` is no
 * longer selected independently; old values are merged into the gallery by the
 * additive room migration. Older sheets without `images` normalize to an empty
 * gallery and their stored portrait is shown as the first gallery item.
 */
export interface BleachWtmSheetData {
  schemaVersion: typeof BLEACH_WTM_SHEET_SCHEMA_VERSION;
  images: BleachWtmImage[];
}

export const bleachWtmSheetSchema = {
  version: BLEACH_WTM_SHEET_SCHEMA_VERSION,
} as const;

/** Neutral storage values for the core's typed fields; not game mechanics. */
export function defaultBleachWtmCharacteristics(): Record<SheetCharacteristicKey, number> {
  return { might: 0, insight: 0, glory: 0, will: 0 };
}

export function defaultBleachWtmSheetData(): BleachWtmSheetData {
  return { schemaVersion: BLEACH_WTM_SHEET_SCHEMA_VERSION, images: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assetId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 64 ? value : null;
}

/**
 * Reads the opaque persisted payload and returns a normalized envelope.
 * Unknown shapes are rejected instead of being silently reinterpreted, while
 * additive values written by a newer compatible release stay untouched.
 */
export function parseBleachWtmSheetData(value: unknown): BleachWtmSheetData {
  if (value === null || value === undefined) return defaultBleachWtmSheetData();
  if (!isRecord(value) || value.schemaVersion !== BLEACH_WTM_SHEET_SCHEMA_VERSION) {
    throw new Error('Неизвестная версия данных листа Bleach-WTM.');
  }
  const rawImages = value.images;
  if (rawImages === undefined) return defaultBleachWtmSheetData();
  if (!Array.isArray(rawImages)) throw new Error('Галерея изображений Bleach-WTM повреждена.');
  const images: BleachWtmImage[] = [];
  const seen = new Set<string>();
  for (const entry of rawImages) {
    if (!isRecord(entry)) throw new Error('Галерея изображений Bleach-WTM повреждена.');
    const id = typeof entry.id === 'string' && entry.id.length > 0 && entry.id.length <= 64 ? entry.id : null;
    const imageAssetId = assetId(entry.assetId);
    if (!id || !imageAssetId || seen.has(imageAssetId)) {
      throw new Error('Галерея изображений Bleach-WTM повреждена.');
    }
    seen.add(imageAssetId);
    const crop = parseImageCrop(entry.crop);
    images.push({ id, assetId: imageAssetId, ...(crop ? { crop } : {}) });
  }
  return { schemaVersion: BLEACH_WTM_SHEET_SCHEMA_VERSION, images };
}

/**
 * Effective gallery used by the client and validation. The stored portrait and
 * a legacy token image are also available even when they predate the gallery,
 * which makes the additive migration transparent for old Bleach-WTM sheets.
 */
export function bleachWtmGallery(
  data: BleachWtmSheetData,
  portraitAssetId: string | null,
  tokenAssetId: string | null = null,
): BleachWtmImage[] {
  const images = [...data.images];
  if (portraitAssetId && !images.some((image) => image.assetId === portraitAssetId)) {
    images.unshift({ id: portraitAssetId, assetId: portraitAssetId });
  }
  if (tokenAssetId && !images.some((image) => image.assetId === tokenAssetId)) {
    images.push({ id: tokenAssetId, assetId: tokenAssetId });
  }
  return images;
}

/** Single active image for the sheet, portrait and token, including legacy rows. */
export function bleachWtmSelectedAssetId(
  sheet: { portraitAssetId: string | null; tokenAssetId: string | null },
): string | null {
  return sheet.portraitAssetId ?? sheet.tokenAssetId;
}

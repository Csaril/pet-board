/**
 * Stable, room-local links to a specific memory inside a character sheet.
 *
 * The hash keeps the room path untouched, so a link can be pasted into the
 * shared history and opened later without relying on an in-memory index.
 */
export interface SheetMemoryLink {
  sheetId: string;
  memoryId: string;
}

const SHEET_PARAM = 'sheet';
const MEMORY_PARAM = 'memory';

export function sheetMemoryHash(sheetId: string, memoryId: string): string {
  return new URLSearchParams({ [SHEET_PARAM]: sheetId, [MEMORY_PARAM]: memoryId }).toString();
}

export function parseSheetMemoryHash(hash: string): SheetMemoryLink | undefined {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw) return undefined;
  const params = new URLSearchParams(raw);
  const sheetId = params.get(SHEET_PARAM)?.trim();
  const memoryId = params.get(MEMORY_PARAM)?.trim();
  return sheetId && memoryId ? { sheetId, memoryId } : undefined;
}

export function sheetMemoryUrl(base: string | URL, sheetId: string, memoryId: string): string {
  const url = new URL(base.toString());
  url.search = '';
  url.hash = sheetMemoryHash(sheetId, memoryId);
  return url.toString();
}

/**
 * Stable, room-local links to a specific item inside a character sheet.
 *
 * The hash keeps the room path untouched, so a link can be pasted into the
 * shared history and opened later without relying on an in-memory index.
 */
export interface SheetMemoryLink {
  sheetId: string;
  memoryId: string;
}

export interface SheetFocusLink {
  sheetId: string;
  collection: 'memories' | 'abilities' | 'weapons' | 'spells';
  itemId: string;
}

const SHEET_PARAM = 'sheet';
const MEMORY_PARAM = 'memory';
const ABILITY_PARAM = 'ability';
const WEAPON_PARAM = 'weapon';
const SPELL_PARAM = 'spell';

export function sheetMemoryHash(sheetId: string, memoryId: string): string {
  return new URLSearchParams({ [SHEET_PARAM]: sheetId, [MEMORY_PARAM]: memoryId }).toString();
}

export function sheetFocusHash(
  sheetId: string,
  collection: 'memories' | 'abilities' | 'weapons' | 'spells',
  itemId: string,
): string {
  const param = collection === 'abilities' ? ABILITY_PARAM
    : collection === 'weapons' ? WEAPON_PARAM
      : collection === 'spells' ? SPELL_PARAM
        : MEMORY_PARAM;
  return new URLSearchParams({ [SHEET_PARAM]: sheetId, [param]: itemId }).toString();
}

export function parseSheetMemoryHash(hash: string): SheetMemoryLink | undefined {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw) return undefined;
  const params = new URLSearchParams(raw);
  const sheetId = params.get(SHEET_PARAM)?.trim();
  const memoryId = params.get(MEMORY_PARAM)?.trim();
  return sheetId && memoryId ? { sheetId, memoryId } : undefined;
}

export function parseSheetFocusHash(hash: string): SheetFocusLink | undefined {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw) return undefined;
  const params = new URLSearchParams(raw);
  const sheetId = params.get(SHEET_PARAM)?.trim();
  if (!sheetId) return undefined;
  const memoryId = params.get(MEMORY_PARAM)?.trim();
  if (memoryId) return { sheetId, collection: 'memories', itemId: memoryId };
  const abilityId = params.get(ABILITY_PARAM)?.trim();
  if (abilityId) return { sheetId, collection: 'abilities', itemId: abilityId };
  const weaponId = params.get(WEAPON_PARAM)?.trim();
  if (weaponId) return { sheetId, collection: 'weapons', itemId: weaponId };
  const spellId = params.get(SPELL_PARAM)?.trim();
  if (spellId) return { sheetId, collection: 'spells', itemId: spellId };
  return undefined;
}

export function sheetMemoryUrl(base: string | URL, sheetId: string, memoryId: string): string {
  const url = new URL(base.toString());
  url.search = '';
  url.hash = sheetMemoryHash(sheetId, memoryId);
  return url.toString();
}

export function sheetFocusUrl(
  base: string | URL,
  sheetId: string,
  collection: 'memories' | 'abilities' | 'weapons' | 'spells',
  itemId: string,
): string {
  const url = new URL(base.toString());
  url.search = '';
  url.hash = sheetFocusHash(sheetId, collection, itemId);
  return url.toString();
}

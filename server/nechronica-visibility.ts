import type { CharacterSheet } from '../src/shared/board.js';

/**
 * Server-side projection for Nechronica token sheets.
 *
 * GM token sheets start with every ability and body part hidden. The hidden
 * entries never leave the server in full: players receive only an id and a
 * placeholder marker. A record becomes visible only after `hidden` is set to
 * false by an explicit reveal action (reference/apply, Used or Destroyed).
 *
 * Character sheets owned by players are deliberately not touched: the flag is
 * meaningful only for `sheet_kind = 'token'`.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Missing flags mean hidden; only an explicit `false` reveals a record. */
function isRevealed(entry: unknown): boolean {
  return isRecord(entry) && entry.hidden === false;
}

function stub(entry: unknown): Record<string, unknown> {
  const id = isRecord(entry) && typeof entry.id === 'string' ? entry.id : '';
  return { id, hidden: true };
}

function projectEntries(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((entry) => (isRevealed(entry) ? entry : stub(entry)));
}

function projectBodyParts(value: unknown): unknown {
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([zone, entries]) => [zone, projectEntries(entries)]));
}

export function projectSheetForViewer(sheet: CharacterSheet, role: 'gm' | 'player'): CharacterSheet {
  if (role === 'gm' || sheet.systemId !== 'nechronica' || sheet.kind !== 'token') return sheet;
  if (!isRecord(sheet.systemData)) return sheet;
  return {
    ...sheet,
    systemData: {
      ...sheet.systemData,
      abilities: projectEntries(sheet.systemData.abilities),
      bodyParts: projectBodyParts(sheet.systemData.bodyParts),
    },
  };
}

function hideEntries(value: unknown): { entries: unknown; changed: boolean } {
  if (!Array.isArray(value)) return { entries: value, changed: false };
  let changed = false;
  const entries = value.map((entry) => {
    if (!isRecord(entry)) return entry;
    if (entry.hidden === true) return entry;
    changed = true;
    return { ...entry, hidden: true };
  });
  return { entries, changed };
}

/**
 * Hides every ability and body part of a Nechronica token sheet again while
 * keeping all other data intact. Returns `undefined` when nothing needs to be
 * written, so already hidden sheets do not produce an extra update.
 */
export function hideSheetReveals(data: unknown): unknown | undefined {
  if (!isRecord(data)) return undefined;
  const abilities = hideEntries(data.abilities);
  let bodyParts = data.bodyParts;
  let bodyChanged = false;
  if (isRecord(data.bodyParts)) {
    bodyParts = Object.fromEntries(Object.entries(data.bodyParts).map(([zone, entries]) => {
      const result = hideEntries(entries);
      if (result.changed) bodyChanged = true;
      return [zone, result.entries];
    }));
  }
  if (!abilities.changed && !bodyChanged) return undefined;
  const next: Record<string, unknown> = { ...data };
  if (abilities.changed) next.abilities = abilities.entries;
  if (bodyChanged) next.bodyParts = bodyParts;
  return next;
}

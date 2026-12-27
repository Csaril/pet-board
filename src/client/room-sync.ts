import type {
  BoardSceneSnapshot,
  BoardToken,
  CharacterSheet,
  NechronicaToken,
  RoomInitiative,
} from '../shared/board.js';

/**
 * Monotonic revision of authoritative room frames delivered over WebSocket.
 *
 * HTTP snapshots are asynchronous. A snapshot requested before a newer
 * `room:state` or `sheet:updated` frame must never overwrite that newer frame
 * when it finally arrives, so callers capture a revision token before the
 * request and compare it again before merging.
 */
export class BoardRevision {
  private value = 0;

  /** Registers a new authoritative WebSocket frame. */
  bump(): number {
    this.value += 1;
    return this.value;
  }

  /** Captures the current revision for a snapshot request. */
  snapshot(): number {
    return this.value;
  }

  isFresh(token: number): boolean {
    return token === this.value;
  }
}

/**
 * Merges an HTTP board snapshot only while no newer authoritative WebSocket
 * frame has arrived since the request started.
 */
export function mergeBoardSnapshot<T extends object>(
  current: T,
  snapshot: Partial<T>,
  token: number,
  revision: BoardRevision,
): T | undefined {
  if (!revision.isFresh(token)) return undefined;
  return { ...current, ...snapshot };
}

/** Minimal room shape needed to apply one incremental sheet update. */
export interface SheetUpdateCarrier {
  sheets: CharacterSheet[];
  tokens?: NechronicaToken[];
  boardTokens?: BoardToken[];
  battle?: Pick<BoardSceneSnapshot, 'boardTokens'>;
  initiative?: RoomInitiative;
}

export interface SheetUpdateOutcome {
  previous: CharacterSheet | undefined;
  inserted: boolean;
  /** The portrait or the dedicated token image changed. */
  imageChanged: boolean;
  /** At least one linked token entity or placement adopted the new image. */
  linkedTokenChanged: boolean;
}

/**
 * Applies one `sheet:updated` frame in place and keeps the entities derived
 * from the sheet in sync.
 *
 * `sheet:bleach:images:set` changes both the sheet portrait and the linked
 * token image. Board placements resolve their picture from the sheet, so they
 * would otherwise keep showing the previous image until the next full
 * `room:state`. This helper mirrors the server-side derivation:
 * `tokenAssetId ?? portraitAssetId`.
 */
export function applySheetUpdate(state: SheetUpdateCarrier, updated: CharacterSheet): SheetUpdateOutcome {
  const index = state.sheets.findIndex((entry) => entry.id === updated.id);
  const previous = index >= 0 ? state.sheets[index] : undefined;
  if (index >= 0) state.sheets[index] = updated;
  else state.sheets.push(updated);

  const imageChanged = previous !== undefined
    && (previous.portraitAssetId !== updated.portraitAssetId
      || previous.tokenAssetId !== updated.tokenAssetId);
  if (!imageChanged) {
    return { previous, inserted: previous === undefined, imageChanged: false, linkedTokenChanged: false };
  }

  const assetId = updated.tokenAssetId ?? updated.portraitAssetId;
  let linkedTokenChanged = false;

  // Library tokens require a non-null image; only update when one is known.
  if (assetId !== null) {
    for (const token of state.tokens ?? []) {
      if (token.sheetId !== updated.id || token.assetId === assetId) continue;
      token.assetId = assetId;
      linkedTokenChanged = true;
    }
  }

  const updatePlacement = (token: BoardToken): void => {
    if (token.sheetId !== updated.id || token.assetId === assetId) return;
    token.assetId = assetId;
    linkedTokenChanged = true;
  };
  for (const token of state.boardTokens ?? []) updatePlacement(token);
  for (const token of state.battle?.boardTokens ?? []) updatePlacement(token);

  return { previous, inserted: previous === undefined, imageChanged: true, linkedTokenChanged };
}

/** Applies the initiative projection carried by an incremental update. */
export function applyInitiativeUpdate(state: { initiative?: RoomInitiative }, initiative: RoomInitiative): void {
  state.initiative = initiative;
}

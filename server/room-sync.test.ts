import assert from 'node:assert/strict';
import test from 'node:test';
import type { BoardToken, CharacterSheet, NechronicaToken } from '../src/shared/board.js';
import {
  applySheetUpdate,
  BoardRevision,
  mergeBoardSnapshot,
  type SheetUpdateCarrier,
} from '../src/client/room-sync.js';

function sheet(overrides: Partial<CharacterSheet> = {}): CharacterSheet {
  return {
    id: 'sheet-1',
    kind: 'token',
    creatorId: 'gm-1',
    creatorName: 'Keeper',
    assignedPlayerId: null,
    assignedPlayerName: null,
    systemId: 'bleach-wtm',
    systemVersion: '1.3.0',
    schemaVersion: 4,
    characterName: 'Hollow',
    portraitAssetId: 'art-old',
    tokenAssetId: null,
    characteristics: { might: 0, insight: 0, glory: 0, will: 0 },
    fate: 0,
    fontFamily: 'default',
    counters: [],
    abilities: [],
    systemData: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function libraryToken(assetId: string): NechronicaToken {
  return {
    id: 'token-1',
    name: 'Hollow',
    assetId,
    sheetId: 'sheet-1',
    folderId: null,
    visibleToPlayers: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function placement(id: string, assetId: string): BoardToken {
  return {
    id,
    tokenId: 'token-1',
    sheetId: 'sheet-1',
    layerId: 'layer-1',
    x: 0,
    y: 0,
    width: 64,
    height: 64,
    orderIndex: 0,
    name: 'Hollow',
    assetId,
    ownerId: null,
    statuses: [],
    visibleToPlayers: true,
  };
}

function carrier(): SheetUpdateCarrier {
  return {
    sheets: [sheet()],
    tokens: [libraryToken('art-old')],
    boardTokens: [placement('placement-board', 'art-old')],
    battle: { boardTokens: [placement('placement-battle', 'art-old')] },
  };
}

test('a changed sheet image updates the linked token and every placement', () => {
  const state = carrier();
  const previous = state.sheets[0]!;
  const updated = sheet({ portraitAssetId: 'art-new' });

  const outcome = applySheetUpdate(state, updated);

  assert.equal(outcome.previous, previous);
  assert.equal(outcome.inserted, false);
  assert.equal(outcome.imageChanged, true);
  assert.equal(outcome.linkedTokenChanged, true);
  assert.equal(state.sheets[0], updated);
  assert.equal(state.tokens?.[0]?.assetId, 'art-new');
  assert.equal(state.boardTokens?.[0]?.assetId, 'art-new');
  assert.equal(state.battle?.boardTokens[0]?.assetId, 'art-new');
});

test('the dedicated token image wins over the portrait for linked entities', () => {
  const state = carrier();
  const updated = sheet({ portraitAssetId: 'art-new', tokenAssetId: 'art-token' });

  applySheetUpdate(state, updated);

  assert.equal(state.tokens?.[0]?.assetId, 'art-token');
  assert.equal(state.boardTokens?.[0]?.assetId, 'art-token');
  assert.equal(state.battle?.boardTokens[0]?.assetId, 'art-token');
});

test('a non-image sheet update leaves linked entities untouched', () => {
  const state = carrier();
  const updated = sheet({ characterName: 'Renamed' });

  const outcome = applySheetUpdate(state, updated);

  assert.equal(outcome.imageChanged, false);
  assert.equal(outcome.linkedTokenChanged, false);
  assert.equal(state.tokens?.[0]?.assetId, 'art-old');
  assert.equal(state.boardTokens?.[0]?.assetId, 'art-old');
  assert.equal(state.sheets[0]?.characterName, 'Renamed');
});

test('a new sheet is appended to the room state', () => {
  const state: SheetUpdateCarrier = { sheets: [] };
  const added = sheet({ id: 'sheet-2' });

  const outcome = applySheetUpdate(state, added);

  assert.equal(outcome.inserted, true);
  assert.deepEqual(state.sheets.map((entry) => entry.id), ['sheet-2']);
});

test('a stale HTTP snapshot cannot overwrite a newer WebSocket frame', () => {
  const revision = new BoardRevision();
  const token = revision.snapshot();
  const current = { marker: 1 };

  assert.deepEqual(mergeBoardSnapshot(current, { marker: 2 }, token, revision), { marker: 2 });

  // A WebSocket frame lands while the HTTP request is still in flight.
  revision.bump();
  assert.equal(
    mergeBoardSnapshot(current, { marker: 3 }, token, revision),
    undefined,
    'the older snapshot is discarded',
  );

  // A request started after the frame is fresh and may be applied.
  const freshToken = revision.snapshot();
  assert.deepEqual(mergeBoardSnapshot(current, { marker: 4 }, freshToken, revision), { marker: 4 });
});

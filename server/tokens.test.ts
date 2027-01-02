import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import WebSocket from 'ws';
import { buildServer } from './index.js';
import { executeSheetCommand } from './sheets.js';
import { RoomStore, type Identity } from './store.js';
import { configFor, multipart, nextMessage, pngFixture } from './test-helpers.js';
import { executeTokenCommand } from './tokens.js';

const gm: Identity = { participantId: 'gm-1', name: 'Keeper', role: 'gm' };
const player: Identity = { participantId: 'player-1', name: 'Ari', role: 'player' };
const otherPlayer: Identity = { participantId: 'player-2', name: 'Bo', role: 'player' };

function withStore(label: string, run: (store: RoomStore) => void | Promise<void>): Promise<void> {
  return (async () => {
    const dataDir = mkdtempSync(join(tmpdir(), `tabletop-tokens-${label}-`));
    const store = new RoomStore(dataDir, 'Campaign');
    try {
      store.initializeSystem('nechronica', '1.3.0');
      await run(store);
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  })();
}

function withBleachStore(label: string, run: (store: RoomStore) => void | Promise<void>): Promise<void> {
  return (async () => {
    const dataDir = mkdtempSync(join(tmpdir(), `tabletop-tokens-bleach-${label}-`));
    const store = new RoomStore(dataDir, 'Bleach-WTM');
    try {
      store.initializeSystem('bleach-wtm', '1.0.0');
      await run(store);
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  })();
}

function createAsset(store: RoomStore, id: string): void {
  store.createAsset({
    id, sha256: `hash-${id}`, mimeType: 'image/png', originalName: `${id}.png`,
    size: 4, width: 100, height: 100,
  });
}

interface DuplicateSheetData {
  profile: { maxAp: number; currentAp: number; deployment: string | null; approval: number };
  abilities: Array<{ id: string; name: string; effect: string; imageAssetId: string | null; used: boolean; hidden?: boolean }>;
  bodyParts: Record<string, Array<{ id: string; name: string; effect: string; imageAssetId: string | null; used: boolean; destroyed: boolean; hidden?: boolean }>>;
  fetters: Array<{ id: string; target: string; description: string; imageAssetId: string | null }>;
}

function sheetData(store: RoomStore, sheetId: string): DuplicateSheetData {
  return store.getSheet(sheetId)?.systemData as DuplicateSheetData;
}

async function createToken(store: RoomStore, identity: Identity, name = 'Doll') {
  const result = await executeTokenCommand(store, identity, { type: 'token:create', name, assetId: 'art' }) as { tokenId: string; sheetId: string };
  return result;
}

async function createPlayerSheet(store: RoomStore, identity: Identity, characterName = 'Doll'): Promise<string> {
  const before = new Set(store.getSheets().map((sheet) => sheet.id));
  await executeSheetCommand(store, identity, { type: 'sheet:create', characterName });
  const created = store.getSheets().find((sheet) => !before.has(sheet.id));
  assert.ok(created, 'sheet:create must persist a sheet');
  return created.id;
}

test('GM token creation builds an entity and a dedicated hidden token sheet', () => withStore('create', async (store) => {
  createAsset(store, 'art');
  const { tokenId, sheetId } = await createToken(store, gm, 'Bone Doll');

  const token = store.getToken(tokenId);
  assert.ok(token);
  assert.equal(token.name, 'Bone Doll');
  assert.equal(token.assetId, 'art');
  assert.equal(token.sheetId, sheetId);

  const sheet = store.getSheet(sheetId);
  assert.ok(sheet);
  assert.equal(sheet.kind, 'token');
  assert.equal(sheet.characterName, 'Bone Doll');
  assert.equal(sheet.portraitAssetId, 'art');
  assert.equal(sheet.assignedPlayerId, null);

  // The GM library sees the token and its sheet; players see neither.
  assert.equal(store.snapshot(gm).tokens?.length, 1);
  assert.equal(store.snapshot(gm).sheets.some((entry) => entry.id === sheetId), true);
  const playerSnapshot = store.snapshot(player);
  assert.equal(playerSnapshot.tokens?.length, 0);
  assert.equal(playerSnapshot.sheets.some((entry) => entry.id === sheetId), false);
  assert.equal(store.getSheetFor(sheetId, player), undefined);
  assert.equal(store.canEditSheet(sheetId, player), false);
}));

test('token folders and NPC visibility are GM-controlled and reflected in player access', () => withStore('library-access', async (store) => {
  createAsset(store, 'art');
  const { tokenId, sheetId } = await createToken(store, gm, 'Hidden Hollow');
  const folder = (await executeTokenCommand(store, gm, {
    type: 'token:folder:create', name: 'Enemies',
  }) as { folder: { id: string; name: string } }).folder;

  await executeTokenCommand(store, gm, { type: 'token:folder:assign', tokenId, folderId: folder.id });
  assert.equal(store.getTokensFor(player).length, 0);
  assert.equal(store.getTokenFoldersFor(player).length, 0);
  assert.equal(store.getSheetFor(sheetId, player), undefined);
  assert.equal(store.snapshot(player).sheets.some((sheet) => sheet.id === sheetId), false);
  assert.equal(store.canReadAsset('art', player), false);

  await executeTokenCommand(store, gm, { type: 'token:visibility:set', tokenId, visibleToPlayers: true });
  const playerSnapshot = store.snapshot(player);
  assert.equal(playerSnapshot.tokens?.some((token) => token.id === tokenId), true);
  assert.deepEqual(playerSnapshot.tokenFolders?.map((entry) => entry.id), [folder.id]);
  assert.equal(playerSnapshot.sheets.some((sheet) => sheet.id === sheetId), true);
  assert.equal(store.getSheetFor(sheetId, player)?.id, sheetId);
  assert.deepEqual(store.getSheetOverviewFor(sheetId, player)?.abilities, []);
  assert.equal(store.canReadAsset('art', player), true);

  await assert.rejects(
    () => executeTokenCommand(store, player, { type: 'token:visibility:set', tokenId, visibleToPlayers: false }),
    /только ведущему/i,
  );
  await assert.rejects(
    () => executeTokenCommand(store, player, { type: 'token:folder:create', name: 'Cheat' }),
    /только ведущему/i,
  );

  await executeTokenCommand(store, gm, { type: 'token:visibility:set', tokenId, visibleToPlayers: false });
  assert.equal(store.snapshot(player).tokens?.length, 0);
  assert.equal(store.snapshot(player).tokenFolders?.length, 0);
  assert.equal(store.snapshot(player).sheets.some((sheet) => sheet.id === sheetId), false);
  assert.equal(store.getSheetFor(sheetId, player), undefined);
  assert.equal(store.canReadAsset('art', player), false);
}));

test('player token menu API only lists revealed sheets and returns a limited overview', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-token-overview-'));
  const config = configFor(dataDir);
  const store = new RoomStore(dataDir, config.roomName);
  store.initializeSystem('nechronica', '1.3.0');
  createAsset(store, 'art');
  const { tokenId, sheetId } = await createToken(store, gm, 'Revealed Hollow');
  await executeTokenCommand(store, gm, { type: 'token:visibility:set', tokenId, visibleToPlayers: true });
  const app = await buildServer({ config, store, logger: false });
  try {
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const host = new URL(address).host;
    const login = await app.inject({
      method: 'POST', url: '/api/session', headers: { origin: `http://${host}`, host },
      payload: { name: 'Ari', role: 'player', roomCode: config.roomCode },
    });
    assert.equal(login.statusCode, 200);
    const cookie = (login.headers['set-cookie'] as string).split(';')[0]!;
    const headers = { cookie };

    const sheets = await app.inject({ method: 'GET', url: '/api/sheets', headers });
    assert.equal(sheets.statusCode, 200);
    assert.equal((sheets.json().sheets as Array<{ id: string }>).some((sheet) => sheet.id === sheetId), false);

    const overview = await app.inject({ method: 'GET', url: `/api/sheets/${sheetId}?view=overview`, headers });
    assert.equal(overview.statusCode, 200);
    assert.deepEqual(overview.json().sheet.systemData.abilities, []);

    await executeTokenCommand(store, gm, { type: 'token:visibility:set', tokenId, visibleToPlayers: false });
    const revoked = await app.inject({ method: 'GET', url: `/api/sheets/${sheetId}?view=overview`, headers });
    assert.equal(revoked.statusCode, 404);
  } finally {
    await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('token folder and visibility data survive a room reopen', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-token-library-reopen-'));
  let store = new RoomStore(dataDir, 'Campaign');
  try {
    store.initializeSystem('nechronica', '1.3.0');
    createAsset(store, 'art');
    const { tokenId } = await createToken(store, gm, 'Persistent Hollow');
    const folder = (await executeTokenCommand(store, gm, {
      type: 'token:folder:create', name: 'Persistent',
    }) as { folder: { id: string } }).folder;
    await executeTokenCommand(store, gm, { type: 'token:folder:assign', tokenId, folderId: folder.id });
    await executeTokenCommand(store, gm, { type: 'token:visibility:set', tokenId, visibleToPlayers: true });
    store.close();

    store = new RoomStore(dataDir, 'Campaign');
    assert.equal(store.getToken(tokenId)?.folderId, folder.id);
    assert.equal(store.getToken(tokenId)?.visibleToPlayers, true);
    assert.equal(store.getTokenFoldersFor(player)[0]?.id, folder.id);
    assert.equal(store.getTokensFor(player)[0]?.id, tokenId);
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('legacy NPC tokens migrate to the hidden-by-default visibility schema', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-token-library-migration-'));
  let store = new RoomStore(dataDir, 'Campaign');
  try {
    store.initializeSystem('nechronica', '1.3.0');
    createAsset(store, 'art');
    const { tokenId } = await createToken(store, gm, 'Legacy Hollow');
    store.db.exec('DROP INDEX nechronica_tokens_folder');
    store.db.exec('ALTER TABLE nechronica_tokens DROP COLUMN folder_id');
    store.db.exec('ALTER TABLE nechronica_tokens DROP COLUMN visible_to_players');
    store.db.exec('DROP TABLE token_folders');
    store.close();

    store = new RoomStore(dataDir, 'Campaign');
    assert.equal(store.getToken(tokenId)?.id, tokenId);
    assert.equal(store.getToken(tokenId)?.folderId, null);
    assert.equal(store.getToken(tokenId)?.visibleToPlayers, false);
    assert.equal(store.getTokensFor(player).length, 0);
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('token:update and sheet edits keep the token entity and sheet in sync', () => withStore('sync', async (store) => {
  createAsset(store, 'art');
  createAsset(store, 'art-2');
  const { tokenId, sheetId } = await createToken(store, gm);

  await executeTokenCommand(store, gm, { type: 'token:update', id: tokenId, changes: { name: 'New Name', assetId: 'art-2' } });
  assert.equal(store.getToken(tokenId)?.name, 'New Name');
  assert.equal(store.getToken(tokenId)?.assetId, 'art-2');
  assert.equal(store.getSheet(sheetId)?.characterName, 'New Name');
  assert.equal(store.getSheet(sheetId)?.portraitAssetId, 'art-2');
  await assert.rejects(
    () => executeTokenCommand(store, player, { type: 'token:update', id: tokenId, changes: { name: 'Unauthorized' } }),
    /только ведущему/i,
  );

  await executeSheetCommand(store, gm, { type: 'sheet:update', id: sheetId, changes: { characterName: 'Sheet Name', portraitAssetId: 'art' } });
  assert.equal(store.getToken(tokenId)?.name, 'Sheet Name');
  assert.equal(store.getToken(tokenId)?.assetId, 'art');

  await assert.rejects(
    () => executeSheetCommand(store, gm, { type: 'sheet:update', id: sheetId, changes: { portraitAssetId: null } }),
    /изображение/i,
  );
  await assert.rejects(
    () => executeSheetCommand(store, gm, { type: 'sheet:delete', id: sheetId }),
    /библиотеки токенов/i,
  );
}));

test('GM duplicates an NPC token with an independent, reset sheet', () => withStore('duplicate', async (store) => {
  createAsset(store, 'art');
  const { tokenId, sheetId } = await createToken(store, gm, 'Ghoul');
  await executeSheetCommand(store, gm, { type: 'sheet:nechronica:ap', sheetId, maxAp: 5, currentAp: 2 });
  await executeSheetCommand(store, gm, { type: 'sheet:nechronica:profile', sheetId, deployment: 'eden', approval: 3 });
  await executeSheetCommand(store, gm, {
    type: 'sheet:nechronica:create', sheetId, collection: 'abilities',
    item: { name: 'Claw', effect: 'Рвёт плоть', imageAssetId: 'art' },
  });
  await executeSheetCommand(store, gm, {
    type: 'sheet:nechronica:create', sheetId, collection: 'body', zone: 'head',
    item: { name: 'Bone Head', effect: 'Крепкий череп', imageAssetId: 'art' },
  });
  await executeSheetCommand(store, gm, {
    type: 'sheet:nechronica:create', sheetId, collection: 'fetters',
    item: { target: 'Lost sister', fetter: 'Тоска', madness: 'Страх', description: 'Помнит голос', imageAssetId: 'art' },
  });

  const sourceBefore = sheetData(store, sheetId);
  const sourceAbility = sourceBefore.abilities[0]!;
  const sourceBody = sourceBefore.bodyParts.head![0]!;
  const sourceFetter = sourceBefore.fetters[0]!;

  // Prepare an encounter state that must not leak into the copy.
  await executeSheetCommand(store, gm, { type: 'sheet:nechronica:used', sheetId, collection: 'abilities', id: sourceAbility.id, used: true });
  await executeSheetCommand(store, gm, { type: 'sheet:nechronica:used', sheetId, collection: 'body', zone: 'head', id: sourceBody.id, used: true });
  await executeSheetCommand(store, gm, { type: 'sheet:nechronica:destroyed', sheetId, zone: 'head', id: sourceBody.id, destroyed: true });
  const layer = store.getLayers('board')[0] ?? store.createLayer('Board', 'gm-only');
  const sourcePlacement = await executeTokenCommand(store, gm, {
    type: 'token:place', tokenId, layerId: layer.id, x: 10, y: 20, size: 64,
  }) as { boardTokenId: string };

  const copied = await executeTokenCommand(store, gm, { type: 'token:duplicate', id: tokenId }) as { tokenId: string; sheetId: string };
  assert.notEqual(copied.tokenId, tokenId);
  assert.notEqual(copied.sheetId, sheetId);

  const sourceSheet = store.getSheet(sheetId);
  const copy = store.getToken(copied.tokenId);
  const copySheet = store.getSheet(copied.sheetId);
  assert.ok(sourceSheet);
  assert.ok(copy);
  assert.ok(copySheet);
  assert.equal(copy.name, 'Ghoul (копия)');
  assert.equal(copy.assetId, 'art');
  assert.equal(copy.sheetId, copied.sheetId);
  assert.equal(copySheet.kind, 'token');
  assert.equal(copySheet.characterName, 'Ghoul (копия)');
  assert.equal(copySheet.portraitAssetId, 'art');
  assert.equal(copySheet.systemId, sourceSheet.systemId);
  assert.equal(copySheet.systemVersion, sourceSheet.systemVersion);
  assert.equal(copySheet.schemaVersion, sourceSheet.schemaVersion);
  assert.equal(copySheet.fate, sourceSheet.fate);
  assert.equal(copySheet.fontFamily, sourceSheet.fontFamily);
  assert.deepEqual(copySheet.characteristics, sourceSheet.characteristics);

  // A library copy is never placed on the board automatically.
  assert.equal(store.findBoardTokenByTokenId(copied.tokenId), undefined);
  assert.equal(store.getBoardTokens().some((entry) => entry.tokenId === copied.tokenId), false);
  assert.ok(store.getBoardToken(sourcePlacement.boardTokenId), 'the source placement keeps its own state');

  const copyData = sheetData(store, copied.sheetId);
  assert.equal(copyData.profile.maxAp, 5);
  assert.equal(copyData.profile.currentAp, 5);
  assert.equal(copyData.profile.deployment, 'eden');
  assert.equal(copyData.profile.approval, 3);
  const copyAbility = copyData.abilities[0]!;
  assert.notEqual(copyAbility.id, sourceAbility.id);
  assert.equal(copyAbility.name, 'Claw');
  assert.equal(copyAbility.effect, 'Рвёт плоть');
  assert.equal(copyAbility.imageAssetId, 'art');
  assert.equal(copyAbility.used, false);
  assert.equal(copyAbility.hidden, true);
  const copyBody = copyData.bodyParts.head![0]!;
  assert.notEqual(copyBody.id, sourceBody.id);
  assert.equal(copyBody.name, 'Bone Head');
  assert.equal(copyBody.effect, 'Крепкий череп');
  assert.equal(copyBody.imageAssetId, 'art');
  assert.equal(copyBody.used, false);
  assert.equal(copyBody.destroyed, false);
  assert.equal(copyBody.hidden, true);
  const copyFetter = copyData.fetters[0]!;
  assert.notEqual(copyFetter.id, sourceFetter.id);
  assert.equal(copyFetter.target, 'Lost sister');
  assert.equal(copyFetter.description, 'Помнит голос');
  assert.equal(copyFetter.imageAssetId, 'art');

  // The original encounter state is untouched.
  const sourceAfter = sheetData(store, sheetId);
  assert.equal(sourceAfter.profile.currentAp, 2);
  assert.equal(sourceAfter.abilities[0]!.id, sourceAbility.id);
  assert.equal(sourceAfter.abilities[0]!.used, true);
  assert.equal(sourceAfter.abilities[0]!.hidden, false);
  assert.equal(sourceAfter.bodyParts.head![0]!.id, sourceBody.id);
  assert.equal(sourceAfter.bodyParts.head![0]!.used, true);
  assert.equal(sourceAfter.bodyParts.head![0]!.destroyed, true);

  // Editing the copy does not affect the source.
  await executeSheetCommand(store, gm, {
    type: 'sheet:nechronica:update', sheetId: copied.sheetId, collection: 'abilities',
    id: copyAbility.id, changes: { name: 'Bite' },
  });
  assert.equal(sheetData(store, copied.sheetId).abilities[0]!.name, 'Bite');
  assert.equal(sheetData(store, sheetId).abilities[0]!.name, 'Claw');

  // Names stay unique and players cannot clone library tokens.
  const second = await executeTokenCommand(store, gm, { type: 'token:duplicate', id: tokenId }) as { tokenId: string };
  assert.equal(store.getToken(second.tokenId)?.name, 'Ghoul (копия 2)');
  await assert.rejects(
    () => executeTokenCommand(store, player, { type: 'token:duplicate', id: tokenId }),
    /только ведущему/i,
  );

  // Deleting a copy removes only its own records; the shared asset and source remain.
  await executeTokenCommand(store, gm, { type: 'token:delete', id: copied.tokenId });
  assert.equal(store.getToken(copied.tokenId), undefined);
  assert.equal(store.getSheet(copied.sheetId), undefined);
  assert.ok(store.getToken(tokenId));
  assert.ok(store.getSheet(sheetId));
  assert.ok(store.getAsset('art'));
  assert.ok(store.getBoardToken(sourcePlacement.boardTokenId));
}));

test('GM token placement is unique and private layers stay hidden from players', () => withStore('placement', async (store) => {
  createAsset(store, 'art');
  const { tokenId, sheetId } = await createToken(store, gm);
  const privateLayer = store.createLayer('Секреты', 'gm-only');

  const placed = await executeTokenCommand(store, gm, {
    type: 'token:place', tokenId, layerId: privateLayer.id, x: 10, y: 20, size: 64,
  }) as { boardTokenId: string };
  assert.ok(placed.boardTokenId);

  const boardToken = store.getBoardToken(placed.boardTokenId);
  assert.ok(boardToken);
  assert.equal(boardToken.tokenId, tokenId);
  assert.equal(boardToken.sheetId, sheetId);
  assert.equal(boardToken.name, 'Doll');
  assert.equal(boardToken.assetId, 'art');
  assert.equal(boardToken.width, 64);
  assert.equal(boardToken.height, 64);

  await assert.rejects(
    () => executeTokenCommand(store, gm, { type: 'token:place', tokenId, layerId: privateLayer.id }),
    (error: unknown) => (error as { code?: string }).code === 'TOKEN_ALREADY_PLACED',
  );

  const playerSnapshot = store.snapshot(player);
  assert.equal(playerSnapshot.boardTokens.some((entry) => entry.id === placed.boardTokenId), false);
  assert.equal(playerSnapshot.availableAssets?.some((asset) => asset.id === 'art') ?? false, false);

  await assert.rejects(
    () => executeTokenCommand(store, player, { type: 'token:create', name: 'Cheat', assetId: 'art' }),
    /только ведущему/i,
  );
  await assert.rejects(
    () => executeTokenCommand(store, player, { type: 'token:delete', id: tokenId }),
    /только ведущему/i,
  );

  await executeTokenCommand(store, gm, { type: 'token:delete', id: tokenId });
  assert.equal(store.getToken(tokenId), undefined);
  assert.equal(store.getSheet(sheetId), undefined);
  assert.equal(store.getBoardToken(placed.boardTokenId), undefined);
}));

test('a player places and moves only their own sheet token', () => withStore('player', async (store) => {
  createAsset(store, 'portrait');
  store.recordAssetUploader('portrait', player.participantId);
  const sheetId = await createPlayerSheet(store, player, 'Ari Doll');
  await executeSheetCommand(store, player, { type: 'sheet:update', id: sheetId, changes: { portraitAssetId: 'portrait' } });

  const placed = await executeTokenCommand(store, player, {
    type: 'sheet:token:place', sheetId, x: 100, y: 100, size: 64,
  }) as { boardTokenId: string };
  assert.ok(placed.boardTokenId);

  const boardToken = store.getBoardToken(placed.boardTokenId);
  assert.ok(boardToken);
  assert.equal(boardToken.sheetId, sheetId);
  assert.equal(boardToken.tokenId, null);
  assert.equal(boardToken.ownerId, player.participantId);
  assert.equal(boardToken.assetId, 'portrait');
  const layer = store.getLayer(boardToken.layerId);
  assert.equal(layer?.audience, 'all-players');
  assert.equal(layer?.visible, true);
  assert.equal(layer?.locked, false);

  await assert.rejects(
    () => executeTokenCommand(store, player, { type: 'sheet:token:place', sheetId }),
    (error: unknown) => (error as { code?: string }).code === 'TOKEN_ALREADY_PLACED',
  );

  await executeTokenCommand(store, player, { type: 'board-token:update', id: boardToken.id, changes: { x: 200, y: 250 } });
  assert.equal(store.getBoardToken(boardToken.id)?.x, 200);
  assert.equal(store.getBoardToken(boardToken.id)?.y, 250);

  // The GM may select and move a player's token; the sheet link stays intact.
  await executeTokenCommand(store, gm, { type: 'board-token:update', id: boardToken.id, changes: { x: 300, y: 320 } });
  assert.equal(store.getBoardToken(boardToken.id)?.x, 300);
  assert.equal(store.getBoardToken(boardToken.id)?.y, 320);
  assert.equal(store.getBoardToken(boardToken.id)?.sheetId, sheetId);

  await assert.rejects(
    () => executeTokenCommand(store, player, { type: 'board-token:update', id: boardToken.id, changes: { width: 100 } }),
    /недопустимые поля/i,
  );
  await assert.rejects(
    () => executeTokenCommand(store, otherPlayer, { type: 'board-token:update', id: boardToken.id, changes: { x: 0 } }),
    /только свой токен/i,
  );
  await assert.rejects(
    () => executeTokenCommand(store, otherPlayer, { type: 'sheet:token:place', sheetId }),
    /назначенный вам лист/i,
  );

  // The player's own snapshot exposes the token, but the other player only sees it read-only.
  const own = store.snapshot(player).boardTokens.find((entry) => entry.id === boardToken.id);
  assert.ok(own);
  assert.equal(own.ownerId, player.participantId);
  assert.ok(store.snapshot(otherPlayer).boardTokens.some((entry) => entry.id === boardToken.id));

  await assert.rejects(
    () => executeTokenCommand(store, otherPlayer, { type: 'board-token:delete', id: boardToken.id }),
    /только свой токен/i,
  );

  // Removing the placement must keep the character sheet and portrait.
  await executeTokenCommand(store, player, { type: 'board-token:delete', id: boardToken.id });
  assert.equal(store.getBoardToken(boardToken.id), undefined);
  assert.ok(store.getSheet(sheetId));
  assert.equal(store.getSheet(sheetId)?.portraitAssetId, 'portrait');

  // The same sheet can be placed again after the placement was removed.
  const replaced = await executeTokenCommand(store, player, {
    type: 'sheet:token:place', sheetId, x: 50, y: 60, size: 64,
  }) as { boardTokenId: string };
  assert.ok(replaced.boardTokenId);
  assert.equal(store.getBoardToken(replaced.boardTokenId)?.sheetId, sheetId);
}));

test('a sheet without a portrait cannot become a token', () => withStore('no-portrait', async (store) => {
  const sheetId = await createPlayerSheet(store, player, 'No Portrait');
  await assert.rejects(
    () => executeTokenCommand(store, player, { type: 'sheet:token:place', sheetId }),
    /портрет/i,
  );
  assert.equal(store.getBoardTokens().length, 0);
}));

test('token sheets reject memory and info commands in every Nechronica version', () => withStore('guards', async (store) => {
  createAsset(store, 'art');
  const { sheetId } = await createToken(store, gm);

  await assert.rejects(
    () => executeSheetCommand(store, gm, { type: 'sheet:nechronica:info', sheetId, changes: { position: 'x' } }),
    /Инфо/i,
  );
  await assert.rejects(
    () => executeSheetCommand(store, gm, { type: 'sheet:nechronica:random-memory', sheetId }),
    /Память/i,
  );
  await assert.rejects(
    () => executeSheetCommand(store, gm, { type: 'sheet:nechronica:create', sheetId, collection: 'memories' }),
    /Память/i,
  );
}));

test('WebSocket routing reaches token and board-token commands', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-tokens-ws-'));
  const config = configFor(dataDir);
  const store = new RoomStore(dataDir, config.roomName);
  store.initializeSystem('nechronica', '1.3.0');
  const app = await buildServer({ config, store, logger: false });
  const sockets: WebSocket[] = [];
  try {
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const host = new URL(baseUrl).host;
    const origin = `http://${host}`;
    const login = await app.inject({
      method: 'POST', url: '/api/session', headers: { origin, host },
      payload: { name: 'Keeper', role: 'gm', roomCode: config.roomCode, gmPassword: config.gmPassword },
    });
    assert.equal(login.statusCode, 200);
    const cookie = (login.headers['set-cookie'] as string).split(';')[0]!;
    const uploaded = await app.inject({
      method: 'POST', url: '/api/assets',
      headers: { origin, host, cookie, 'content-type': 'multipart/form-data; boundary=token-image' },
      payload: multipart('token-image', 'token.png', 'image/png', pngFixture()),
    });
    assert.equal(uploaded.statusCode, 200);
    const assetId = uploaded.json().asset.id as string;

    const socket = new WebSocket(`ws://${host}/ws`, { headers: { origin, cookie } });
    sockets.push(socket);
    const state = await nextMessage(socket, (message) => message.type === 'room:state', 'initial room state');
    assert.equal((state.identity as { role: string }).role, 'gm');

    const createAck = nextMessage(socket, (message) => message.type === 'command:result' && message.requestId === 'token-create', 'token create ack');
    socket.send(JSON.stringify({ type: 'token:create', requestId: 'token-create', name: 'Bone Doll', assetId }));
    const create = await createAck;
    assert.equal(create.ok, true);
    const created = create.result as { tokenId: string; sheetId: string };
    assert.ok(created.tokenId && created.sheetId);

    const layerId = store.getLayers()[0]!.id;
    const placeAck = nextMessage(socket, (message) => message.type === 'command:result' && message.requestId === 'token-place', 'token place ack');
    socket.send(JSON.stringify({ type: 'token:place', requestId: 'token-place', tokenId: created.tokenId, layerId, x: 10, y: 20, size: 64 }));
    const place = await placeAck;
    assert.equal(place.ok, true);
    const placed = place.result as { boardTokenId: string };

    const moveAck = nextMessage(socket, (message) => message.type === 'command:result' && message.requestId === 'token-move', 'board token update ack');
    const stateWithToken = nextMessage(socket, (message) => message.type === 'room:state' && Array.isArray(message.boardTokens) && (message.boardTokens as Array<{ id: string; x: number }>).some((token) => token.id === placed.boardTokenId && token.x === 30), 'broadcast board token');
    socket.send(JSON.stringify({ type: 'board-token:update', requestId: 'token-move', id: placed.boardTokenId, changes: { x: 30, y: 40 } }));
    const move = await moveAck;
    assert.equal(move.ok, true);
    assert.equal(store.getBoardToken(placed.boardTokenId)?.x, 30);
    assert.equal(store.getBoardToken(placed.boardTokenId)?.y, 40);

    const stateWithTokenMessage = await stateWithToken;
    assert.equal((stateWithTokenMessage.tokens as Array<{ id: string }>).some((token) => token.id === created.tokenId), true);

    const battleLayer = store.getLayers('battle').find((layer) => layer.audience === 'all-players' && layer.visible && !layer.locked)!;
    const stateWithBattleToken = nextMessage(socket, (message) =>
      message.type === 'room:state'
        && ((message.battle as { boardTokens?: Array<{ tokenId: string; x: number; y: number }> } | undefined)
          ?.boardTokens?.some((token) => token.tokenId === created.tokenId && token.x === 300 && token.y === 400) ?? false),
    'broadcast battle token');
    const battlePlaceAck = nextMessage(socket, (message) => message.type === 'command:result' && message.requestId === 'token-place-battle', 'battle token place ack');
    socket.send(JSON.stringify({
      type: 'token:place', requestId: 'token-place-battle', tokenId: created.tokenId,
      layerId: battleLayer.id, scene: 'battle', x: 300, y: 400, size: 96,
    }));
    const battlePlace = await battlePlaceAck;
    assert.equal(battlePlace.ok, true);
    const battlePlacement = battlePlace.result as { boardTokenId: string };
    const battleSnapshot = await stateWithBattleToken;
    assert.equal((battleSnapshot.boardTokens as Array<{ id: string }>).some((token) => token.id === placed.boardTokenId), true);

    const sceneAck = nextMessage(socket, (message) => message.type === 'command:result' && message.requestId === 'scene-battle', 'battle scene switch ack');
    const switchedStatePromise = nextMessage(socket, (message) =>
      message.type === 'room:state'
        && message.activeScene === 'battle'
        && ((message.boardTokens as Array<{ id: string }> | undefined)?.some((token) => token.id === battlePlacement.boardTokenId) ?? false),
    'battle scene snapshot');
    socket.send(JSON.stringify({ type: 'room:scene:set', requestId: 'scene-battle', scene: 'battle' }));
    const sceneResult = await sceneAck;
    assert.equal(sceneResult.ok, true);
    const switchedState = await switchedStatePromise;
    assert.equal((switchedState.boardTokens as Array<{ id: string }>).some((token) => token.id === placed.boardTokenId), false);

    socket.close();
    const reconnect = new WebSocket(`ws://${host}/ws`, { headers: { origin, cookie } });
    sockets.push(reconnect);
    const reconnectedState = await nextMessage(reconnect, (message) =>
      message.type === 'room:state'
        && message.activeScene === 'battle'
        && ((message.boardTokens as Array<{ id: string }> | undefined)?.some((token) => token.id === battlePlacement.boardTokenId) ?? false),
    'reconnected battle scene');
    assert.equal((reconnectedState.boardTokens as Array<{ id: string }>).length, 1);
  } finally {
    for (const socket of sockets) socket.close();
    await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('token UI keeps a round dialog preview and an interactive board hit area', () => {  const css = readFileSync('src/styles/global.css', 'utf8');
  const client = readFileSync('src/client/app.ts', 'utf8');

  // The preview must stay square even next to the image button.
  assert.match(css, /\.token-image-preview \{[^}]*flex: 0 0 auto/);
  assert.match(css, /\.token-image-preview \{[^}]*aspect-ratio: 1 \/ 1/);
  assert.match(css, /\.token-image-preview \{[^}]*border-radius: 50%/);
  assert.match(css, /\.token-image-preview img \{[^}]*object-fit: cover/);

  // Konva needs a listening shape inside the token group for hit testing.
  assert.match(client, /name: `board-token \$\{token\.id\}`/);
  assert.match(client, /fill: 'rgba\(0,0,0,0\)'/);
  assert.match(client, /radius: radius \+ 3/);
  assert.match(client, /sheetTokenPlace\.textContent = ownTokenPlacement \? 'Показать токен' : 'Создать токен'/);
});

test('system-specific token overviews keep GM editing and player view restrictions', () => {
  const client = readFileSync('src/client/app.ts', 'utf8');
  const nechronica = readFileSync('src/modules/system/nechronica/client-1.3.0.ts', 'utf8');
  const bleach = readFileSync('src/modules/system/bleach-wtm/client-1.3.0.ts', 'utf8');
  const styles = readFileSync('src/styles/global.css', 'utf8');
  const page = readFileSync('src/pages/index.astro', 'utf8');

  assert.match(client, /open\.addEventListener\('click', \(\) => \{\s*void openSheetById\(token\.sheetId, false, 'overview'\)/);
  assert.match(client, /openSheetById\(libraryToken\?\.sheetId \?\? token\.sheetId \?\? undefined, true, 'mini'\)/);
  assert.match(client, /function openSheet\(sheet: CharacterSheet, compact = false, presentation: SheetPresentationMode = 'standard'\)/);
  assert.match(client, /open\.addEventListener\('click', \(\) => openSheet\(sheet\)\)/);
  assert.match(client, /preview === 'mini' \? 'token-mini' : 'standard'/);
  assert.match(client, /function isReadOnlyTokenOverview\(mode: SheetPresentationMode, sheet: CharacterSheet\): boolean \{\s*const isOverview = mode === 'token-overview' \|\| mode === 'player-token-overview';\s*const gmManagedOverview = identity\?\.role === 'gm'\s*&& \(sheet\.systemId === 'bleach-wtm' \|\| sheet\.systemId === 'nechronica'\);\s*return isOverview && !gmManagedOverview;/);
  assert.match(client, /const canEdit = !readOnlyTokenOverview && canEditSheet\(sheet\)/);
  assert.match(client, /canRoll: readOnlyTokenOverview\s*\? false\s*:/);
  assert.match(client, /sheet\.systemId === 'bleach-wtm' \? canEdit : canPrepareSheetRoll\(sheet\)/);
  assert.match(client, /systemRollControlsHome\.hidden = sheet\.systemId === 'nechronica' && readOnlyTokenOverview/);
  assert.match(client, /identity\?\.role === 'player' && \(preview \|\| !sheet\)/);
  assert.match(client, /preview === 'overview' \? '\?view=overview' : ''/);
  assert.match(nechronica, /input\.disabled = !currentOptions\?\.canEdit/);
  assert.match(nechronica, /sendOptimistic\('sheet:nechronica:used'/);
  assert.match(nechronica, /context\.services\.command\('dice:nechronica'/);
  assert.match(bleach, /rollButton\.disabled = !check\.ok \|\| !options\.canRoll/);
  assert.match(bleach, /if \(options\.canEdit\)/);
  assert.match(page, /id="sheet-edit-toggle"/);
  assert.match(page, /id="sheet-header-actions"/);
  assert.match(styles, /\.floating-sheet-panel\.is-compact-sheet\.bleach-theme \.sheet-panel-heading \{\s*flex-wrap: nowrap/);
  assert.match(styles, /\.floating-sheet-panel\.is-compact-sheet #sheet-owner,\s*\.floating-sheet-panel\.is-compact-sheet #sheet-system \{ display: none; \}/);
});

test('all floating panels share an unclipped layer and dice stay above compact sheets', () => {
  const client = readFileSync('src/client/app.ts', 'utf8');
  const page = readFileSync('src/pages/index.astro', 'utf8');
  const styles = readFileSync('src/styles/global.css', 'utf8');
  assert.match(page, /id="floating-panel-layer" class="floating-panel-layer"/);
  assert.match(client, /floatingPanelLayer\.append\(\s*diceToolsPanel,\s*diceHistoryPanel,\s*initiativePanel,\s*drawingPanel,\s*sheetPanel,\s*sheetRollPanel,\s*sheetSettingsPanel,\s*\)/);
  // Side navigation panels sit below the shared floating layer.
  assert.match(styles, /\.library-panel \{[^}]*z-index:\s*4;/);
  assert.match(styles, /\.floating-panel-layer \{ position: fixed; inset: 0; z-index: 5; pointer-events: none; \}/);
  assert.match(styles, /\.floating-panel-layer > \.floating-dice-panel,[\s\S]*?pointer-events: auto/);
  assert.ok(client.includes('if (panel === sheetPanel && sheetPanelCompact) raiseVisibleDicePanels();'));
  // The sheet band and the game-panel band are separate so independent game
  // panels always stay above an open sheet.
  assert.match(client, /let sheetPanelZ = 10;\s*let gamePanelZ = 1000;/);
  assert.match(client, /function isGameFloatingPanel\(panel: HTMLElement\): boolean \{[\s\S]*?panel === sheetRollPanel;[\s\S]*?\}/);
  assert.match(client, /panel\.style\.zIndex = String\(isGameFloatingPanel\(panel\) \? \+\+gamePanelZ : \+\+sheetPanelZ\)/);
  assert.match(client, /function raiseSheetRollPanel\(\): void \{\s*if \(sheetRollPanel\.hidden\) return;[\s\S]*?if \(sheetPanelCompact && !sheetPanel\.hidden\) \{\s*raiseFloatingPanel\(sheetPanel\);\s*\}[\s\S]*?raiseFloatingPanel\(sheetRollPanel\)/);
});

test('system catalog entry in Tools is available to GMs for supported system modules', () => {
  const client = readFileSync('src/client/app.ts', 'utf8');
  const page = readFileSync('src/pages/index.astro', 'utf8');
  const toolsStatic = /<div id="topbar-tools-static"[^>]*>([\s\S]*?)<\/div>/.exec(page)?.[1] ?? '';
  assert.match(toolsStatic, /<button id="system-catalog-open" class="menu-item gm-only" type="button" role="menuitem" hidden><span aria-hidden="true">◈<\/span> Каталог<\/button>/);
  assert.doesNotMatch(toolsStatic, /Каталог системы/);
  assert.match(client, /const hasSystemCatalog = roomState\?\.system\.fixed === true[\s\S]*?roomState\.system\.id === 'nechronica' \|\| roomState\.system\.id === 'bleach-wtm'[\s\S]*?Boolean\(systemHost\.instance\?\.openCatalog\)/);
  assert.match(client, /const available = identity\?\.role === 'gm' && hasSystemCatalog;\s*button\.hidden = !available;\s*systemCatalogOpen\.hidden = !\(identity\?\.role === 'gm' && hasSystemCatalog\);/);
  assert.match(client, /systemCatalogOpen\.addEventListener\('click',[\s\S]*?if \(identity\?\.role !== 'gm'[\s\S]*?systemHost\.openCatalog\(\);\s*closeMenus\(\);/);
});

test('token status glyphs are centered and laid out in non-overlapping rows', () => {
  const client = readFileSync('src/client/app.ts', 'utf8');
  assert.match(client, /const badgeColumns = Math\.max\(1, Math\.floor\(\(token\.width \+ badgeGap\) \/ \(badgeSize \+ badgeGap\)\)\)/);
  assert.match(client, /const badgeY = -\(row \+ 1\) \* \(badgeSize \+ badgeGap\)/);
  assert.match(client, /y: 0,\s*width: badgeSize,\s*height: badgeSize,\s*text: visual\.symbol,[\s\S]*?verticalAlign: 'middle'/);
  assert.match(client, /stunned: \{ symbol: '✦', fill: '#C69A2D', title: 'Ошеломлён', text: '#1A1712' \}/);
});

test('native select controls keep arrow space and theme-specific disabled text readable', () => {
  const styles = readFileSync('src/styles/global.css', 'utf8');
  assert.match(styles, /:root select \{ padding-right: max\(22px, 1\.8em\); \}/);
  assert.match(styles, /--disabled-text: #5a7082/);
  assert.match(styles, /--disabled-text: #929ca6/);
  assert.match(styles, /--disabled-text: #756A70/);
  assert.match(styles, /--disabled-text: #92868D/);
  assert.doesNotMatch(styles, /select\s*\{[^}]*appearance:\s*none/);
});

test('Bleach ability folders are compact, responsive sections with edit-only controls', () => {
  const client = readFileSync('src/modules/system/bleach-wtm/client-1.3.0.ts', 'utf8');
  const styles = readFileSync('src/styles/global.css', 'utf8');
  const abilitiesTab = client.slice(client.indexOf('function renderAbilitiesTab'), client.indexOf('function renderNotesTab'));

  assert.match(abilitiesTab, /el\('h4', '', 'Несортированные способности'\)/);
  assert.match(abilitiesTab, /el\('span', 'bleach-wtm-folder-name', folder\.name\)/);
  assert.doesNotMatch(abilitiesTab, /bleach-wtm-ability-group-count/);
  assert.match(abilitiesTab, /options\.editing && options\.canEdit && folderEditor/);
  assert.match(abilitiesTab, /options\.editing && options\.canEdit && \(folders\.length > 0 \|\| ability\.folderId\)/);
  assert.match(abilitiesTab, /options\.editing && options\.canEdit\) \{\s*const folderActions/);
  assert.match(styles, /\.bleach-wtm-folder-head \{[^}]*display: flex;[^}]*min-width: 0/);
  assert.doesNotMatch(styles, /\.bleach-wtm-folder-head \{[^}]*flex-wrap: wrap/);
  assert.match(styles, /\.bleach-wtm-folder-name \{[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap/);
  assert.match(styles, /\.bleach-wtm-folder-actions \{[^}]*flex-wrap: nowrap/);
  assert.match(styles, /@media \(max-width: 480px\) \{\s*\.bleach-wtm-abilities-results/);
});

test('special effects stack vertically in the full Bleach sheet and visibility stays in token library', () => {
  const client = readFileSync('src/client/app.ts', 'utf8');
  const styles = readFileSync('src/styles/global.css', 'utf8');
  const page = readFileSync('src/pages/index.astro', 'utf8');

  assert.match(styles, /\.floating-sheet-panel\.bleach-theme:not\(\.is-compact-sheet\) \.bleach-wtm-effects-list \{\s*flex-direction: column;\s*flex-wrap: nowrap;\s*align-items: stretch;/);
  assert.match(styles, /\.floating-sheet-panel\.bleach-theme:not\(\.is-compact-sheet\) \.bleach-wtm-revancha-effect \{ flex: 0 0 auto; \}/);
  assert.match(styles, /\.floating-sheet-panel\.bleach-theme:not\(\.is-compact-sheet\) \.bleach-wtm-effects-list \{\s*max-height: min\(30vh, 260px\);[\s\S]*?overflow-y: auto;/);
  assert.match(client, /actions\.append\(visibility, place, edit, duplicate, remove\)/);
  assert.match(client, /token:visibility:set', \{ tokenId: token\.id, visibleToPlayers: !token\.visibleToPlayers \}/);
  assert.doesNotMatch(page, /token-visibility-toggle/);
  assert.match(styles, /\.token-library-folder-actions button \{[^}]*height: 28px/);
});

test('token folder navigation hides folder contents until opened and returns to root', () => {
  const client = readFileSync('src/client/app.ts', 'utf8');
  const styles = readFileSync('src/styles/global.css', 'utf8');

  assert.match(client, /const unfiledTokens = tokens\.filter\(\(token\) => token\.folderId === null\)/);
  assert.match(client, /if \(activeTokenFolderId\) \{[\s\S]*?tokens\.filter\(\(token\) => token\.folderId === folder\.id\)/);
  assert.match(client, /open\.textContent = `▸ \$\{folder\.name\}`/);
  assert.match(client, /activeTokenFolderId = folder\.id/);
  assert.match(client, /activeTokenFolderId = undefined;\s*renderTokensLibrary\(\);/);
  assert.match(client, /token:folder:assign', \{ tokenId: token\.id, folderId: folderSelect\.value \|\| null \}/);
  assert.match(client, /if \(isGm\) \{\s*const controls = document\.createElement\('div'\);\s*controls\.className = 'token-library-folder-controls'/);
  assert.match(styles, /\.token-library-folder-nav-item \{/);
});

test('board-token:duplicate copies only the placement and keeps one shared sheet', () => withStore('board-duplicate', async (store) => {
  createAsset(store, 'art');
  const { tokenId, sheetId } = await createToken(store, gm, 'Ghoul');
  const layer = store.getLayers('board').find((entry) => entry.audience === 'all-players' && entry.visible && !entry.locked)!;
  const source = await executeTokenCommand(store, gm, {
    type: 'token:place', tokenId, layerId: layer.id, x: 100, y: 100, size: 64,
  }) as { boardTokenId: string };

  const copy = await executeTokenCommand(store, gm, { type: 'board-token:duplicate', id: source.boardTokenId }) as {
    boardTokenId: string; tokenId: string; sheetId: string;
  };
  assert.notEqual(copy.boardTokenId, source.boardTokenId);
  assert.equal(copy.tokenId, tokenId);
  assert.equal(copy.sheetId, sheetId);

  const original = store.getBoardToken(source.boardTokenId);
  const duplicate = store.getBoardToken(copy.boardTokenId);
  assert.ok(original && duplicate);
  assert.equal(duplicate.tokenId, tokenId);
  assert.equal(duplicate.sheetId, sheetId);
  assert.equal(duplicate.layerId, original.layerId);
  assert.equal(duplicate.width, original.width);
  assert.equal(duplicate.height, original.height);
  assert.equal(duplicate.x, original.x + 32, 'the first copy is offset 32 world units');
  assert.equal(duplicate.y, original.y);
  assert.equal(store.getTokens().length, 1, 'no new token entity');
  assert.equal(store.getSheets().filter((entry) => entry.kind === 'token').length, 1, 'no new token sheet');

  // Moving or deleting one placement never touches the other or the entity.
  await executeTokenCommand(store, gm, { type: 'board-token:update', id: copy.boardTokenId, changes: { x: 500, y: 500 } });
  assert.equal(store.getBoardToken(source.boardTokenId)?.x, original.x);
  assert.equal(store.getBoardToken(copy.boardTokenId)?.x, 500);
  await executeTokenCommand(store, gm, { type: 'board-token:delete', id: copy.boardTokenId });
  assert.equal(store.getBoardToken(copy.boardTokenId), undefined);
  assert.ok(store.getBoardToken(source.boardTokenId));
  assert.ok(store.getToken(tokenId));
  assert.ok(store.getSheet(sheetId));
}));

test('board-token:duplicate enforces owner, NPC and layer rights', () => withStore('board-duplicate-rights', async (store) => {
  createAsset(store, 'portrait');
  store.recordAssetUploader('portrait', player.participantId);
  const sheetId = await createPlayerSheet(store, player, 'Ari Doll');
  await executeSheetCommand(store, player, { type: 'sheet:update', id: sheetId, changes: { portraitAssetId: 'portrait' } });
  const own = await executeTokenCommand(store, player, {
    type: 'sheet:token:place', sheetId, x: 10, y: 10, size: 64,
  }) as { boardTokenId: string };

  const ownCopy = await executeTokenCommand(store, player, { type: 'board-token:duplicate', id: own.boardTokenId }) as { boardTokenId: string };
  assert.ok(ownCopy.boardTokenId);
  assert.equal(store.getBoardToken(ownCopy.boardTokenId)?.sheetId, sheetId);
  assert.equal(store.getBoardToken(ownCopy.boardTokenId)?.ownerId, player.participantId);

  await assert.rejects(
    () => executeTokenCommand(store, otherPlayer, { type: 'board-token:duplicate', id: own.boardTokenId }),
    /только свой токен/i,
  );

  createAsset(store, 'art');
  const npc = await createToken(store, gm, 'Ghoul');
  const layer = store.getLayers('board').find((entry) => entry.audience === 'all-players' && entry.visible && !entry.locked)!;
  const npcPlacement = await executeTokenCommand(store, gm, {
    type: 'token:place', tokenId: npc.tokenId, layerId: layer.id, x: 100, y: 100, size: 64,
  }) as { boardTokenId: string };
  await assert.rejects(
    () => executeTokenCommand(store, player, { type: 'board-token:duplicate', id: npcPlacement.boardTokenId }),
    /только свой токен/i,
  );

  const npcCopy = await executeTokenCommand(store, gm, { type: 'board-token:duplicate', id: npcPlacement.boardTokenId }) as { boardTokenId: string };
  assert.ok(npcCopy.boardTokenId);
  assert.equal(store.getBoardToken(npcCopy.boardTokenId)?.tokenId, npc.tokenId);

  // A locked layer blocks even the GM.
  const locked = store.createLayer('Закрыто', 'gm-only');
  const lockedPlacementId = 'locked-placement';
  store.createBoardToken({ id: lockedPlacementId, tokenId: npc.tokenId, sheetId: null, layerId: locked.id, x: 0, y: 0, width: 64, height: 64 });
  store.updateLayer(locked.id, { locked: true });
  await assert.rejects(
    () => executeTokenCommand(store, gm, { type: 'board-token:duplicate', id: lockedPlacementId }),
    /заблокирован/i,
  );
}));

test('legacy unique board_tokens migrate to several placements per entity', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-tokens-migrate-'));
  let tokenId = '';
  let layerId = '';
  let store = new RoomStore(dataDir, 'Campaign');
  try {
    store.initializeSystem('nechronica', '1.3.0');
    createAsset(store, 'art');
    tokenId = (await createToken(store, gm, 'Ghoul')).tokenId;
    layerId = store.getLayers('board')[0]!.id;
  } finally {
    store.close();
  }

  const legacy = new Database(join(dataDir, 'room.sqlite'));
  legacy.exec(`
    DROP TABLE board_tokens;
    CREATE TABLE board_tokens (
      id TEXT PRIMARY KEY,
      token_id TEXT UNIQUE REFERENCES nechronica_tokens(id) ON DELETE CASCADE,
      sheet_id TEXT UNIQUE REFERENCES character_sheets(id) ON DELETE CASCADE,
      layer_id TEXT NOT NULL REFERENCES board_layers(id) ON DELETE CASCADE,
      x REAL NOT NULL,
      y REAL NOT NULL,
      width REAL NOT NULL,
      height REAL NOT NULL,
      order_index INTEGER NOT NULL,
      CHECK (token_id IS NOT NULL OR sheet_id IS NOT NULL)
    );
    CREATE INDEX board_tokens_layer_order ON board_tokens(layer_id, order_index);
  `);
  legacy.prepare(`INSERT INTO board_tokens (id, token_id, sheet_id, layer_id, x, y, width, height, order_index)
    VALUES (?, ?, NULL, ?, ?, ?, ?, ?, 0)`).run('legacy-placement', tokenId, layerId, 10, 20, 64, 64);
  legacy.close();

  store = new RoomStore(dataDir, 'Campaign');
  try {
    const restored = store.getBoardToken('legacy-placement');
    assert.equal(restored?.tokenId, tokenId);
    assert.equal(restored?.x, 10);
    const schema = store.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'board_tokens'").get() as { sql: string };
    assert.doesNotMatch(schema.sql, /UNIQUE/i);
    store.createBoardToken({ id: 'second-placement', tokenId, sheetId: null, layerId, x: 100, y: 100, width: 64, height: 64 });
    assert.equal(store.getBoardTokens('board').filter((entry) => entry.tokenId === tokenId).length, 2);

    // A migrated room may now place the same entity on the other scene too.
    const battleLayer = store.getLayers('battle')[0]!;
    const battlePlacement = await executeTokenCommand(store, gm, {
      type: 'token:place', tokenId, layerId: battleLayer.id, x: 300, y: 400, size: 96, scene: 'battle',
    }) as { boardTokenId: string };
    assert.ok(battlePlacement.boardTokenId);
    assert.equal(store.getBoardTokens('battle').filter((entry) => entry.tokenId === tokenId).length, 1);
    assert.equal(store.getBoardTokens('board').filter((entry) => entry.tokenId === tokenId).length, 2);
    assert.equal(store.getBoardToken(battlePlacement.boardTokenId)?.width, 96);
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('the same NPC token stands independently on the board and the battle map', () => withBleachStore('cross-scene-gm', async (store) => {
  createAsset(store, 'art');
  const { tokenId, sheetId } = await createToken(store, gm, 'Hollow');
  const boardLayer = store.getLayers('board').find((entry) => entry.audience === 'all-players' && entry.visible && !entry.locked)!;
  const battleLayer = store.getLayers('battle').find((entry) => entry.audience === 'all-players' && entry.visible && !entry.locked)!;

  const boardPlacement = await executeTokenCommand(store, gm, {
    type: 'token:place', tokenId, layerId: boardLayer.id, x: 10, y: 20, size: 64,
  }) as { boardTokenId: string };
  // The very same token entity is placed on the battle scene with its own data.
  const battlePlacement = await executeTokenCommand(store, gm, {
    type: 'token:place', tokenId, layerId: battleLayer.id, x: 300, y: 400, size: 96, scene: 'battle',
  }) as { boardTokenId: string };

  assert.notEqual(boardPlacement.boardTokenId, battlePlacement.boardTokenId);
  const boardToken = store.getBoardToken(boardPlacement.boardTokenId);
  const battleToken = store.getBoardToken(battlePlacement.boardTokenId);
  assert.ok(boardToken && battleToken);
  assert.equal(boardToken.tokenId, tokenId);
  assert.equal(battleToken.tokenId, tokenId);
  assert.equal(boardToken.layerId, boardLayer.id);
  assert.equal(battleToken.layerId, battleLayer.id);
  assert.deepEqual({ x: boardToken.x, y: boardToken.y, size: boardToken.width }, { x: 10, y: 20, size: 64 });
  assert.deepEqual({ x: battleToken.x, y: battleToken.y, size: battleToken.width }, { x: 300, y: 400, size: 96 });

  // One placement per token per scene; a second placement on the same scene
  // is still rejected, while the other scene stays available.
  await assert.rejects(
    () => executeTokenCommand(store, gm, { type: 'token:place', tokenId, layerId: boardLayer.id }),
    (error: unknown) => (error as { code?: string }).code === 'TOKEN_ALREADY_PLACED',
  );

  // Moving one placement leaves the other one untouched.
  await executeTokenCommand(store, gm, {
    type: 'board-token:update', id: boardPlacement.boardTokenId, changes: { x: 55, y: 66 },
  });
  assert.deepEqual(
    { x: store.getBoardToken(boardPlacement.boardTokenId)?.x, y: store.getBoardToken(boardPlacement.boardTokenId)?.y },
    { x: 55, y: 66 },
  );
  assert.deepEqual(
    { x: store.getBoardToken(battlePlacement.boardTokenId)?.x, y: store.getBoardToken(battlePlacement.boardTokenId)?.y },
    { x: 300, y: 400 },
  );

  await executeTokenCommand(store, gm, {
    type: 'board-token:update', id: battlePlacement.boardTokenId, changes: { x: 777, y: 888 }, scene: 'battle',
  });
  assert.deepEqual(
    { x: store.getBoardToken(boardPlacement.boardTokenId)?.x, y: store.getBoardToken(boardPlacement.boardTokenId)?.y },
    { x: 55, y: 66 },
  );
  assert.deepEqual(
    { x: store.getBoardToken(battlePlacement.boardTokenId)?.x, y: store.getBoardToken(battlePlacement.boardTokenId)?.y },
    { x: 777, y: 888 },
  );

  // The GM snapshot carries the active scene plus the battle preview, and
  // both placements point at the shared token sheet.
  const snapshot = store.snapshot(gm);
  assert.ok(snapshot.boardTokens.some((entry) => entry.id === boardPlacement.boardTokenId));
  assert.ok(snapshot.battle?.boardTokens.some((entry) => entry.id === battlePlacement.boardTokenId));
  assert.equal(store.getToken(tokenId)?.sheetId, sheetId);
  assert.equal(store.getSheets().filter((entry) => entry.kind === 'token').length, 1);

  // Deleting one placement keeps the other scene and the library entity.
  await executeTokenCommand(store, gm, { type: 'board-token:delete', id: boardPlacement.boardTokenId });
  assert.equal(store.getBoardToken(boardPlacement.boardTokenId), undefined);
  assert.ok(store.getBoardToken(battlePlacement.boardTokenId));
  assert.ok(store.getToken(tokenId));
}));

test('a player sheet can be placed on both scenes and switched without losing state', () => withBleachStore('cross-scene-player', async (store) => {
  createAsset(store, 'portrait');
  store.recordAssetUploader('portrait', player.participantId);
  const sheetId = await createPlayerSheet(store, player, 'Ichigo');
  await executeSheetCommand(store, player, {
    type: 'sheet:bleach:images:set', sheetId, assetIds: ['portrait'], selectedAssetId: 'portrait',
  });

  const boardPlacement = await executeTokenCommand(store, player, {
    type: 'sheet:token:place', sheetId, x: 100, y: 110, size: 64,
  }) as { boardTokenId: string };
  assert.ok(boardPlacement.boardTokenId);
  assert.equal(store.getBoardTokens('board').filter((entry) => entry.sheetId === sheetId).length, 1);

  store.setActiveScene('battle');
  const battlePlacement = await executeTokenCommand(store, player, {
    type: 'sheet:token:place', sheetId, x: 500, y: 510, size: 80,
  }) as { boardTokenId: string };
  assert.ok(battlePlacement.boardTokenId);
  assert.equal(store.getBoardTokens('battle').filter((entry) => entry.sheetId === sheetId).length, 1);

  const boardToken = store.getBoardToken(boardPlacement.boardTokenId);
  const battleToken = store.getBoardToken(battlePlacement.boardTokenId);
  assert.ok(boardToken && battleToken);
  assert.equal(boardToken.sheetId, sheetId);
  assert.equal(battleToken.sheetId, sheetId);
  assert.deepEqual({ x: boardToken.x, y: boardToken.y, size: boardToken.width }, { x: 100, y: 110, size: 64 });
  assert.deepEqual({ x: battleToken.x, y: battleToken.y, size: battleToken.width }, { x: 500, y: 510, size: 80 });

  // Players only receive the active scene; switching never duplicates a token
  // into the wrong scene or drops the placement on the other one.
  const battleSnapshot = store.snapshot(player);
  assert.equal(battleSnapshot.activeScene, 'battle');
  assert.equal(battleSnapshot.boardTokens.some((entry) => entry.id === battlePlacement.boardTokenId), true);
  assert.equal(battleSnapshot.boardTokens.some((entry) => entry.id === boardPlacement.boardTokenId), false);

  // A player cannot target the inactive scene, even for their own sheet.
  await assert.rejects(
    () => executeTokenCommand(store, player, { type: 'sheet:token:place', sheetId, scene: 'board' }),
    /неактивную сцену/i,
  );

  // Moving the battle placement leaves the board placement alone.
  await executeTokenCommand(store, player, {
    type: 'board-token:update', id: battlePlacement.boardTokenId, changes: { x: 600, y: 610 },
  });
  assert.deepEqual(
    { x: store.getBoardToken(boardPlacement.boardTokenId)?.x, y: store.getBoardToken(boardPlacement.boardTokenId)?.y },
    { x: 100, y: 110 },
  );
  assert.deepEqual(
    { x: store.getBoardToken(battlePlacement.boardTokenId)?.x, y: store.getBoardToken(battlePlacement.boardTokenId)?.y },
    { x: 600, y: 610 },
  );

  store.setActiveScene('board');
  const boardSnapshot = store.snapshot(player);
  assert.equal(boardSnapshot.activeScene, 'board');
  assert.equal(boardSnapshot.boardTokens.some((entry) => entry.id === boardPlacement.boardTokenId), true);
  assert.equal(boardSnapshot.boardTokens.some((entry) => entry.id === battlePlacement.boardTokenId), false);

  await executeTokenCommand(store, player, {
    type: 'board-token:update', id: boardPlacement.boardTokenId, changes: { x: 120, y: 130 },
  });
  assert.deepEqual(
    { x: store.getBoardToken(boardPlacement.boardTokenId)?.x, y: store.getBoardToken(boardPlacement.boardTokenId)?.y },
    { x: 120, y: 130 },
  );
  assert.deepEqual(
    { x: store.getBoardToken(battlePlacement.boardTokenId)?.x, y: store.getBoardToken(battlePlacement.boardTokenId)?.y },
    { x: 600, y: 610 },
  );
  await assert.rejects(
    () => executeTokenCommand(store, player, {
      type: 'board-token:update', id: battlePlacement.boardTokenId, changes: { x: 0 }, scene: 'battle',
    }),
    /неактивную сцену/i,
  );
}));

test('cross-scene placements persist across a room reopen', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-tokens-cross-scene-reopen-'));
  let store = new RoomStore(dataDir, 'Bleach-WTM');
  let tokenId = '';
  let sheetId = '';
  let boardPlacementId = '';
  let battlePlacementId = '';
  try {
    store.initializeSystem('bleach-wtm', '1.0.0');
    createAsset(store, 'art');
    ({ tokenId, sheetId } = await createToken(store, gm, 'Hollow'));
    const boardLayer = store.getLayers('board')[0]!;
    const battleLayer = store.getLayers('battle')[0]!;
    boardPlacementId = (await executeTokenCommand(store, gm, {
      type: 'token:place', tokenId, layerId: boardLayer.id, x: 10, y: 20, size: 64,
    }) as { boardTokenId: string }).boardTokenId;
    battlePlacementId = (await executeTokenCommand(store, gm, {
      type: 'token:place', tokenId, layerId: battleLayer.id, x: 300, y: 400, size: 96, scene: 'battle',
    }) as { boardTokenId: string }).boardTokenId;
    store.close();

    store = new RoomStore(dataDir, 'Bleach-WTM');
    const boardToken = store.getBoardToken(boardPlacementId);
    const battleToken = store.getBoardToken(battlePlacementId);
    assert.ok(boardToken && battleToken);
    assert.equal(boardToken.tokenId, tokenId);
    assert.equal(battleToken.tokenId, tokenId);
    assert.deepEqual({ x: boardToken.x, y: boardToken.y, width: boardToken.width }, { x: 10, y: 20, width: 64 });
    assert.deepEqual({ x: battleToken.x, y: battleToken.y, width: battleToken.width }, { x: 300, y: 400, width: 96 });
    assert.equal(store.getBoardTokens('board').filter((entry) => entry.tokenId === tokenId).length, 1);
    assert.equal(store.getBoardTokens('battle').filter((entry) => entry.tokenId === tokenId).length, 1);
    assert.equal(store.getToken(tokenId)?.sheetId, sheetId);
    assert.ok(store.getSheet(sheetId));
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('hidden scene placements never leak into player snapshots', () => withBleachStore('cross-scene-hidden', async (store) => {
  createAsset(store, 'art');
  const hidden = await createToken(store, gm, 'Secret Hollow');
  const visible = await createToken(store, gm, 'Visible Hollow');
  await executeTokenCommand(store, gm, { type: 'token:visibility:set', tokenId: visible.tokenId, visibleToPlayers: true });
  const hiddenLayer = store.createLayer('Секреты', 'gm-only', 'board');
  const battleLayer = store.getLayers('battle').find((entry) => entry.audience === 'all-players' && entry.visible && !entry.locked)!;

  const hiddenPlacement = await executeTokenCommand(store, gm, {
    type: 'token:place', tokenId: hidden.tokenId, layerId: hiddenLayer.id, x: 10, y: 20, size: 64,
  }) as { boardTokenId: string };
  const visiblePlacement = await executeTokenCommand(store, gm, {
    type: 'token:place', tokenId: visible.tokenId, layerId: battleLayer.id, x: 100, y: 200, size: 64, scene: 'battle',
  }) as { boardTokenId: string };

  // Active board: the hidden board token and the inactive battle token are absent.
  store.setActiveScene('board');
  const onBoard = store.snapshot(player);
  assert.equal(onBoard.boardTokens.some((entry) => entry.id === hiddenPlacement.boardTokenId), false);
  assert.equal(onBoard.boardTokens.some((entry) => entry.id === visiblePlacement.boardTokenId), false);
  assert.equal(store.getSheetFor(hidden.sheetId, player), undefined);

  // Active battle: only the public battle token appears; the hidden board
  // token must not ride along with the scene switch.
  store.setActiveScene('battle');
  const onBattle = store.snapshot(player);
  assert.equal(onBattle.boardTokens.some((entry) => entry.id === visiblePlacement.boardTokenId), true);
  assert.equal(onBattle.boardTokens.some((entry) => entry.id === hiddenPlacement.boardTokenId), false);
  assert.equal(store.getSheetFor(hidden.sheetId, player), undefined);
  assert.ok(store.getSheetFor(visible.sheetId, player));

  // Switching back is equally safe.
  store.setActiveScene('board');
  const backOnBoard = store.snapshot(player);
  assert.equal(backOnBoard.boardTokens.some((entry) => entry.id === hiddenPlacement.boardTokenId), false);
  assert.equal(backOnBoard.boardTokens.some((entry) => entry.id === visiblePlacement.boardTokenId), false);
  assert.equal(store.getSheetFor(hidden.sheetId, player), undefined);
}));

test('Bleach-WTM reuses the shared token library with placeholder sheets', () => withBleachStore('library', async (store) => {
  createAsset(store, 'art');
  createAsset(store, 'art-2');
  const { tokenId, sheetId } = await createToken(store, gm, 'Hollow');
  const token = store.getToken(tokenId);
  const sheet = store.getSheet(sheetId);
  assert.ok(token);
  assert.ok(sheet);
  assert.equal(sheet.kind, 'token');
  assert.equal(sheet.systemId, 'bleach-wtm');
  assert.equal(sheet.systemVersion, '1.0.0');
  const data = sheet.systemData as { schemaVersion: number; images: Array<{ id: string; assetId: string }> };
  assert.equal(data.schemaVersion, 1);
  assert.deepEqual(data.images.map((image) => image.assetId), ['art']);
  assert.ok(data.images[0]!.id);
  assert.equal(sheet.characterName, 'Hollow');
  assert.equal(sheet.portraitAssetId, 'art');
  assert.equal(sheet.tokenAssetId, null);

  const layer = store.getLayers('board')[0]!;
  const placed = await executeTokenCommand(store, gm, {
    type: 'token:place', tokenId, layerId: layer.id, x: 10, y: 20, size: 64,
  }) as { boardTokenId: string };
  const copy = await executeTokenCommand(store, gm, { type: 'board-token:duplicate', id: placed.boardTokenId }) as { boardTokenId: string };
  assert.notEqual(copy.boardTokenId, placed.boardTokenId);
  const placements = store.getBoardTokens().filter((entry) => entry.tokenId === tokenId);
  assert.equal(placements.length, 2);
  assert.notEqual(placements[0]!.x, placements[1]!.x);
  assert.ok(placements.every((entry) => entry.tokenId === tokenId && entry.sheetId === sheetId));

  await assert.rejects(
    () => executeTokenCommand(store, gm, { type: 'token:update', id: tokenId, changes: { assetId: 'art-2' } }),
    /изображение токена.*галере/i,
  );
  await executeSheetCommand(store, gm, {
    type: 'sheet:bleach:images:set', sheetId, assetIds: ['art', 'art-2'], selectedAssetId: 'art',
  });
  await executeTokenCommand(store, gm, { type: 'token:update', id: tokenId, changes: { name: 'Arrancar', assetId: 'art-2' } });
  assert.equal(store.getSheet(sheetId)?.characterName, 'Arrancar');
  assert.equal(store.getSheet(sheetId)?.portraitAssetId, 'art-2');
  assert.equal(store.getSheet(sheetId)?.tokenAssetId, null);
  assert.equal(store.getToken(tokenId)?.name, 'Arrancar');
  const updatedPlacements = store.getBoardTokens().filter((entry) => entry.tokenId === tokenId);
  assert.equal(updatedPlacements.length, 2);
  assert.ok(updatedPlacements.every((entry) => entry.assetId === 'art-2'));

  // Removing one placement keeps the entity and the other placement.
  await executeTokenCommand(store, gm, { type: 'board-token:delete', id: placed.boardTokenId });
  assert.equal(store.getBoardTokens().filter((entry) => entry.tokenId === tokenId).length, 1);
  assert.ok(store.getToken(tokenId));
  // Removing the last placement must not remove the NPC from the library.
  await executeTokenCommand(store, gm, { type: 'board-token:delete', id: copy.boardTokenId });
  assert.equal(store.getBoardTokens().filter((entry) => entry.tokenId === tokenId).length, 0);
  assert.ok(store.getToken(tokenId));
  assert.ok(store.getSheet(sheetId));
}));

test('a Bleach-WTM player creates and moves only their own sheet token', () => withBleachStore('player', async (store) => {
  createAsset(store, 'portrait');
  store.recordAssetUploader('portrait', player.participantId);
  const sheetId = await createPlayerSheet(store, player, 'Ichigo');
  await executeSheetCommand(store, player, {
    type: 'sheet:bleach:images:set', sheetId, assetIds: ['portrait'], selectedAssetId: 'portrait',
  });

  const placed = await executeTokenCommand(store, player, {
    type: 'sheet:token:place', sheetId, x: 100, y: 100, size: 64,
  }) as { boardTokenId: string };
  assert.ok(placed.boardTokenId);
  assert.equal(store.getBoardToken(placed.boardTokenId)?.ownerId, player.participantId);
  assert.equal(store.capabilities.tokens, true);

  await assert.rejects(
    () => executeTokenCommand(store, player, { type: 'sheet:token:place', sheetId }),
    (error: unknown) => (error as { code?: string }).code === 'TOKEN_ALREADY_PLACED',
  );
  await executeTokenCommand(store, player, { type: 'board-token:update', id: placed.boardTokenId, changes: { x: 180, y: 190 } });
  assert.equal(store.getBoardToken(placed.boardTokenId)?.x, 180);
  await assert.rejects(
    () => executeTokenCommand(store, otherPlayer, { type: 'board-token:update', id: placed.boardTokenId, changes: { x: 0 } }),
    /только свой токен/i,
  );
}));

test('token commands reject systems that do not declare the tokens capability', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-tokens-pbta-'));
  const store = new RoomStore(dataDir, 'PbtA');
  try {
    store.initializeSystem('pbta-2d6', '1.0.0');
    createAsset(store, 'art');
    await assert.rejects(
      () => executeTokenCommand(store, gm, { type: 'token:create', name: 'No', assetId: 'art' }),
      (error: unknown) => (error as { code?: string }).code === 'SYSTEM_MISMATCH',
    );
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

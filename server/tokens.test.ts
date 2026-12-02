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
  assert.equal(playerSnapshot.tokens, undefined);
  assert.equal(playerSnapshot.sheets.some((entry) => entry.id === sheetId), false);
  assert.equal(store.getSheetFor(sheetId, player), undefined);
  assert.equal(store.canEditSheet(sheetId, player), false);
}));

test('token:update and sheet edits keep the token entity and sheet in sync', () => withStore('sync', async (store) => {
  createAsset(store, 'art');
  createAsset(store, 'art-2');
  const { tokenId, sheetId } = await createToken(store, gm);

  await executeTokenCommand(store, gm, { type: 'token:update', id: tokenId, changes: { name: 'New Name', assetId: 'art-2' } });
  assert.equal(store.getToken(tokenId)?.name, 'New Name');
  assert.equal(store.getToken(tokenId)?.assetId, 'art-2');
  assert.equal(store.getSheet(sheetId)?.characterName, 'New Name');
  assert.equal(store.getSheet(sheetId)?.portraitAssetId, 'art-2');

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
    assert.equal(store.getBoardTokens().filter((entry) => entry.tokenId === tokenId).length, 2);
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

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

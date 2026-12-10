import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { clientLoaderKeys, loadSystemClient } from '../src/modules/client-registry.js';
import { findLatestSystemMetadata, findSystemMetadata } from '../src/modules/manifest.js';
import { executeSheetCommand } from './sheets.js';
import { RoomStore, type Identity } from './store.js';
import { loadSystemServer, serverLoaderKeys } from './system-registry.js';
import { executeTokenCommand } from './tokens.js';

const gm: Identity = { participantId: 'gm-1', name: 'Keeper', role: 'gm' };
const player: Identity = { participantId: 'player-1', name: 'Ari', role: 'player' };
const otherPlayer: Identity = { participantId: 'player-2', name: 'Bo', role: 'player' };

function tempDir(label: string): string {
  return mkdtempSync(join(tmpdir(), `tabletop-coc-7th-${label}-`));
}

function withStore(label: string, run: (store: RoomStore) => void | Promise<void>): Promise<void> {
  return (async () => {
    const dataDir = tempDir(label);
    const store = new RoomStore(dataDir, 'CoC-7th');
    try {
      store.initializeSystem('coc-7th', '1.0.0');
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

async function createPlayerSheet(store: RoomStore, identity: Identity, characterName: string): Promise<string> {
  const before = new Set(store.getSheets().map((sheet) => sheet.id));
  await executeSheetCommand(store, identity, { type: 'sheet:create', characterName });
  const created = store.getSheets().find((sheet) => !before.has(sheet.id));
  assert.ok(created, 'sheet:create must persist a sheet');
  return created.id;
}

test('CoC-7th is an exact registered pair with an isolated placeholder module', async () => {
  assert.deepEqual(findSystemMetadata('coc-7th', '1.0.0'), {
    id: 'coc-7th',
    version: '1.0.0',
    name: 'Зов Ктулху — 7-я редакция',
    sheetSchemaVersion: 1,
    capabilities: { battleMap: true, tokens: true },
  });
  assert.equal(findLatestSystemMetadata('coc-7th')?.version, '1.0.0');
  assert.equal(findSystemMetadata('coc-7th', '1.1.0'), undefined);
  assert.ok(clientLoaderKeys.includes('coc-7th@1.0.0'));
  assert.ok(serverLoaderKeys.includes('coc-7th@1.0.0'));

  const server = await loadSystemServer('coc-7th', '1.0.0');
  assert.equal(server.id, 'coc-7th');
  assert.equal(server.version, '1.0.0');
  assert.equal(server.advancedSheet, false);
  assert.deepEqual(server.sheetDefaults(), { characteristics: {}, fate: 0 });
  assert.equal(server.applySheetChanges, undefined);
  assert.equal(server.executeSheetCommand, undefined);
  assert.equal(server.createRoll, undefined);

  const factory = await loadSystemClient('coc-7th', '1.0.0');
  const left = factory.createClientModule();
  const right = factory.createClientModule();
  assert.notEqual(left, right, 'rooms must never share mutable client instances');
  assert.equal(typeof left.mount, 'function');
  assert.equal(typeof left.dispose, 'function');
  left.dispose();
  right.dispose();

  const clientSource = readFileSync('src/modules/system/coc-7th/client.ts', 'utf8');
  assert.match(clientSource, /Лист персонажа CoC-7th/);
  assert.match(clientSource, /Лист персонажа находится в разработке\./);
  assert.doesNotMatch(clientSource, /dice-roll-controls|dice:|openRoll|prepareRoll/);
  assert.doesNotMatch(clientSource, /pbta-2d6|nechronica|bleach-wtm/i);

  const serverSource = readFileSync('server/modules/coc-7th/server.ts', 'utf8');
  assert.match(serverSource, /advancedSheet:\s*false/);
  assert.doesNotMatch(serverSource, /applySheetChanges|executeSheetCommand|createRoll|migrateRoomSheets/);
  assert.doesNotMatch(serverSource, /pbta-2d6|nechronica|bleach-wtm/i);
});

test('CoC-7th sheets use core CRUD and reject mechanics that are not implemented yet', () => withStore('sheets', async (store) => {
  await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Инспектор' });
  const sheet = store.getSheetsFor(gm)[0]!;
  assert.equal(sheet.systemId, 'coc-7th');
  assert.equal(sheet.systemVersion, '1.0.0');
  assert.equal(sheet.schemaVersion, 1);
  assert.deepEqual(sheet.characteristics, {});
  assert.equal(sheet.fate, 0);
  assert.equal(sheet.systemData, null);

  await executeSheetCommand(store, gm, { type: 'sheet:update', id: sheet.id, changes: { characterName: 'Инспектор Леграсс' } });
  assert.equal(store.getSheet(sheet.id)?.characterName, 'Инспектор Леграсс');

  await assert.rejects(
    () => executeSheetCommand(store, gm, { type: 'sheet:update', id: sheet.id, changes: { characteristics: { might: 1 } } }),
    /расширенный лист/,
  );
  await assert.rejects(
    () => executeSheetCommand(store, gm, { type: 'sheet:update', id: sheet.id, changes: { fate: 2 } }),
    /расширенный лист/,
  );
  await assert.rejects(
    () => executeSheetCommand(store, gm, { type: 'sheet:ability:create', sheetId: sheet.id, name: 'Бегство' }),
    /расширенный лист/,
  );
  await assert.rejects(
    () => executeSheetCommand(store, gm, { type: 'sheet:fate:update', sheetId: sheet.id, value: 1 }),
    /расширенный лист/,
  );
}));

test('CoC-7th reuses shared tokens and the battle map for GM and player placements', () => withStore('tokens', async (store) => {
  assert.equal(store.capabilities.tokens, true);
  assert.equal(store.capabilities.battleMap, true);

  createAsset(store, 'art');
  const created = await executeTokenCommand(store, gm, { type: 'token:create', name: 'Культист', assetId: 'art' }) as
    { tokenId: string; sheetId: string };
  const token = store.getToken(created.tokenId);
  const tokenSheet = store.getSheet(created.sheetId);
  assert.ok(token);
  assert.ok(tokenSheet);
  assert.equal(tokenSheet.kind, 'token');
  assert.equal(tokenSheet.systemId, 'coc-7th');
  assert.equal(tokenSheet.systemVersion, '1.0.0');
  assert.equal(tokenSheet.schemaVersion, 1);
  assert.equal(tokenSheet.portraitAssetId, 'art');
  assert.deepEqual(tokenSheet.characteristics, {});
  assert.equal(tokenSheet.systemData, null);

  const boardPlacement = await executeTokenCommand(store, gm, {
    type: 'token:place', tokenId: created.tokenId, x: 10, y: 20, size: 64,
  }) as { boardTokenId: string };
  assert.ok(store.getBoardToken(boardPlacement.boardTokenId));
  assert.equal(store.getBoardTokens('board').length, 1);

  store.setActiveScene('battle');
  const battlePlacement = await executeTokenCommand(store, gm, {
    type: 'token:place', tokenId: created.tokenId, scene: 'battle', x: 300, y: 400, size: 96,
  }) as { boardTokenId: string };
  const battleToken = store.getBoardToken(battlePlacement.boardTokenId);
  assert.ok(battleToken);
  assert.equal(battleToken.width, 96);
  assert.equal(store.getBoardTokens('board').length, 1, 'the board placement must stay independent');
  const battleSnapshot = store.snapshot(gm);
  assert.equal(battleSnapshot.activeScene, 'battle');
  assert.equal(battleSnapshot.system.capabilities.battleMap, true);
  assert.ok(battleSnapshot.battle);
  assert.ok(battleSnapshot.battle?.boardTokens.some((entry) => entry.id === battlePlacement.boardTokenId));

  // A player places only their own sheet token; another player is rejected.
  createAsset(store, 'portrait');
  store.recordAssetUploader('portrait', player.participantId);
  const sheetId = await createPlayerSheet(store, player, 'Следователь');
  await executeSheetCommand(store, player, { type: 'sheet:update', id: sheetId, changes: { portraitAssetId: 'portrait' } });
  const playerPlacement = await executeTokenCommand(store, player, {
    type: 'sheet:token:place', sheetId, x: 100, y: 100, size: 64,
  }) as { boardTokenId: string };
  const playerToken = store.getBoardToken(playerPlacement.boardTokenId);
  assert.ok(playerToken);
  assert.equal(playerToken.sheetId, sheetId);
  assert.equal(playerToken.ownerId, player.participantId);
  await assert.rejects(
    () => executeTokenCommand(store, otherPlayer, { type: 'sheet:token:place', sheetId }),
    /назначенный вам лист/,
  );
}));

test('two CoC-7th rooms share code but never share sheets, tokens or scenes', async () => {
  const leftDir = tempDir('left');
  const rightDir = tempDir('right');
  const pbtaDir = tempDir('pbta');
  const left = new RoomStore(leftDir, 'Left CoC');
  const right = new RoomStore(rightDir, 'Right CoC');
  const pbta = new RoomStore(pbtaDir, 'PbtA');
  try {
    left.initializeSystem('coc-7th', '1.0.0');
    right.initializeSystem('coc-7th', '1.0.0');
    pbta.initializeSystem('pbta-2d6', '1.0.0');

    await executeSheetCommand(left, gm, { type: 'sheet:create', characterName: 'Left investigator' });
    await executeSheetCommand(right, gm, { type: 'sheet:create', characterName: 'Right investigator' });
    await executeSheetCommand(pbta, gm, { type: 'sheet:create', characterName: 'PbtA hero' });

    assert.deepEqual(left.getSheetsFor(gm).map((sheet) => sheet.characterName), ['Left investigator']);
    assert.deepEqual(right.getSheetsFor(gm).map((sheet) => sheet.characterName), ['Right investigator']);
    assert.deepEqual(pbta.getSheetsFor(gm).map((sheet) => sheet.characterName), ['PbtA hero']);
    assert.equal(left.getSheetsFor(gm)[0]?.systemId, 'coc-7th');
    assert.equal(pbta.getSheetsFor(gm)[0]?.systemId, 'pbta-2d6');
    assert.notEqual(left.getSheetsFor(gm)[0]?.id, right.getSheetsFor(gm)[0]?.id);

    createAsset(left, 'left-art');
    createAsset(right, 'right-art');
    await executeTokenCommand(left, gm, { type: 'token:create', name: 'Left cultist', assetId: 'left-art' });
    await executeTokenCommand(right, gm, { type: 'token:create', name: 'Right cultist', assetId: 'right-art' });
    assert.deepEqual(left.getTokens().map((token) => token.name), ['Left cultist']);
    assert.deepEqual(right.getTokens().map((token) => token.name), ['Right cultist']);

    left.setActiveScene('battle');
    assert.equal(left.activeScene, 'battle');
    assert.equal(right.activeScene, 'board');
    assert.equal(pbta.activeScene, 'board');

    assert.equal(left.capabilities.battleMap, true);
    assert.equal(right.capabilities.tokens, true);
    assert.equal(pbta.capabilities.battleMap, false);
    assert.equal(pbta.capabilities.tokens, false);
  } finally {
    left.close();
    right.close();
    pbta.close();
    rmSync(leftDir, { recursive: true, force: true });
    rmSync(rightDir, { recursive: true, force: true });
    rmSync(pbtaDir, { recursive: true, force: true });
  }
});

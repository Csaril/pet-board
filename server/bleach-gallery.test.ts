import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { executeSheetCommand } from './sheets.js';
import { RoomStore, type Identity } from './store.js';
import { executeTokenCommand } from './tokens.js';
import { systemServerModule } from './modules/bleach-wtm/server.js';
import { bleachWtmGallery, parseBleachWtmSheetData } from '../src/modules/system/bleach-wtm/schema.js';

const gm: Identity = { participantId: 'gm-gallery', name: 'Keeper', role: 'gm' };
const player: Identity = { participantId: 'player-gallery', name: 'Ari', role: 'player' };
const otherPlayer: Identity = { participantId: 'player-other', name: 'Bo', role: 'player' };
const target = { id: 'bleach-wtm', version: '1.0.0', schemaVersion: 1 };

function withBleachStore(label: string, run: (store: RoomStore, dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), `tabletop-bleach-gallery-${label}-`));
  return (async () => {
    const store = new RoomStore(dir, 'Bleach-WTM');
    try {
      store.initializeSystem('bleach-wtm', '1.0.0');
      await run(store, dir);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  })();
}

function createAsset(store: RoomStore, id: string, name = `${id}.png`): void {
  store.createAsset({ id, sha256: `sha-${id}`, mimeType: 'image/png', originalName: name, size: 128, width: 32, height: 32 });
}

async function createCharacter(store: RoomStore, identity: Identity, name: string): Promise<string> {
  await executeSheetCommand(store, identity, { type: 'sheet:create', characterName: name });
  const sheet = store.getSheetsFor(identity).find((entry) => entry.characterName === name);
  assert.ok(sheet);
  return sheet.id;
}

function galleryAssetIds(store: RoomStore, sheetId: string): string[] {
  const data = parseBleachWtmSheetData(store.getSheet(sheetId)?.systemData);
  return data.images.map((image) => image.assetId);
}

function migrate(store: RoomStore) {
  assert.ok(systemServerModule.migrateRoomSheets);
  return systemServerModule.migrateRoomSheets({ store, target });
}

test('gallery persists several images with one active selection', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tabletop-bleach-gallery-persist-'));
  let sheetId = '';
  try {
    const store = new RoomStore(dir, 'Bleach-WTM');
    try {
      store.initializeSystem('bleach-wtm', '1.0.0');
      for (const id of ['art-a', 'art-b', 'art-c']) createAsset(store, id);
      sheetId = await createCharacter(store, gm, 'Ichigo');

      await executeSheetCommand(store, gm, {
        type: 'sheet:bleach:images:set', sheetId,
        assetIds: ['art-a', 'art-b', 'art-c'],
        selectedAssetId: 'art-b',
      });
      const sheet = store.getSheet(sheetId)!;
      assert.deepEqual(galleryAssetIds(store, sheetId), ['art-a', 'art-b', 'art-c']);
      assert.equal(sheet.portraitAssetId, 'art-b');
      assert.equal(sheet.tokenAssetId, null);

      await executeSheetCommand(store, gm, {
        type: 'sheet:bleach:images:set', sheetId,
        assetIds: ['art-a', 'art-b', 'art-c'],
        selectedAssetId: 'art-c',
      });
      assert.equal(store.getSheet(sheetId)?.portraitAssetId, 'art-c');
    } finally {
      store.close();
    }

    const reopened = new RoomStore(dir, 'Bleach-WTM');
    try {
      assert.deepEqual(galleryAssetIds(reopened, sheetId), ['art-a', 'art-b', 'art-c']);
      assert.equal(reopened.getSheet(sheetId)?.portraitAssetId, 'art-c');
      assert.equal(reopened.getSheet(sheetId)?.tokenAssetId, null);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy portrait is the first effective gallery image and stays readable', () =>
  withBleachStore('legacy', async (store) => {
    createAsset(store, 'legacy-art');
    const sheetId = await createCharacter(store, gm, 'Rukia');
    // Simulate a sheet created before the gallery existed: portrait only, no images.
    store.updateSheet(sheetId, { portraitAssetId: 'legacy-art', systemData: { schemaVersion: 1 } });

    const sheet = store.getSheet(sheetId)!;
    const data = parseBleachWtmSheetData(sheet.systemData);
    const gallery = bleachWtmGallery(data, sheet.portraitAssetId, sheet.tokenAssetId);
    assert.deepEqual(gallery.map((image) => image.assetId), ['legacy-art']);
    assert.equal(store.deleteAssetIfUnused('legacy-art'), false);
    assert.equal(sheet.tokenAssetId, null);
  }));

test('migration merges the old portrait and token image into one gallery', () =>
  withBleachStore('migrate-character', async (store) => {
    for (const id of ['old-portrait', 'old-token', 'extra-art']) createAsset(store, id);
    const sheetId = await createCharacter(store, gm, 'Orihime');
    store.updateSheet(sheetId, {
      portraitAssetId: 'old-portrait',
      tokenAssetId: 'old-token',
      systemData: { schemaVersion: 1, images: [{ id: 'extra-id', assetId: 'extra-art' }] },
    });

    const report = migrate(store);
    assert.ok(report.migratedSheetIds.includes(sheetId));
    const sheet = store.getSheet(sheetId)!;
    assert.deepEqual(galleryAssetIds(store, sheetId), ['old-portrait', 'old-token', 'extra-art']);
    assert.equal(sheet.portraitAssetId, 'old-portrait');
    assert.equal(sheet.tokenAssetId, null);
    assert.equal(store.deleteAssetIfUnused('old-portrait'), false);
    assert.equal(store.deleteAssetIfUnused('old-token'), false);

    const second = migrate(store);
    assert.ok(second.unchangedSheetIds.includes(sheetId));
    assert.equal(second.migratedSheetIds.length, 0);
  }));

test('migration handles token sheets, keeps both images and updates placements', () =>
  withBleachStore('migrate-token', async (store) => {
    for (const id of ['npc-portrait', 'npc-token']) createAsset(store, id);
    const token = await executeTokenCommand(store, gm, { type: 'token:create', name: 'Hollow', assetId: 'npc-portrait' }) as { tokenId: string; sheetId: string };
    store.updateSheet(token.sheetId, {
      portraitAssetId: 'npc-portrait',
      tokenAssetId: 'npc-token',
      systemData: { schemaVersion: 1, images: [] },
    });
    const layer = store.getLayers('board')[0]!;
    const placed = await executeTokenCommand(store, gm, { type: 'token:place', tokenId: token.tokenId, layerId: layer.id, x: 12, y: 18, size: 64 }) as { boardTokenId: string };
    assert.equal(store.getBoardToken(placed.boardTokenId)?.assetId, 'npc-token');

    migrate(store);
    const sheet = store.getSheet(token.sheetId)!;
    assert.deepEqual(galleryAssetIds(store, token.sheetId), ['npc-portrait', 'npc-token']);
    assert.equal(sheet.portraitAssetId, 'npc-portrait');
    assert.equal(sheet.tokenAssetId, null);
    assert.equal(store.getToken(token.tokenId)?.assetId, 'npc-portrait');
    assert.equal(store.getBoardToken(placed.boardTokenId)?.assetId, 'npc-portrait');
    assert.equal(store.getBoardToken(placed.boardTokenId)?.x, 12);
  }));

test('migration falls back to the legacy token image when the portrait is absent', () =>
  withBleachStore('migrate-token-only', async (store) => {
    createAsset(store, 'only-token');
    const sheetId = await createCharacter(store, gm, 'Chad');
    store.updateSheet(sheetId, { portraitAssetId: null, tokenAssetId: 'only-token', systemData: { schemaVersion: 1 } });

    migrate(store);
    const sheet = store.getSheet(sheetId)!;
    assert.deepEqual(galleryAssetIds(store, sheetId), ['only-token']);
    assert.equal(sheet.portraitAssetId, 'only-token');
    assert.equal(sheet.tokenAssetId, null);
  }));

test('player edits only their own gallery and cannot attach room assets blindly', () =>
  withBleachStore('rights', async (store) => {
    for (const id of ['own-art', 'own-art-2', 'gm-art']) createAsset(store, id);
    store.recordAssetUploader('own-art', player.participantId);
    store.recordAssetUploader('own-art-2', player.participantId);
    store.recordAssetUploader('gm-art', gm.participantId);

    const sheetId = await createCharacter(store, player, 'Orihime');
    await assert.rejects(
      () => executeSheetCommand(store, player, {
        type: 'sheet:bleach:images:set', sheetId,
        assetIds: ['own-art', 'gm-art'], selectedAssetId: 'own-art',
      }),
      /изображение недоступно/i,
    );
    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:images:set', sheetId,
      assetIds: ['own-art', 'own-art-2'], selectedAssetId: 'own-art-2',
    });
    assert.deepEqual(galleryAssetIds(store, sheetId), ['own-art', 'own-art-2']);
    assert.equal(store.getSheet(sheetId)?.portraitAssetId, 'own-art-2');

    await assert.rejects(
      () => executeSheetCommand(store, otherPlayer, {
        type: 'sheet:bleach:images:set', sheetId,
        assetIds: ['own-art'], selectedAssetId: 'own-art',
      }),
      /только назначенный вам лист/i,
    );

    const npc = await executeTokenCommand(store, gm, { type: 'token:create', name: 'Hollow', assetId: 'gm-art' }) as { sheetId: string };
    await assert.rejects(
      () => executeSheetCommand(store, player, {
        type: 'sheet:bleach:images:set', sheetId: npc.sheetId,
        assetIds: ['gm-art'], selectedAssetId: 'gm-art',
      }),
      /только назначенный вам лист/i,
    );
  }));

test('the active image must belong to the gallery and every asset is checked', () =>
  withBleachStore('membership', async (store) => {
    for (const id of ['in-gallery', 'outside']) createAsset(store, id);
    const sheetId = await createCharacter(store, gm, 'Chad');
    await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:images:set', sheetId,
      assetIds: ['in-gallery'], selectedAssetId: 'in-gallery',
    });
    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:bleach:images:set', sheetId,
        assetIds: ['in-gallery'], selectedAssetId: 'outside',
      }),
      /отсутствует в галерее/i,
    );
    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:bleach:images:set', sheetId,
        assetIds: ['missing-room-asset'], selectedAssetId: 'missing-room-asset',
      }),
      /недоступно/i,
    );

    const npc = await executeTokenCommand(store, gm, { type: 'token:create', name: 'Guard', assetId: 'in-gallery' }) as { sheetId: string };
    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:bleach:images:set', sheetId: npc.sheetId,
        assetIds: [], selectedAssetId: null,
      }),
      /должно оставаться активное изображение/i,
    );
  }));

test('changing the active image updates every placement without touching geometry or IDs', () =>
  withBleachStore('placements', async (store) => {
    for (const id of ['token-a', 'token-b']) createAsset(store, id);
    const token = await executeTokenCommand(store, gm, { type: 'token:create', name: 'Arrancar', assetId: 'token-a' }) as { tokenId: string; sheetId: string };
    const sheet = store.getSheet(token.sheetId)!;
    assert.equal(sheet.portraitAssetId, 'token-a');
    assert.equal(sheet.tokenAssetId, null);
    assert.deepEqual(galleryAssetIds(store, token.sheetId), ['token-a']);

    const layer = store.getLayers('board')[0]!;
    const first = await executeTokenCommand(store, gm, { type: 'token:place', tokenId: token.tokenId, layerId: layer.id, x: 10, y: 20, size: 64 }) as { boardTokenId: string };
    const second = await executeTokenCommand(store, gm, { type: 'board-token:duplicate', id: first.boardTokenId }) as { boardTokenId: string };
    const before = store.getBoardTokens().map((entry) => ({ ...entry }));
    assert.equal(before.length, 2);
    assert.ok(before.every((entry) => entry.assetId === 'token-a'));

    await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:images:set', sheetId: token.sheetId,
      assetIds: ['token-a', 'token-b'], selectedAssetId: 'token-b',
    });
    const after = store.getBoardTokens();
    assert.deepEqual(after.map((entry) => entry.id), before.map((entry) => entry.id));
    assert.deepEqual(after.map((entry) => [entry.x, entry.y, entry.width, entry.height]), before.map((entry) => [entry.x, entry.y, entry.width, entry.height]));
    assert.ok(after.every((entry) => entry.assetId === 'token-b'));
    assert.equal(store.getToken(token.tokenId)?.assetId, 'token-b');
    assert.equal(store.getSheet(token.sheetId)?.portraitAssetId, 'token-b');
    assert.equal(store.getSheet(token.sheetId)?.tokenAssetId, null);
    assert.equal(store.getTokens().length, 1);
    assert.equal(store.getSheets().filter((entry) => entry.kind === 'token').length, 1);
    assert.ok([first.boardTokenId, second.boardTokenId].every((id) => after.some((entry) => entry.id === id)));
  }));

test('player placements use the same active image as the sheet', () =>
  withBleachStore('fallback', async (store) => {
    for (const id of ['portrait', 'battle']) createAsset(store, id);
    for (const id of ['portrait', 'battle']) store.recordAssetUploader(id, player.participantId);
    const sheetId = await createCharacter(store, player, 'Renji');
    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:images:set', sheetId,
      assetIds: ['portrait', 'battle'], selectedAssetId: 'battle',
    });
    const placed = await executeTokenCommand(store, player, { type: 'sheet:token:place', sheetId, x: 5, y: 6, size: 64 }) as { boardTokenId: string };
    assert.equal(store.getBoardToken(placed.boardTokenId)?.assetId, 'battle');

    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:images:set', sheetId,
      assetIds: ['portrait', 'battle'], selectedAssetId: 'portrait',
    });
    assert.equal(store.getBoardToken(placed.boardTokenId)?.assetId, 'portrait');
    assert.equal(store.getBoardToken(placed.boardTokenId)?.x, 5);
  }));

test('legacy token image update writes the single active image', () =>
  withBleachStore('token-update', async (store) => {
    for (const id of ['first', 'second']) createAsset(store, id);
    const token = await executeTokenCommand(store, gm, { type: 'token:create', name: 'Menos', assetId: 'first' }) as { tokenId: string; sheetId: string };
    await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:images:set', sheetId: token.sheetId,
      assetIds: ['first', 'second'], selectedAssetId: 'first',
    });
    await executeTokenCommand(store, gm, { type: 'token:update', id: token.tokenId, changes: { name: 'Menos Grande', assetId: 'second' } });
    const sheet = store.getSheet(token.sheetId)!;
    assert.equal(sheet.characterName, 'Menos Grande');
    assert.equal(sheet.portraitAssetId, 'second');
    assert.equal(sheet.tokenAssetId, null);
    assert.equal(store.getToken(token.tokenId)?.assetId, 'second');
  }));

test('gallery images keep their room assets protected from deletion', () =>
  withBleachStore('usage', async (store) => {
    for (const id of ['used-portrait', 'used-token']) createAsset(store, id);
    const sheetId = await createCharacter(store, gm, 'Uryu');
    await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:images:set', sheetId,
      assetIds: ['used-portrait', 'used-token'], selectedAssetId: 'used-portrait',
    });
    assert.equal(store.deleteAssetIfUnused('used-portrait'), false);
    assert.equal(store.deleteAssetIfUnused('used-token'), false);
    assert.ok(store.getAssetUsage('used-token').some((entry) => entry.kind === 'sheet-system'));

    await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:images:set', sheetId,
      assetIds: ['used-portrait'], selectedAssetId: 'used-portrait',
    });
    assert.equal(store.deleteAssetIfUnused('used-token'), true);
    assert.equal(store.deleteAssetIfUnused('used-portrait'), false);
  }));

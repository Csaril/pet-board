import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { executeSheetCommand } from './sheets.js';
import { RoomStore, type Identity } from './store.js';
import { executeTokenCommand } from './tokens.js';
import { systemServerModule } from './modules/nechronica/server-1.3.0.js';
import {
  createDefaultNechronicaSheetData,
  effectiveNechronicaGallery,
  parseNechronicaSheetData,
} from '../src/modules/system/nechronica/schema.js';

const gm: Identity = { participantId: 'gm-gallery', name: 'Keeper', role: 'gm' };
const player: Identity = { participantId: 'player-gallery', name: 'Ari', role: 'player' };
const otherPlayer: Identity = { participantId: 'player-other', name: 'Bo', role: 'player' };
const target = { id: 'nechronica', version: '1.3.0', schemaVersion: 3 };

function withStore(label: string, run: (store: RoomStore, dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), `tabletop-nechronica-gallery-${label}-`));
  return (async () => {
    const store = new RoomStore(dir, 'Campaign');
    try {
      store.initializeSystem('nechronica', '1.3.0');
      await run(store, dir);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  })();
}

function createAsset(store: RoomStore, id: string, uploader?: Identity): void {
  store.createAsset({ id, sha256: `sha-${id}`, mimeType: 'image/png', originalName: `${id}.png`, size: 128, width: 32, height: 32 });
  if (uploader) store.recordAssetUploader(id, uploader.participantId);
}

async function createCharacter(store: RoomStore, identity: Identity, name: string): Promise<string> {
  const before = new Set(store.getSheets().map((sheet) => sheet.id));
  await executeSheetCommand(store, identity, { type: 'sheet:create', characterName: name });
  const sheet = store.getSheets().find((entry) => !before.has(entry.id));
  assert.ok(sheet, 'sheet:create must persist a sheet');
  return sheet.id;
}

async function createToken(store: RoomStore, name: string, assetId: string): Promise<{ tokenId: string; sheetId: string }> {
  return await executeTokenCommand(store, gm, { type: 'token:create', name, assetId }) as { tokenId: string; sheetId: string };
}

function gallery(store: RoomStore, sheetId: string) {
  return parseNechronicaSheetData(store.getSheet(sheetId)?.systemData).images;
}

function galleryAssetIds(store: RoomStore, sheetId: string): string[] {
  return gallery(store, sheetId).map((image) => image.assetId);
}

function legacyDataWithoutImages(): Record<string, unknown> {
  const data: Record<string, unknown> = { ...createDefaultNechronicaSheetData() };
  delete data.images;
  return data;
}

test('gallery persists several images with one active selection and survives reopen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tabletop-nechronica-gallery-persist-'));
  let sheetId = '';
  try {
    const store = new RoomStore(dir, 'Campaign');
    try {
      store.initializeSystem('nechronica', '1.3.0');
      for (const id of ['art-a', 'art-b', 'art-c']) createAsset(store, id);
      sheetId = await createCharacter(store, gm, 'Doll');

      await executeSheetCommand(store, gm, {
        type: 'sheet:nechronica:images:set', sheetId,
        assetIds: ['art-a', 'art-b', 'art-c'], selectedAssetId: 'art-b',
      });
      const sheet = store.getSheet(sheetId)!;
      const images = gallery(store, sheetId);
      assert.deepEqual(images.map((image) => image.assetId), ['art-a', 'art-b', 'art-c']);
      assert.equal(new Set(images.map((image) => image.id)).size, 3);
      assert.equal(sheet.portraitAssetId, 'art-b');
      assert.equal(sheet.tokenAssetId, null);

      await executeSheetCommand(store, gm, {
        type: 'sheet:nechronica:images:set', sheetId,
        assetIds: ['art-c', 'art-a', 'art-b'], selectedAssetId: 'art-c',
      });
      const reordered = gallery(store, sheetId);
      assert.deepEqual(reordered.map((image) => image.assetId), ['art-c', 'art-a', 'art-b']);
      assert.equal(reordered.find((image) => image.assetId === 'art-a')?.id, images.find((image) => image.assetId === 'art-a')?.id);
      assert.equal(store.getSheet(sheetId)?.portraitAssetId, 'art-c');
    } finally {
      store.close();
    }

    const reopened = new RoomStore(dir, 'Campaign');
    try {
      assert.deepEqual(galleryAssetIds(reopened, sheetId), ['art-c', 'art-a', 'art-b']);
      assert.equal(reopened.getSheet(sheetId)?.portraitAssetId, 'art-c');
      assert.equal(reopened.getSheet(sheetId)?.tokenAssetId, null);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy sheets without images expose the portrait and token image and protect them', () =>
  withStore('legacy', async (store) => {
    for (const id of ['legacy-portrait', 'legacy-token']) createAsset(store, id);
    const sheetId = await createCharacter(store, gm, 'Legacy');
    store.updateSheet(sheetId, {
      portraitAssetId: 'legacy-portrait',
      tokenAssetId: 'legacy-token',
      systemData: legacyDataWithoutImages(),
    });

    const sheet = store.getSheet(sheetId)!;
    const data = parseNechronicaSheetData(sheet.systemData);
    assert.deepEqual(data.images, []);
    assert.deepEqual(
      effectiveNechronicaGallery(data, sheet.portraitAssetId, sheet.tokenAssetId).map((image) => image.assetId),
      ['legacy-portrait', 'legacy-token'],
    );
    assert.equal(store.deleteAssetIfUnused('legacy-portrait'), false);
    assert.equal(store.deleteAssetIfUnused('legacy-token'), false);

    // First gallery save adopts the old entries without losing their identity.
    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:images:set', sheetId,
      assetIds: ['legacy-token', 'legacy-portrait'], selectedAssetId: 'legacy-portrait',
    });
    assert.deepEqual(galleryAssetIds(store, sheetId), ['legacy-token', 'legacy-portrait']);
    assert.equal(gallery(store, sheetId).find((image) => image.assetId === 'legacy-token')?.id, 'legacy-token');
    assert.equal(store.getSheet(sheetId)?.portraitAssetId, 'legacy-portrait');
    assert.equal(store.getSheet(sheetId)?.tokenAssetId, null);

    // A sheet with only the legacy token image still resolves one active image.
    createAsset(store, 'only-token');
    const tokenOnlyId = await createCharacter(store, gm, 'Token only');
    store.updateSheet(tokenOnlyId, {
      portraitAssetId: null,
      tokenAssetId: 'only-token',
      systemData: legacyDataWithoutImages(),
    });
    const tokenOnly = store.getSheet(tokenOnlyId)!;
    assert.deepEqual(
      effectiveNechronicaGallery(parseNechronicaSheetData(tokenOnly.systemData), tokenOnly.portraitAssetId, tokenOnly.tokenAssetId)
        .map((image) => image.assetId),
      ['only-token'],
    );
    assert.equal(store.deleteAssetIfUnused('only-token'), false);
    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:images:set', sheetId: tokenOnlyId,
      assetIds: ['only-token'], selectedAssetId: 'only-token',
    });
    assert.equal(store.getSheet(tokenOnlyId)?.portraitAssetId, 'only-token');
    assert.deepEqual(galleryAssetIds(store, tokenOnlyId), ['only-token']);
  }));

test('crop persists per asset, is clamped, survives active switch and reorder, and resets with null', () =>
  withStore('crop', async (store) => {
    for (const id of ['art-a', 'art-b', 'outside']) createAsset(store, id);
    const sheetId = await createCharacter(store, gm, 'Cropped');
    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:images:set', sheetId,
      assetIds: ['art-a', 'art-b'], selectedAssetId: 'art-a',
    });
    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:image:crop', sheetId,
      assetId: 'art-a', crop: { x: 0.25, y: 0.75, zoom: 1.8 },
    });
    assert.deepEqual(gallery(store, sheetId).find((image) => image.assetId === 'art-a')?.crop, { x: 0.25, y: 0.75, zoom: 1.8 });
    assert.equal(gallery(store, sheetId).find((image) => image.assetId === 'art-b')?.crop, undefined);

    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:images:set', sheetId,
      assetIds: ['art-a', 'art-b'], selectedAssetId: 'art-b',
    });
    assert.deepEqual(gallery(store, sheetId).find((image) => image.assetId === 'art-a')?.crop, { x: 0.25, y: 0.75, zoom: 1.8 });
    assert.equal(gallery(store, sheetId).find((image) => image.assetId === 'art-b')?.crop, undefined);

    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:images:set', sheetId,
      assetIds: ['art-b', 'art-a'], selectedAssetId: 'art-a',
    });
    assert.deepEqual(galleryAssetIds(store, sheetId), ['art-b', 'art-a']);
    assert.deepEqual(gallery(store, sheetId).find((image) => image.assetId === 'art-a')?.crop, { x: 0.25, y: 0.75, zoom: 1.8 });

    // Out-of-range values are clamped into the shared crop contract.
    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:image:crop', sheetId,
      assetId: 'art-a', crop: { x: -2, y: 5, zoom: 99 },
    });
    assert.deepEqual(gallery(store, sheetId).find((image) => image.assetId === 'art-a')?.crop, { x: 0, y: 1, zoom: 4 });
    assert.deepEqual(systemServerModule.verifyRoomSheets?.({ store, target }), []);

    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:image:crop', sheetId,
      assetId: 'art-a', crop: null,
    });
    const reset = gallery(store, sheetId).find((image) => image.assetId === 'art-a');
    assert.equal('crop' in reset!, false);

    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:nechronica:image:crop', sheetId,
        assetId: 'outside', crop: { x: 0.5, y: 0.5, zoom: 2 },
      }),
      /не входит в галерею/i,
    );
    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:nechronica:image:crop', sheetId,
        assetId: 'missing-art', crop: { x: 0.5, y: 0.5, zoom: 2 },
      }),
      /изображение недоступно/i,
    );
    for (const bad of [
      { x: 0.5, y: 0.5 },
      { x: '0.5', y: 0.5, zoom: 2 },
      { x: 0.5, y: 0.5, zoom: Number.NaN },
    ]) {
      await assert.rejects(
        () => executeSheetCommand(store, gm, {
          type: 'sheet:nechronica:image:crop', sheetId,
          assetId: 'art-a', crop: bad,
        }),
        /Некорректные параметры кадрирования/i,
      );
    }
    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:nechronica:image:crop', sheetId,
        assetId: 'art-a', crop: { x: 0.5, y: 0.5, zoom: 2 }, extra: true,
      }),
      /Некорректная команда листа/i,
    );
  }));

test('legacy portrait and legacy token entries accept crop without losing compatibility', () =>
  withStore('legacy-crop', async (store) => {
    for (const id of ['legacy-portrait', 'legacy-token']) createAsset(store, id);
    const sheetId = await createCharacter(store, gm, 'Direct portrait');
    await executeSheetCommand(store, gm, {
      type: 'sheet:update', id: sheetId, changes: { portraitAssetId: 'legacy-portrait' },
    });
    assert.equal(store.getSheet(sheetId)?.portraitAssetId, 'legacy-portrait');
    assert.deepEqual(gallery(store, sheetId), []);
    assert.equal(store.deleteAssetIfUnused('legacy-portrait'), false);
    assert.deepEqual(systemServerModule.verifyRoomSheets?.({ store, target }), []);

    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:image:crop', sheetId,
      assetId: 'legacy-portrait', crop: { x: 0.4, y: 0.6, zoom: 1.5 },
    });
    const images = gallery(store, sheetId);
    assert.deepEqual(images.map((image) => image.assetId), ['legacy-portrait']);
    assert.equal(images[0]?.id, 'legacy-portrait');
    assert.deepEqual(images[0]?.crop, { x: 0.4, y: 0.6, zoom: 1.5 });
    assert.equal(store.getSheet(sheetId)?.portraitAssetId, 'legacy-portrait');

    // Legacy portrait plus legacy token image: cropping one keeps both entries.
    const legacyId = await createCharacter(store, gm, 'Legacy both');
    store.updateSheet(legacyId, {
      portraitAssetId: 'legacy-portrait',
      tokenAssetId: 'legacy-token',
      systemData: legacyDataWithoutImages(),
    });
    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:image:crop', sheetId: legacyId,
      assetId: 'legacy-token', crop: { x: 0.1, y: 0.2, zoom: 2 },
    });
    assert.deepEqual(galleryAssetIds(store, legacyId), ['legacy-portrait', 'legacy-token']);
    assert.deepEqual(gallery(store, legacyId).find((image) => image.assetId === 'legacy-token')?.crop, { x: 0.1, y: 0.2, zoom: 2 });
    assert.equal(store.getSheet(legacyId)?.portraitAssetId, 'legacy-portrait');
  }));

test('player edits only their own gallery while assets already in their sheet stay readable', () =>
  withStore('rights', async (store) => {
    createAsset(store, 'own-a', player);
    createAsset(store, 'own-b', player);
    createAsset(store, 'gm-art', gm);

    const sheetId = await createCharacter(store, player, 'Assigned');
    await executeSheetCommand(store, player, {
      type: 'sheet:nechronica:images:set', sheetId,
      assetIds: ['own-a', 'own-b'], selectedAssetId: 'own-a',
    });
    assert.deepEqual(galleryAssetIds(store, sheetId), ['own-a', 'own-b']);
    await executeSheetCommand(store, player, {
      type: 'sheet:nechronica:image:crop', sheetId,
      assetId: 'own-a', crop: { x: 0.3, y: 0.4, zoom: 1.4 },
    });

    await assert.rejects(
      () => executeSheetCommand(store, player, {
        type: 'sheet:nechronica:images:set', sheetId,
        assetIds: ['own-a', 'gm-art'], selectedAssetId: 'own-a',
      }),
      /изображение недоступно/i,
    );
    await assert.rejects(
      () => executeSheetCommand(store, otherPlayer, {
        type: 'sheet:nechronica:images:set', sheetId,
        assetIds: ['own-a'], selectedAssetId: 'own-a',
      }),
      /назначенный вам лист/i,
    );
    await assert.rejects(
      () => executeSheetCommand(store, otherPlayer, {
        type: 'sheet:nechronica:image:crop', sheetId,
        assetId: 'own-a', crop: { x: 0.1, y: 0.1, zoom: 2 },
      }),
      /назначенный вам лист/i,
    );

    // GM adds a GM-owned image to the player's sheet; it becomes readable for that sheet.
    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:images:set', sheetId,
      assetIds: ['gm-art', 'own-a'], selectedAssetId: 'gm-art',
    });
    assert.equal(store.canReadAsset('gm-art', player), true);
    await executeSheetCommand(store, player, {
      type: 'sheet:nechronica:images:set', sheetId,
      assetIds: ['own-a', 'gm-art'], selectedAssetId: 'own-a',
    });
    await executeSheetCommand(store, player, {
      type: 'sheet:nechronica:image:crop', sheetId,
      assetId: 'gm-art', crop: { x: 0.2, y: 0.8, zoom: 1.25 },
    });
    assert.deepEqual(galleryAssetIds(store, sheetId), ['own-a', 'gm-art']);
    assert.deepEqual(gallery(store, sheetId).find((image) => image.assetId === 'gm-art')?.crop, { x: 0.2, y: 0.8, zoom: 1.25 });

    const npc = await createToken(store, 'Hollow', 'gm-art');
    await assert.rejects(
      () => executeSheetCommand(store, player, {
        type: 'sheet:nechronica:images:set', sheetId: npc.sheetId,
        assetIds: ['gm-art'], selectedAssetId: 'gm-art',
      }),
      /назначенный вам лист/i,
    );
    await assert.rejects(
      () => executeSheetCommand(store, player, {
        type: 'sheet:nechronica:image:crop', sheetId: npc.sheetId,
        assetId: 'gm-art', crop: { x: 0.2, y: 0.8, zoom: 1.25 },
      }),
      /назначенный вам лист/i,
    );
    // The GM manages NPC galleries and crops.
    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:images:set', sheetId: npc.sheetId,
      assetIds: ['gm-art', 'own-a'], selectedAssetId: 'gm-art',
    });
    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:image:crop', sheetId: npc.sheetId,
      assetId: 'own-a', crop: { x: 0.5, y: 0.5, zoom: 2 },
    });
    assert.deepEqual(galleryAssetIds(store, npc.sheetId), ['gm-art', 'own-a']);
    assert.deepEqual(gallery(store, npc.sheetId).find((image) => image.assetId === 'own-a')?.crop, { x: 0.5, y: 0.5, zoom: 2 });
  }));

test('gallery validation enforces membership, uniqueness, limits and an active token image', () =>
  withStore('membership', async (store) => {
    createAsset(store, 'art-a');
    createAsset(store, 'art-b');
    const sheetId = await createCharacter(store, gm, 'Validated');

    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:nechronica:images:set', sheetId,
        assetIds: ['art-a'], selectedAssetId: 'art-b',
      }),
      /отсутствует в галерее/i,
    );
    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:nechronica:images:set', sheetId,
        assetIds: ['art-a', 'art-a'], selectedAssetId: 'art-a',
      }),
      /дважды/i,
    );
    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:nechronica:images:set', sheetId,
        assetIds: ['missing-room-asset'], selectedAssetId: 'missing-room-asset',
      }),
      /недоступно/i,
    );
    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:nechronica:images:set', sheetId,
        assetIds: 'art-a', selectedAssetId: 'art-a',
      }),
      /недопустимый список/i,
    );
    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:nechronica:images:set', sheetId,
        assetIds: [42], selectedAssetId: 'art-a',
      }),
      /недопустимый ресурс/i,
    );
    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:nechronica:images:set', sheetId,
        assetIds: Array.from({ length: 51 }, (_, index) => `bulk-${index}`), selectedAssetId: 'bulk-0',
      }),
      /недопустимый список/i,
    );
    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:nechronica:images:set', sheetId,
        assetIds: ['art-a'], selectedAssetId: 7,
      }),
      /Выберите активное изображение/i,
    );
    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:nechronica:images:set', sheetId,
        assetIds: ['art-a'], extra: true, selectedAssetId: 'art-a',
      }),
      /Некорректная команда листа/i,
    );
    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:nechronica:images:set', sheetId,
        assetIds: ['art-a'],
      }),
      /должна содержать список изображений/i,
    );

    // Exactly the limit is accepted.
    for (let index = 0; index < 50; index += 1) createAsset(store, `limit-${index}`);
    const limitIds = Array.from({ length: 50 }, (_, index) => `limit-${index}`);
    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:images:set', sheetId,
      assetIds: limitIds, selectedAssetId: 'limit-0',
    });
    assert.equal(gallery(store, sheetId).length, 50);

    // A character may clear its gallery; the old assets become deletable again.
    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:images:set', sheetId,
      assetIds: [], selectedAssetId: null,
    });
    const cleared = store.getSheet(sheetId)!;
    assert.equal(cleared.portraitAssetId, null);
    assert.equal(cleared.tokenAssetId, null);
    assert.deepEqual(gallery(store, sheetId), []);
    assert.equal(store.deleteAssetIfUnused('limit-0'), true);

    // A token sheet must always keep one active image.
    const token = await createToken(store, 'Guard', 'art-a');
    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:nechronica:images:set', sheetId: token.sheetId,
        assetIds: [], selectedAssetId: null,
      }),
      /должно оставаться активное изображение/i,
    );
    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:nechronica:images:set', sheetId: token.sheetId,
        assetIds: ['art-a'], selectedAssetId: null,
      }),
      /должно оставаться активное изображение/i,
    );
    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:nechronica:images:set', sheetId: token.sheetId,
        assetIds: [], selectedAssetId: 'art-a',
      }),
      /отсутствует в галерее/i,
    );
    await assert.rejects(
      () => executeSheetCommand(store, gm, {
        type: 'sheet:nechronica:image:crop', sheetId: token.sheetId,
        crop: { x: 0.5, y: 0.5, zoom: 2 },
      }),
      /Укажите изображение для кадрирования/i,
    );
  }));

test('changing the active image updates every placement without touching geometry or IDs', () =>
  withStore('placements', async (store) => {
    for (const id of ['token-a', 'token-b']) createAsset(store, id);
    const token = await createToken(store, 'Doll', 'token-a');
    const sheet = store.getSheet(token.sheetId)!;
    assert.equal(sheet.portraitAssetId, 'token-a');
    assert.equal(sheet.tokenAssetId, null);
    assert.deepEqual(galleryAssetIds(store, token.sheetId), ['token-a']);

    const layer = store.getLayers('board')[0]!;
    const first = await executeTokenCommand(store, gm, {
      type: 'token:place', tokenId: token.tokenId, layerId: layer.id, x: 12, y: 18, size: 64,
    }) as { boardTokenId: string };
    const second = await executeTokenCommand(store, gm, {
      type: 'board-token:duplicate', id: first.boardTokenId,
    }) as { boardTokenId: string };
    const before = store.getBoardTokens().map((entry) => ({ ...entry }));
    assert.equal(before.length, 2);
    assert.ok(before.every((entry) => entry.assetId === 'token-a'));

    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:images:set', sheetId: token.sheetId,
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

test('token image updates extend the gallery, reset the legacy token field and keep placements', () =>
  withStore('token-update', async (store) => {
    for (const id of ['first', 'second', 'legacy-old', 'third']) createAsset(store, id);
    const token = await createToken(store, 'Menos', 'first');
    const layer = store.getLayers('board')[0]!;
    const placed = await executeTokenCommand(store, gm, {
      type: 'token:place', tokenId: token.tokenId, layerId: layer.id, x: 5, y: 6, size: 64,
    }) as { boardTokenId: string };

    await executeTokenCommand(store, gm, {
      type: 'token:update', id: token.tokenId, changes: { assetId: 'second' },
    });
    assert.deepEqual(galleryAssetIds(store, token.sheetId), ['first', 'second']);
    const updated = store.getSheet(token.sheetId)!;
    assert.equal(updated.portraitAssetId, 'second');
    assert.equal(updated.tokenAssetId, null);
    assert.equal(store.getToken(token.tokenId)?.assetId, 'second');
    assert.equal(store.getBoardToken(placed.boardTokenId)?.assetId, 'second');
    assert.deepEqual(
      [store.getBoardToken(placed.boardTokenId)?.x, store.getBoardToken(placed.boardTokenId)?.y],
      [5, 6],
    );

    // Direct portrait picker on a gallery token mirrors the token row and placements.
    await executeSheetCommand(store, gm, {
      type: 'sheet:update', id: token.sheetId, changes: { portraitAssetId: 'first' },
    });
    assert.equal(store.getSheet(token.sheetId)?.portraitAssetId, 'first');
    assert.equal(store.getToken(token.tokenId)?.assetId, 'first');
    assert.equal(store.getBoardToken(placed.boardTokenId)?.assetId, 'first');
    assert.deepEqual(galleryAssetIds(store, token.sheetId), ['first', 'second']);

    await executeTokenCommand(store, gm, {
      type: 'token:update', id: token.tokenId, changes: { assetId: 'second' },
    });
    assert.deepEqual(galleryAssetIds(store, token.sheetId), ['first', 'second']);
    assert.equal(store.getSheet(token.sheetId)?.portraitAssetId, 'second');
    assert.equal(store.getSheet(token.sheetId)?.tokenAssetId, null);

    // Legacy token sheet without images: applyTokenImage merges effective legacy entries.
    const legacy = await createToken(store, 'Legacy', 'first');
    store.updateSheet(legacy.sheetId, {
      portraitAssetId: 'first',
      tokenAssetId: 'legacy-old',
      systemData: legacyDataWithoutImages(),
    });
    await executeTokenCommand(store, gm, {
      type: 'token:update', id: legacy.tokenId, changes: { assetId: 'third' },
    });
    assert.deepEqual(galleryAssetIds(store, legacy.sheetId), ['first', 'legacy-old', 'third']);
    assert.equal(store.getSheet(legacy.sheetId)?.portraitAssetId, 'third');
    assert.equal(store.getSheet(legacy.sheetId)?.tokenAssetId, null);
    assert.equal(store.getToken(legacy.tokenId)?.assetId, 'third');

    await assert.rejects(
      () => executeTokenCommand(store, gm, { type: 'token:update', id: token.tokenId, changes: { assetId: 'no-such-asset' } }),
      /Изображение токена не найдено/,
    );
  }));

test('duplicating a token copies the gallery and crops with fresh entry IDs and keeps legacy portraits', () =>
  withStore('duplicate', async (store) => {
    for (const id of ['art-a', 'art-b']) createAsset(store, id);
    const token = await createToken(store, 'Original', 'art-a');
    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:images:set', sheetId: token.sheetId,
      assetIds: ['art-a', 'art-b'], selectedAssetId: 'art-b',
    });
    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:image:crop', sheetId: token.sheetId,
      assetId: 'art-a', crop: { x: 0.1, y: 0.2, zoom: 1.5 },
    });
    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:image:crop', sheetId: token.sheetId,
      assetId: 'art-b', crop: { x: 0.3, y: 0.4, zoom: 2 },
    });
    const originalData = gallery(store, token.sheetId);

    const copy = await executeTokenCommand(store, gm, { type: 'token:duplicate', id: token.tokenId }) as { tokenId: string; sheetId: string };
    assert.notEqual(copy.sheetId, token.sheetId);
    const copiedSheet = store.getSheet(copy.sheetId)!;
    assert.equal(copiedSheet.kind, 'token');
    assert.equal(copiedSheet.portraitAssetId, 'art-b');
    assert.equal(copiedSheet.tokenAssetId, null);
    const copiedData = gallery(store, copy.sheetId);
    assert.deepEqual(copiedData.map((entry) => entry.assetId), ['art-a', 'art-b']);
    assert.deepEqual(copiedData.find((entry) => entry.assetId === 'art-a')?.crop, { x: 0.1, y: 0.2, zoom: 1.5 });
    assert.deepEqual(copiedData.find((entry) => entry.assetId === 'art-b')?.crop, { x: 0.3, y: 0.4, zoom: 2 });
    assert.ok(
      copiedData.every((entry) => !originalData.some((original) => original.id === entry.id)),
      'duplicated gallery entries must get fresh IDs',
    );
    assert.equal(store.getToken(copy.tokenId)?.assetId, 'art-b');
    assert.deepEqual(gallery(store, token.sheetId), originalData);

    // Legacy token sheet without `images`: the effective portrait survives duplication.
    const legacy = await createToken(store, 'Legacy token', 'art-a');
    store.updateSheet(legacy.sheetId, { systemData: legacyDataWithoutImages() });
    const legacyCopy = await executeTokenCommand(store, gm, { type: 'token:duplicate', id: legacy.tokenId }) as { tokenId: string; sheetId: string };
    const legacySheet = store.getSheet(legacyCopy.sheetId)!;
    assert.equal(legacySheet.portraitAssetId, 'art-a');
    assert.equal(legacySheet.tokenAssetId, null);
    assert.deepEqual(
      effectiveNechronicaGallery(parseNechronicaSheetData(legacySheet.systemData), legacySheet.portraitAssetId, legacySheet.tokenAssetId)
        .map((entry) => entry.assetId),
      ['art-a'],
    );
    assert.equal(store.getToken(legacyCopy.tokenId)?.assetId, 'art-a');
  }));

test('verifyRoomSheets accepts current galleries and legacy portraits but reports a token without an active image', () =>
  withStore('verify', async (store) => {
    for (const id of ['art-a', 'art-b']) createAsset(store, id);
    const sheetId = await createCharacter(store, gm, 'Verified');
    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:images:set', sheetId,
      assetIds: ['art-a', 'art-b'], selectedAssetId: 'art-a',
    });
    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:image:crop', sheetId,
      assetId: 'art-b', crop: { x: 0.2, y: 0.3, zoom: 1.7 },
    });
    const legacyId = await createCharacter(store, gm, 'Legacy verified');
    store.updateSheet(legacyId, {
      portraitAssetId: 'art-a',
      systemData: legacyDataWithoutImages(),
    });
    const token = await createToken(store, 'Token', 'art-a');
    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:images:set', sheetId: token.sheetId,
      assetIds: ['art-a', 'art-b'], selectedAssetId: 'art-b',
    });
    assert.deepEqual(systemServerModule.verifyRoomSheets?.({ store, target }), []);

    const empty = parseNechronicaSheetData(store.getSheet(token.sheetId)?.systemData);
    store.updateSheet(token.sheetId, {
      portraitAssetId: null,
      tokenAssetId: null,
      systemData: { ...empty, images: [] },
    });
    const problems = systemServerModule.verifyRoomSheets?.({ store, target }) ?? [];
    assert.ok(problems.some((problem) => /у токена нет активного изображения/i.test(problem)), problems.join('\n'));
  }));

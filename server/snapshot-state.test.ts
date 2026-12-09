import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { buildServer } from './index.js';
import { executeSheetCommand } from './sheets.js';
import { RoomStore, type Identity } from './store.js';
import { executeTokenCommand } from './tokens.js';
import { configFor, nextMessage } from './test-helpers.js';

const gm: Identity = { participantId: 'gm-snapshot', name: 'Keeper', role: 'gm' };
const player: Identity = { participantId: 'player-snapshot', name: 'Ari', role: 'player' };

function withStore(label: string, run: (store: RoomStore) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), `tabletop-snapshot-${label}-`));
  return (async () => {
    const store = new RoomStore(dir, 'Nechronica');
    try {
      store.initializeSystem('nechronica', '1.3.0');
      await run(store);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  })();
}

function createAsset(store: RoomStore, id: string): void {
  store.createAsset({
    id,
    sha256: `sha-${id}`,
    mimeType: 'image/png',
    originalName: `${id}.png`,
    size: 64,
    width: 32,
    height: 32,
  });
}

async function createPlayerSheet(store: RoomStore, identity: Identity, characterName: string): Promise<string> {
  const before = new Set(store.getSheets().map((sheet) => sheet.id));
  await executeSheetCommand(store, identity, { type: 'sheet:create', characterName });
  const created = store.getSheets().find((sheet) => !before.has(sheet.id));
  assert.ok(created, 'sheet:create must persist a sheet');
  return created.id;
}

interface CallSpy {
  count(): number;
  reset(): void;
  restore(): void;
}

/** Counts calls on a prototype getter or method without changing its result. */
function spyProperty(target: object, key: string): CallSpy {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  assert.ok(descriptor, `missing property ${key}`);
  let count = 0;
  if (descriptor.get) {
    const getter = descriptor.get;
    Object.defineProperty(target, key, {
      configurable: descriptor.configurable,
      enumerable: descriptor.enumerable,
      get(this: unknown) { count += 1; return getter.call(this); },
    });
  } else {
    const method = descriptor.value as (this: unknown, ...args: unknown[]) => unknown;
    Object.defineProperty(target, key, {
      configurable: descriptor.configurable,
      enumerable: descriptor.enumerable,
      writable: descriptor.writable,
      value(this: unknown, ...args: unknown[]) { count += 1; return method.apply(this, args); },
    });
  }
  return {
    count: () => count,
    reset: () => { count = 0; },
    restore: () => { Object.defineProperty(target, key, descriptor); },
  };
}

test('snapshot resolves room values once and keeps GM/player projections separate', () =>
  withStore('projection', async (store) => {
    createAsset(store, 'public-art');
    createAsset(store, 'player-art');
    createAsset(store, 'token-art');
    createAsset(store, 'private-token-art');
    createAsset(store, 'private-art');
    store.recordAssetUploader('player-art', player.participantId);

    const publicLayer = store.getLayers()[0]!;
    const privateLayer = store.createLayer('Секреты', 'gm-only');
    store.createObject({
      id: 'public-object', assetId: 'public-art', layerId: publicLayer.id, x: 0, y: 0, width: 10, height: 10,
      orderIndex: 0, flipX: false, flipY: false, crop: null, allowPlayerMove: false, freeStretch: false,
    });

    const visibleToken = await executeTokenCommand(store, gm, {
      type: 'token:create', name: 'Visible Doll', assetId: 'token-art',
    }) as { tokenId: string; sheetId: string };
    store.setTokenVisibility(visibleToken.tokenId, true);
    await executeTokenCommand(store, gm, {
      type: 'token:place', tokenId: visibleToken.tokenId, layerId: publicLayer.id, x: 10, y: 20, size: 64,
    });

    const hiddenToken = await executeTokenCommand(store, gm, {
      type: 'token:create', name: 'Hidden Doll', assetId: 'private-token-art',
    }) as { tokenId: string; sheetId: string };
    await executeTokenCommand(store, gm, {
      type: 'token:place', tokenId: hiddenToken.tokenId, layerId: privateLayer.id, x: 10, y: 20, size: 64,
    });

    const playerSheetId = await createPlayerSheet(store, player, 'Ari');
    store.setInitiative([
      { id: 'init-player', placementId: 'placement-player', tokenId: null, sheetId: playerSheetId, name: 'Ari', assetId: null, speed: 10, kind: 'player', instanceLabel: null },
      { id: 'init-visible', placementId: 'placement-visible', tokenId: visibleToken.tokenId, sheetId: visibleToken.sheetId, name: 'Visible Doll', assetId: 'token-art', speed: 9, kind: 'npc', instanceLabel: 1 },
      { id: 'init-hidden', placementId: 'placement-hidden', tokenId: hiddenToken.tokenId, sheetId: hiddenToken.sheetId, name: 'Hidden Doll', assetId: 'private-token-art', speed: 5, kind: 'npc', instanceLabel: 1 },
    ]);

    // Warm the one-time catalog seed before call counting starts.
    const gmSnapshot = store.snapshot(gm);
    assert.ok(gmSnapshot.assets?.some((asset) => asset.id === 'private-art'));
    assert.ok(gmSnapshot.assets?.some((asset) => asset.id === 'private-token-art'));
    assert.ok(gmSnapshot.tokens?.some((token) => token.id === hiddenToken.tokenId));
    assert.ok(gmSnapshot.sheets.some((sheet) => sheet.id === hiddenToken.sheetId));
    assert.deepEqual(
      gmSnapshot.initiative.entries.map((entry) => entry.id).sort(),
      ['init-hidden', 'init-player', 'init-visible'],
    );

    const playerSnapshot = store.snapshot(player);
    assert.equal(playerSnapshot.assets, undefined);
    assert.deepEqual(playerSnapshot.tokens?.map((token) => token.id), [visibleToken.tokenId]);
    assert.deepEqual(
      (playerSnapshot.availableAssets ?? []).map((asset) => asset.id).sort(),
      store.getAssets().filter((asset) => store.canReadAsset(asset.id, player)).map((asset) => asset.id).sort(),
      'batched access projection must match the public per-asset permission check',
    );
    assert.deepEqual(
      (playerSnapshot.availableAssets ?? []).map((asset) => asset.id).sort(),
      ['player-art', 'public-art', 'token-art'],
    );
    assert.ok(playerSnapshot.sheets.some((sheet) => sheet.id === playerSheetId));
    assert.ok(playerSnapshot.sheets.some((sheet) => sheet.id === visibleToken.sheetId));
    assert.equal(playerSnapshot.sheets.some((sheet) => sheet.id === hiddenToken.sheetId), false);
    assert.deepEqual(
      playerSnapshot.initiative.entries.map((entry) => entry.id).sort(),
      ['init-player', 'init-visible'],
    );

    const roomSystemSpy = spyProperty(RoomStore.prototype, 'roomSystem');
    const activeSceneSpy = spyProperty(RoomStore.prototype, 'activeScene');
    const battleSpy = spyProperty(RoomStore.prototype, 'supportsBattleMap');
    const tokensSpy = spyProperty(RoomStore.prototype, 'supportsTokens');
    const sheetsSpy = spyProperty(RoomStore.prototype, 'getSheetsFor');
    const visibleSpy = spyProperty(RoomStore.prototype, 'playerVisibleTokenSheetIds');
    const restore = () => {
      roomSystemSpy.restore();
      activeSceneSpy.restore();
      battleSpy.restore();
      tokensSpy.restore();
      sheetsSpy.restore();
      visibleSpy.restore();
    };
    try {
      roomSystemSpy.reset();
      activeSceneSpy.reset();
      battleSpy.reset();
      tokensSpy.reset();
      sheetsSpy.reset();
      visibleSpy.reset();
      store.snapshot(player);
      // Catalog getters also inspect roomSystem in this room; those modules are
      // out of scope. The snapshot must not add more reads than that baseline.
      assert.ok(roomSystemSpy.count() >= 1);
      assert.equal(activeSceneSpy.count(), 1);
      assert.equal(battleSpy.count(), 0, 'snapshot derives battle support from the resolved system');
      assert.equal(tokensSpy.count(), 0, 'snapshot derives token support from the resolved system');
      assert.equal(sheetsSpy.count(), 1, 'initiative reuses the sheet set built for the snapshot');
      assert.equal(visibleSpy.count(), 1, 'visible token sheets are resolved once per snapshot');
      const roomSystemCalls = roomSystemSpy.count();

      // More unreachable assets must not add room/token lookups.
      for (let index = 0; index < 6; index += 1) createAsset(store, `private-extra-${index}`);
      roomSystemSpy.reset();
      activeSceneSpy.reset();
      battleSpy.reset();
      tokensSpy.reset();
      sheetsSpy.reset();
      visibleSpy.reset();
      store.snapshot(player);
      assert.equal(roomSystemSpy.count(), roomSystemCalls, 'room state is not re-read per asset');
      assert.equal(activeSceneSpy.count(), 1);
      assert.equal(battleSpy.count(), 0);
      assert.equal(tokensSpy.count(), 0);
      assert.equal(sheetsSpy.count(), 1);
      assert.equal(visibleSpy.count(), 1);
    } finally {
      restore();
    }
  }));

test('player asset snapshot matches per-asset canReadAsset across 25, 100 and 500 resources with bounded SQL setup', () => {
  const prepareCounts: number[] = [];
  const anotherPlayer: Identity = { participantId: 'another-player', name: 'Bea', role: 'player' };
  for (const count of [25, 100, 500]) {
    const dir = mkdtempSync(join(tmpdir(), `tabletop-snapshot-assets-${count}-`));
    const store = new RoomStore(dir, `Synthetic ${count}`);
    try {
      for (let index = 0; index < count; index += 1) {
        const id = `asset-${count}-${index}`;
        createAsset(store, id);
      }
      store.recordAssetUploader(`asset-${count}-1`, player.participantId);
      store.recordAssetUploader(`asset-${count}-2`, 'another-player');

      let prepareCalls = 0;
      const originalPrepare = store.db.prepare.bind(store.db);
      (store.db as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
        prepareCalls += 1;
        return originalPrepare(sql);
      };
      let playerSnapshot;
      try { playerSnapshot = store.snapshot(player); }
      finally { (store.db as unknown as { prepare: typeof store.db.prepare }).prepare = originalPrepare; }
      prepareCounts.push(prepareCalls);

      const expected = store.getAssets()
        .filter((asset) => store.canReadAsset(asset.id, player))
        .map((asset) => asset.id)
        .sort();
      assert.deepEqual(playerSnapshot.availableAssets?.map((asset) => asset.id).sort(), expected, `${count} assets`);
      assert.deepEqual(
        store.snapshot(anotherPlayer).availableAssets?.map((asset) => asset.id).sort(),
        store.getAssets().filter((asset) => store.canReadAsset(asset.id, anotherPlayer)).map((asset) => asset.id).sort(),
        `separate player projection for ${count} assets`,
      );
      assert.equal(store.snapshot(anotherPlayer).availableAssets?.some((asset) => asset.id === `asset-${count}-1`), false,
        'one player must not inherit another player’s upload permission');
      assert.equal(store.snapshot(gm).assets?.length, count, `GM retains full asset access for ${count} assets`);

      const privateAssetId = `asset-${count}-3`;
      assert.equal(playerSnapshot.availableAssets?.some((asset) => asset.id === privateAssetId), false);
      store.recordAssetUploader(privateAssetId, player.participantId);
      assert.equal(store.snapshot(player).availableAssets?.some((asset) => asset.id === privateAssetId), true,
        'permission changes must appear in the next snapshot');
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
  assert.equal(new Set(prepareCounts).size, 1, `snapshot SQL preparation should not scale with asset count: ${prepareCounts.join(', ')}`);
});

test('snapshot asset permissions are isolated by room and participant', () => {
  const firstDir = mkdtempSync(join(tmpdir(), 'tabletop-snapshot-room-a-'));
  const secondDir = mkdtempSync(join(tmpdir(), 'tabletop-snapshot-room-b-'));
  const first = new RoomStore(firstDir, 'Room A');
  const second = new RoomStore(secondDir, 'Room B');
  try {
    createAsset(first, 'shared-id');
    createAsset(second, 'shared-id');
    first.recordAssetUploader('shared-id', player.participantId);
    assert.deepEqual(first.snapshot(player).availableAssets?.map((asset) => asset.id), ['shared-id']);
    assert.deepEqual(second.snapshot(player).availableAssets?.map((asset) => asset.id), []);
    assert.deepEqual(first.snapshot({ ...player, participantId: 'different-player' }).availableAssets?.map((asset) => asset.id), []);
  } finally {
    first.close();
    second.close();
    rmSync(firstDir, { recursive: true, force: true });
    rmSync(secondDir, { recursive: true, force: true });
  }
});

test('the next snapshot sees room changes and never reuses the previous result', () =>
  withStore('fresh', async (store) => {
    const first = store.snapshot(player);
    assert.equal(first.activeScene, 'board');
    assert.equal(first.background, 'gray');

    store.setActiveScene('battle');
    store.setBackground('battle', 'black');
    const second = store.snapshot(player);
    assert.equal(second.activeScene, 'battle');
    assert.equal(second.background, 'black');
    // The previously produced payload is a plain value and keeps its own data.
    assert.equal(first.activeScene, 'board');
    assert.equal(first.background, 'gray');

    store.setBackground('battle', 'gray');
    store.setActiveScene('board');
    store.setBackground('board', 'black');
    const third = store.snapshot(player);
    assert.equal(third.activeScene, 'board');
    assert.equal(third.background, 'black');
  }));

test('sendStateToRoom resolves each WebSocket session once and keeps per-recipient state', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-snapshot-ws-'));
  const config = configFor(dataDir);
  const store = new RoomStore(dataDir, config.roomName);
  store.initializeSystem('pbta-2d6', '1.0.0');
  store.createAsset({ id: 'gm-only-art', sha256: 'gm-only', mimeType: 'image/png', originalName: 'gm.png', size: 4, width: 1, height: 1 });
  const app = await buildServer({ config, store, logger: false });
  const sockets: WebSocket[] = [];
  try {
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const { host } = new URL(baseUrl);
    const origin = `http://${host}`;
    const login = async (name: string, role: 'gm' | 'player'): Promise<string> => {
      const response = await app.inject({
        method: 'POST', url: '/api/session', headers: { origin, host },
        payload: role === 'gm'
          ? { name, role, roomCode: config.roomCode, gmPassword: config.gmPassword }
          : { name, role, roomCode: config.roomCode },
      });
      assert.equal(response.statusCode, 200);
      return (response.headers['set-cookie'] as string).split(';')[0]!;
    };
    const connect = async (cookie: string) => {
      const socket = new WebSocket(`ws://${host}/ws`, { headers: { origin, cookie } });
      sockets.push(socket);
      const state = nextMessage(socket, (message) => message.type === 'room:state');
      await new Promise<void>((resolve, reject) => {
        socket.once('open', resolve);
        socket.once('error', reject);
      });
      return { socket, state: await state };
    };

    const gmConnection = await connect(await login('Keeper', 'gm'));
    const playerConnection = await connect(await login('Ichigo', 'player'));
    assert.equal((gmConnection.state.identity as { role: string }).role, 'gm');
    assert.equal((playerConnection.state.identity as { role: string }).role, 'player');
    assert.ok(Array.isArray(gmConnection.state.assets));
    assert.equal(playerConnection.state.assets, undefined);
    assert.ok(Array.isArray(playerConnection.state.availableAssets));

    const originalGetSession = RoomStore.prototype.getSession;
    let sessionLookups = 0;
    RoomStore.prototype.getSession = function (this: RoomStore, sessionId: string) {
      sessionLookups += 1;
      return originalGetSession.call(this, sessionId);
    };
    try {
      sessionLookups = 0;
      const gmState = nextMessage(gmConnection.socket, (message) => message.type === 'room:state' && message.background === 'black', 'gm state');
      const playerState = nextMessage(playerConnection.socket, (message) => message.type === 'room:state' && message.background === 'black', 'player state');
      gmConnection.socket.send(JSON.stringify({ type: 'room:background:set', background: 'black', requestId: 'single-lookup' }));
      const [gmNext, playerNext] = await Promise.all([gmState, playerState]);

      // One lookup validates the incoming command; sendStateToRoom must use one
      // lookup per connected session instead of resolving each session twice.
      assert.equal(sessionLookups, 3);
      assert.equal((gmNext.identity as { role: string }).role, 'gm');
      assert.equal((playerNext.identity as { role: string }).role, 'player');
      assert.ok(Array.isArray(gmNext.assets));
      assert.equal(playerNext.assets, undefined);
      assert.ok(Array.isArray(playerNext.availableAssets));
    } finally {
      RoomStore.prototype.getSession = originalGetSession;
    }
  } finally {
    for (const socket of sockets) socket.close();
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

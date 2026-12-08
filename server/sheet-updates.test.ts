import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { createDefaultBleachWtmV4SheetData } from '../src/modules/system/bleach-wtm/schema-1.3.0.js';
import { buildServer } from './index.js';
import { RoomStore, type Identity } from './store.js';
import { configFor, nextMessage } from './test-helpers.js';
import { executeTokenCommand } from './tokens.js';

interface TestClient {
  socket: WebSocket;
  messages: Record<string, unknown>[];
}

function createClient(socket: WebSocket): TestClient {
  const messages: Record<string, unknown>[] = [];
  socket.on('message', (raw) => {
    messages.push(JSON.parse(raw.toString()) as Record<string, unknown>);
  });
  return { socket, messages };
}

function clearMessages(client: TestClient): void {
  client.messages.length = 0;
}

function roomStates(client: TestClient): Record<string, unknown>[] {
  return client.messages.filter((message) => message.type === 'room:state');
}

function sheetUpdates(client: TestClient): Record<string, unknown>[] {
  return client.messages.filter((message) => message.type === 'sheet:updated');
}

function sheetData(message: Record<string, unknown>): Record<string, unknown> {
  const sheet = message.sheet as Record<string, unknown> | undefined;
  assert.ok(sheet, 'sheet:updated must carry the sheet');
  return sheet.systemData as Record<string, unknown>;
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`${label} timeout`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function connect(host: string, origin: string, cookie: string): Promise<TestClient> {
  const socket = new WebSocket(`ws://${host}/ws`, { headers: { origin, cookie } });
  const client = createClient(socket);
  const initialState = nextMessage(socket, (message) => message.type === 'room:state', 'initial room state');
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  await initialState;
  return client;
}

async function login(
  app: Awaited<ReturnType<typeof buildServer>>,
  host: string,
  origin: string,
  name: string,
  role: 'gm' | 'player',
  config: ReturnType<typeof configFor>,
): Promise<{ cookie: string; participantId: string }> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/session',
    headers: { origin, host },
    payload: { name, role, roomCode: config.roomCode, gmPassword: role === 'gm' ? config.gmPassword : undefined },
  });
  assert.equal(response.statusCode, 200);
  return {
    cookie: (response.headers['set-cookie'] as string).split(';')[0]!,
    participantId: response.json().identity.participantId as string,
  };
}

function sendCommand(client: TestClient, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const requestId = String(payload.requestId);
  const acknowledgement = nextMessage(
    client.socket,
    (message) => message.type === 'command:result' && message.requestId === requestId,
    `ack ${requestId}`,
  );
  client.socket.send(JSON.stringify(payload));
  return acknowledgement;
}

test('sheet commands broadcast incremental updates to the actor and the room without a full snapshot', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-sheet-updates-'));
  const config = configFor(dataDir);
  const store = new RoomStore(dataDir, config.roomName);
  store.initializeSystem('bleach-wtm', '1.3.0');
  const app = await buildServer({ config, store, logger: false });
  const openSockets: WebSocket[] = [];
  try {
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const { host } = new URL(baseUrl);
    const origin = `http://${host}`;
    const gm = await login(app, host, origin, 'Keeper', 'gm', config);
    const player = await login(app, host, origin, 'Ari', 'player', config);
    const gmClient = await connect(host, origin, gm.cookie);
    const playerClient = await connect(host, origin, player.cookie);
    openSockets.push(gmClient.socket, playerClient.socket);
    // Connecting the second socket broadcasts a fresh state to both clients.
    // Let it settle before we start counting messages.
    await waitFor(() => roomStates(gmClient).length >= 2 && roomStates(playerClient).length >= 1, 'initial broadcasts');
    clearMessages(gmClient);
    clearMessages(playerClient);

    const createdState = nextMessage(playerClient.socket, (message) => message.type === 'room:state', 'created sheet state');
    const createdForGm = nextMessage(gmClient.socket, (message) => message.type === 'room:state', 'created sheet state for GM');
    const created = await sendCommand(playerClient, { type: 'sheet:create', characterName: 'Ichigo', requestId: 'create' });
    assert.equal(created.ok, true);
    await Promise.all([createdState, createdForGm]);
    const board = await app.inject({ method: 'GET', url: '/api/board', headers: { cookie: gm.cookie, origin, host } });
    assert.equal(board.statusCode, 200);
    const sheet = (board.json().sheets as Array<{ id: string; characterName: string }>).find((entry) => entry.characterName === 'Ichigo');
    assert.ok(sheet, 'the created sheet must be present in the room snapshot');

    clearMessages(gmClient);
    clearMessages(playerClient);

    const firstUpdateForActor = nextMessage(playerClient.socket, (message) => message.type === 'sheet:updated', 'first incremental update');
    const firstUpdateForGm = nextMessage(gmClient.socket, (message) => message.type === 'sheet:updated', 'first incremental update for GM');
    const firstAck = await sendCommand(playerClient, {
      type: 'sheet:bleach:resource:set', sheetId: sheet.id, hp: 5, requestId: 'hp-1',
    });
    assert.equal(firstAck.ok, true);
    const [actorFirst, gmFirst] = await Promise.all([firstUpdateForActor, firstUpdateForGm]);
    assert.equal((sheetData(actorFirst).resources as { hp: number }).hp, 5);
    assert.equal((sheetData(gmFirst).resources as { hp: number }).hp, 5);
    assert.equal(actorFirst.roomId, 'default');
    assert.equal(gmFirst.roomId, 'default');

    // Rapid clicks: both changes must reach the room in order and the final
    // value must be the last accepted one.
    const secondUpdateForActor = nextMessage(playerClient.socket, (message) => message.type === 'sheet:updated', 'second incremental update');
    const secondUpdateForGm = nextMessage(gmClient.socket, (message) => message.type === 'sheet:updated', 'second incremental update for GM');
    const secondAck = await sendCommand(playerClient, {
      type: 'sheet:bleach:resource:set', sheetId: sheet.id, hp: 6, requestId: 'hp-2',
    });
    assert.equal(secondAck.ok, true);
    const [actorSecond, gmSecond] = await Promise.all([secondUpdateForActor, secondUpdateForGm]);
    assert.equal((sheetData(actorSecond).resources as { hp: number }).hp, 6);
    assert.equal((sheetData(gmSecond).resources as { hp: number }).hp, 6);

    assert.equal(sheetUpdates(playerClient).length, 2);
    assert.equal(sheetUpdates(gmClient).length, 2);
    assert.equal(roomStates(playerClient).length, 0, 'incremental updates must not resend the whole room state');
    assert.equal(roomStates(gmClient).length, 0, 'incremental updates must not resend the whole room state');

    // A rejected command must not leak a partial update to the room.
    const updatesBeforeRejection = sheetUpdates(playerClient).length;
    const rejected = await sendCommand(playerClient, {
      type: 'sheet:bleach:resource:set', sheetId: sheet.id, hp: 'not-a-number', requestId: 'hp-bad',
    });
    assert.equal(rejected.ok, false);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(sheetUpdates(playerClient).length, updatesBeforeRejection);
    assert.equal(sheetUpdates(gmClient).length, updatesBeforeRejection);

    // The server remains authoritative: a fresh HTTP read agrees with the
    // broadcast value.
    const authoritative = await app.inject({ method: 'GET', url: `/api/sheets/${sheet.id}`, headers: { cookie: gm.cookie, origin, host } });
    assert.equal(authoritative.statusCode, 200);
    assert.equal(((authoritative.json().sheet.systemData as { resources: { hp: number } }).resources).hp, 6);
  } finally {
    for (const socket of openSockets) socket.close();
    await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('incremental NPC sheet updates keep the GM projection full and the player projection restricted', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-sheet-updates-npc-'));
  const config = configFor(dataDir);
  const store = new RoomStore(dataDir, config.roomName);
  store.initializeSystem('bleach-wtm', '1.3.0');
  const directGm: Identity = { participantId: 'direct-gm', name: 'Direct Keeper', role: 'gm' };
  let app: Awaited<ReturnType<typeof buildServer>> | undefined;
  const openSockets: WebSocket[] = [];
  try {
    store.createAsset({ id: 'npc-art', sha256: 'npc-art-hash', mimeType: 'image/png', originalName: 'npc.png', size: 64, width: 8, height: 8 });
    const token = await executeTokenCommand(store, directGm, { type: 'token:create', name: 'Hollow', assetId: 'npc-art' }) as { tokenId: string; sheetId: string };
    await executeTokenCommand(store, directGm, { type: 'token:visibility:set', tokenId: token.tokenId, visibleToPlayers: true });
    const data = createDefaultBleachWtmV4SheetData();
    data.resources = { ...data.resources, hp: 10, reiatsu: 10 };
    data.attributes = { ...data.attributes, strength: 4 };
    data.abilities = [{ id: 'secret', name: 'Секретный приём', description: 'Скрыто', imageAssetId: null, catalogPresetId: null, tier: null, orderIndex: 0, mechanicId: null }];
    store.updateSheet(token.sheetId, { systemData: data });
    const layer = store.getLayers('board').find((entry) => entry.audience === 'all-players' && entry.visible);
    assert.ok(layer, 'the room must have a visible player layer');
    await executeTokenCommand(store, directGm, { type: 'token:place', tokenId: token.tokenId, layerId: layer.id, x: 10, y: 10, size: 64 });

    app = await buildServer({ config, store, logger: false });
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const { host } = new URL(baseUrl);
    const origin = `http://${host}`;
    const gm = await login(app, host, origin, 'Keeper', 'gm', config);
    const player = await login(app, host, origin, 'Ari', 'player', config);
    const gmClient = await connect(host, origin, gm.cookie);
    const playerClient = await connect(host, origin, player.cookie);
    openSockets.push(gmClient.socket, playerClient.socket);
    await waitFor(() => roomStates(gmClient).length >= 2 && roomStates(playerClient).length >= 1, 'initial broadcasts');

    clearMessages(gmClient);
    clearMessages(playerClient);

    const gmUpdate = nextMessage(gmClient.socket, (message) => message.type === 'sheet:updated', 'GM NPC update');
    const playerUpdate = nextMessage(playerClient.socket, (message) => message.type === 'sheet:updated', 'player NPC update');
    const ack = await sendCommand(gmClient, {
      type: 'sheet:bleach:resource:set', sheetId: token.sheetId, hp: 4, requestId: 'npc-hp',
    });
    assert.equal(ack.ok, true);
    const [gmMessage, playerMessage] = await Promise.all([gmUpdate, playerUpdate]);

    const gmData = sheetData(gmMessage);
    assert.equal((gmData.resources as { hp: number }).hp, 4);
    assert.equal(gmData.viewer, undefined, 'the GM keeps the full sheet');
    assert.equal((gmData.abilities as unknown[]).length, 1);

    const playerData = sheetData(playerMessage);
    assert.equal((playerData.resources as { hp: number }).hp, 4);
    assert.deepEqual(playerData.viewer, {
      restricted: true,
      maxHp: (playerData.viewer as { maxHp: number }).maxHp,
      maxReiatsu: (playerData.viewer as { maxReiatsu: number }).maxReiatsu,
      speed: (playerData.viewer as { speed: number }).speed,
    });
    assert.equal((playerData.abilities as unknown[]).length, 0, 'players must not receive hidden NPC abilities');
    assert.equal((playerData.attributes as { strength: number }).strength, 0, 'players must not receive hidden NPC attributes');

    assert.equal(roomStates(gmClient).length, 0);
    assert.equal(roomStates(playerClient).length, 0);
  } finally {
    for (const socket of openSockets) socket.close();
    if (app) await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('images:set updates the linked token and placements for every participant without a full room state', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-sheet-image-sync-'));
  const config = configFor(dataDir);
  const store = new RoomStore(dataDir, config.roomName);
  store.initializeSystem('bleach-wtm', '1.3.0');
  const directGm: Identity = { participantId: 'direct-gm', name: 'Direct Keeper', role: 'gm' };
  let app: Awaited<ReturnType<typeof buildServer>> | undefined;
  const openSockets: WebSocket[] = [];
  try {
    store.createAsset({ id: 'art-old', sha256: 'hash-old', mimeType: 'image/png', originalName: 'old.png', size: 64, width: 8, height: 8 });
    store.createAsset({ id: 'art-new', sha256: 'hash-new', mimeType: 'image/png', originalName: 'new.png', size: 64, width: 8, height: 8 });
    const token = await executeTokenCommand(store, directGm, { type: 'token:create', name: 'Hollow', assetId: 'art-old' }) as { tokenId: string; sheetId: string };
    await executeTokenCommand(store, directGm, { type: 'token:visibility:set', tokenId: token.tokenId, visibleToPlayers: true });
    const layer = store.getLayers('board').find((entry) => entry.audience === 'all-players' && entry.visible);
    assert.ok(layer, 'the room must have a visible player layer');
    await executeTokenCommand(store, directGm, { type: 'token:place', tokenId: token.tokenId, layerId: layer.id, x: 10, y: 10, size: 64 });

    app = await buildServer({ config, store, logger: false });
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const { host } = new URL(baseUrl);
    const origin = `http://${host}`;
    const gm = await login(app, host, origin, 'Keeper', 'gm', config);
    const player = await login(app, host, origin, 'Ari', 'player', config);
    const gmClient = await connect(host, origin, gm.cookie);
    const playerClient = await connect(host, origin, player.cookie);
    openSockets.push(gmClient.socket, playerClient.socket);
    await waitFor(() => roomStates(gmClient).length >= 2 && roomStates(playerClient).length >= 1, 'initial broadcasts');

    clearMessages(gmClient);
    clearMessages(playerClient);

    const gmUpdate = nextMessage(gmClient.socket, (message) => message.type === 'sheet:updated', 'GM image update');
    const playerUpdate = nextMessage(playerClient.socket, (message) => message.type === 'sheet:updated', 'player image update');
    const ack = await sendCommand(gmClient, {
      type: 'sheet:bleach:images:set',
      sheetId: token.sheetId,
      assetIds: ['art-old', 'art-new'],
      selectedAssetId: 'art-new',
      requestId: 'images-set',
    });
    assert.equal(ack.ok, true);
    const [gmMessage, playerMessage] = await Promise.all([gmUpdate, playerUpdate]);

    assert.equal((gmMessage.sheet as { portraitAssetId: string | null }).portraitAssetId, 'art-new');
    const playerSheet = playerMessage.sheet as { portraitAssetId: string | null; systemData: { viewer?: { restricted?: boolean } } };
    assert.equal(playerSheet.portraitAssetId, 'art-new');
    assert.equal(playerSheet.systemData.viewer?.restricted, true, 'players still receive only the restricted NPC projection');

    const gmBoard = await app.inject({ method: 'GET', url: '/api/board', headers: { cookie: gm.cookie, origin, host } });
    const gmSnapshot = gmBoard.json() as {
      tokens: Array<{ sheetId: string; assetId: string }>;
      boardTokens: Array<{ tokenId: string | null; assetId: string | null }>;
    };
    assert.equal(gmSnapshot.tokens.find((entry) => entry.sheetId === token.sheetId)?.assetId, 'art-new');
    assert.equal(gmSnapshot.boardTokens.find((entry) => entry.tokenId === token.tokenId)?.assetId, 'art-new');

    const playerBoard = await app.inject({ method: 'GET', url: '/api/board', headers: { cookie: player.cookie, origin, host } });
    const playerSnapshot = playerBoard.json() as {
      tokens: Array<{ sheetId: string; assetId: string }>;
      boardTokens: Array<{ tokenId: string | null; assetId: string | null }>;
    };
    assert.equal(playerSnapshot.tokens.find((entry) => entry.sheetId === token.sheetId)?.assetId, 'art-new');
    assert.equal(playerSnapshot.boardTokens.find((entry) => entry.tokenId === token.tokenId)?.assetId, 'art-new');

    assert.equal(roomStates(gmClient).length, 0, 'the incremental image update must not resend the room state');
    assert.equal(roomStates(playerClient).length, 0, 'the incremental image update must not resend the room state');
  } finally {
    for (const socket of openSockets) socket.close();
    if (app) await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { buildServer } from './index.js';
import { executeSheetCommand } from './sheets.js';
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

interface RawSheetData {
  profile: { currentAp: number; approval: number };
  abilities: Array<{ id: string; name: string; used: boolean; hidden?: boolean }>;
  bodyParts: Record<string, Array<{ id: string; destroyed: boolean; hidden?: boolean }>>;
}

test('Nechronica sheet commands broadcast incremental updates, keep rapid changes and reject atomically', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-nechronica-sync-'));
  const config = configFor(dataDir);
  const store = new RoomStore(dataDir, config.roomName);
  store.initializeSystem('nechronica', '1.3.0');
  const app = await buildServer({ config, store, logger: false });
  const openSockets: WebSocket[] = [];
  try {
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const { host } = new URL(baseUrl);
    const origin = `http://${host}`;
    const gm = await login(app, host, origin, 'Keeper', 'gm', config);
    const player = await login(app, host, origin, 'Ari', 'player', config);
    const playerIdentity: Identity = { participantId: player.participantId, name: 'Ari', role: 'player' };

    await executeSheetCommand(store, playerIdentity, { type: 'sheet:create', characterName: 'Doll' });
    const sheet = store.getSheets().find((entry) => entry.characterName === 'Doll');
    assert.ok(sheet);
    await executeSheetCommand(store, playerIdentity, {
      type: 'sheet:nechronica:create', sheetId: sheet.id, collection: 'abilities', item: { name: 'Slash' },
    });
    await executeSheetCommand(store, playerIdentity, {
      type: 'sheet:nechronica:create', sheetId: sheet.id, collection: 'body', zone: 'head', item: { name: 'Eye' },
    });
    const data = store.getSheet(sheet.id)!.systemData as RawSheetData;
    const abilityId = data.abilities[0]!.id;
    const partId = data.bodyParts.head![0]!.id;

    const gmClient = await connect(host, origin, gm.cookie);
    const playerClient = await connect(host, origin, player.cookie);
    openSockets.push(gmClient.socket, playerClient.socket);
    await waitFor(() => roomStates(gmClient).length >= 2 && roomStates(playerClient).length >= 1, 'initial broadcasts');
    clearMessages(gmClient);
    clearMessages(playerClient);

    const expectUpdate = async (
      client: TestClient,
      payload: Record<string, unknown>,
      expected: (data: Record<string, unknown>) => void,
    ): Promise<void> => {
      const actorUpdate = nextMessage(client.socket, (message) => message.type === 'sheet:updated', `${String(payload.requestId)} actor update`);
      const gmUpdate = nextMessage(gmClient.socket, (message) => message.type === 'sheet:updated', `${String(payload.requestId)} GM update`);
      const ack = await sendCommand(client, payload);
      assert.equal(ack.ok, true, `${String(payload.requestId)} must succeed`);
      const [actorMessage, gmMessage] = await Promise.all([actorUpdate, gmUpdate]);
      expected(sheetData(actorMessage));
      expected(sheetData(gmMessage));
    };

    await expectUpdate(playerClient, {
      type: 'sheet:nechronica:used', sheetId: sheet.id, collection: 'abilities', id: abilityId, used: true, requestId: 'used-1',
    }, (next) => {
      assert.equal((next.abilities as RawSheetData['abilities'])[0]?.used, true);
    });

    await expectUpdate(playerClient, {
      type: 'sheet:nechronica:destroyed', sheetId: sheet.id, zone: 'head', id: partId, destroyed: true, requestId: 'destroyed-1',
    }, (next) => {
      assert.equal((next.bodyParts as RawSheetData['bodyParts']).head![0]?.destroyed, true);
    });

    await expectUpdate(playerClient, {
      type: 'sheet:nechronica:ap', sheetId: sheet.id, currentAp: 3, requestId: 'ap-1',
    }, (next) => {
      assert.equal((next.profile as RawSheetData['profile']).currentAp, 3);
    });

    await expectUpdate(playerClient, {
      type: 'sheet:nechronica:update', sheetId: sheet.id, collection: 'abilities', id: abilityId, changes: { name: 'Slash+' }, requestId: 'update-1',
    }, (next) => {
      assert.equal((next.abilities as RawSheetData['abilities'])[0]?.name, 'Slash+');
    });

    await expectUpdate(playerClient, {
      type: 'sheet:nechronica:profile', sheetId: sheet.id, approval: 7, requestId: 'profile-1',
    }, (next) => {
      assert.equal((next.profile as RawSheetData['profile']).approval, 7);
    });

    // Rapid series of toggles: every accepted command is broadcast in order
    // and the final authoritative value is the last requested one.
    for (let index = 0; index < 6; index += 1) {
      await expectUpdate(playerClient, {
        type: 'sheet:nechronica:used', sheetId: sheet.id, collection: 'abilities', id: abilityId,
        used: index % 2 === 0, requestId: `rapid-${index}`,
      }, (next) => {
        assert.equal((next.abilities as RawSheetData['abilities'])[0]?.used, index % 2 === 0);
      });
    }

    // A rejected command must not leak a partial update to the room.
    const updatesBeforeRejection = sheetUpdates(playerClient).length;
    const rejected = await sendCommand(playerClient, {
      type: 'sheet:nechronica:used', sheetId: sheet.id, collection: 'abilities', id: abilityId,
      used: 'not-a-boolean', requestId: 'used-bad',
    });
    assert.equal(rejected.ok, false);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(sheetUpdates(playerClient).length, updatesBeforeRejection);
    assert.equal(sheetUpdates(gmClient).length, updatesBeforeRejection);

    assert.equal(roomStates(playerClient).length, 0, 'incremental updates must not resend the whole room state');
    assert.equal(roomStates(gmClient).length, 0, 'incremental updates must not resend the whole room state');

    const authoritative = await app.inject({ method: 'GET', url: `/api/sheets/${sheet.id}`, headers: { cookie: gm.cookie, origin, host } });
    assert.equal(authoritative.statusCode, 200);
    const saved = authoritative.json().sheet.systemData as RawSheetData;
    assert.equal(saved.abilities[0]?.used, false, 'the last accepted rapid click is persisted');
    assert.equal(saved.abilities[0]?.name, 'Slash+');
    assert.equal(saved.profile.currentAp, 3);
    assert.equal(saved.profile.approval, 7);
  } finally {
    for (const socket of openSockets) socket.close();
    await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('incremental Nechronica token updates reveal the affected entry to players without a full snapshot', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-nechronica-token-sync-'));
  const config = configFor(dataDir);
  const store = new RoomStore(dataDir, config.roomName);
  store.initializeSystem('nechronica', '1.3.0');
  const directGm: Identity = { participantId: 'direct-gm', name: 'Direct Keeper', role: 'gm' };
  const app = await buildServer({ config, store, logger: false });
  const openSockets: WebSocket[] = [];
  try {
    store.createAsset({ id: 'art', sha256: 'art-hash', mimeType: 'image/png', originalName: 'art.png', size: 4, width: 8, height: 8 });
    const token = await executeTokenCommand(store, directGm, { type: 'token:create', name: 'Bone Doll', assetId: 'art' }) as { tokenId: string; sheetId: string };
    await executeTokenCommand(store, directGm, { type: 'token:visibility:set', tokenId: token.tokenId, visibleToPlayers: true });
    const layer = store.getLayers('board').find((entry) => entry.audience === 'all-players' && entry.visible);
    assert.ok(layer);
    await executeTokenCommand(store, directGm, { type: 'token:place', tokenId: token.tokenId, layerId: layer.id, x: 10, y: 20, size: 64 });
    await executeSheetCommand(store, directGm, {
      type: 'sheet:nechronica:create', sheetId: token.sheetId, collection: 'abilities', item: { name: 'Claw' },
    });
    const abilityId = (store.getSheet(token.sheetId)!.systemData as RawSheetData).abilities[0]!.id;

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

    const gmUpdate = nextMessage(gmClient.socket, (message) => message.type === 'sheet:updated', 'GM token update');
    const playerUpdate = nextMessage(playerClient.socket, (message) => message.type === 'sheet:updated', 'player token update');
    const ack = await sendCommand(gmClient, {
      type: 'sheet:nechronica:used', sheetId: token.sheetId, collection: 'abilities', id: abilityId, used: true, requestId: 'npc-used',
    });
    assert.equal(ack.ok, true);
    const [gmMessage, playerMessage] = await Promise.all([gmUpdate, playerUpdate]);

    const gmAbility = (sheetData(gmMessage).abilities as RawSheetData['abilities'])[0];
    assert.equal(gmAbility?.name, 'Claw');
    assert.equal(gmAbility?.hidden, false);
    const playerAbility = (sheetData(playerMessage).abilities as RawSheetData['abilities'])[0];
    assert.equal(playerAbility?.name, 'Claw', 'players receive the revealed entry in the incremental frame');
    assert.equal(playerAbility?.hidden, false);
    assert.equal(roomStates(gmClient).length, 0);
    assert.equal(roomStates(playerClient).length, 0);
  } finally {
    for (const socket of openSockets) socket.close();
    await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

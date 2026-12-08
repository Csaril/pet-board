import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { sessionDigest } from './auth.js';
import {
  createDefaultBleachWtmV4SheetData,
  defaultBleachWtmV4Characteristics,
} from '../src/modules/system/bleach-wtm/schema-1.3.0.js';
import { buildServer } from './index.js';
import { RoomStore } from './store.js';
import { nextMessage, configFor } from './test-helpers.js';
import { clearSystemServerCacheForTests, loadedSystemKeys } from './system-registry.js';

interface TestClient {
  socket: WebSocket;
}

async function connect(host: string, origin: string, cookie: string): Promise<TestClient> {
  const socket = new WebSocket(`ws://${host}/ws`, { headers: { origin, cookie } });
  const initialState = nextMessage(socket, (message) => message.type === 'room:state', 'initial room state');
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  await initialState;
  return { socket };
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

test('concurrent edits to different sheet fields survive a cold server module load', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-concurrent-sheet-'));
  const config = configFor(dataDir);
  const store = new RoomStore(dataDir, config.roomName);
  store.initializeSystem('bleach-wtm', '1.3.0');
  const openSockets: WebSocket[] = [];
  let app: Awaited<ReturnType<typeof buildServer>> | undefined;
  try {
    store.createSheet({
      id: 'sheet-cold',
      creatorId: 'gm-direct',
      creatorName: 'Direct Keeper',
      assignedPlayerId: null,
      assignedPlayerName: null,
      systemId: 'bleach-wtm',
      systemVersion: '1.3.0',
      schemaVersion: 4,
      characterName: 'Cold start',
      portraitAssetId: null,
      characteristics: defaultBleachWtmV4Characteristics(),
      fate: 0,
      systemData: createDefaultBleachWtmV4SheetData(),
    });

    // Force the next command to perform a real dynamic import, so the module
    // load is a genuine suspension point between reading and saving the sheet.
    clearSystemServerCacheForTests();
    assert.deepEqual(loadedSystemKeys(), [], 'the server module registry must start cold');

    app = await buildServer({ config, store, logger: false });
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const { host } = new URL(baseUrl);
    const origin = `http://${host}`;

    // Create the session directly. A real `POST /api/session` login would call
    // `prepareRoomSystem` and preload the system module, hiding the cold-start
    // window this test depends on.
    const token = randomBytes(32).toString('base64url');
    assert.equal(
      store.createSession(sessionDigest(token), { name: 'Keeper', role: 'gm' }, Date.now() + 24 * 60 * 60 * 1000),
      true,
    );
    const cookie = `tb_session=${token}`;
    const client = await connect(host, origin, cookie);
    openSockets.push(client.socket);

    assert.deepEqual(loadedSystemKeys(), [], 'connecting must not preload the system module');

    // All three commands are sent before any of them can finish loading the
    // module. Without the read-after-load fix they read the same sheet and the
    // last write drops the other two changes.
    const acknowledgements = await Promise.all([
      sendCommand(client, { type: 'sheet:bleach:resource:set', sheetId: 'sheet-cold', hp: 4, requestId: 'hp' }),
      sendCommand(client, { type: 'sheet:bleach:resource:set', sheetId: 'sheet-cold', reiatsu: 3, requestId: 'reiatsu' }),
      sendCommand(client, { type: 'sheet:bleach:stats:update', sheetId: 'sheet-cold', reiryokuLevel: 2, requestId: 'reiryoku' }),
    ]);
    for (const acknowledgement of acknowledgements) assert.equal(acknowledgement.ok, true);

    assert.ok(loadedSystemKeys().includes('bleach-wtm@1.3.0'), 'the commands must have loaded the module');

    const response = await app.inject({
      method: 'GET',
      url: '/api/sheets/sheet-cold',
      headers: { cookie, origin, host },
    });
    assert.equal(response.statusCode, 200);
    const data = response.json().sheet.systemData as {
      resources: { hp: number; reiatsu: number };
      reiryokuLevel: number;
    };
    assert.equal(data.resources.hp, 4, 'the HP change must survive concurrent edits');
    assert.equal(data.resources.reiatsu, 3, 'the Reiatsu change must survive concurrent edits');
    assert.equal(data.reiryokuLevel, 2, 'the Reiryoku change must survive concurrent edits');
  } finally {
    for (const socket of openSockets) socket.close();
    if (app) await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

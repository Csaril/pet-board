import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { buildServer } from './index.js';
import { RoomCatalog } from './catalog.js';
import { createRoom } from './room-admin.js';
import { RoomManager } from './room-manager.js';
import { configFor, nextMessage } from './test-helpers.js';

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`${label} timeout`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('a room closes its database when the last socket leaves and restores state on reconnect', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-inactive-room-'));
  RoomCatalog.initialize(dataDir).close();
  const created = await createRoom({
    dataDir,
    name: 'Idle Campaign',
    systemId: 'bleach-wtm',
    gmPassword: 'inactive-room-password',
  });
  const catalog = RoomCatalog.open(dataDir);
  const manager = new RoomManager({ dataDir, catalog, maxOpenRooms: 2 });
  const config = configFor(dataDir, { roomName: '', roomCode: '', gmPassword: '', maxOpenRooms: 2 });
  const app = await buildServer({ config, roomManager: manager, logger: false });
  let socket: WebSocket | undefined;
  try {
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const { host } = new URL(baseUrl);
    const origin = `http://${host}`;
    assert.equal(manager.openRoomCount, 0, 'no room database is opened at server start');

    const login = await app.inject({
      method: 'POST',
      url: '/api/session',
      headers: { origin, host },
      payload: { name: 'Keeper', role: 'gm', roomCode: created.code, gmPassword: 'inactive-room-password' },
    });
    assert.equal(login.statusCode, 200, login.body);
    const cookie = (login.headers['set-cookie'] as string).split(';')[0]!;

    socket = new WebSocket(`ws://${host}/ws?roomId=${encodeURIComponent(created.room.id)}`, { headers: { origin, cookie } });
    const initialState = nextMessage(socket, (message) => message.type === 'room:state', 'initial room state');
    await new Promise<void>((resolve, reject) => { socket!.once('open', resolve); socket!.once('error', reject); });
    await initialState;
    assert.equal(manager.openRoomCount, 1);
    assert.equal(manager.leasedRoomCount, 1);

    const acknowledgement = nextMessage(socket, (message) => message.type === 'command:result', 'background acknowledgement');
    socket.send(JSON.stringify({ type: 'room:background:set', background: 'black', requestId: 'bg' }));
    assert.equal((await acknowledgement).ok, true);

    socket.close();
    await waitFor(() => manager.openRoomCount === 0, 'room database close');
    assert.equal(manager.leasedRoomCount, 0);
    // Staying closed proves that an empty room does not schedule background
    // database work.
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(manager.openRoomCount, 0);

    const restored = await app.inject({
      method: 'GET',
      url: `/api/board?roomId=${encodeURIComponent(created.room.id)}`,
      headers: { cookie, origin, host },
    });
    assert.equal(restored.statusCode, 200);
    assert.equal(restored.json().background, 'black', 'the room restores persisted state from disk');
    assert.equal(manager.openRoomCount, 1);
  } finally {
    if (socket && socket.readyState === 1) socket.close();
    await app.close();
    manager.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

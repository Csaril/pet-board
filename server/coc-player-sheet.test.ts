import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { parseCoc7thSheetData } from '../src/modules/system/coc-7th/schema.js';
import { executeSheetCommand } from './sheets.js';
import { executeTokenCommand } from './tokens.js';
import { RoomStore, type Identity } from './store.js';
import { buildServer } from './index.js';
import { configFor, nextMessage } from './test-helpers.js';

const GM: Identity = { participantId: 'gm-1', name: 'Keeper', role: 'gm' };
const PLAYER: Identity = { participantId: 'player-1', name: 'Ari', role: 'player' };
const OTHER: Identity = { participantId: 'player-2', name: 'Bo', role: 'player' };

function tempDir(label: string): string {
  return mkdtempSync(join(tmpdir(), `tabletop-coc-player-${label}-`));
}

function withStore(
  label: string,
  run: (store: RoomStore) => void | Promise<void>,
  systemId = 'coc-7th',
): Promise<void> {
  return (async () => {
    const dataDir = tempDir(label);
    const store = new RoomStore(dataDir, 'Campaign');
    try {
      store.initializeSystem(systemId, '1.0.0');
      store.createSession('gm-session', { name: GM.name, role: 'gm' }, Date.now() + 60_000);
      store.createSession('player-session', { name: PLAYER.name, role: 'player' }, Date.now() + 60_000);
      store.createSession('other-session', { name: OTHER.name, role: 'player' }, Date.now() + 60_000);
      await run(store);
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  })();
}

async function createSheet(store: RoomStore, characterName: string): Promise<string> {
  const before = new Set(store.getSheets().map((sheet) => sheet.id));
  await executeSheetCommand(store, GM, { type: 'sheet:create', characterName });
  const created = store.getSheets().find((sheet) => !before.has(sheet.id));
  assert.ok(created, 'sheet:create must persist a sheet');
  return created.id;
}

async function assignSheet(store: RoomStore, sheetId: string, playerId: string | null): Promise<void> {
  await executeSheetCommand(store, GM, { type: 'sheet:assign', id: sheetId, playerId });
}

function characterIds(sheets: Array<{ id: string; kind: string }>): string[] {
  return sheets.filter((sheet) => sheet.kind === 'character').map((sheet) => sheet.id).sort();
}

/* ---------- Server projection ---------- */

test('CoC-7th players receive only their own assigned character sheet', () => withStore('projection', async (store) => {
  const player = store.getSession('player-session')!;
  const other = store.getSession('other-session')!;
  const first = await createSheet(store, 'Инспектор');
  const second = await createSheet(store, 'Детектив');
  const unassigned = await createSheet(store, 'Культист');
  await assignSheet(store, first, player.participantId);
  await assignSheet(store, second, other.participantId);

  assert.deepEqual(characterIds(store.getSheetsFor(player)), [first]);
  assert.deepEqual(characterIds(store.getSheetsFor(other)), [second]);
  assert.deepEqual(
    characterIds(store.getSheetsFor(GM)),
    [first, second, unassigned].sort(),
    'the GM keeps access to every sheet, including unassigned ones',
  );

  assert.equal(store.getSheetFor(first, player)?.id, first);
  assert.equal(store.getSheetFor(second, player), undefined, 'another player sheet must not be readable');
  assert.equal(store.getSheetForViewer(second, player), undefined);
  assert.equal(store.getSheetFor(unassigned, player), undefined);
  assert.equal(store.getSheetFor(second, GM)?.id, second, 'the GM still reads any sheet');

  // Unassignment returns the player to the empty state.
  await assignSheet(store, first, null);
  assert.deepEqual(characterIds(store.getSheetsFor(player)), []);
  assert.equal(store.getSheetFor(first, player), undefined);

  // A different sheet can then be assigned and read.
  await assignSheet(store, second, player.participantId);
  assert.deepEqual(characterIds(store.getSheetsFor(player)), [second]);
  assert.equal(store.getSheetFor(second, player)?.id, second);
  assert.deepEqual(characterIds(store.getSheetsFor(other)), [], 'reassignment removes the previous owner');

  // Reassignment to the other player moves the sidebar content again.
  await assignSheet(store, second, other.participantId);
  assert.deepEqual(characterIds(store.getSheetsFor(player)), []);
  assert.deepEqual(characterIds(store.getSheetsFor(other)), [second]);
}));

test('other systems keep their existing player projection', () => withStore('pbta-projection', async (store) => {
  const player = store.getSession('player-session')!;
  const other = store.getSession('other-session')!;
  const first = await createSheet(store, 'Первый');
  const second = await createSheet(store, 'Второй');
  await assignSheet(store, first, player.participantId);
  await assignSheet(store, second, other.participantId);

  // PbtA is deliberately unchanged: players may still read every assigned
  // character sheet in the room.
  assert.deepEqual(characterIds(store.getSheetsFor(player)), [first, second].sort());
  assert.equal(store.getSheetFor(second, player)?.id, second);
}, 'pbta-2d6'));

test('a visible placement never leaks another player character sheet to a CoC player', () => withStore('token-leak', async (store) => {
  const player = store.getSession('player-session')!;
  const other = store.getSession('other-session')!;
  const own = await createSheet(store, 'Мой персонаж');
  const foreign = await createSheet(store, 'Чужой персонаж');
  await assignSheet(store, own, player.participantId);
  await assignSheet(store, foreign, other.participantId);
  store.createAsset({
    id: 'portrait', sha256: 'hash-portrait', mimeType: 'image/png', originalName: 'portrait.png',
    size: 4, width: 100, height: 100,
  });
  store.updateSheet(foreign, { portraitAssetId: 'portrait' });
  await executeTokenCommand(store, other, { type: 'sheet:token:place', sheetId: foreign });

  // The placement is visible on a shared layer, but the character sheet still
  // belongs to another player and must not enter the CoC projection.
  assert.deepEqual(characterIds(store.getSheetsFor(player)), [own]);
  assert.equal(store.getSheetFor(foreign, player), undefined);
  assert.equal(store.getSheetForViewer(foreign, player), undefined);
  assert.equal(store.getSheetFor(foreign, other)?.id, foreign, 'the owner keeps access through the placement');
}));

/* ---------- HTTP access ---------- */

test('CoC-7th direct HTTP sheet access is restricted to the player assignment', async () => {
  const dataDir = tempDir('http');
  const config = configFor(dataDir, { roomName: 'CoC Campaign' });
  const store = new RoomStore(dataDir, config.roomName);
  store.initializeSystem('coc-7th', '1.0.0');
  store.createSession('setup-player', { name: PLAYER.name, role: 'player' }, Date.now() + 60_000);
  store.createSession('setup-other', { name: OTHER.name, role: 'player' }, Date.now() + 60_000);
  const player = store.getSession('setup-player')!;
  const other = store.getSession('setup-other')!;
  const own = await createSheet(store, 'Инспектор');
  const foreign = await createSheet(store, 'Детектив');
  await assignSheet(store, own, player.participantId);
  await assignSheet(store, foreign, other.participantId);
  const app = await buildServer({ config, store, logger: false });
  try {
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const { host } = new URL(baseUrl);
    const origin = `http://${host}`;
    const login = async (name: string, role: 'gm' | 'player') => {
      const response = await app.inject({
        method: 'POST', url: '/api/session', headers: { origin, host },
        payload: { name, role, roomCode: config.roomCode, gmPassword: role === 'gm' ? config.gmPassword : undefined },
      });
      assert.equal(response.statusCode, 200);
      return (response.headers['set-cookie'] as string).split(';')[0]!;
    };
    const get = (cookie: string, url: string) => app.inject({
      method: 'GET', url, headers: { origin, host, cookie },
    });

    const playerCookie = await login('Ari', 'player');
    const gmCookie = await login('Keeper', 'gm');

    const playerList = await get(playerCookie, '/api/sheets');
    assert.equal(playerList.statusCode, 200);
    assert.deepEqual(
      characterIds((playerList.json() as { sheets: Array<{ id: string; kind: string }> }).sheets),
      [own],
    );

    const gmList = await get(gmCookie, '/api/sheets');
    assert.equal(gmList.statusCode, 200);
    assert.deepEqual(
      characterIds((gmList.json() as { sheets: Array<{ id: string; kind: string }> }).sheets),
      [own, foreign].sort(),
    );

    assert.equal((await get(playerCookie, `/api/sheets/${own}`)).statusCode, 200);
    assert.equal((await get(playerCookie, `/api/sheets/${foreign}`)).statusCode, 404);
    assert.equal((await get(playerCookie, `/api/sheets/${foreign}?view=overview`)).statusCode, 404);
    assert.equal((await get(gmCookie, `/api/sheets/${foreign}`)).statusCode, 200);
  } finally {
    await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

/* ---------- WebSocket assignment sync ---------- */

test('CoC-7th assignment changes, unassignment and reconnect update the player sidebar state', async () => {
  const dataDir = tempDir('sync');
  const config = configFor(dataDir, { roomName: 'CoC Campaign' });
  const store = new RoomStore(dataDir, config.roomName);
  const app = await buildServer({ config, store, logger: false });
  const sockets: WebSocket[] = [];
  try {
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const { host } = new URL(baseUrl);
    const origin = `http://${host}`;
    const login = async (name: string, role: 'gm' | 'player') => {
      const response = await app.inject({
        method: 'POST', url: '/api/session', headers: { origin, host },
        payload: { name, role, roomCode: config.roomCode, gmPassword: role === 'gm' ? config.gmPassword : undefined },
      });
      assert.equal(response.statusCode, 200);
      return (response.headers['set-cookie'] as string).split(';')[0]!;
    };
    const connect = async (cookie: string) => {
      const socket = new WebSocket(`ws://${host}/ws`, { headers: { origin, cookie } });
      sockets.push(socket);
      const initialState = nextMessage(socket, (message) => message.type === 'room:state', 'initial room state');
      await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
      return { socket, state: await initialState };
    };
    const command = async (
      socket: WebSocket,
      input: Record<string, unknown>,
      requestId: string,
      targets: WebSocket[],
    ) => {
      const ack = nextMessage(socket, (message) => message.type === 'command:result' && message.requestId === requestId, `ack ${requestId}`);
      const states = targets.map((target, index) => nextMessage(
        target,
        (message) => message.type === 'room:state' && Array.isArray(message.sheets),
        `state ${requestId} #${index}`,
      ));
      socket.send(JSON.stringify({ ...input, requestId }));
      return { ack: await ack, states: await Promise.all(states) };
    };
    const sheetsOf = (state: Record<string, unknown>) => characterIds(
      (state.sheets as Array<{ id: string; kind: string }>) ?? [],
    );

    const gmCookie = await login('Keeper', 'gm');
    const playerCookie = await login('Ari', 'player');
    const otherCookie = await login('Bo', 'player');
    const gm = await connect(gmCookie);
    const player = await connect(playerCookie);
    const other = await connect(otherCookie);
    const playerId = (player.state.identity as { participantId: string }).participantId;
    const otherId = (other.state.identity as { participantId: string }).participantId;

    const initialized = await command(
      gm.socket,
      { type: 'room:system:initialize', systemId: 'coc-7th', version: '1.0.0' },
      'system',
      [gm.socket, player.socket, other.socket],
    );
    assert.equal(initialized.ack.ok, true);

    const created = await command(
      gm.socket,
      { type: 'sheet:create', characterName: 'Инспектор' },
      'create',
      [gm.socket, player.socket, other.socket],
    );
    assert.equal(created.ack.ok, true);
    const own = sheetsOf(created.states[0]!)[0];
    assert.ok(own, 'the GM receives the created sheet');

    const assigned = await command(
      gm.socket,
      { type: 'sheet:assign', id: own, playerId },
      'assign',
      [player.socket, other.socket],
    );
    assert.equal(assigned.ack.ok, true);
    assert.deepEqual(sheetsOf(assigned.states[0]!), [own], 'the assigned player sees their sheet');
    assert.deepEqual(sheetsOf(assigned.states[1]!), [], 'another player never sees it');

    // Reconnecting with the same session cookie rebuilds the same sidebar data.
    const closeBroadcast = nextMessage(other.socket, (message) => message.type === 'room:state', 'close state');
    player.socket.close();
    await new Promise<void>((resolve) => player.socket.once('close', () => resolve()));
    await closeBroadcast;
    const reconnectBroadcast = nextMessage(other.socket, (message) => message.type === 'room:state', 'reconnect state');
    const reconnected = await connect(playerCookie);
    await reconnectBroadcast;
    assert.deepEqual(sheetsOf(reconnected.state), [own]);

    // Reassignment moves the sheet to the other player.
    const reassigned = await command(
      gm.socket,
      { type: 'sheet:assign', id: own, playerId: otherId },
      'reassign',
      [reconnected.socket, other.socket],
    );
    assert.equal(reassigned.ack.ok, true);
    assert.deepEqual(sheetsOf(reassigned.states[0]!), [], 'the previous owner returns to the empty state');
    assert.deepEqual(sheetsOf(reassigned.states[1]!), [own], 'the new owner receives the sheet');

    // Unassignment clears the second player's sidebar as well.
    const unassigned = await command(
      gm.socket,
      { type: 'sheet:assign', id: own, playerId: null },
      'unassign',
      [other.socket],
    );
    assert.equal(unassigned.ack.ok, true);
    assert.deepEqual(sheetsOf(unassigned.states[0]!), []);
  } finally {
    await Promise.all(sockets.map((socket) => new Promise<void>((resolve) => {
      if (socket.readyState === WebSocket.CLOSED) return resolve();
      socket.once('close', () => resolve()); socket.close();
    })));
    await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

/* ---------- WebSocket sheet updates ---------- */

test('CoC-7th field updates are projected to the owning player only', async () => {
  const dataDir = tempDir('sheet-updates');
  const config = configFor(dataDir, { roomName: 'CoC Campaign' });
  const store = new RoomStore(dataDir, config.roomName);
  store.initializeSystem('coc-7th', '1.0.0');
  const app = await buildServer({ config, store, logger: false });
  const sockets: WebSocket[] = [];
  try {
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const { host } = new URL(baseUrl);
    const origin = `http://${host}`;
    const login = async (name: string, role: 'gm' | 'player') => {
      const response = await app.inject({
        method: 'POST', url: '/api/session', headers: { origin, host },
        payload: { name, role, roomCode: config.roomCode, gmPassword: role === 'gm' ? config.gmPassword : undefined },
      });
      assert.equal(response.statusCode, 200);
      return (response.headers['set-cookie'] as string).split(';')[0]!;
    };
    const connect = async (cookie: string) => {
      const socket = new WebSocket(`ws://${host}/ws`, { headers: { origin, cookie } });
      sockets.push(socket);
      const initialState = nextMessage(socket, (message) => message.type === 'room:state', 'initial room state');
      await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
      return { socket, state: await initialState };
    };
    const send = async (socket: WebSocket, input: Record<string, unknown>, requestId: string) => {
      const ack = nextMessage(socket, (message) => message.type === 'command:result' && message.requestId === requestId, `ack ${requestId}`);
      socket.send(JSON.stringify({ ...input, requestId }));
      const result = await ack;
      assert.equal(result.ok, true, `${requestId} must succeed: ${String(result.error ?? '')}`);
      return result;
    };

    const gmCookie = await login('Keeper', 'gm');
    const playerCookie = await login('Ari', 'player');
    const otherCookie = await login('Bo', 'player');
    const gm = await connect(gmCookie);
    const player = await connect(playerCookie);
    const other = await connect(otherCookie);
    const playerId = (player.state.identity as { participantId: string }).participantId;
    const otherId = (other.state.identity as { participantId: string }).participantId;

    await send(gm.socket, { type: 'sheet:create', characterName: 'Инспектор' }, 'create-own');
    await send(gm.socket, { type: 'sheet:create', characterName: 'Детектив' }, 'create-foreign');
    const sheets = store.getSheets();
    const own = sheets.find((sheet) => sheet.characterName === 'Инспектор')!.id;
    const foreign = sheets.find((sheet) => sheet.characterName === 'Детектив')!.id;
    await send(gm.socket, { type: 'sheet:assign', id: own, playerId }, 'assign-own');
    await send(gm.socket, { type: 'sheet:assign', id: foreign, playerId: otherId }, 'assign-foreign');

    const playerUpdate = nextMessage(player.socket, (message) => message.type === 'sheet:updated', 'own sheet update');
    const otherForeignUpdate = nextMessage(
      other.socket,
      (message) => message.type === 'sheet:updated' && (message.sheet as { id?: string }).id === own,
      'foreign sheet must not leak',
      350,
    ).then(() => true, (error: Error) => {
      if (/timeout/.test(error.message)) return false;
      throw error;
    });
    await send(player.socket, { type: 'sheet:coc:field', sheetId: own, field: 'characteristics.str', value: 55 }, 'own-field');

    const ownUpdate = await playerUpdate;
    assert.equal((ownUpdate.sheet as { id: string }).id, own);
    assert.equal(
      parseCoc7thSheetData((ownUpdate.sheet as { systemData: unknown }).systemData).characteristics.str,
      55,
    );
    assert.equal(await otherForeignUpdate, false, 'another player never receives a foreign sheet:updated');

    const otherUpdate = nextMessage(other.socket, (message) => message.type === 'sheet:updated', 'other own update');
    const playerForeignUpdate = nextMessage(
      player.socket,
      (message) => message.type === 'sheet:updated' && (message.sheet as { id?: string }).id === foreign,
      'foreign sheet must not leak to the first player',
      350,
    ).then(() => true, (error: Error) => {
      if (/timeout/.test(error.message)) return false;
      throw error;
    });
    await send(gm.socket, { type: 'sheet:coc:field', sheetId: foreign, field: 'luck', value: 42 }, 'foreign-field');
    const foreignUpdate = await otherUpdate;
    assert.equal((foreignUpdate.sheet as { id: string }).id, foreign);
    assert.equal(parseCoc7thSheetData((foreignUpdate.sheet as { systemData: unknown }).systemData).luck, 42);
    assert.equal(await playerForeignUpdate, false, 'the first player never receives the other player sheet');
  } finally {
    await Promise.all(sockets.map((socket) => new Promise<void>((resolve) => {
      if (socket.readyState === WebSocket.CLOSED) return resolve();
      socket.once('close', () => resolve()); socket.close();
    })));
    await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

/* ---------- Client shell source ---------- */

test('the CoC player shell exposes one fixed left sheet sidebar and no catalog choice', () => {
  const page = readFileSync('src/pages/index.astro', 'utf8');
  assert.match(page, /id="coc-sheet-toggle"[^>]*>.*?Лист<\/button>/);
  assert.match(page, /Вам пока не назначен персонаж/);
  assert.match(page, /Попросите ведущего назначить вам лист персонажа/);
  // Header order: archive title, collapse, settings, edit, close — nothing else.
  assert.match(page, /coc-sheet-brand[^>]*>Архив тайного общества[\s\S]*?id="sheet-collapse"[\s\S]*?id="sheet-settings"[\s\S]*?id="sheet-edit-toggle"[\s\S]*?id="sheet-close"/);
  assert.match(page, /id="sheet-settings-panel"[\s\S]*?<h2>Настройки<\/h2>[\s\S]*?id="sheet-settings-content"/);
  assert.doesNotMatch(page, /Настройки будут доступны позже/);

  const client = readFileSync('src/client/app.ts', 'utf8');
  assert.match(client, /function isCocPlayer\(\)/);
  assert.match(client, /sheetsToggle\.hidden = cocPlayer/);
  assert.match(client, /cocToggle\.hidden = !cocPlayer/);
  assert.match(client, /function positionCocPlayerSheetPanel\(\)[\s\S]*?style\.left = '0'[\s\S]*?style\.top = '0'/);
  assert.match(client, /is-coc-player-sheet/);
  assert.match(client, /function syncCocPlayerSheetPanel\(\)/);
  assert.match(client, /if \(cocPlayerSidebarOpen && isCocPlayer\(\)\) syncCocPlayerSheetPanel\(\)/);
  assert.match(client, /function openSheetSettingsPanel\(\)/);
  assert.match(client, /sheetSettingsPanel\.hidden = true/);
  assert.match(client, /sheetPanel\.classList\.contains\('is-collapsed'\)/);

  const sheetClient = readFileSync('src/modules/system/coc-7th/client.ts', 'utf8');
  assert.match(sheetClient, /coc7th-quick-input/, 'vitals stay editable outside edit mode');
  assert.match(sheetClient, /cocHealthMax\(data\)/);
  assert.match(sheetClient, /cocMagicMax\(data\)/);
  assert.match(sheetClient, /quickNumberInput\('Удача', data\.luck, 'luck'/);
  assert.match(sheetClient, /`\$\{base\}\.current`/);
  assert.match(sheetClient, /coc7th-vital-input/);
  assert.match(sheetClient, /coc7th-vital-derived/);
  assert.match(sheetClient, /coc7th-skill-mark/);
  assert.match(sheetClient, /skillMarks\.\$\{skill\.key\}/);
  assert.match(sheetClient, /customSkills\.\$\{skill\.id\}\.marked/);
  assert.match(sheetClient, /'Серьёзная рана'/);
  assert.match(sheetClient, /placeholder = placeholder/, 'vitals carry internal placeholders');
  assert.match(sheetClient, /'sanity\.current'/);
  assert.match(sheetClient, /'state'/);
  assert.match(sheetClient, /coc7th-sanity-highlight/);
  assert.match(sheetClient, /coc7th-sanity-metrics/);
  assert.match(sheetClient, /coc7th-madness-actions/);
  assert.match(sheetClient, /customSkills\.add/);
  assert.match(sheetClient, /customSkills\.\$\{skill\.id\}\.remove/);
  assert.match(sheetClient, /coc7th-add-skill/);
  assert.doesNotMatch(sheetClient, /coc7th-top-note/, 'the archive note moved to the header');

  const css = readFileSync('src/styles/global.css', 'utf8');
  assert.match(css, /\.floating-sheet-panel\.is-coc-player-sheet[\s\S]*?inset: 0 auto 0 0[\s\S]*?100dvh/);
  assert.match(css, /\.floating-sheet-panel\.is-coc-player-sheet \.sheet-panel-identity[\s\S]*?display: none/);
  assert.match(css, /\.floating-sheet-panel\.is-coc-player-sheet \.sheet-panel-heading[\s\S]*?cursor: default/);
  assert.match(css, /\.floating-sheet-panel\.is-coc-player-sheet\.is-collapsed \{[\s\S]*?width: 48px/);
  assert.match(css, /\.coc-sheet-brand[\s\S]*?text-transform: uppercase/);
  assert.match(css, /\.coc7th-top-heading[\s\S]*?justify-content: center/);
  assert.match(css, /\.coc7th-characteristics \.coc7th-field-label \{ font-weight: 700; \}/);
  assert.match(css, /\.coc7th-sanity-highlight \{/);
  assert.match(css, /\.coc7th-vital-input::placeholder/);
  assert.match(css, /\.coc7th-add-skill \{/);
  assert.match(css, /\.coc7th-sanity-metrics[\s\S]*?repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.coc7th-parameter-pair[\s\S]*?repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.coc7th-state-input/);
  assert.match(css, /\.coc-sheet-settings/);
  assert.match(css, /\.sheet-empty-title/);
});

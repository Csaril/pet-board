import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import {
  COC_NOTES_TEXT_MAX,
  parseCoc7thSheetData,
} from '../src/modules/system/coc-7th/schema.js';
import { RoomStore, type Identity } from './store.js';
import { executeSheetCommand } from './sheets.js';
import { buildServer } from './index.js';
import { configFor, nextMessage } from './test-helpers.js';

const GM: Identity = { participantId: 'gm-1', name: 'Keeper', role: 'gm' };
const PLAYER: Identity = { participantId: 'player-1', name: 'Ari', role: 'player' };

function tempDir(label: string): string {
  return mkdtempSync(join(tmpdir(), `tabletop-coc-notes-${label}-`));
}

function withStore(label: string, run: (store: RoomStore) => void | Promise<void>): Promise<void> {
  return (async () => {
    const dataDir = tempDir(label);
    const store = new RoomStore(dataDir, 'Campaign');
    try {
      store.initializeSystem('coc-7th', '1.0.0');
      store.createSession('gm-session', { name: GM.name, role: 'gm' }, Date.now() + 60_000);
      store.createSession('player-session', { name: PLAYER.name, role: 'player' }, Date.now() + 60_000);
      await run(store);
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  })();
}

test('legacy sheets parse empty notes and malformed changes are dropped', () => {
  const legacy = parseCoc7thSheetData({ schemaVersion: 1 });
  assert.equal(legacy.notesLeft, '');
  assert.equal(legacy.notesRight, '');
  assert.deepEqual(legacy.changes, []);

  const parsed = parseCoc7thSheetData({
    schemaVersion: 1,
    notesLeft: 'Первая заметка',
    notesRight: 'Вторая заметка',
    changes: [
      {
        id: 'change-1',
        name: 'Пропал ключ',
        summary: 'Ключ исчез',
        description: 'Подробное описание изменения',
        imageAssetId: 'image-1',
      },
      { id: 'change-1', name: 'Дубликат' },
      { name: 'Без id' },
      42,
    ],
  });
  assert.equal(parsed.notesLeft, 'Первая заметка');
  assert.equal(parsed.notesRight, 'Вторая заметка');
  assert.deepEqual(parsed.changes, [{
    id: 'change-1',
    name: 'Пропал ключ',
    summary: 'Ключ исчез',
    description: 'Подробное описание изменения',
    imageAssetId: 'image-1',
  }]);
});

test('notes and changes use the sheet command path with rights and image validation', () =>
  withStore('crud', async (store) => {
    const gm = store.getSession('gm-session')!;
    const player = store.getSession('player-session')!;
    store.createAsset({
      id: 'change-art',
      sha256: 'sha-change-art',
      mimeType: 'image/png',
      originalName: 'change.png',
      size: 128,
      width: 32,
      height: 32,
    });
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Следователь' });
    const sheetId = store.getSheetsFor(gm)[0]!.id;
    const setField = (field: string, value: unknown) =>
      executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
    const read = () => parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);

    await setField('notesLeft', 'Первая заметка\nс переносом');
    await setField('notesRight', 'Вторая заметка');
    let data = read();
    assert.equal(data.notesLeft, 'Первая заметка\nс переносом');
    assert.equal(data.notesRight, 'Вторая заметка');

    // Editing one note never touches the other one.
    await setField('notesLeft', 'Изменённая первая');
    data = read();
    assert.equal(data.notesLeft, 'Изменённая первая');
    assert.equal(data.notesRight, 'Вторая заметка');

    await setField('changes.add', {
      name: 'Странный звонок',
      summary: 'Ночной звонок',
      description: 'Подробное описание',
      imageAssetId: 'change-art',
    });
    const firstId = read().changes[0]!.id;
    await setField('changes.add', {});
    data = read();
    assert.equal(data.changes.length, 2);
    assert.equal(data.changes[0]!.name, 'Странный звонок');
    assert.equal(data.changes[0]!.imageAssetId, 'change-art');
    const secondId = data.changes[1]!.id;
    assert.notEqual(firstId, secondId);

    await setField(`changes.${firstId}.name`, 'Звонок из архива');
    await setField(`changes.${firstId}.summary`, 'Архивный звонок');
    await setField(`changes.${firstId}.description`, 'Длинное описание\nс переносом');
    await setField(`changes.${firstId}.imageAssetId`, null);
    await setField(`changes.${secondId}.name`, 'Найдена книга');
    data = read();
    assert.equal(data.changes[0]!.name, 'Звонок из архива');
    assert.equal(data.changes[0]!.summary, 'Архивный звонок');
    assert.equal(data.changes[0]!.description, 'Длинное описание\nс переносом');
    assert.equal(data.changes[0]!.imageAssetId, null);
    assert.equal(data.changes[1]!.name, 'Найдена книга');

    await assert.rejects(() => setField('notesLeft', 10), /Заметка 1/);
    await assert.rejects(() => setField('notesRight', 'x'.repeat(COC_NOTES_TEXT_MAX + 1)), /Заметка 2/);
    await assert.rejects(() => setField('changes.add', { extra: true }), /Некорректные данные/);
    await assert.rejects(() => setField(`changes.${firstId}.imageAssetId`, 'missing-asset'), /изображение/i);
    await assert.rejects(() => setField(`changes.${firstId}.unknown`, 'x'), /Неизвестное поле/);
    await assert.rejects(() => setField('changes.missing.name', 'x'), /не найден/i);
    await assert.rejects(
      () => executeSheetCommand(store, player, { type: 'sheet:coc:field', sheetId, field: 'notesLeft', value: 'Чужой текст' }),
      /назначенный вам лист/,
    );
    await assert.rejects(
      () => executeSheetCommand(store, player, { type: 'sheet:coc:field', sheetId, field: 'changes.add', value: {} }),
      /назначенный вам лист/,
    );

    await setField(`changes.${firstId}.remove`, true);
    assert.deepEqual(read().changes.map((entry) => entry.name), ['Найдена книга']);
  }));

test('notes and changes survive a room restart', async () => {
  const dataDir = tempDir('restart');
  let store = new RoomStore(dataDir, 'Campaign');
  try {
    store.initializeSystem('coc-7th', '1.0.0');
    store.createSession('gm-session', { name: GM.name, role: 'gm' }, Date.now() + 60_000);
    const gm = store.getSession('gm-session')!;
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Следователь' });
    const sheetId = store.getSheetsFor(gm)[0]!.id;
    const setField = (field: string, value: unknown) =>
      executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });

    await setField('notesLeft', 'Левый текст');
    await setField('notesRight', 'Правый текст');
    await setField('changes.add', {
      name: 'Дневник',
      summary: 'Записи',
      description: 'Подробный текст',
    });

    store.close();
    store = new RoomStore(dataDir, 'Campaign');
    const reloaded = parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);
    assert.equal(reloaded.notesLeft, 'Левый текст');
    assert.equal(reloaded.notesRight, 'Правый текст');
    assert.equal(reloaded.changes.length, 1);
    assert.equal(reloaded.changes[0]!.name, 'Дневник');
    assert.equal(reloaded.changes[0]!.summary, 'Записи');
    assert.equal(reloaded.changes[0]!.description, 'Подробный текст');
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('notes and change updates synchronize between the room participants', async () => {
  const dataDir = tempDir('sync');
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

    const gmUpdatePromise = nextMessage(
      gm.socket,
      (message) => message.type === 'sheet:updated' && (message.sheet as { id?: string }).id === own,
      'GM notes update',
    );
    const playerUpdatePromise = nextMessage(
      player.socket,
      (message) => message.type === 'sheet:updated' && (message.sheet as { id?: string }).id === own,
      'player notes update',
    );
    const otherLeakPromise = nextMessage(
      other.socket,
      (message) => message.type === 'sheet:updated' && (message.sheet as { id?: string }).id === own,
      'foreign notes update must not leak',
      350,
    ).then(() => true, (error: Error) => {
      if (/timeout/.test(error.message)) return false;
      throw error;
    });
    await send(player.socket, { type: 'sheet:coc:field', sheetId: own, field: 'notesLeft', value: 'Синхронная заметка' }, 'notes-field');

    for (const update of await Promise.all([gmUpdatePromise, playerUpdatePromise])) {
      const parsed = parseCoc7thSheetData((update.sheet as { systemData: unknown }).systemData);
      assert.equal(parsed.notesLeft, 'Синхронная заметка');
    }
    assert.equal(await otherLeakPromise, false, 'another player never receives a foreign sheet update');

    const gmChangePromise = nextMessage(
      gm.socket,
      (message) => message.type === 'sheet:updated' && (message.sheet as { id?: string }).id === own,
      'GM change update',
    );
    const playerChangePromise = nextMessage(
      player.socket,
      (message) => message.type === 'sheet:updated' && (message.sheet as { id?: string }).id === own,
      'player change update',
    );
    await send(player.socket, { type: 'sheet:coc:field', sheetId: own, field: 'changes.add', value: { name: 'Новое изменение' } }, 'changes-add');

    for (const update of await Promise.all([gmChangePromise, playerChangePromise])) {
      const parsed = parseCoc7thSheetData((update.sheet as { systemData: unknown }).systemData);
      assert.equal(parsed.changes.length, 1);
      assert.equal(parsed.changes[0]!.name, 'Новое изменение');
    }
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

test('the notes UI reuses gear text areas, changes table and floating cards', () => {
  const client = readFileSync('src/modules/system/coc-7th/client.ts', 'utf8');
  const server = readFileSync('server/modules/coc-7th/server.ts', 'utf8');
  const css = readFileSync('src/styles/global.css', 'utf8');

  assert.match(client, /tabPanel\('notes', buildNotes\(data, options\)\)/);
  assert.doesNotMatch(client, /placeholderTab\(/);
  assert.match(client, /'Заметки'/);
  assert.match(client, /'Изменения'/);
  assert.match(client, /const textEditable = options\.canEdit;/);
  assert.match(client, /gearTextArea\('Заметка 1', data\.notesLeft, 'notesLeft', textEditable, 'Заметка 1', false\)/);
  assert.match(client, /gearTextArea\('Заметка 2', data\.notesRight, 'notesRight', textEditable, 'Заметка 2', false\)/);
  assert.match(client, /combatTable\(\['Название', 'Краткое описание', 'Карточка'\]\)/);
  assert.match(client, /commit\('changes\.add', \{\}\)/);
  assert.match(client, /gearInlineInput\(entry\.name, 'Название изменения', COC_CHANGE_NAME_MAX, `changes\.\$\{entry\.id\}\.name`\)/);
  assert.match(client, /gearInlineInput\(entry\.summary, 'Краткое описание', COC_CHANGE_SUMMARY_MAX, `changes\.\$\{entry\.id\}\.summary`\)/);
  assert.match(client, /showCombatCard\('change', entry\.id\)/);
  assert.match(client, /function changeCard\(/);
  assert.match(client, /cardImage\(\s*entry\.imageAssetId/);
  assert.match(client, /cardTextField\('Название', entry\.name/);
  assert.match(client, /cardTextField\('Краткое описание', entry\.summary/);
  assert.match(client, /cardTextField\('Полное описание', entry\.description/);
  assert.match(client, /description\.classList\.add\('coc7th-item-card-description'\)/);
  assert.match(client, /commit\(`changes\.\$\{entry\.id\}\.remove`, true\)/);
  assert.match(client, /const entry = card\.data\.changes\.find/);
  assert.doesNotMatch(client, /aria-modal/);

  assert.match(server, /function setChangeField\(/);
  assert.match(server, /NOTES_TEXT_LABELS/);
  assert.match(css, /\.coc7th-notes \{[^}]*display:\s*flex/);
  assert.match(css, /\.coc7th-notes \.coc7th-gear-textarea,\s*\.coc7th-notes \.coc7th-gear-text \{ height: 150px; \}/);
  assert.match(css, /\.coc7th-gear-textarea \{[^}]*overflow-y:\s*auto/);
  assert.match(css, /\.coc7th-gear-items-scroll \{[^}]*overflow-y:\s*auto/);
  assert.match(css, /\.coc7th-card-textarea \{[^}]*max-height:\s*220px/);
});

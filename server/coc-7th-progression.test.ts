import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import {
  COC_SKILL_KEYS,
  parseCoc7thSheetData,
} from '../src/modules/system/coc-7th/schema.js';
import {
  cocHealthMax,
  cocMagicMax,
  cocSanityMax,
} from '../src/modules/system/coc-7th/derived.js';
import { isCocMarkOnlyUpdate } from '../src/modules/system/coc-7th/ui-state.js';
import { RoomStore, type Identity } from './store.js';
import { executeSheetCommand } from './sheets.js';
import { buildServer } from './index.js';
import { configFor, nextMessage } from './test-helpers.js';

const GM: Identity = { participantId: 'gm-1', name: 'Keeper', role: 'gm' };
const PLAYER: Identity = { participantId: 'player-1', name: 'Ari', role: 'player' };

function tempDir(label: string): string {
  return mkdtempSync(join(tmpdir(), `tabletop-coc-progression-${label}-`));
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

test('legacy sheets parse skill marks as off and derive resource maximums', () => {
  const legacy = parseCoc7thSheetData({ schemaVersion: 1, health: { current: 7, max: 12 }, magic: { current: 4, max: 10 } });
  assert.equal(Object.keys(legacy.skillMarks).length, COC_SKILL_KEYS.length);
  assert.ok(Object.values(legacy.skillMarks).every((marked) => marked === false));
  assert.equal(legacy.health.max, 12, 'legacy stored maximum is not destroyed');
  assert.equal(legacy.magic.max, 10);
  assert.equal(cocHealthMax(legacy), null, 'missing characteristics yield unknown maximum');
  assert.equal(cocMagicMax(legacy), null);

  const parsed = parseCoc7thSheetData({
    schemaVersion: 1,
    skillMarks: { accounting: true, anthropology: 'yes', unknown: true },
    customSkills: [
      { id: 'skill-1', name: 'Фотография', value: 35, marked: true },
      { id: 'skill-2', name: 'Механика', value: 20 },
    ],
  });
  assert.equal(parsed.skillMarks.accounting, true);
  assert.equal(parsed.skillMarks.anthropology, false);
  assert.equal((parsed.skillMarks as unknown as Record<string, unknown>).unknown, undefined);
  assert.equal(parsed.customSkills[0]!.marked, true);
  assert.equal(parsed.customSkills[1]!.marked, false, 'old custom skills default to unmarked');

  const example = parseCoc7thSheetData({
    schemaVersion: 1,
    characteristics: { con: 65, siz: 50, pow: 55 },
  });
  assert.equal(cocHealthMax(example), 11, '(65 + 50) / 10 = 11.5 rounded down');
  assert.equal(cocMagicMax(example), 11, '55 / 5 = 11');
  assert.equal(cocMagicMax(parseCoc7thSheetData({ schemaVersion: 1, characteristics: { pow: 9 } })), 1);
  assert.equal(cocMagicMax(parseCoc7thSheetData({ schemaVersion: 1, characteristics: { pow: 0 } })), 0);
  assert.equal(cocSanityMax(parseCoc7thSheetData({ schemaVersion: 1 })), null, 'missing Mythos keeps the maximum unknown');
  const legacySanity = parseCoc7thSheetData({
    schemaVersion: 1,
    skills: { cthulhu_mythos: 7 },
    sanity: { current: 50, max: 99 },
  });
  assert.equal(cocSanityMax(legacySanity), 92, 'the derived maximum ignores a legacy stored value');
  assert.equal(legacySanity.sanity.max, 99, 'legacy data is not rewritten on read');
});

test('skill marks are independent, validated, permission-checked and separate from values', () =>
  withStore('marks', async (store) => {
    const gm = store.getSession('gm-session')!;
    const player = store.getSession('player-session')!;
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Следователь' });
    const sheetId = store.getSheetsFor(gm)[0]!.id;
    const setField = (field: string, value: unknown) =>
      executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
    const read = () => parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);

    await setField('skills.accounting', 40);
    await setField('skillMarks.accounting', true);
    let data = read();
    assert.equal(data.skillMarks.accounting, true);
    assert.equal(data.skillMarks.anthropology, false);
    assert.equal(data.skills.accounting, 40, 'marking never changes the skill value');

    await setField('customSkills.add', { name: 'Фотография', value: 30 });
    await setField('customSkills.add', { name: 'Вождение мотоцикла', value: null });
    data = read();
    assert.equal(data.customSkills[0]!.marked, false, 'new custom skills start unmarked');
    assert.equal(data.customSkills[1]!.marked, false);
    const firstId = data.customSkills[0]!.id;
    const secondId = data.customSkills[1]!.id;

    await setField(`customSkills.${firstId}.marked`, true);
    await setField(`customSkills.${secondId}.marked`, true);
    await setField(`customSkills.${firstId}.name`, 'Астрономия');
    await setField(`customSkills.${firstId}.value`, 45);
    data = read();
    assert.equal(data.customSkills[0]!.marked, true, 'editing keeps the mark');
    assert.equal(data.customSkills[1]!.marked, true);
    assert.equal(data.skillMarks.accounting, true);

    await setField(`customSkills.${firstId}.remove`, true);
    data = read();
    assert.equal(data.customSkills.length, 1);
    assert.equal(data.customSkills[0]!.id, secondId);
    assert.equal(data.customSkills[0]!.marked, true, 'removing one skill keeps other marks');
    assert.equal(data.skillMarks.accounting, true);

    await setField('skillMarks.accounting', false);
    assert.equal(read().skillMarks.accounting, false);

    await assert.rejects(() => setField('skillMarks.unknown', true), /Неизвестное поле/);
    await assert.rejects(() => setField('skillMarks.accounting', 'true'), /переключателем/);
    await assert.rejects(() => setField(`customSkills.${secondId}.marked`, 1), /переключателем/);
    await assert.rejects(
      () => executeSheetCommand(store, player, { type: 'sheet:coc:field', sheetId, field: 'skillMarks.accounting', value: true }),
      /назначенный вам лист/,
    );
    await assert.rejects(
      () => executeSheetCommand(store, player, { type: 'sheet:coc:field', sheetId, field: `customSkills.${secondId}.marked`, value: true }),
      /назначенный вам лист/,
    );
  }));

test('health and magic maximums recalculate from characteristics while currents stay untouched', () =>
  withStore('resources', async (store) => {
    const gm = store.getSession('gm-session')!;
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Врач' });
    const sheetId = store.getSheetsFor(gm)[0]!.id;
    const setField = (field: string, value: unknown) =>
      executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
    const read = () => parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);

    await setField('health.current', 8);
    await setField('magic.current', 6);
    await setField('characteristics.con', 65);
    await setField('characteristics.siz', 50);
    await setField('characteristics.pow', 55);
    let data = read();
    assert.equal(cocHealthMax(data), 11);
    assert.equal(cocMagicMax(data), 11);
    assert.equal(data.health.max, null, 'derived maximum is not duplicated in storage');
    assert.equal(data.magic.max, null);
    assert.equal(data.health.current, 8);
    assert.equal(data.magic.current, 6);

    await setField('characteristics.con', 50);
    data = read();
    assert.equal(cocHealthMax(data), 10);
    assert.equal(data.health.current, 8, 'CON change preserves current HP');
    await setField('characteristics.siz', 49);
    data = read();
    assert.equal(cocHealthMax(data), 9, '(50 + 49) / 10 = 9.9 rounded down');
    assert.equal(data.health.current, 8);

    await setField('characteristics.pow', 9);
    data = read();
    assert.equal(cocMagicMax(data), 1, '9 / 5 = 1.8 rounded down');
    assert.equal(data.magic.current, 6, 'POW change preserves current MP');

    await assert.rejects(() => setField('health.max', 20), /рассчитывается автоматически/);
    await assert.rejects(() => setField('magic.max', 20), /рассчитывается автоматически/);
  }));

test('sanity maximum recalculates from Cthulhu Mythos without changing current sanity', () =>
  withStore('sanity-max', async (store) => {
    const gm = store.getSession('gm-session')!;
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Оккультист' });
    const sheetId = store.getSheetsFor(gm)[0]!.id;
    const setField = (field: string, value: unknown) =>
      executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
    const read = () => parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);

    await setField('sanity.current', 47);
    await setField('skills.cthulhu_mythos', 7);
    let data = read();
    assert.equal(cocSanityMax(data), 92);
    assert.equal(data.sanity.current, 47, 'changing the skill never resets current sanity');
    assert.equal(data.sanity.max, null, 'the maximum is not duplicated in storage');

    await setField('skills.cthulhu_mythos', 0);
    data = read();
    assert.equal(cocSanityMax(data), 99);
    assert.equal(data.sanity.current, 47);

    await setField('skills.cthulhu_mythos', 41);
    assert.equal(cocSanityMax(read()), 58);
    assert.equal(read().sanity.current, 47);

    await setField('skills.cthulhu_mythos', null);
    assert.equal(cocSanityMax(read()), null);
    assert.equal(read().sanity.current, 47);

    await assert.rejects(
      () => setField('sanity.max', 99),
      /Максимум рассудка рассчитывается автоматически: 99 − значение навыка «Мифы Ктулху»/,
    );
    assert.equal(read().sanity.max, null);
  }));

test('mark-only updates are detected so the skill list stays mounted', () => {
  const base = parseCoc7thSheetData({
    schemaVersion: 1,
    skills: { accounting: 40 },
    customSkills: [{ id: 'skill-1', name: 'Фотография', value: 35 }],
  });
  const marked = parseCoc7thSheetData({
    schemaVersion: 1,
    skills: { accounting: 40 },
    skillMarks: { accounting: true },
    customSkills: [{ id: 'skill-1', name: 'Фотография', value: 35, marked: true }],
  });
  assert.equal(isCocMarkOnlyUpdate(base, marked), true, 'mark changes keep the DOM in place');
  assert.equal(isCocMarkOnlyUpdate(marked, base), true);

  const changedValue = parseCoc7thSheetData({
    schemaVersion: 1,
    skills: { accounting: 41 },
    skillMarks: { accounting: true },
    customSkills: [{ id: 'skill-1', name: 'Фотография', value: 35, marked: true }],
  });
  assert.equal(isCocMarkOnlyUpdate(marked, changedValue), false, 'a value edit needs a full render');
  const changedName = parseCoc7thSheetData({
    schemaVersion: 1,
    skills: { accounting: 40 },
    skillMarks: { accounting: true },
    customSkills: [{ id: 'skill-1', name: 'Астрономия', value: 35, marked: true }],
  });
  assert.equal(isCocMarkOnlyUpdate(marked, changedName), false, 'a custom-skill rename needs a full render');
  const addedSkill = parseCoc7thSheetData({
    schemaVersion: 1,
    skills: { accounting: 40 },
    skillMarks: { accounting: true },
    customSkills: [
      { id: 'skill-1', name: 'Фотография', value: 35, marked: true },
      { id: 'skill-2', name: 'Механика', value: 20 },
    ],
  });
  assert.equal(isCocMarkOnlyUpdate(marked, addedSkill), false, 'adding a row needs a full render');
});

test('skill marks and resource inputs survive a room restart', async () => {
  const dataDir = tempDir('restart');
  let store = new RoomStore(dataDir, 'Campaign');
  try {
    store.initializeSystem('coc-7th', '1.0.0');
    store.createSession('gm-session', { name: GM.name, role: 'gm' }, Date.now() + 60_000);
    const gm = store.getSession('gm-session')!;
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Архивист' });
    const sheetId = store.getSheetsFor(gm)[0]!.id;
    const setField = (field: string, value: unknown) =>
      executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });

    await setField('skillMarks.library_use', true);
    await setField('customSkills.add', { name: 'Палеография', value: 25 });
    const customId = parseCoc7thSheetData(store.getSheet(sheetId)?.systemData).customSkills[0]!.id;
    await setField(`customSkills.${customId}.marked`, true);
    await setField('characteristics.con', 60);
    await setField('characteristics.siz', 50);
    await setField('health.current', 7);
    await setField('characteristics.pow', 45);
    await setField('magic.current', 3);
    await setField('skills.cthulhu_mythos', 9);
    await setField('sanity.current', 20);

    store.close();
    store = new RoomStore(dataDir, 'Campaign');
    const data = parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);
    assert.equal(data.skillMarks.library_use, true);
    assert.equal(data.customSkills[0]!.marked, true);
    assert.equal(cocHealthMax(data), 11);
    assert.equal(cocMagicMax(data), 9);
    assert.equal(data.health.current, 7);
    assert.equal(data.magic.current, 3);
    assert.equal(cocSanityMax(data), 90);
    assert.equal(data.sanity.current, 20);
    assert.equal(data.sanity.max, null);
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('skill mark updates synchronize between the room participants', async () => {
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

    const gm = await connect(await login('Keeper', 'gm'));
    const player = await connect(await login('Ari', 'player'));
    const other = await connect(await login('Bo', 'player'));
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
      'GM mark update',
    );
    const playerUpdatePromise = nextMessage(
      player.socket,
      (message) => message.type === 'sheet:updated' && (message.sheet as { id?: string }).id === own,
      'player mark update',
    );
    const otherLeakPromise = nextMessage(
      other.socket,
      (message) => message.type === 'sheet:updated' && (message.sheet as { id?: string }).id === own,
      'foreign mark update must not leak',
      350,
    ).then(() => true, (error: Error) => {
      if (/timeout/.test(error.message)) return false;
      throw error;
    });
    await send(player.socket, { type: 'sheet:coc:field', sheetId: own, field: 'skillMarks.spot_hidden', value: true }, 'mark-field');

    for (const update of await Promise.all([gmUpdatePromise, playerUpdatePromise])) {
      const parsed = parseCoc7thSheetData((update.sheet as { systemData: unknown }).systemData);
      assert.equal(parsed.skillMarks.spot_hidden, true);
    }
    assert.equal(await otherLeakPromise, false, 'another player never receives a foreign mark update');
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

test('the progression UI renders marks on all skills and derived resource maximums', () => {
  const client = readFileSync('src/modules/system/coc-7th/client.ts', 'utf8');
  const css = readFileSync('src/styles/global.css', 'utf8');

  assert.match(client, /function buildSkills\(data: Coc7thSheetData, editing: boolean, canRoll: boolean, canEdit: boolean\)/);
  assert.match(client, /buildSkills\(data, options\.editing, options\.canRoll && !options\.editing, options\.canEdit\)/);
  assert.match(client, /skillMarkCheckbox\(skill\.label, data\.skillMarks\[skill\.key\], `skillMarks\.\$\{skill\.key\}`, canEdit\)/);
  assert.match(client, /skillMarkCheckbox\(label, skill\.marked, `customSkills\.\$\{skill\.id\}\.marked`, canEdit\)/);
  assert.match(client, /box\.addEventListener\('click', \(event\) => event\.stopPropagation\(\)\)/);
  assert.match(client, /box\.addEventListener\('change', \(\) => void commit\(field, box\.checked\)\)/);
  assert.match(client, /box\.disabled = !canEdit/);

  assert.match(client, /cocHealthMax\(data\)/);
  assert.match(client, /cocMagicMax\(data\)/);
  assert.match(client, /function derivedVitalValue\(/);
  assert.doesNotMatch(client, /\$\{base\}\.max/, 'maximum resources are never editable inputs');
  assert.match(client, /conditionButton\(sheet\.id, 'wounded', 'Серьёзная рана'/);
  assert.doesNotMatch(client, /conditionButton\(sheet\.id, 'wounded', 'Рана'/);

  assert.match(css, /\.coc7th-skill-mark \{[^}]*accent-color:\s*var\(--accent\)/);
  assert.match(css, /\.coc7th-skill-row \{[^}]*grid-template-columns:\s*14px minmax\(0, 1fr\) 36px/);
  assert.match(css, /\.coc7th-custom-skill-row\.is-editing \{[^}]*14px minmax\(0, 1fr\) 36px 20px/);
  assert.match(css, /\.coc7th-vital-derived \{[^}]*font-variant-numeric:\s*tabular-nums/);
});

test('sanity UI derives the maximum, highlights sanity checks and scopes damage UI', () => {
  const client = readFileSync('src/modules/system/coc-7th/client.ts', 'utf8');
  const app = readFileSync('src/client/app.ts', 'utf8');
  const css = readFileSync('src/styles/global.css', 'utf8');
  const damage = readFileSync('src/modules/system/coc-7th/damage.ts', 'utf8');

  assert.match(client, /cocSanityMax\(data\)/);
  assert.match(client, /coc7th-derived-max/);
  assert.match(client, /Максимум: 99 − значение навыка «Мифы Ктулху»/);
  assert.doesNotMatch(client, /staticMetric\(/);
  assert.match(css, /\.coc7th-metric-value\.coc7th-derived-max \{[^}]*border-left:\s*3px solid var\(--accent\)/);
  assert.match(css, /\.coc7th-metric-value\.coc7th-derived-max \{[^}]*background:\s*linear-gradient/);
  assert.match(css, /\.coc7th-metric-value\.coc7th-derived-max \{[^}]*font-weight:\s*800/);

  // Mark-only updates preserve the mounted tab body and its scroll offset.
  assert.match(client, /isCocMarkOnlyUpdate/);
  assert.match(client, /function tryMarkOnlyUpdate\(/);
  assert.match(client, /if \(data && tryMarkOnlyUpdate\(sheet, options, data\)\) return;/);
  assert.match(client, /box\.checked = data\.skillMarks\[key\] === true;/);
  assert.match(client, /box\.checked = skill\.marked;/);
  assert.match(client, /if \(body !== tabBody \|\| !body\.isConnected\) return;/);
  assert.match(client, /if \(currentSheet && tabBody && tabBody\.isConnected\)/);
  assert.match(app, /if \(moduleRendersSheet\) \{[\s\S]*?\} else \{\s*sheetContent\.replaceChildren\(\);/);

  // Sanity checks are visibly distinct while ordinary d100 checks stay plain.
  assert.match(client, /const sanityCheck = details\.check\?\.kind === 'sanity'/);
  assert.match(client, /coc-roll-badge coc-sanity-badge', 'Проверка рассудка'/);
  assert.match(client, /if \(sanityCheck && canApplySanityDamage\(roll\)\)/);
  assert.match(app, /sanityCheck \? 'Проверка рассудка' : 'Проверка d100'/);
  assert.match(app, /is-sanity-check/);
  assert.match(app, /is-sanity-damage/);
  assert.match(css, /\.coc-roll-card\.is-sanity-check \{/);
  assert.match(css, /\.dice-entry-coc\.is-sanity-check \{/);

  // The damage dialog offers fixed/dice modes, the allowed sides and a formula preview.
  assert.match(client, /coc-sanity-damage-dialog/);
  assert.match(client, /Фиксированное значение/);
  assert.match(client, /Количество кубиков/);
  assert.match(client, /COC_SANITY_DAMAGE_SIDES/);
  assert.match(client, /cocSanityDamageFormula/);
  assert.match(client, /context\.services\.command\('dice:coc:sanity-damage', payload\)/);
  assert.match(client, /mode: 'fixed', value, bonus/);
  assert.match(client, /mode: 'dice', sides, count, bonus/);
  assert.match(client, /function renderSanityDamageCard/);
  assert.match(damage, /COC_SANITY_DAMAGE_SIDES = \[1, 2, 3, 4, 10, 100\]/);
  assert.match(css, /\.coc7th-card\.coc-sanity-damage-dialog \{[^}]*left:\s*50%/);
  assert.match(css, /\.coc7th-card\.coc-sanity-damage-dialog \{[^}]*transform:/);

  // The dialog reuses the floating-card pointer drag and stays fully on screen.
  assert.match(client, /function makeFloatingCardDraggable\(/);
  assert.match(client, /header\.classList\.add\('coc7th-card-drag-handle'\)/);
  assert.match(client, /event\.target\.closest\('button, input, select, textarea, a, \[role="button"\]'\)/);
  assert.match(client, /panel\.style\.transform = 'none'/);
  assert.match(client, /makeFloatingCardDraggable\(panel, header, \{ keepInViewport: true \}\)/);
  assert.match(client, /window\.innerHeight - panel\.offsetHeight - 8/);
  assert.match(client, /function makeCombatCardDraggable\(panel: HTMLElement, header: HTMLElement\): void \{[\s\S]*?makeFloatingCardDraggable\(panel, header/);
});

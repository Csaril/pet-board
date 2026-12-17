import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  COC_SANITY_DAMAGE_SIDES,
  cocSanityDamageFormula,
} from '../src/modules/system/coc-7th/damage.js';
import { cocSanityMax } from '../src/modules/system/coc-7th/derived.js';
import { parseCoc7thSheetData } from '../src/modules/system/coc-7th/schema.js';
import type { DiceRollEntry } from '../src/shared/board.js';
import { BoardCommandError } from './board.js';
import { RoomStore, type Identity } from './store.js';
import { loadSystemServer } from './system-registry.js';
import { executeSheetCommand } from './sheets.js';
import { buildServer } from './index.js';
import { configFor, nextMessage } from './test-helpers.js';

const GM: Identity = { participantId: 'gm-1', name: 'Keeper', role: 'gm' };
const PLAYER: Identity = { participantId: 'player-1', name: 'Ari', role: 'player' };

function tempDir(label: string): string {
  return mkdtempSync(join(tmpdir(), `tabletop-coc-sanity-${label}-`));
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

function sequence(values: readonly number[]): (min: number, max: number) => number {
  let index = 0;
  return (min) => {
    assert.equal(min, 1);
    return values[index++ % values.length]!;
  };
}

async function sanityRoll(
  store: RoomStore,
  identity: Identity,
  command: Record<string, unknown>,
  randomInt: (min: number, max: number) => number = sequence([1]),
): Promise<DiceRollEntry> {
  const module = await loadSystemServer('coc-7th', '1.0.0');
  assert.ok(module.createRoll, 'CoC module exposes createRoll');
  return module.createRoll({
    store,
    identity,
    command: { type: 'dice:coc:sanity-damage', ...command },
    activeSystem: { id: 'coc-7th', version: '1.0.0' },
    randomInt,
  });
}

async function setupSheet(store: RoomStore): Promise<{ sheetId: string; gm: Identity; player: Identity }> {
  const gm = store.getSession('gm-session')!;
  const player = store.getSession('player-session')!;
  await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Оккультист' });
  const sheetId = store.getSheetsFor(gm)[0]!.id;
  store.assignSheet(sheetId, player.participantId, player.name);
  const setField = (field: string, value: unknown) =>
    executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
  await setField('sanity.current', 50);
  await setField('skills.cthulhu_mythos', 12);
  return { sheetId, gm, player };
}

test('sanity damage formula formats fixed and dice modes with signed bonuses', () => {
  assert.deepEqual([...COC_SANITY_DAMAGE_SIDES], [1, 2, 3, 4, 10, 100]);
  assert.equal(cocSanityDamageFormula({ mode: 'fixed', fixed: 7, bonus: 0 }), '7');
  assert.equal(cocSanityDamageFormula({ mode: 'fixed', fixed: 7, bonus: 2 }), '7 + 2');
  assert.equal(cocSanityDamageFormula({ mode: 'fixed', fixed: 7, bonus: -3 }), '7 - 3');
  assert.equal(cocSanityDamageFormula({ mode: 'dice', count: 3, sides: 4, bonus: 0 }), '3d4');
  assert.equal(cocSanityDamageFormula({ mode: 'dice', count: 1, sides: 100, bonus: 5 }), '1d100 + 5');
  assert.equal(cocSanityDamageFormula({ mode: 'dice', count: 2, sides: 10, bonus: -1 }), '2d10 - 1');
});

test('a fixed sanity damage roll is applied once, clamped and recorded without touching the maximum', () =>
  withStore('fixed', async (store) => {
    const { sheetId, player } = await setupSheet(store);
    const command = {
      requestId: 'fixed-damage-1', sheetId, mode: 'fixed', value: 7, bonus: 2,
    };
    const entry = await sanityRoll(store, player, command);

    assert.equal(entry.kind, 'coc');
    assert.equal(entry.characterId, sheetId);
    assert.equal(entry.characterOwnerId, player.participantId);
    assert.equal(entry.characteristicName, 'Урон по разуму');
    assert.deepEqual(entry.dice, []);
    assert.equal(entry.total, 9);
    assert.equal(entry.sides, null);
    assert.equal(entry.requestId, 'fixed-damage-1');
    assert.deepEqual(entry.cocRoll?.sanityDamage, {
      sheetId,
      characterName: 'Оккультист',
      mode: 'fixed',
      fixed: 7,
      value: 7,
      sides: null,
      count: null,
      bonus: 2,
      formula: '7 + 2',
      groups: [],
      diceTotal: 0,
      total: 9,
      applied: 9,
      sanityBefore: 50,
      sanityAfter: 41,
      sanityMax: 87,
    });
    assert.equal(store.getSheet(sheetId)?.systemData ? parseCoc7thSheetData(store.getSheet(sheetId)?.systemData).sanity.current : null, 41);
    const stored = parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);
    assert.equal(stored.sanity.max, null, 'damage never writes the derived maximum');
    assert.equal(cocSanityMax(stored), 87);
    assert.equal(store.getDiceRolls().filter((roll) => roll.id === entry.id).length, 1);
    assert.equal(store.findDiceRollByRequestId('fixed-damage-1')?.id, entry.id);

    // Repeating the same event with the same requestId is a no-op.
    const repeated = await sanityRoll(store, player, command);
    assert.equal(repeated.id, entry.id);
    assert.equal(parseCoc7thSheetData(store.getSheet(sheetId)?.systemData).sanity.current, 41);
    assert.equal(store.getDiceRolls().length, 1, 'one event produces one history entry');
  }));

test('a dice sanity damage roll uses the shared generator, bonus and history snapshot', () =>
  withStore('dice', async (store) => {
    const { sheetId, player } = await setupSheet(store);
    const entry = await sanityRoll(
      store,
      player,
      { type: 'dice:coc:sanity', requestId: 'dice-damage-1', sheetId, mode: 'dice', sides: 4, count: 3, bonus: -1 },
      sequence([4, 2, 3]),
    );

    assert.deepEqual(entry.dice, [4, 2, 3]);
    assert.equal(entry.sides, 4);
    assert.equal(entry.total, 8, 'rolled dice 9 plus bonus −1');
    assert.deepEqual(entry.cocRoll?.sanityDamage, {
      sheetId,
      characterName: 'Оккультист',
      mode: 'dice',
      fixed: null,
      value: null,
      sides: 4,
      count: 3,
      bonus: -1,
      formula: '3d4 - 1',
      groups: [{ count: 3, sides: 4, values: [4, 2, 3] }],
      diceTotal: 9,
      total: 8,
      applied: 8,
      sanityBefore: 50,
      sanityAfter: 42,
      sanityMax: 87,
    });

    // The current sanity can never fall below zero; history keeps raw total and applied amount.
    const setField = (field: string, value: unknown) =>
      executeSheetCommand(store, store.getSession('gm-session')!, { type: 'sheet:coc:field', sheetId, field, value });
    await setField('sanity.current', 5);
    const clamped = await sanityRoll(
      store,
      player,
      { requestId: 'clamp-1', sheetId, mode: 'dice', sides: 1, count: 1, bonus: 9 },
      sequence([1]),
    );
    assert.equal(clamped.cocRoll?.sanityDamage?.total, 10);
    assert.equal(clamped.cocRoll?.sanityDamage?.applied, 5);
    assert.equal(clamped.cocRoll?.sanityDamage?.sanityAfter, 0);
    assert.equal(parseCoc7thSheetData(store.getSheet(sheetId)?.systemData).sanity.current, 0);

    // A missing Mythos skill leaves the recorded maximum unknown.
    await setField('skills.cthulhu_mythos', null);
    const unknownMax = await sanityRoll(
      store,
      player,
      { requestId: 'unknown-max-1', sheetId, mode: 'fixed', value: 0, bonus: 0 },
    );
    assert.equal(unknownMax.cocRoll?.sanityDamage?.sanityMax, null);
    assert.equal(unknownMax.cocRoll?.sanityDamage?.applied, 0);
  }));

test('sanity damage rejects invalid input, negative damage and unauthorized users without side effects', () =>
  withStore('validation', async (store) => {
    const { sheetId, gm, player } = await setupSheet(store);
    store.createSession('other-session', { name: 'Bo', role: 'player' }, Date.now() + 60_000);
    const other = store.getSession('other-session')!;
    const historySize = () => store.getDiceRolls().length;
    const current = () => parseCoc7thSheetData(store.getSheet(sheetId)?.systemData).sanity.current;

    const invalid: Array<[Record<string, unknown>, RegExp]> = [
      [{ sheetId, mode: 'fixed', value: 1, extra: true }, /Некорректная команда/],
      [{ sheetId, mode: 'fixed', value: 1, formula: '99' }, /Некорректная команда/],
      [{ sheetId: undefined, mode: 'fixed', value: 1 }, /Не указан лист/],
      [{ sheetId: 'missing', mode: 'fixed', value: 1 }, /не найден/],
      [{ sheetId, mode: 'heal', value: 1 }, /Режим/],
      [{ sheetId, mode: 'fixed' }, /Укажите фиксированный/],
      [{ sheetId, mode: 'fixed', value: 1, sides: 4 }, /не смешивается/],
      [{ sheetId, mode: 'dice', value: 1, sides: 4 }, /не смешивается/],
      [{ sheetId, mode: 'dice', count: 1 }, /Выберите грани/],
      [{ sheetId, mode: 'fixed', value: 1, fixed: 1 }, /указан дважды/],
      ...([0, 5, 6, 20, 1000, '10'] as unknown[]).map((sides): [Record<string, unknown>, RegExp] =>
        [{ sheetId, mode: 'dice', sides, count: 1 }, /Допустимые кубики/]),
      ...([0, 101, 1.5, '2'] as unknown[]).map((count): [Record<string, unknown>, RegExp] =>
        [{ sheetId, mode: 'dice', sides: 4, count }, /Количество кубиков/]),
      ...([10000, -10000, 1.5, '0'] as unknown[]).map((bonus): [Record<string, unknown>, RegExp] =>
        [{ sheetId, mode: 'fixed', value: 1, bonus }, /Бонус или штраф/]),
      ...([-1, 10000, 1.5, '1'] as unknown[]).map((value): [Record<string, unknown>, RegExp] =>
        [{ sheetId, mode: 'fixed', value }, /Фиксированный урон/]),
      [{ sheetId, mode: 'fixed', value: 4, bonus: -5 }, /не может быть отрицательным/],
    ];
    for (const [command, pattern] of invalid) {
      await assert.rejects(() => sanityRoll(store, player, command), pattern);
    }
    await assert.rejects(
      () => sanityRoll(store, player, { requestId: 'x'.repeat(97), sheetId, mode: 'fixed', value: 1 }),
      /Некорректный идентификатор запроса/,
    );
    await assert.rejects(
      () => sanityRoll(store, player, { sheetId, mode: 'dice', sides: 1, count: 1, bonus: -2 }, sequence([1])),
      (error: unknown) => error instanceof BoardCommandError && /не может быть отрицательным/.test(error.message),
    );
    assert.equal(historySize(), 0, 'rejected commands are never written to history');
    assert.equal(current(), 50);

    // Another player cannot spend the assigned character's sanity; the GM can.
    await assert.rejects(
      () => sanityRoll(store, other, { sheetId, mode: 'fixed', value: 5, bonus: 0 }),
      /чужому листу/,
    );
    assert.equal(current(), 50);
    const byGm = await sanityRoll(store, gm, { requestId: 'gm-allowed', sheetId, mode: 'fixed', value: 5, bonus: 0 });
    assert.equal(byGm.cocRoll?.sanityDamage?.applied, 5);
    assert.equal(current(), 45);

    // An unassigned sheet or a cleared current sanity cannot receive damage.
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Без игрока' });
    const unassigned = store.getSheetsFor(gm).find((sheet) => sheet.characterName === 'Без игрока')!;
    await assert.rejects(
      () => sanityRoll(store, gm, { sheetId: unassigned.id, mode: 'fixed', value: 1, bonus: 0 }),
      /не назначен игроку/,
    );
    await executeSheetCommand(store, gm, {
      type: 'sheet:coc:field', sheetId, field: 'sanity.current', value: null,
    });
    await assert.rejects(
      () => sanityRoll(store, gm, { sheetId, mode: 'fixed', value: 1, bonus: 0 }),
      /Текущий рассудок не заполнен/,
    );
  }));

test('sanity damage and history survive reopening the room store', async () => {
  const dataDir = tempDir('restart');
  let store = new RoomStore(dataDir, 'Campaign');
  try {
    store.initializeSystem('coc-7th', '1.0.0');
    store.createSession('gm-session', { name: GM.name, role: 'gm' }, Date.now() + 60_000);
    store.createSession('player-session', { name: PLAYER.name, role: 'player' }, Date.now() + 60_000);
    const { sheetId, player } = await setupSheet(store);
    const entry = await sanityRoll(
      store,
      player,
      { requestId: 'restart-damage', sheetId, mode: 'dice', sides: 10, count: 2, bonus: 3 },
      sequence([10, 7]),
    );
    store.close();

    store = new RoomStore(dataDir, 'Campaign');
    const data = parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);
    assert.equal(data.sanity.current, 30);
    assert.equal(data.sanity.max, null);
    assert.equal(cocSanityMax(data), 87);
    const restored = store.getDiceRolls().find((roll) => roll.id === entry.id);
    assert.ok(restored, 'the damage roll remains in shared history');
    assert.equal(restored.cocRoll?.sanityDamage?.formula, '2d10 + 3');
    assert.deepEqual(restored.cocRoll?.sanityDamage?.groups, [{ count: 2, sides: 10, values: [10, 7] }]);
    assert.equal(restored.cocRoll?.sanityDamage?.applied, 20);
    assert.equal(restored.cocRoll?.sanityDamage?.sanityBefore, 50);
    assert.equal(restored.cocRoll?.sanityDamage?.sanityAfter, 30);
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('sanity damage synchronizes over WebSocket and refuses a repeated requestId or foreign player', async () => {
  const dataDir = tempDir('sync');
  const config = configFor(dataDir, { roomName: 'CoC Sanity' });
  const store = new RoomStore(dataDir, config.roomName);
  const rolls = [4, 3];
  let rollIndex = 0;
  const app = await buildServer({
    config,
    store,
    logger: false,
    randomInt: (min, max) => {
      assert.equal(min, 1);
      const value = rolls[rollIndex++ % rolls.length]!;
      return value < max ? value : max - 1;
    },
  });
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
    const ackFor = (socket: WebSocket, requestId: string) =>
      nextMessage(socket, (message) => message.type === 'command:result' && message.requestId === requestId, `ack ${requestId}`);
    const sendAck = async (socket: WebSocket, input: Record<string, unknown>, requestId: string) => {
      const ack = ackFor(socket, requestId);
      socket.send(JSON.stringify({ ...input, requestId }));
      return ack;
    };
    const sendExpectState = async (
      socket: WebSocket,
      input: Record<string, unknown>,
      requestId: string,
      target: WebSocket,
      predicate: (message: Record<string, unknown>) => boolean,
    ) => {
      const ack = ackFor(socket, requestId);
      const state = nextMessage(target, predicate, `state ${requestId}`);
      socket.send(JSON.stringify({ ...input, requestId }));
      return { ack: await ack, state: await state };
    };
    const currentSanity = (state: Record<string, unknown>, sheetId: string): number | null => {
      const sheets = state.sheets as Array<{ id: string; systemData: unknown }>;
      return parseCoc7thSheetData(sheets.find((sheet) => sheet.id === sheetId)?.systemData).sanity.current;
    };

    const gm = await connect(await login('Keeper', 'gm'));
    const player = await connect(await login('Ari', 'player'));
    const other = await connect(await login('Bo', 'player'));

    const initialized = await sendAck(gm.socket, {
      type: 'room:system:initialize', systemId: 'coc-7th', version: '1.0.0',
    }, 'init');
    assert.equal(initialized.ok, true);
    const created = await sendExpectState(
      gm.socket,
      { type: 'sheet:create', characterName: 'Оккультист' },
      'create',
      gm.socket,
      (message) => message.type === 'room:state'
        && Array.isArray(message.sheets)
        && message.sheets.some((sheet) => (sheet as { characterName?: string }).characterName === 'Оккультист'),
    );
    assert.equal(created.ack.ok, true);
    const sheetId = store.getSheets().find((sheet) => sheet.characterName === 'Оккультист')!.id;
    const playerId = (player.state.identity as { participantId: string }).participantId;
    const assigned = await sendExpectState(
      gm.socket,
      { type: 'sheet:assign', id: sheetId, playerId },
      'assign',
      gm.socket,
      (message) => message.type === 'room:state'
        && Array.isArray(message.sheets)
        && (message.sheets as Array<{ id: string; assignedPlayerId?: string }>)
          .some((sheet) => sheet.id === sheetId && sheet.assignedPlayerId === playerId),
    );
    assert.equal(assigned.ack.ok, true);
    assert.equal((await sendAck(gm.socket, {
      type: 'sheet:coc:field', sheetId, field: 'sanity.current', value: 30,
    }, 'sanity-current')).ok, true);
    assert.equal((await sendAck(gm.socket, {
      type: 'sheet:coc:field', sheetId, field: 'skills.cthulhu_mythos', value: 12,
    }, 'mythos')).ok, true);

    const playerState = nextMessage(player.socket, (message) => message.type === 'room:state', 'player damage state');
    const gmState = nextMessage(gm.socket, (message) => message.type === 'room:state', 'GM damage state');
    const damageAck = ackFor(player.socket, 'ws-damage-1');
    player.socket.send(JSON.stringify({
      type: 'dice:coc:sanity-damage', requestId: 'ws-damage-1', sheetId,
      mode: 'dice', sides: 4, count: 2, bonus: 1,
    }));
    const [damageResult, stateForPlayer, stateForGm] = await Promise.all([damageAck, playerState, gmState]);
    assert.equal(damageResult.ok, true, String(damageResult.error ?? ''));
    assert.equal(currentSanity(stateForPlayer, sheetId), 22);
    assert.equal(currentSanity(stateForGm, sheetId), 22);
    for (const state of [stateForPlayer, stateForGm]) {
      const rollsInState = state.diceRolls as DiceRollEntry[];
      assert.equal(rollsInState.length, 1);
      const damage = rollsInState[0]!.cocRoll?.sanityDamage;
      assert.equal(damage?.formula, '2d4 + 1');
      assert.deepEqual(damage?.groups, [{ count: 2, sides: 4, values: [4, 3] }]);
      assert.equal(damage?.total, 8);
      assert.equal(damage?.applied, 8);
      assert.equal(damage?.sanityBefore, 30);
      assert.equal(damage?.sanityAfter, 22);
      assert.equal(damage?.sanityMax, 87);
    }

    // The same requestId is idempotent even when resent over the socket.
    const repeatAck = ackFor(player.socket, 'ws-damage-1');
    const repeatState = nextMessage(player.socket, (message) => message.type === 'room:state', 'repeat state');
    player.socket.send(JSON.stringify({
      type: 'dice:coc:sanity-damage', requestId: 'ws-damage-1', sheetId,
      mode: 'dice', sides: 4, count: 2, bonus: 1,
    }));
    const [repeated, repeatedState] = await Promise.all([repeatAck, repeatState]);
    assert.equal(repeated.ok, true);
    assert.equal(currentSanity(repeatedState, sheetId), 22, 'no second deduction');
    assert.equal((repeatedState.diceRolls as DiceRollEntry[]).length, 1, 'no second history entry');
    assert.equal(store.getDiceRolls().length, 1);

    // A foreign player cannot spend sanity on a sheet assigned to another player.
    const forbidden = await sendAck(other.socket, {
      type: 'dice:coc:sanity-damage', sheetId, mode: 'fixed', value: 5, bonus: 0,
    }, 'ws-forbidden');
    assert.equal(forbidden.ok, false);
    assert.match(String(forbidden.error ?? ''), /чужому листу/);
    assert.equal(parseCoc7thSheetData(store.getSheet(sheetId)?.systemData).sanity.current, 22);
    assert.equal(store.getDiceRolls().length, 1);
  } finally {
    await Promise.all(sockets.map((socket) => new Promise<void>((resolve) => {
      if (socket.readyState === WebSocket.CLOSED) return resolve();
      socket.once('close', () => resolve());
      socket.close();
    })));
    await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

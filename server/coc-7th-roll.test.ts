import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  COC_DEGREE_LABELS,
  COC_MODIFIERS,
  cocDegree,
  cocModifierCaption,
  cocModifierLabel,
  cocRollCount,
  cocSelectResult,
  rollCocCheck,
  type CocModifier,
} from '../src/modules/system/coc-7th/roll.js';
import { parseCoc7thSheetData } from '../src/modules/system/coc-7th/schema.js';
import type { DiceRollEntry } from '../src/shared/board.js';
import { RoomStore, type Identity } from './store.js';
import { loadSystemServer } from './system-registry.js';
import { BoardCommandError, SYSTEM_MISMATCH } from './board.js';
import { executeSheetCommand } from './sheets.js';
import { buildServer } from './index.js';
import { configFor, nextMessage } from './test-helpers.js';

const GM: Identity = { participantId: 'gm-1', name: 'Keeper', role: 'gm' };
const PLAYER: Identity = { participantId: 'player-1', name: 'Ari', role: 'player' };

function tempDir(label: string): string {
  return mkdtempSync(join(tmpdir(), `tabletop-coc-roll-${label}-`));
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

/** Deterministic d100 generator that consumes the supplied values in order. */
function sequence(values: readonly number[]): (min: number, max: number) => number {
  let index = 0;
  return (min, max) => {
    assert.equal(min, 1);
    assert.equal(max, 101);
    return values[index++ % values.length]!;
  };
}

async function createRoll(
  store: RoomStore,
  identity: Identity,
  command: Record<string, unknown>,
  randomInt: (min: number, max: number) => number,
  activeSystem = { id: 'coc-7th', version: '1.0.0' },
): Promise<DiceRollEntry> {
  const module = await loadSystemServer(activeSystem.id, activeSystem.version);
  assert.ok(module.createRoll, 'the target module must expose a roll');
  return module.createRoll({ store, identity, command, activeSystem, randomInt });
}

/* ---------- Generation and selection ---------- */

test('the modifier maps to 1, 2 or 3 independent d100 dice', () => {
  assert.equal(cocRollCount(0), 1);
  assert.equal(cocRollCount(1), 2);
  assert.equal(cocRollCount(2), 3);
  assert.equal(cocRollCount(-1), 2);
  assert.equal(cocRollCount(-2), 3);
});

test('a single d100 is used for modifier 0', () => {
  const details = rollCocCheck(50, 0, sequence([42]));
  assert.deepEqual(details.rolls, [42]);
  assert.equal(details.selected, 42);
  assert.equal(details.modifier, 0);
  assert.equal(details.difficulty, 50);
});

test('+1 rolls two d100 and keeps the lower value', () => {
  const details = rollCocCheck(100, 1, sequence([72, 18]));
  assert.deepEqual(details.rolls, [72, 18]);
  assert.equal(details.selected, 18);
});

test('+2 rolls three d100 and keeps the lowest value', () => {
  const details = rollCocCheck(100, 2, sequence([65, 43, 12]));
  assert.deepEqual(details.rolls, [65, 43, 12]);
  assert.equal(details.selected, 12);
});

test('−1 rolls two d100 and keeps the higher value', () => {
  const details = rollCocCheck(100, -1, sequence([21, 76]));
  assert.deepEqual(details.rolls, [21, 76]);
  assert.equal(details.selected, 76);
});

test('−2 rolls three d100 and keeps the highest value', () => {
  const details = rollCocCheck(100, -2, sequence([13, 41, 88]));
  assert.deepEqual(details.rolls, [13, 41, 88]);
  assert.equal(details.selected, 88);
});

test('selection helpers are deterministic for every modifier', () => {
  assert.equal(cocSelectResult([5], 0), 5);
  assert.equal(cocSelectResult([72, 18], 1), 18);
  assert.equal(cocSelectResult([65, 43, 12], 2), 12);
  assert.equal(cocSelectResult([21, 76], -1), 76);
  assert.equal(cocSelectResult([13, 41, 88], -2), 88);
  assert.throws(() => cocSelectResult([], 0), /Нет результатов/);
});

/* ---------- Success grades ---------- */

test('natural results 1–10 are always an extreme success and 91–100 a critical failure', () => {
  assert.equal(cocDegree(1, 100), 'extreme-success');
  assert.equal(cocDegree(10, 100), 'extreme-success');
  assert.equal(cocDegree(8, 5), 'extreme-success', 'the special 1–10 rule beats a low difficulty');
  assert.equal(cocDegree(91, 100), 'critical-failure');
  assert.equal(cocDegree(100, 100), 'critical-failure');
  assert.equal(cocDegree(95, 100), 'critical-failure');
});

test('ordinary thresholds use D/5, D/2 and D without rounding up', () => {
  // Difficulty 60: D/5 = 12, D/2 = 30, D = 60.
  assert.equal(cocDegree(12, 60), 'extreme-success');
  assert.equal(cocDegree(13, 60), 'hard-success', 'just above the extreme threshold');
  assert.equal(cocDegree(30, 60), 'hard-success');
  assert.equal(cocDegree(31, 60), 'success', 'just above the hard threshold');
  assert.equal(cocDegree(60, 60), 'success', 'a result equal to difficulty still succeeds');
  assert.equal(cocDegree(61, 60), 'failure', 'just above difficulty fails');

  // Difficulty 52: D/5 = 10.4, so 11 is hard rather than extreme.
  assert.equal(cocDegree(11, 52), 'hard-success', '11 is not rounded into the extreme band');

  // Difficulty 50: D/5 = 10, D/2 = 25.
  assert.equal(cocDegree(25, 50), 'hard-success');
  assert.equal(cocDegree(26, 50), 'success');
  assert.equal(cocDegree(50, 50), 'success');
  assert.equal(cocDegree(51, 50), 'failure');
});

test('90 is graded normally while 91 and 100 are critical failures even at difficulty 100', () => {
  assert.equal(cocDegree(90, 100), 'success');
  assert.equal(cocDegree(90, 40), 'failure');
  assert.equal(cocDegree(91, 100), 'critical-failure');
  assert.equal(cocDegree(100, 100), 'critical-failure');
});

test('every degree has a stable Russian label', () => {
  assert.deepEqual(COC_DEGREE_LABELS, {
    'extreme-success': 'Экстремальный успех',
    'hard-success': 'Трудный успех',
    success: 'Успех',
    failure: 'Провал',
    'critical-failure': 'Критический провал',
  });
});

test('modifier labels and captions match the five visible states', () => {
  assert.deepEqual([...COC_MODIFIERS], [-2, -1, 0, 1, 2]);
  assert.deepEqual(COC_MODIFIERS.map(cocModifierLabel), ['−2', '−1', '0', '+1', '+2']);
  assert.equal(cocModifierCaption(2), '3 броска, выбрать лучший');
  assert.equal(cocModifierCaption(1), '2 броска, выбрать лучший');
  assert.equal(cocModifierCaption(0), 'обычный бросок');
  assert.equal(cocModifierCaption(-1), '2 броска, выбрать худший');
  assert.equal(cocModifierCaption(-2), '3 броска, выбрать худший');
});

/* ---------- Input validation ---------- */

test('difficulty must be an integer from 1 to 100', () => {
  for (const difficulty of [0, 101, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => rollCocCheck(difficulty, 0, sequence([50])), /Сложность/);
  }
  assert.equal(rollCocCheck(1, 0, sequence([1])).difficulty, 1);
  assert.equal(rollCocCheck(100, 0, sequence([100])).difficulty, 100);
});

test('the generator must return integers inside 1..100 for every die', () => {
  for (const value of [0, 101, 42.5, Number.NaN]) {
    assert.throws(() => rollCocCheck(50, 1, sequence([50, value])), /вне диапазона d100/);
  }
});

/* ---------- Server roll ---------- */

test('the server roll stores every die, the selected result and the frozen details', () =>
  withStore('store', async (store) => {
    const player = store.getSession('player-session')!;
    const entry = await createRoll(store, player, { type: 'dice:coc', difficulty: 50, modifier: 1 }, sequence([72, 18]));
    assert.equal(entry.kind, 'coc');
    assert.equal(entry.systemId, 'coc-7th');
    assert.equal(entry.systemVersion, '1.0.0');
    assert.deepEqual(entry.dice, [72, 18]);
    assert.deepEqual(entry.keptDice, [18]);
    assert.equal(entry.sides, 100);
    assert.equal(entry.total, 18);
    assert.equal(entry.characteristicBonus, null);
    assert.equal(entry.critical, null);
    assert.equal(entry.category, 'success');
    assert.deepEqual(entry.cocRoll, {
      difficulty: 50, modifier: 1, rolls: [72, 18], selected: 18, degree: 'hard-success',
    });
    assert.equal(entry.authorId, player.participantId);
    assert.equal(entry.actorId, player.participantId);
    assert.match(entry.createdAt, /^\d{4}-\d{2}-\d{2}T/);

    store.saveDiceRoll(entry);
    const stored = store.getDiceRolls()[0]!;
    assert.equal(stored.kind, 'coc');
    assert.deepEqual(stored.dice, [72, 18]);
    assert.equal(stored.total, 18);
    assert.deepEqual(stored.cocRoll, {
      difficulty: 50, modifier: 1, rolls: [72, 18], selected: 18, degree: 'hard-success',
    });
    assert.equal(stored.bleachRoll, null, 'CoC details never masquerade as a Bleach roll');
  }));

test('a critical failure is stored with the critical flag and failure category', () =>
  withStore('critical', async (store) => {
    const player = store.getSession('player-session')!;
    const entry = await createRoll(store, player, { type: 'dice:coc', difficulty: 100, modifier: 0 }, sequence([95]));
    assert.equal(entry.total, 95);
    assert.equal(entry.category, 'failure');
    assert.equal(entry.critical, 'critical-failure');
    assert.equal(entry.cocRoll?.degree, 'critical-failure');
  }));

test('a client cannot submit dice, totals, degrees or other fields', () =>
  withStore('client-fields', async (store) => {
    const player = store.getSession('player-session')!;
    for (const extra of [
      { dice: [42] }, { total: 42 }, { selected: 42 }, { degree: 'extreme-success' },
      { keptDice: [42] }, { sides: 100 }, { systemId: 'coc-7th' }, { actorId: 'someone' },
    ]) {
      await assert.rejects(
        () => createRoll(store, player, { type: 'dice:coc', difficulty: 50, modifier: 0, ...extra }, sequence([42])),
        (error: unknown) => error instanceof BoardCommandError,
      );
    }
    for (const difficulty of [0, 101, '50', 50.5]) {
      await assert.rejects(
        () => createRoll(store, player, { type: 'dice:coc', difficulty, modifier: 0 }, sequence([42])),
        /Сложность/,
      );
    }
    for (const modifier of [3, -3, '1', 1.5]) {
      await assert.rejects(
        () => createRoll(store, player, { type: 'dice:coc', difficulty: 50, modifier }, sequence([42])),
        /Бонус или штраф/,
      );
    }
  }));

test('the module refuses another room pair instead of trusting the client', async () => {
  await withStore('pair', async (store) => {
    const player = store.getSession('player-session')!;
    const module = await loadSystemServer('coc-7th', '1.0.0');
    for (const activeSystem of [
      { id: 'pbta-2d6', version: '1.0.0' },
      { id: 'nechronica', version: '1.3.0' },
      { id: 'coc-7th', version: '1.1.0' },
    ]) {
      assert.throws(
        () => module.createRoll!({ store, identity: player, command: { type: 'dice:coc', difficulty: 50, modifier: 0 }, activeSystem, randomInt: sequence([42]) }),
        (error: unknown) => error instanceof BoardCommandError && error.code === SYSTEM_MISMATCH,
      );
    }
  });
});

test('PbtA, Nechronica and Bleach-WTM do not handle the CoC roll', async () => {
  for (const [id, version] of [['pbta-2d6', '1.0.0'], ['nechronica', '1.3.0'], ['bleach-wtm', '1.3.0']] as const) {
    const module = await loadSystemServer(id, version);
    assert.notEqual(module.handlesRollCommand?.('dice:coc'), true, `${id} must not claim dice:coc`);
  }
  const coc = await loadSystemServer('coc-7th', '1.0.0');
  assert.equal(coc.handlesRollCommand?.('dice:coc'), true);
  assert.notEqual(coc.handlesRollCommand?.('dice:bleach'), true);
});

test('sheet commands and the roll command stay isolated', () =>
  withStore('sheet-command', async (store) => {
    const player = store.getSession('player-session')!;
    await assert.rejects(
      () => executeSheetCommand(store, player, { type: 'dice:coc', difficulty: 50, modifier: 0 }),
      (error: unknown) => error instanceof BoardCommandError,
    );
  }));

test('each room keeps its own CoC roll history', async () => {
  const leftDir = tempDir('left');
  const rightDir = tempDir('right');
  const left = new RoomStore(leftDir, 'Left');
  const right = new RoomStore(rightDir, 'Right');
  try {
    left.initializeSystem('coc-7th', '1.0.0');
    right.initializeSystem('coc-7th', '1.0.0');
    left.createSession('p', { name: 'Ari', role: 'player' }, Date.now() + 60_000);
    right.createSession('p', { name: 'Bo', role: 'player' }, Date.now() + 60_000);
    const leftEntry = await createRoll(left, left.getSession('p')!, { type: 'dice:coc', difficulty: 50, modifier: 0 }, sequence([23]));
    left.saveDiceRoll(leftEntry);
    assert.equal(left.getDiceRolls().length, 1);
    assert.equal(right.getDiceRolls().length, 0, 'the other room never sees the roll');
    assert.equal(right.getDiceRolls().some((roll) => roll.id === leftEntry.id), false);
  } finally {
    left.close();
    right.close();
    rmSync(leftDir, { recursive: true, force: true });
    rmSync(rightDir, { recursive: true, force: true });
  }
});

test('a CoC roll survives reopening the room store', async () => {
  const dataDir = tempDir('reload');
  let rollId = '';
  const first = new RoomStore(dataDir, 'Campaign');
  try {
    first.initializeSystem('coc-7th', '1.0.0');
    first.createSession('p', { name: 'Ari', role: 'player' }, Date.now() + 60_000);
    const entry = await createRoll(first, first.getSession('p')!, { type: 'dice:coc', difficulty: 40, modifier: -1 }, sequence([21, 76]));
    first.saveDiceRoll(entry);
    rollId = entry.id;
  } finally {
    first.close();
  }

  const reopened = new RoomStore(dataDir, 'Campaign');
  try {
    const stored = reopened.getDiceRolls().find((roll) => roll.id === rollId);
    assert.ok(stored, 'the persisted roll must still be in the shared history');
    assert.equal(stored.kind, 'coc');
    assert.equal(stored.total, 76);
    assert.deepEqual(stored.cocRoll, {
      difficulty: 40, modifier: -1, rolls: [21, 76], selected: 76, degree: 'failure',
    });
  } finally {
    reopened.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('automatic checks accept a legitimate difficulty of 0 while manual rolls keep 1–100', () => {
  const details = rollCocCheck(0, 0, sequence([5]), { minimumDifficulty: 0, maximumDifficulty: 9999 });
  assert.equal(details.difficulty, 0);
  assert.equal(details.selected, 5);
  assert.throws(() => rollCocCheck(0, 0, sequence([5])), /Сложность/);
  assert.equal(rollCocCheck(150, 0, sequence([50]), { minimumDifficulty: 0, maximumDifficulty: 9999 }).difficulty, 150);
});

/* ---------- Automatic sheet checks ---------- */

test('automatic sheet checks resolve the latest systemData value and freeze the check metadata', () =>
  withStore('auto-check', async (store) => {
    const gm = store.getSession('gm-session')!;
    const player = store.getSession('player-session')!;
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Археолог' });
    const sheetId = store.getSheetsFor(gm)[0]!.id;
    store.assignSheet(sheetId, player.participantId, player.name);
    const setField = (field: string, value: unknown) =>
      executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
    await setField('skills.anthropology', 40);
    await setField('characteristics.str', 55);
    await setField('sanity.current', 33);
    await setField('luck', 70);
    await setField('customSkills.add', { name: 'Фотография', value: 35 });

    const roll = (kind: string, key: string, difficulty: number, modifier: number, values: number[]) =>
      createRoll(store, player, {
        type: 'dice:coc', sheetId, checkKind: kind, checkKey: key, checkName: 'Клиентское имя',
        difficulty, modifier,
      }, sequence(values));

    // The client value is deliberately stale/tampered; the server uses the sheet.
    const skill = await roll('skill', 'anthropology', 99, 1, [72, 18]);
    assert.equal(skill.cocRoll?.difficulty, 40);
    assert.deepEqual(skill.cocRoll?.check, { kind: 'skill', key: 'anthropology', name: 'Антропология' });
    assert.equal(skill.characteristicName, 'Антропология');
    assert.equal(skill.characteristicBonus, 40);
    assert.equal(skill.characterId, sheetId);
    assert.equal(skill.characterOwnerId, player.participantId);
    assert.equal(skill.abilityCharacterName, 'Археолог');

    // A quick edit is reflected by the next check.
    await setField('skills.anthropology', 47);
    const fresh = await roll('skill', 'anthropology', 40, 0, [20]);
    assert.equal(fresh.cocRoll?.difficulty, 47);

    const characteristic = await roll('characteristic', 'str', 0, 0, [50]);
    assert.equal(characteristic.cocRoll?.difficulty, 55);
    assert.equal(characteristic.cocRoll?.check?.name, 'Сила');

    const sanity = await roll('sanity', 'sanity', 0, 0, [12]);
    assert.equal(sanity.cocRoll?.difficulty, 33);
    assert.equal(sanity.cocRoll?.check?.name, 'Рассудок');

    const luck = await roll('luck', 'luck', 0, 0, [12]);
    assert.equal(luck.cocRoll?.difficulty, 70);
    assert.equal(luck.cocRoll?.check?.name, 'Удача');

    const customId = parseCoc7thSheetData(store.getSheet(sheetId)?.systemData).customSkills[0]!.id;
    const custom = await roll('custom-skill', customId, 0, 0, [15]);
    assert.equal(custom.cocRoll?.difficulty, 35);
    assert.deepEqual(custom.cocRoll?.check, { kind: 'custom-skill', key: customId, name: 'Фотография' });

    // A legitimate 0 is preserved exactly, not replaced by 1 or a maximum.
    await setField('skills.accounting', 0);
    const zero = await roll('skill', 'accounting', 1, 0, [5]);
    assert.equal(zero.cocRoll?.difficulty, 0);
  }));

test('automatic checks reject missing values and foreign sheets but allow the GM', () =>
  withStore('auto-invalid', async (store) => {
    const gm = store.getSession('gm-session')!;
    const player = store.getSession('player-session')!;
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Археолог' });
    const sheetId = store.getSheetsFor(gm)[0]!.id;
    store.assignSheet(sheetId, player.participantId, player.name);
    const setField = (field: string, value: unknown) =>
      executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
    const command = (overrides: Record<string, unknown> = {}) => ({
      type: 'dice:coc', sheetId, checkKind: 'skill', checkKey: 'anthropology', difficulty: 40, modifier: 0, ...overrides,
    });

    await setField('skills.anthropology', null);
    await assert.rejects(() => createRoll(store, player, command(), sequence([10])), /нет корректного значения/);

    await setField('skills.anthropology', 40);
    const stranger: Identity = { participantId: 'player-2', name: 'Bo', role: 'player' };
    await assert.rejects(() => createRoll(store, stranger, command(), sequence([10])), /чужому листу/);
    const byGm = await createRoll(store, gm, command(), sequence([10]));
    assert.equal(byGm.cocRoll?.difficulty, 40, 'the GM may roll for an assigned sheet');

    await assert.rejects(
      () => createRoll(store, player, command({ sheetId: 'missing' }), sequence([10])),
      /не найден/,
    );
    await assert.rejects(
      () => createRoll(store, player, command({ checkKind: 'bogus' }), sequence([10])),
      /тип проверки/,
    );
    await assert.rejects(
      () => createRoll(store, player, command({ checkKey: 'missing-skill' }), sequence([10])),
      /нет корректного значения/,
    );
  }));

/* ---------- Interface and synchronisation ---------- */

test('the CoC client exposes the d100 menu in the shared roll-tools home', () => {
  const source = readFileSync('src/modules/system/coc-7th/client.ts', 'utf8');
  assert.match(source, /rollControlsHome\.append/);
  assert.match(source, /Игровые броски/);
  assert.match(source, /Сложность/);
  assert.match(source, /Бросить d100/);
  assert.match(source, /coc-roll-modifier/);
  assert.match(source, /COC_MODIFIERS/);
  assert.match(source, /command\('dice:coc'/);
  assert.match(source, /services\.openCheck/);
  assert.match(source, /checkKind/);
  assert.match(source, /attachCheckTrigger/);
  assert.match(source, /details\.check/);
  assert.match(source, /renderRollEntry/);
  // Every new check starts from the neutral modifier instead of reusing +1/-2.
  assert.match(source, /pendingCheckKey/);
  assert.match(source, /checkKey !== pendingCheckKey/);
  assert.doesNotMatch(source, /Math\.random|openRoll|prepareRoll/);
});

test('the roll result is broadcast to the room and persisted in shared history', async () => {
  const dataDir = tempDir('sync');
  const config = configFor(dataDir, { roomName: 'CoC Campaign' });
  const store = new RoomStore(dataDir, config.roomName);
  const values = [72, 18];
  let index = 0;
  const app = await buildServer({
    config, store, logger: false,
    randomInt: (_min, max) => {
      const candidate = values[index++ % values.length]!;
      return candidate < max ? candidate : max - 1;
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
      const socket = new WebSocket(`ws://${host}/ws`, { headers: { origin, cookie } }); sockets.push(socket);
      const initialState = nextMessage(socket, (message) => message.type === 'room:state', 'initial room state');
      await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
      return { socket, state: await initialState };
    };
    const command = async (socket: WebSocket, input: Record<string, unknown>, requestId: string, target: WebSocket, expectState = true) => {
      const ack = nextMessage(socket, (message) => message.type === 'command:result' && message.requestId === requestId, `ack ${requestId}`);
      const state = expectState
        ? nextMessage(target, (message) => message.type === 'room:state' && Array.isArray(message.diceRolls), `state ${requestId}`)
        : undefined;
      socket.send(JSON.stringify({ ...input, requestId }));
      return { ack: await ack, state: state ? await state : undefined };
    };

    const gm = await connect(await login('Keeper', 'gm'));
    const player = await connect(await login('Ari', 'player'));
    const initialized = await command(gm.socket, { type: 'room:system:initialize', systemId: 'coc-7th', version: '1.0.0' }, 'system', player.socket);
    assert.equal(initialized.ack.ok, true);

    const roll = await command(player.socket, { type: 'dice:coc', difficulty: 50, modifier: 1 }, 'roll', gm.socket);
    assert.equal(roll.ack.ok, true);
    const rolls = roll.state!.diceRolls as Array<Record<string, unknown>>;
    assert.equal(rolls.length, 1);
    assert.equal(rolls[0]!.kind, 'coc');
    assert.equal(rolls[0]!.total, 18);
    assert.deepEqual(rolls[0]!.dice, [72, 18]);
    assert.deepEqual(rolls[0]!.cocRoll, {
      difficulty: 50, modifier: 1, rolls: [72, 18], selected: 18, degree: 'hard-success',
    });

    // A forged result is rejected and never reaches the room.
    const forged = await command(player.socket, { type: 'dice:coc', difficulty: 50, modifier: 0, total: 1 }, 'forged', gm.socket, false);
    assert.equal(forged.ack.ok, false);
    assert.equal(store.getDiceRolls().length, 1, 'history holds only the server-generated roll');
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

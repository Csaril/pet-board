import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  cocAgePenalty,
  cocBaseSpeed,
  cocBuildLabel,
  cocDamageBonus,
  cocHalfDamageBonus,
  cocSpeed,
} from '../src/modules/system/coc-7th/derived.js';
import {
  parseCocDamageFormula,
  stripCocDamageBonusToken,
} from '../src/modules/system/coc-7th/damage.js';
import { parseCoc7thSheetData } from '../src/modules/system/coc-7th/schema.js';
import type { DiceRollEntry } from '../src/shared/board.js';
import { RoomStore, type Identity } from './store.js';
import { loadSystemServer } from './system-registry.js';
import { executeSheetCommand } from './sheets.js';

const GM: Identity = { participantId: 'gm-1', name: 'Keeper', role: 'gm' };
const PLAYER: Identity = { participantId: 'player-1', name: 'Ari', role: 'player' };

function tempDir(label: string): string {
  return mkdtempSync(join(tmpdir(), `tabletop-coc-combat-${label}-`));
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

/** Deterministic generator: consumes values in order and checks every range. */
function sequence(values: readonly number[]): (min: number, max: number) => number {
  let index = 0;
  return (min, max) => {
    const value = values[index++];
    assert.notEqual(value, undefined, 'the test supplied too few dice');
    assert.ok(value! >= min && value! < max, `value ${value} must be inside [${min}, ${max})`);
    return value!;
  };
}

async function createRoll(
  store: RoomStore,
  identity: Identity,
  command: Record<string, unknown>,
  randomInt: (min: number, max: number) => number,
): Promise<DiceRollEntry> {
  const activeSystem = { id: 'coc-7th', version: '1.0.0' };
  const module = await loadSystemServer(activeSystem.id, activeSystem.version);
  assert.ok(module.createRoll);
  return module.createRoll({ store, identity, command, activeSystem, randomInt });
}

function bonusFor(str: number | null, siz: number | null) {
  return cocDamageBonus({ characteristics: { str, siz } as never });
}

/* ---------------------------- derived rules ------------------------------ */

test('damage bonus and build follow every agreed table boundary', () => {
  const expected: Array<[number, string, number]> = [
    [2, '−2', -2],
    [64, '−2', -2],
    [65, '−1', -1],
    [84, '−1', -1],
    [85, '0', 0],
    [124, '0', 0],
    [125, '+1d4+1', 1],
    [164, '+1d4+1', 1],
    [165, '+1d6+2', 2],
    [204, '+1d6+2', 2],
    [205, '+2d6+3', 3],
    [284, '+2d6+3', 3],
    [285, '+3d6+4', 4],
    [364, '+3d6+4', 4],
    [365, '+4d6+5', 5],
    [444, '+4d6+5', 5],
    [445, '+5d6+6', 6],
  ];
  for (const [sum, label, build] of expected) {
    const str = Math.floor(sum / 2);
    const siz = sum - str;
    const outcome = bonusFor(str, siz);
    assert.equal(outcome.kind, 'ok', `sum ${sum}`);
    if (outcome.kind !== 'ok') continue;
    assert.equal(outcome.bonus.sum, sum);
    assert.equal(outcome.bonus.label, label, `sum ${sum}`);
    assert.equal(outcome.bonus.build, build, `sum ${sum}`);
    assert.equal(cocBuildLabel(outcome.bonus.build), build > 0 ? `+${build}` : build < 0 ? `−${Math.abs(build)}` : '0');
  }

  assert.equal(bonusFor(null, 50).kind, 'missing');
  assert.equal(bonusFor(50, null).kind, 'missing');
  assert.equal(bonusFor(0, 1).kind, 'invalid');
  assert.equal(bonusFor(1, 0).kind, 'invalid');
});

test('half damage bonus is deterministic and never rounds the final roll', () => {
  const twoDice = bonusFor(100, 105); // 205 -> +2d6/+3
  assert.equal(twoDice.kind, 'ok');
  if (twoDice.kind === 'ok') {
    const half = cocHalfDamageBonus(twoDice.bonus);
    assert.deepEqual(half.dice, { sides: 6, count: 1 });
    assert.equal(half.flat, 1);
    assert.equal(half.label, '+1d6+1');
  }

  const oneDie = bonusFor(80, 90); // 170 -> +1d6/+2
  assert.equal(oneDie.kind, 'ok');
  if (oneDie.kind === 'ok') {
    const half = cocHalfDamageBonus(oneDie.bonus);
    assert.equal(half.dice, null);
    assert.equal(half.flat, 1);
    assert.equal(half.label, '+1');
  }

  const negative = bonusFor(20, 20); // 40 -> −2
  assert.equal(negative.kind, 'ok');
  if (negative.kind === 'ok') {
    assert.equal(cocHalfDamageBonus(negative.bonus).label, '−1');
  }
});

test('base speed and the age penalty use strict comparisons and fixed bands', () => {
  assert.equal(cocBaseSpeed(10, 10, 50), 7);
  assert.equal(cocBaseSpeed(60, 60, 50), 9);
  assert.equal(cocBaseSpeed(50, 10, 50), 8, 'a DEX tie never yields 7 or 9');
  assert.equal(cocBaseSpeed(10, 50, 50), 8, 'a STR tie never yields 7 or 9');
  assert.equal(cocBaseSpeed(50, 50, 50), 8);
  assert.equal(cocBaseSpeed(null, 50, 50), null);

  const penalties: Array<[number, number]> = [
    [0, 0], [39, 0], [40, 1], [49, 1], [50, 2], [59, 2],
    [60, 3], [69, 3], [70, 4], [79, 4], [80, 5], [89, 5], [90, 5], [130, 5],
  ];
  for (const [age, penalty] of penalties) assert.equal(cocAgePenalty(age), penalty, `age ${age}`);
  assert.equal(cocAgePenalty(null), 0);

  assert.deepEqual(
    cocSpeed({
      characteristics: { dex: 10, str: 10, siz: 50 } as never,
      age: 73,
    }),
    { base: 7, penalty: 4, total: 3 },
  );
  assert.deepEqual(
    cocSpeed({
      characteristics: { dex: 50, str: 60, siz: 40 } as never,
      age: null,
    }),
    { base: 9, penalty: 0, total: 9 },
  );
  assert.equal(cocSpeed({ characteristics: { dex: 50, str: null, siz: 40 } as never, age: 50 }), null);
});

/* --------------------------- damage notation ----------------------------- */

test('damage notation accepts only the safe subset and strips a db marker', () => {
  const accepted = ['1d6+2', '2d4 + db', 'db', '1d100', '3', '1d6-2', 'd6'];
  for (const formula of accepted) assert.equal(parseCocDamageFormula(formula).ok, true, formula);

  const rejected = ['', '1d', 'd', '1d1', '1d1001', '1d6+', 'evil()', '1d6*2', '1d6/2', '1d6+100001', '1d6+2d'];
  for (const formula of rejected) assert.equal(parseCocDamageFormula(formula).ok, false, formula);

  const parsed = parseCocDamageFormula('2d6 + db + 3');
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.deepEqual(parsed.value.groups, [{ count: 2, sides: 6 }]);
    assert.equal(parsed.value.flat, 3);
    assert.equal(parsed.value.usesDb, true);
  }
  assert.equal(stripCocDamageBonusToken('1d6 + DB'), '1d6');
  assert.equal(stripCocDamageBonusToken('db'), '');
});

/* ------------------------------- CRUD ------------------------------------ */

test('weapons, spells and quick access are validated, editable and cleaned up', () =>
  withStore('crud', async (store) => {
    const gm = store.getSession('gm-session')!;
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Боец' });
    const sheetId = store.getSheetsFor(gm)[0]!.id;
    const setField = (field: string, value: unknown) =>
      executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
    const read = () => parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);

    await setField('age', 42);
    await setField('weapons.add', {
      name: 'Топор', kind: 'melee', skillKind: 'skill', skillKey: 'fighting_brawl',
      damage: '1d8+db', summary: 'Тяжёлый', description: 'Полное описание', special: 'Особое',
      dbMode: 'full',
    });
    await setField('weapons.add', { name: 'Револьвер', kind: 'ranged', skillKey: 'firearms_handgun', damage: '1d10', range: '15 м', rateOfFire: '1', ammoCurrent: 6, ammoMax: 6, malfunction: '100' });
    let data = read();
    assert.equal(data.age, 42);
    assert.equal(data.weapons.length, 2);
    assert.equal(data.weapons[0]!.name, 'Топор');
    assert.equal(data.weapons[0]!.damage, '1d8+db');
    assert.equal(data.weapons[1]!.kind, 'ranged');
    assert.equal(data.weapons[1]!.ammoCurrent, 6);

    const rangedId = data.weapons[1]!.id;
    await setField(`weapons.${rangedId}.ammoCurrent`, 99);
    assert.equal(read().weapons[1]!.ammoCurrent, 6, 'current ammo never exceeds magazine capacity');
    await setField(`weapons.${rangedId}.ammoCurrent`, 3);
    assert.equal(read().weapons[1]!.ammoCurrent, 3);
    await setField(`weapons.${rangedId}.ammoMax`, 2);
    data = read();
    assert.equal(data.weapons[1]!.ammoMax, 2);
    assert.equal(data.weapons[1]!.ammoCurrent, 2, 'lowering capacity clamps the current ammo');

    await assert.rejects(
      () => setField('weapons.add', { name: 'Плохое', damage: '1d6*2' }),
      /Формула урона/,
    );
    assert.equal(read().weapons.length, 2, 'invalid damage must not add a row');
  }));

test('weapons and spells survive restart, edit fields and delete quick-access links', async () => {
  const dataDir = tempDir('restart');
  let store = new RoomStore(dataDir, 'Campaign');
  try {
    store.initializeSystem('coc-7th', '1.0.0');
    store.createSession('gm-session', { name: GM.name, role: 'gm' }, Date.now() + 60_000);
    const gm = store.getSession('gm-session')!;
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Боец' });
    const sheetId = store.getSheetsFor(gm)[0]!.id;
    const setField = (field: string, value: unknown) =>
      executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
    const read = () => parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);

    await setField('weapons.add', { name: 'Топор', kind: 'melee', skillKind: 'skill', skillKey: 'fighting_brawl', damage: '1d8' });
    await setField('spells.add', { name: 'Свет', cost: '2 магии', summary: 'Коротко', description: 'Полное' });
    const weaponId = read().weapons[0]!.id;
    const spellId = read().spells[0]!.id;

    await setField(`weapons.${weaponId}.name`, 'Секира');
    await setField(`weapons.${weaponId}.dbMode`, 'half');
    await setField(`spells.${spellId}.cost`, '3 магии');
    assert.equal(read().weapons[0]!.name, 'Секира');
    assert.equal(read().weapons[0]!.dbMode, 'half');
    assert.equal(read().spells[0]!.cost, '3 магии');

    await setField('quickAccess.add', { kind: 'weapon', id: weaponId });
    await setField('quickAccess.add', { kind: 'spell', id: spellId });
    assert.deepEqual(read().quickAccess, [{ kind: 'weapon', id: weaponId }, { kind: 'spell', id: spellId }]);
    await assert.rejects(() => setField('quickAccess.add', { kind: 'weapon', id: weaponId }), /уже добавлен/);
    await assert.rejects(() => setField('quickAccess.add', { kind: 'spell', id: 'missing' }), /не найден/);
    await assert.rejects(() => setField('quickAccess.add', { kind: 'unarmed', id: weaponId }), /только оружие или заклинание/);

    await setField('quickAccess.remove', { kind: 'weapon', id: weaponId });
    assert.deepEqual(read().quickAccess, [{ kind: 'spell', id: spellId }], 'removing a link keeps the weapon');

    store.close();
    store = new RoomStore(dataDir, 'Campaign');
    const reloaded = parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);
    assert.equal(reloaded.weapons[0]!.name, 'Секира');
    assert.equal(reloaded.spells[0]!.name, 'Свет');
    assert.deepEqual(reloaded.quickAccess, [{ kind: 'spell', id: spellId }]);

    const reloadedGm = { participantId: 'gm-1', name: 'Keeper', role: 'gm' as const };
    await executeSheetCommand(store, reloadedGm, { type: 'sheet:coc:field', sheetId, field: `weapons.${weaponId}.remove`, value: true });
    const afterDelete = parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);
    assert.equal(afterDelete.weapons.length, 0);
    assert.deepEqual(afterDelete.quickAccess, [{ kind: 'spell', id: spellId }], 'the weapon link is gone, the spell link stays');
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

/* ------------------------------- attacks --------------------------------- */

test('a melee attack applies the damage bonus exactly once and freezes every die', () =>
  withStore('melee', async (store) => {
    const gm = store.getSession('gm-session')!;
    const player = store.getSession('player-session')!;
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Боец' });
    const sheetId = store.getSheetsFor(gm)[0]!.id;
    store.assignSheet(sheetId, player.participantId, player.name);
    const setField = (field: string, value: unknown) =>
      executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
    const read = () => parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);

    await setField('characteristics.str', 80);
    await setField('characteristics.siz', 90); // 170 -> +1d6/+2
    await setField('skills.fighting_brawl', 60);
    await setField('weapons.add', { name: 'Топор', kind: 'melee', skillKind: 'skill', skillKey: 'fighting_brawl', damage: '1d8+db' });
    const weaponId = read().weapons[0]!.id;

    const entry = await createRoll(store, player, {
      type: 'dice:coc:attack', sheetId, weaponId, modifier: 0,
    }, sequence([50, 5, 4]));

    assert.equal(entry.kind, 'coc');
    assert.equal(entry.characterId, sheetId);
    assert.equal(entry.characteristicName, 'Ближний бой(драка)');
    assert.equal(entry.total, 50);
    assert.deepEqual(entry.cocRoll?.check, { kind: 'skill', key: 'fighting_brawl', name: 'Ближний бой(драка)' });
    assert.equal(entry.cocRoll?.difficulty, 60);
    assert.equal(entry.cocRoll?.selected, 50);
    assert.equal(entry.cocRoll?.degree, 'success');
    const attack = entry.cocRoll?.attack;
    assert.ok(attack);
    assert.equal(attack.weaponId, weaponId);
    assert.equal(attack.weaponName, 'Топор');
    assert.equal(attack.weaponKind, 'melee');
    assert.equal(attack.damageFormula, '1d8+db');
    assert.equal(attack.dbMode, 'full');
    assert.deepEqual(attack.damage.groups, [{ count: 1, sides: 8, values: [5] }]);
    assert.equal(attack.damage.diceTotal, 5);
    assert.deepEqual(attack.damage.bonus.groups, [{ count: 1, sides: 6, values: [4] }]);
    assert.equal(attack.damage.bonus.flat, 2);
    assert.equal(attack.damage.bonus.total, 6);
    assert.equal(attack.damage.total, 11, 'the db token in the formula must not add a second bonus');
  }));

test('unarmed, half bonus and ranged attacks follow their own damage rules', () =>
  withStore('modes', async (store) => {
    const gm = store.getSession('gm-session')!;
    const player = store.getSession('player-session')!;
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Стрелок' });
    const sheetId = store.getSheetsFor(gm)[0]!.id;
    store.assignSheet(sheetId, player.participantId, player.name);
    const setField = (field: string, value: unknown) =>
      executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
    const read = () => parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);

    await setField('characteristics.str', 80);
    await setField('characteristics.siz', 90);
    await setField('skills.fighting_brawl', 55);
    await setField('skills.firearms_handgun', 70);

    const unarmed = await createRoll(store, player, {
      type: 'dice:coc:attack', sheetId, unarmed: true, modifier: 0,
    }, sequence([20, 3, 6]));
    assert.equal(unarmed.cocRoll?.attack?.weaponKind, 'unarmed');
    assert.equal(unarmed.cocRoll?.attack?.weaponId, null);
    assert.equal(unarmed.cocRoll?.attack?.weaponName, 'Безоружен');
    assert.equal(unarmed.cocRoll?.attack?.damageFormula, '1d3');
    assert.equal(unarmed.cocRoll?.attack?.damage.total, 11, '1d3 3 + (1d6 6 + 2)');

    await setField('weapons.add', { name: 'Нож', kind: 'melee', skillKind: 'skill', skillKey: 'fighting_brawl', damage: '1d8', dbMode: 'half' });
    const knifeId = read().weapons[0]!.id;
    const half = await createRoll(store, player, {
      type: 'dice:coc:attack', sheetId, weaponId: knifeId, modifier: 0,
    }, sequence([50, 5]));
    assert.equal(half.cocRoll?.attack?.dbMode, 'half');
    assert.equal(half.cocRoll?.attack?.damage.bonus.label, '+1');
    assert.deepEqual(half.cocRoll?.attack?.damage.bonus.groups, []);
    assert.equal(half.cocRoll?.attack?.damage.bonus.total, 1);
    assert.equal(half.cocRoll?.attack?.damage.total, 6);

    await setField('weapons.add', { name: 'Револьвер', kind: 'ranged', skillKind: 'skill', skillKey: 'firearms_handgun', damage: '2d6+1' });
    const gunId = read().weapons.find((weapon) => weapon.name === 'Револьвер')!.id;
    const ranged = await createRoll(store, player, {
      type: 'dice:coc:attack', sheetId, weaponId: gunId, modifier: 0,
    }, sequence([30, 3, 4]));
    assert.equal(ranged.cocRoll?.attack?.dbMode, 'none');
    assert.equal(ranged.cocRoll?.attack?.damage.bonus.label, '0');
    assert.equal(ranged.cocRoll?.attack?.damage.total, 8, '2d6 3+4 + 1, no damage bonus');
  }));

test('attacks reject missing skills, invalid sheets and forged fields', () =>
  withStore('attack-invalid', async (store) => {
    const gm = store.getSession('gm-session')!;
    const player = store.getSession('player-session')!;
    const stranger: Identity = { participantId: 'player-2', name: 'Bo', role: 'player' };
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Новичок' });
    const sheetId = store.getSheetsFor(gm)[0]!.id;
    store.assignSheet(sheetId, player.participantId, player.name);
    const setField = (field: string, value: unknown) =>
      executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
    const read = () => parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);

    await setField('characteristics.str', 50);
    await setField('characteristics.siz', 50);
    await setField('skills.fighting_brawl', null);
    await setField('weapons.add', { name: 'Дубина', kind: 'melee', skillKind: 'skill', skillKey: 'fighting_brawl', damage: '1d6' });
    const weaponId = read().weapons[0]!.id;
    const command = (overrides: Record<string, unknown> = {}) => ({
      type: 'dice:coc:attack', sheetId, weaponId, modifier: 0, ...overrides,
    });

    await assert.rejects(() => createRoll(store, player, command(), sequence([10])), /нет корректного значения/);
    await setField('skills.fighting_brawl', 40);
    await assert.rejects(() => createRoll(store, stranger, command(), sequence([10])), /чужому листу/);
    const byGm = await createRoll(store, gm, command(), sequence([10, 3]));
    assert.equal(byGm.cocRoll?.difficulty, 40, 'the GM may attack with an assigned sheet');

    await assert.rejects(() => createRoll(store, player, command({ weaponId: 'missing' }), sequence([10])), /Оружие не найдено/);
    await assert.rejects(() => createRoll(store, player, command({ total: 1 }), sequence([10])), /Некорректная команда атаки/);
    await assert.rejects(() => createRoll(store, player, command({ unarmed: true }), sequence([10])), /Нельзя указать оружие/);

    await setField('weapons.add', { name: 'Копьё', kind: 'melee', skillKind: 'skill', damage: '1d6' });
    const noSkill = read().weapons.find((weapon) => weapon.name === 'Копьё')!.id;
    await assert.rejects(
      () => createRoll(store, player, { type: 'dice:coc:attack', sheetId, weaponId: noSkill, modifier: 0 }, sequence([10])),
      /не выбран навык/,
    );

    await setField('characteristics.siz', null);
    await assert.rejects(
      () => createRoll(store, player, { type: 'dice:coc:attack', sheetId, unarmed: true, modifier: 0 }, sequence([10])),
      /заполните Силу и Телосложение/,
    );
    await setField('characteristics.str', 0);
    await setField('characteristics.siz', 1);
    await assert.rejects(
      () => createRoll(store, player, { type: 'dice:coc:attack', sheetId, weaponId, modifier: 0 }, sequence([10])),
      /не меньше 2/,
    );
  }));

/* ----------------------------- reference card ---------------------------- */

test('a spell reference card is frozen and the spell can be edited later', () =>
  withStore('reference', async (store) => {
    const gm = store.getSession('gm-session')!;
    const player = store.getSession('player-session')!;
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Маг' });
    const sheetId = store.getSheetsFor(gm)[0]!.id;
    store.assignSheet(sheetId, player.participantId, player.name);
    const setField = (field: string, value: unknown) =>
      executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
    const read = () => parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);

    await setField('spells.add', { name: 'Свет', cost: '2 магии', summary: 'Коротко', description: 'Полное описание' });
    const spellId = read().spells[0]!.id;

    await executeSheetCommand(store, player, { type: 'sheet:coc:reference', sheetId, kind: 'spell', id: spellId });
    const card = store.getDiceRolls().find((entry) => entry.kind === 'sheet-reference');
    assert.ok(card);
    assert.equal(card.reference?.type, 'spell');
    assert.equal(card.reference?.name, 'Свет');
    assert.equal(card.reference?.cost, '2 магии');
    assert.equal(card.reference?.description, 'Коротко');
    assert.equal(card.reference?.sheetId, sheetId);
    assert.equal(card.reference?.itemId, spellId);

    await setField(`spells.${spellId}.name`, 'Тьма');
    await setField(`spells.${spellId}.summary`, 'Новое краткое');
    const oldCard = store.getDiceRolls().find((entry) => entry.kind === 'sheet-reference');
    assert.equal(oldCard?.reference?.name, 'Свет', 'an old card is never rewritten');
    assert.equal(oldCard?.reference?.description, 'Коротко');

    await assert.rejects(
      () => executeSheetCommand(store, player, { type: 'sheet:coc:reference', sheetId, kind: 'spell', id: 'missing' }),
      /Заклинание не найдено/,
    );
    await assert.rejects(
      () => executeSheetCommand(store, player, { type: 'sheet:coc:reference', sheetId, kind: 'unarmed', id: spellId }),
      /Неизвестный тип карточки/,
    );
  }));

test('the CoC combat UI keeps speed compact, floating cards and inline ammo', () => {
  const client = readFileSync('src/modules/system/coc-7th/client.ts', 'utf8');
  const app = readFileSync('src/client/app.ts', 'utf8');
  const css = readFileSync('src/styles/global.css', 'utf8');

  assert.match(client, /function quickAccessPanel\(data: Coc7thSheetData, editing: boolean, canEdit: boolean\)/);
  assert.doesNotMatch(client, /coc7th-speed-detail|openAgeEditor/);
  assert.doesNotMatch(client, /coc7th-card-overlay|aria-modal/);
  assert.match(client, /combatTable\(\['Название', 'Цена', 'Описание'\]\)/);
  const weaponAndSpellCards = client.slice(client.indexOf('function weaponCard'), client.indexOf('function importantItemCard'));
  assert.doesNotMatch(weaponAndSpellCards, /'Краткое описание'/);
  assert.match(client, /coc7th-card-layer/);
  assert.match(client, /coc7th-floating-card/);
  assert.match(client, /is-collapsed/);
  assert.match(client, /coc7th-ammo/);
  assert.match(client, /ammoRow\(/);
  assert.match(css, /\.coc7th-card-layer \{[^}]*pointer-events:\s*none/);
  assert.match(css, /\.coc7th-floating-card \{[^}]*pointer-events:\s*auto/);
  assert.match(css, /\.coc7th-floating-card\.is-collapsed > :not\(\.coc7th-card-head\) \{ display: none; \}/);
  assert.match(css, /\.coc-roll-value-die \{[^}]*font-size:\s*28px/);
});

test('a history weapon link opens only a standalone card', () => {
  const client = readFileSync('src/modules/system/coc-7th/client.ts', 'utf8');
  const app = readFileSync('src/client/app.ts', 'utf8');
  const css = readFileSync('src/styles/global.css', 'utf8');

  assert.match(client, /openCombatCardFromHistory/);
  assert.match(client, /event\.preventDefault\(\);\s*openCombatCardFromHistory\(sheetId, 'weapons', weaponId\)/);
  assert.match(client, /openSheetCard\(sheetId, collection, id\)/);
  assert.match(app, /function openSheetCardLink/);
  assert.match(app, /systemHost\.instance\?\.openSheetCard/);
  assert.match(app, /openSheetCardLink\(focusSheetId, focusCollection, focusItemId\)/);
  assert.match(app, /floatingLayer: floatingPanelLayer/);
  assert.match(app, /open\.textContent = 'Карточка'/);
  assert.match(css, /\.coc7th-weapons-table th:nth-child\(3\),[^{]*\{ width: 24%; \}/);
});

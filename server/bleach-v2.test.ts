import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { executeSheetCommand } from './sheets.js';
import { executeTokenCommand } from './tokens.js';
import { RoomStore, type Identity } from './store.js';
import { systemServerModule as bleachV2 } from './modules/bleach-wtm/server-1.1.0.js';
import {
  calculateBleachWtmDerived,
  clampBleachWtmResources,
  createDefaultBleachWtmV2SheetData,
  migrateBleachWtmToV2,
  parseBleachWtmV2SheetData,
} from '../src/modules/system/bleach-wtm/schema-1.1.0.js';
import {
  classifyNaturalBleachDie,
  computeBleachDiceCount,
  countBleachDieSuccesses,
  countBleachSuccesses,
  distributeReiryoku,
  validateBleachRollSelection,
} from '../src/modules/system/bleach-wtm/roll.js';

const gm: Identity = { participantId: 'gm-bleach-v2', name: 'Keeper', role: 'gm' };
const player: Identity = { participantId: 'player-bleach-v2', name: 'Ari', role: 'player' };
const otherPlayer: Identity = { participantId: 'player-other-v2', name: 'Bo', role: 'player' };
const activeSystem = { id: 'bleach-wtm', version: '1.1.0' };

function withStore(label: string, version: string, run: (store: RoomStore) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), `tabletop-bleach-v2-${label}-`));
  return (async () => {
    const store = new RoomStore(dir, 'Bleach-WTM');
    try {
      store.initializeSystem('bleach-wtm', version);
      await run(store);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  })();
}

function createAsset(store: RoomStore, id: string): void {
  store.createAsset({ id, sha256: `sha-${id}`, mimeType: 'image/png', originalName: `${id}.png`, size: 128, width: 32, height: 32 });
}

async function createCharacter(store: RoomStore, identity: Identity, name: string): Promise<string> {
  await executeSheetCommand(store, identity, { type: 'sheet:create', characterName: name });
  const sheet = store.getSheetsFor(identity).find((entry) => entry.characterName === name);
  assert.ok(sheet);
  return sheet.id;
}

async function updateStats(store: RoomStore, identity: Identity, sheetId: string, command: Record<string, unknown>): Promise<void> {
  await executeSheetCommand(store, identity, { type: 'sheet:bleach:stats:update', sheetId, ...command });
}

function ichigoData() {
  const data = createDefaultBleachWtmV2SheetData();
  data.reiryokuLevel = 3;
  data.attributes = {
    ...data.attributes,
    strength: 3,
    agility: 3,
    stamina: 2,
    intelligence: 2,
    wits: 3,
    resolve: 4,
  };
  return data;
}

function sequenceRandom(values: readonly number[]): (min: number, max: number) => number {
  let index = 0;
  return (min, max) => {
    assert.ok(min <= max);
    const value = values[index];
    assert.notEqual(value, undefined, 'Тестовый генератор исчерпан.');
    index += 1;
    assert.ok(value! >= min && value! < max, `Значение ${value} вне диапазона [${min}, ${max}).`);
    return value!;
  };
}

/* ---------- Формулы ---------- */

test('формулы Ичиго: HP 20, Реяцу 19, скорость 3, наибольший ментальный атрибут 4', () => {
  const data = ichigoData();
  const derived = calculateBleachWtmDerived(data);
  assert.equal(derived.highestMentalAttribute, 4);
  assert.equal(derived.maxHp, 20);
  assert.equal(derived.maxReiatsu, 19);
  assert.equal(derived.speed, 3);
  assert.equal(derived.effectiveStrength, 3);
  assert.equal(derived.weaponDamage, 3);
});

test('ситуационные модификаторы входят в производные значения и урон', () => {
  const data = ichigoData();
  data.modifiers = { hp: 4, reiatsu: -3, speed: -1, strength: 2 };
  data.weaponDamageModifier = 5;
  const derived = calculateBleachWtmDerived(data);
  assert.equal(derived.maxHp, 24);
  assert.equal(derived.maxReiatsu, 16);
  assert.equal(derived.speed, 2);
  assert.equal(derived.effectiveStrength, 5);
  assert.equal(derived.weaponDamage, 10);
});

test('снижение максимума ограничивает текущее значение, повышение не восстанавливает ресурс', () => {
  const data = ichigoData();
  data.resources = { hp: 20, reiatsu: 19 };
  data.reiryokuLevel = 0;
  clampBleachWtmResources(data);
  assert.equal(calculateBleachWtmDerived(data).maxHp, 14);
  assert.equal(data.resources.hp, 14);
  assert.equal(data.resources.reiatsu, 13);

  data.resources.hp = 4;
  data.reiryokuLevel = 3;
  clampBleachWtmResources(data);
  assert.equal(data.resources.hp, 4, 'повышение максимума не должно восстанавливать HP');
  assert.equal(data.resources.reiatsu, 13, 'повышение максимума не должно восстанавливать Реяцу');
});

test('отрицательная Реяцу сохраняется при разборе и изменении максимума', () => {
  const data = ichigoData();
  data.resources = { hp: 20, reiatsu: -5 };
  const parsed = parseBleachWtmV2SheetData(JSON.parse(JSON.stringify(data)));
  assert.equal(parsed.resources.reiatsu, -5);
  parsed.reiryokuLevel = 6;
  clampBleachWtmResources(parsed);
  assert.equal(parsed.resources.reiatsu, -5);
  assert.equal(calculateBleachWtmDerived(parsed).reiatsuSpent, 30);
});

test('пустые навыки при разборе считаются нулём, новые атрибуты и навыки равны нулю', () => {
  const defaults = createDefaultBleachWtmV2SheetData();
  assert.ok(Object.values(defaults.attributes).every((value) => value === 0));
  assert.ok(Object.values(defaults.skills).every((value) => value === 0));
  assert.equal(defaults.reiryokuLevel, 0);
  assert.equal(defaults.resources.hp, 10);
  assert.equal(defaults.resources.reiatsu, 5);

  const parsed = parseBleachWtmV2SheetData({ ...defaults, skills: { athletics: 3 } });
  assert.equal(parsed.skills.athletics, 3);
  assert.equal(parsed.skills.melee, 0);
  assert.equal(parsed.skills.kidoLore, 0);
});

/* ---------- Миграция ---------- */

test('миграция 1.0.0 → 1.1.0 сохраняет галерею, портрет и токен', () => {
  const migrated = migrateBleachWtmToV2(
    { schemaVersion: 1, images: [{ id: 'extra-id', assetId: 'extra-art' }] },
    'old-portrait',
    'old-token',
  );
  assert.equal(migrated.schemaVersion, 2);
  assert.deepEqual(migrated.images.map((image) => image.assetId), ['old-portrait', 'extra-art', 'old-token']);
  assert.equal(migrated.reiryokuLevel, 0);
  assert.ok(Object.values(migrated.attributes).every((value) => value === 0));
  assert.deepEqual(migrated.abilities, []);
  assert.deepEqual(migrated.experienceExpenses, []);
});

test('комнатная миграция переводит лист на схему 2 и идемпотентна', () =>
  withStore('room-migration', '1.0.0', async (store) => {
    for (const id of ['portrait', 'token', 'extra']) createAsset(store, id);
    const sheetId = await createCharacter(store, gm, 'Ichigo');
    store.updateSheet(sheetId, {
      portraitAssetId: 'portrait',
      tokenAssetId: 'token',
      systemData: { schemaVersion: 1, images: [{ id: 'extra-id', assetId: 'extra' }] },
    });

    const target = { id: 'bleach-wtm', version: '1.1.0', schemaVersion: 2 };
    const report = bleachV2.migrateRoomSheets!({ store, target });
    assert.ok(report.migratedSheetIds.includes(sheetId));

    const sheet = store.getSheet(sheetId)!;
    assert.equal(sheet.systemVersion, '1.1.0');
    assert.equal(sheet.schemaVersion, 2);
    assert.equal(sheet.portraitAssetId, 'portrait');
    assert.equal(sheet.tokenAssetId, null);
    const data = parseBleachWtmV2SheetData(sheet.systemData);
    assert.deepEqual(data.images.map((image) => image.assetId), ['portrait', 'extra', 'token']);

    const second = bleachV2.migrateRoomSheets!({ store, target });
    assert.equal(second.migratedSheetIds.length, 0);
    assert.ok(second.unchangedSheetIds.includes(sheetId));
  }));

/* ---------- Выбор показателей и количество кубиков ---------- */

test('выбор атрибут + навык и атрибут + атрибут разрешён', () => {
  const data = ichigoData();
  data.skills.athletics = 2;
  const mixed = validateBleachRollSelection(
    [{ kind: 'attribute', key: 'strength' }, { kind: 'skill', key: 'athletics' }],
    data,
  );
  assert.equal(mixed.ok, true);
  assert.equal(mixed.baseDiceCount, 5);
  assert.equal(mixed.label, 'Сила + Атлетика');

  const attributes = validateBleachRollSelection(
    [{ kind: 'attribute', key: 'strength' }, { kind: 'attribute', key: 'agility' }],
    data,
  );
  assert.equal(attributes.ok, true);
  assert.equal(attributes.baseDiceCount, 6);
});

test('два навыка, дубли и более двух показателей запрещены', () => {
  const data = ichigoData();
  assert.equal(validateBleachRollSelection(
    [{ kind: 'skill', key: 'athletics' }, { kind: 'skill', key: 'melee' }],
    data,
  ).ok, false);
  assert.equal(validateBleachRollSelection(
    [{ kind: 'attribute', key: 'strength' }, { kind: 'attribute', key: 'strength' }],
    data,
  ).ok, false);
  assert.equal(validateBleachRollSelection(
    [{ kind: 'attribute', key: 'strength' }, { kind: 'attribute', key: 'agility' }, { kind: 'attribute', key: 'stamina' }],
    data,
  ).ok, false);
});

test('модификатор кубиков складывается с базой и не допускает итог меньше одного', () => {
  assert.deepEqual(computeBleachDiceCount(5, 2), { ok: true, diceCount: 7 });
  assert.deepEqual(computeBleachDiceCount(5, -2), { ok: true, diceCount: 3 });
  assert.equal(computeBleachDiceCount(1, -1).ok, false);
  assert.equal(computeBleachDiceCount(0, 0).ok, false);
});

/* ---------- d10 и Рейреку ---------- */

test('классификация натуральных значений d10', () => {
  assert.equal(classifyNaturalBleachDie(1), 'critical-failure');
  assert.equal(classifyNaturalBleachDie(2), 'failure');
  assert.equal(classifyNaturalBleachDie(5), 'failure');
  assert.equal(classifyNaturalBleachDie(6), 'success');
  assert.equal(classifyNaturalBleachDie(9), 'success');
  assert.equal(classifyNaturalBleachDie(10), 'critical-success');
});

test('успехи: натуральная 10 даёт два, изменённая до 10 — только один', () => {
  assert.equal(countBleachDieSuccesses({ natural: 1, final: 1 }), 0);
  assert.equal(countBleachDieSuccesses({ natural: 5, final: 5 }), 0);
  assert.equal(countBleachDieSuccesses({ natural: 6, final: 6 }), 1);
  assert.equal(countBleachDieSuccesses({ natural: 9, final: 9 }), 1);
  assert.equal(countBleachDieSuccesses({ natural: 10, final: 10 }), 2);
  assert.equal(countBleachDieSuccesses({ natural: 5, final: 10 }), 1);
  assert.equal(countBleachDieSuccesses({ natural: 2, final: 6 }), 1);

  assert.equal(countBleachSuccesses([
    { natural: 3, final: 6 },
    { natural: 6, final: 6 },
    { natural: 10, final: 10 },
    { natural: 4, final: 6 },
  ]), 5);
  assert.equal(countBleachSuccesses([
    { natural: 5, final: 6 },
    { natural: 7, final: 7 },
    { natural: 9, final: 10 },
  ]), 3);

  const example = distributeReiryoku([3, 6, 10, 4], 5);
  assert.deepEqual(example.dice.map((die) => die.final), [6, 6, 10, 6]);
  assert.equal(example.successes, 5);
});

test('пример распределения Рейреку: 3, 4, 9, 5 при уровне 3 даёт 3, 6, 9, 6', () => {
  const result = distributeReiryoku([3, 4, 9, 5], 3);
  assert.deepEqual(result.dice.map((die) => die.final), [3, 6, 9, 6]);
  assert.deepEqual(result.dice.map((die) => die.bonus), [0, 2, 0, 1]);
  assert.equal(result.successes, 3);
  assert.equal(result.reiryokuUsed, 3);
  assert.equal(result.reiryokuRemaining, 0);
  assert.equal(result.criticalFailures, 0);
  assert.equal(result.criticalSuccesses, 0);
});

test('натуральная 1 не изменяется, натуральная 10 сохраняет критический успех', () => {
  const result = distributeReiryoku([1, 10, 5], 10);
  const [one, ten, five] = result.dice;
  assert.equal(one!.bonus, 0);
  assert.equal(one!.final, 1);
  assert.equal(one!.outcome, 'critical-failure');
  assert.equal(ten!.bonus, 0);
  assert.equal(ten!.final, 10);
  assert.equal(ten!.outcome, 'critical-success');
  assert.equal(five!.bonus, 1);
  assert.equal(five!.outcome, 'success');
  assert.equal(result.successes, 3);
  assert.equal(result.criticalSuccesses, 1);
  assert.equal(result.criticalFailures, 1);
  assert.equal(result.reiryokuRemaining, 9);
});

test('остаток Рейреку не тратится частично на неуспешный кубик', () => {
  const none = distributeReiryoku([2, 2], 3);
  assert.deepEqual(none.dice.map((die) => die.final), [2, 2]);
  assert.equal(none.reiryokuUsed, 0);
  assert.equal(none.reiryokuRemaining, 3);

  const one = distributeReiryoku([4, 4], 3);
  assert.deepEqual(one.dice.map((die) => die.final), [6, 4]);
  assert.equal(one.reiryokuUsed, 2);
  assert.equal(one.reiryokuRemaining, 1);
  assert.equal(one.successes, 1);
});

test('равная стоимость распределяется в порядке исходных кубиков', () => {
  const result = distributeReiryoku([5, 5, 5], 2);
  assert.deepEqual(result.dice.map((die) => die.bonus), [1, 1, 0]);
  assert.deepEqual(result.dice.map((die) => die.final), [6, 6, 5]);
  assert.equal(result.successes, 2);
});

/* ---------- Серверный бросок ---------- */

test('серверный бросок сам считает кубики, применяет актуальный Рейреку и сохраняет детали', () =>
  withStore('server-roll', '1.1.0', async (store) => {
    const sheetId = await createCharacter(store, player, 'Ichigo');
    await updateStats(store, player, sheetId, {
      reiryokuLevel: 3,
      attributes: { strength: 3, agility: 3, stamina: 2, intelligence: 2, wits: 3, resolve: 4 },
      skills: { athletics: 2 },
    });

    const entry = bleachV2.createRoll!({
      store,
      identity: player,
      command: {
        type: 'dice:bleach',
        sheetId,
        mode: 'components',
        selection: [{ kind: 'attribute', key: 'strength' }, { kind: 'skill', key: 'athletics' }],
        diceModifier: 2,
      },
      activeSystem,
      randomInt: sequenceRandom([3, 4, 9, 5, 1, 10, 6]),
    });

    assert.equal(entry.kind, 'bleach');
    assert.equal(entry.systemId, 'bleach-wtm');
    assert.equal(entry.systemVersion, '1.1.0');
    assert.equal(entry.characterId, sheetId);
    assert.equal(entry.characteristicName, 'Сила + Атлетика');
    assert.equal(entry.total, 6);
    assert.equal(entry.critical, 'critical-success');
    assert.deepEqual(entry.dice, [3, 4, 9, 5, 1, 10, 6]);
    assert.deepEqual(entry.keptDice, [3, 6, 9, 6, 1, 10, 6]);
    const details = entry.bleachRoll!;
    assert.equal(details.baseDiceCount, 5);
    assert.equal(details.diceModifier, 2);
    assert.equal(details.diceCount, 7);
    assert.equal(details.reiryokuLevel, 3);
    assert.equal(details.reiryokuUsed, 3);
    assert.equal(details.reiryokuRemaining, 0);
    assert.equal(details.successes, 6);
    assert.equal(details.criticalSuccesses, 1);
    assert.equal(details.criticalFailures, 1);
    assert.deepEqual(details.dice.map((die) => die.bonus), [0, 2, 0, 1, 0, 0, 0]);

    store.saveDiceRoll(entry);
    const stored = store.getDiceRolls().find((roll) => roll.id === entry.id);
    assert.ok(stored);
    assert.deepEqual(stored.bleachRoll, details);
  }));

test('сервер отклоняет готовые результаты кубиков от клиента', () =>
  withStore('server-rejects-results', '1.1.0', async (store) => {
    const sheetId = await createCharacter(store, player, 'Ichigo');
    assert.throws(() => bleachV2.createRoll!({
      store,
      identity: player,
      command: {
        type: 'dice:bleach',
        sheetId,
        mode: 'custom',
        count: 3,
        diceModifier: 0,
        dice: [10, 10, 10],
        successes: 3,
      },
      activeSystem,
      randomInt: sequenceRandom([1, 1, 1]),
    }), /Некорректная команда броска/);
  }));

test('сервер запрещает два навыка и итог меньше одного кубика', () =>
  withStore('server-invalid', '1.1.0', async (store) => {
    const sheetId = await createCharacter(store, player, 'Ichigo');
    await updateStats(store, player, sheetId, { skills: { athletics: 2, melee: 2 } });
    assert.throws(() => bleachV2.createRoll!({
      store,
      identity: player,
      command: {
        type: 'dice:bleach',
        sheetId,
        mode: 'components',
        selection: [{ kind: 'skill', key: 'athletics' }, { kind: 'skill', key: 'melee' }],
        diceModifier: 0,
      },
      activeSystem,
      randomInt: sequenceRandom([1, 2]),
    }), /два навыка/);

    assert.throws(() => bleachV2.createRoll!({
      store,
      identity: player,
      command: { type: 'dice:bleach', sheetId, mode: 'custom', count: 1, diceModifier: -1 },
      activeSystem,
      randomInt: sequenceRandom([]),
    }), /не меньше 1/);
  }));

test('игрок бросает только за своего персонажа, ведущий — за NPC-токен', () =>
  withStore('server-rights', '1.1.0', async (store) => {
    createAsset(store, 'npc-art');
    const ownSheet = await createCharacter(store, player, 'Ichigo');
    const otherSheet = await createCharacter(store, otherPlayer, 'Rukia');

    assert.throws(() => bleachV2.createRoll!({
      store,
      identity: player,
      command: { type: 'dice:bleach', sheetId: otherSheet, mode: 'custom', count: 2, diceModifier: 0 },
      activeSystem,
      randomInt: sequenceRandom([1, 2]),
    }), /только от имени назначенного/);

    const token = await executeTokenCommand(store, gm, { type: 'token:create', name: 'Hollow', assetId: 'npc-art' }) as { sheetId: string };
    await updateStats(store, gm, token.sheetId, { attributes: { strength: 2 }, skills: { melee: 1 } });
    const entry = bleachV2.createRoll!({
      store,
      identity: gm,
      command: {
        type: 'dice:bleach',
        sheetId: token.sheetId,
        mode: 'components',
        selection: [{ kind: 'attribute', key: 'strength' }, { kind: 'skill', key: 'melee' }],
        diceModifier: 0,
      },
      activeSystem,
      randomInt: sequenceRandom([6, 6, 1]),
    });
    assert.equal(entry.bleachRoll?.isNpc, true);
    assert.equal(entry.bleachRoll?.diceCount, 3);
    assert.equal(entry.bleachRoll?.successes, 2);
    assert.ok(ownSheet !== otherSheet);
  }));

test('свободный бросок ведущего использует ручной Рейреку и не меняет лист', () =>
  withStore('server-gm-manual-roll', '1.1.0', async (store) => {
    const sheetId = await createCharacter(store, player, 'Ichigo');
    await updateStats(store, player, sheetId, { reiryokuLevel: 3 });
    const before = JSON.stringify(store.getSheet(sheetId)?.systemData);

    const entry = bleachV2.createRoll!({
      store,
      identity: gm,
      command: {
        type: 'dice:bleach',
        sheetId,
        mode: 'custom',
        count: 3,
        diceModifier: 0,
        reiryokuLevel: 5,
      },
      activeSystem,
      randomInt: sequenceRandom([2, 5, 9]),
    });

    assert.equal(entry.characteristicName, 'Свободный бросок ведущего');
    assert.equal(entry.bleachRoll?.characterName, 'Свободный бросок ведущего');
    assert.equal(entry.actorId, gm.participantId);
    assert.equal(entry.actorName, gm.name);
    assert.equal(entry.characterOwnerId, null);
    assert.equal(entry.characteristicBonus, 5);
    assert.deepEqual(entry.dice, [2, 5, 9]);
    assert.deepEqual(entry.keptDice, [6, 6, 9]);
    assert.equal(entry.total, 3);
    const details = entry.bleachRoll!;
    assert.equal(details.manualReiryoku, true);
    assert.equal(details.isNpc, false);
    assert.equal(details.reiryokuLevel, 5);
    assert.equal(details.reiryokuUsed, 5);
    assert.equal(details.reiryokuRemaining, 0);
    assert.equal(details.successes, 3);
    assert.equal(details.criticalSuccesses, 0);
    assert.equal(details.criticalFailures, 0);
    assert.equal(details.dice.map((die) => die.bonus).join(','), '4,1,0');
    assert.equal(JSON.stringify(store.getSheet(sheetId)?.systemData), before);
  }));

test('ручной Рейреку запрещён игроку и в компонентном броске ведущего', () =>
  withStore('server-manual-reiryoku-rights', '1.1.0', async (store) => {
    const sheetId = await createCharacter(store, player, 'Ichigo');
    await updateStats(store, player, sheetId, {
      reiryokuLevel: 3,
      attributes: { strength: 3 },
      skills: { athletics: 2 },
    });

    assert.throws(() => bleachV2.createRoll!({
      store,
      identity: player,
      command: { type: 'dice:bleach', sheetId, mode: 'custom', count: 3, diceModifier: 0, reiryokuLevel: 5 },
      activeSystem,
      randomInt: sequenceRandom([2, 5, 9]),
    }), /только ведущему/);

    assert.throws(() => bleachV2.createRoll!({
      store,
      identity: gm,
      command: {
        type: 'dice:bleach',
        sheetId,
        mode: 'components',
        selection: [{ kind: 'attribute', key: 'strength' }, { kind: 'skill', key: 'athletics' }],
        diceModifier: 0,
        reiryokuLevel: 5,
      },
      activeSystem,
      randomInt: sequenceRandom([2, 5, 9]),
    }), /только для свободного броска/);
  }));

test('сервер проверяет границы ручного Рейреку ведущего', () =>
  withStore('server-manual-reiryoku-bounds', '1.1.0', async (store) => {
    const sheetId = await createCharacter(store, player, 'Ichigo');

    for (const value of [-1, 1001, 1.5]) {
      assert.throws(() => bleachV2.createRoll!({
        store,
        identity: gm,
        command: { type: 'dice:bleach', sheetId, mode: 'custom', count: 2, diceModifier: 0, reiryokuLevel: value },
        activeSystem,
        randomInt: sequenceRandom([2, 5]),
      }), /Недопустимое значение уровень Рейреку/);
    }
  }));

test('команда параметров обновляет атрибуты и ограничивает ресурсы на сервере', () =>
  withStore('server-stats', '1.1.0', async (store) => {
    const sheetId = await createCharacter(store, player, 'Ichigo');
    await updateStats(store, player, sheetId, {
      reiryokuLevel: 3,
      attributes: { strength: 3, agility: 3, stamina: 2, intelligence: 2, wits: 3, resolve: 4 },
    });
    await executeSheetCommand(store, player, { type: 'sheet:bleach:resource:set', sheetId, hp: 20, reiatsu: -5 });
    let data = parseBleachWtmV2SheetData(store.getSheet(sheetId)!.systemData);
    assert.equal(data.resources.hp, 20);
    assert.equal(data.resources.reiatsu, -5);

    await updateStats(store, player, sheetId, { reiryokuLevel: 0 });
    data = parseBleachWtmV2SheetData(store.getSheet(sheetId)!.systemData);
    assert.equal(data.resources.hp, 14);
    assert.equal(data.resources.reiatsu, -5);
  }));

test('игрок не может изменить чужой лист прямым запросом', () =>
  withStore('server-foreign-edit', '1.1.0', async (store) => {
    const otherSheet = await createCharacter(store, otherPlayer, 'Rukia');
    await assert.rejects(
      () => executeSheetCommand(store, player, {
        type: 'sheet:bleach:stats:update',
        sheetId: otherSheet,
        reiryokuLevel: 5,
      }),
      /только назначенный вам лист/,
    );
  }));

test('способности получают уникальные ID и внутреннюю ссылку с координатами', () =>
  withStore('server-abilities', '1.1.0', async (store) => {
    createAsset(store, 'ability-art');
    const sheetId = await createCharacter(store, gm, 'Ichigo');
    await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:ability:create',
      sheetId,
      name: 'Гецуга Теншо',
      description: 'Волна духовной энергии.',
      imageAssetId: 'ability-art',
    });
    const first = parseBleachWtmV2SheetData(store.getSheet(sheetId)!.systemData).abilities[0]!;
    await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:ability:create',
      sheetId,
      name: 'Банкай',
      description: '',
      imageAssetId: null,
    });
    const data = parseBleachWtmV2SheetData(store.getSheet(sheetId)!.systemData);
    assert.equal(data.abilities.length, 2);
    assert.notEqual(data.abilities[0]!.id, data.abilities[1]!.id);
    assert.equal(first.imageAssetId, 'ability-art');

    await executeSheetCommand(store, gm, { type: 'sheet:bleach:ability:reference', sheetId, id: first.id });
    const reference = store.getDiceRolls().find((entry) => entry.kind === 'sheet-reference');
    assert.ok(reference?.reference);
    assert.equal(reference.reference.type, 'ability');
    assert.equal(reference.reference.sheetId, sheetId);
    assert.equal(reference.reference.itemId, first.id);
  }));

test('расходы опыта складываются, а модификатор урона входит в итог', () =>
  withStore('server-notes', '1.1.0', async (store) => {
    const sheetId = await createCharacter(store, player, 'Ichigo');
    await updateStats(store, player, sheetId, {
      attributes: { strength: 3 },
      modifiers: { strength: 2 },
      weaponDamageModifier: 4,
      experienceAvailable: 30,
    });
    await executeSheetCommand(store, player, { type: 'sheet:bleach:experience:create', sheetId, name: 'Навык', description: '', amount: 5 });
    await executeSheetCommand(store, player, { type: 'sheet:bleach:experience:create', sheetId, name: 'Атрибут', description: '', amount: 12 });
    const derived = calculateBleachWtmDerived(parseBleachWtmV2SheetData(store.getSheet(sheetId)!.systemData));
    assert.equal(derived.experienceSpent, 17);
    assert.equal(derived.weaponDamage, 9);
  }));

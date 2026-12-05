import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { executeSheetCommand } from './sheets.js';
import { executeTokenCommand } from './tokens.js';
import { RoomStore, type Identity } from './store.js';
import type { SystemSheetCommandContext } from './system-contract.js';
import { systemServerModule as bleachV3 } from './modules/bleach-wtm/server-1.2.0.js';
import {
  BLEACH_WTM_SKILL_DEFINITIONS,
  calculateBleachWtmDerived,
  createDefaultBleachWtmV3SheetData,
  migrateBleachWtmToV3,
  parseBleachWtmV3SheetData,
  type BleachWtmV3SheetData,
} from '../src/modules/system/bleach-wtm/schema-1.2.0.js';
import { createDefaultBleachWtmV2SheetData } from '../src/modules/system/bleach-wtm/schema-1.1.0.js';
import {
  bleachBlockBaseDiceCount,
  bleachDodgeBaseDiceCount,
  countBleachDieSuccesses,
  describeBleachAcceptResult,
  describeBleachDodgeResult,
  distributeReiryoku,
  resolveBleachAcceptDamage,
  resolveBleachBlockDamage,
  resolveBleachDodgeDamage,
  rollBleachReactionDice,
  toggleBleachStatSelection,
  validateBleachRollSelection,
  type BleachStatRef,
} from '../src/modules/system/bleach-wtm/roll-1.2.0.js';

const gm: Identity = { participantId: 'gm-bleach-v3', name: 'Keeper', role: 'gm' };
const player: Identity = { participantId: 'player-bleach-v3', name: 'Ari', role: 'player' };
const otherPlayer: Identity = { participantId: 'player-other-v3', name: 'Bo', role: 'player' };
const activeSystem = { id: 'bleach-wtm', version: '1.2.0' };

function withStore(label: string, version: string, run: (store: RoomStore) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), `tabletop-bleach-v3-${label}-`));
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

async function createCharacter(store: RoomStore, identity: Identity, name: string): Promise<string> {
  await executeSheetCommand(store, identity, { type: 'sheet:create', characterName: name });
  const sheet = store.getSheetsFor(identity).find((entry) => entry.characterName === name);
  assert.ok(sheet, 'лист персонажа должен быть создан');
  return sheet.id;
}

function createAsset(store: RoomStore, id: string): void {
  store.createAsset({ id, sha256: `sha-${id}`, mimeType: 'image/png', originalName: `${id}.png`, size: 128, width: 32, height: 32 });
}

function defenderData(): BleachWtmV3SheetData {
  const data = createDefaultBleachWtmV3SheetData();
  data.reiryokuLevel = 0;
  data.attributes = { ...data.attributes, strength: 3, agility: 3, stamina: 2, wits: 3, resolve: 4 };
  data.skills = { ...data.skills, athletics: 2, melee: 3, hoho: 2, block: 4 };
  data.weaponDamageModifier = 2;
  data.resources = { hp: 20, reiatsu: 19 };
  return data;
}

function storeSheetData(store: RoomStore, sheetId: string, data: BleachWtmV3SheetData): void {
  store.updateSheet(sheetId, { systemData: data });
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

function selectionKeys(selection: readonly BleachStatRef[]): string[] {
  return selection.map((entry) => `${entry.kind}:${entry.key}`);
}

/* ---------- Миграция и удаление Уклонения ---------- */

test('миграция 1.1.0 → 1.2.0 отбрасывает навык Уклонение вместе со значением', () => {
  const v2 = createDefaultBleachWtmV2SheetData();
  v2.skills.athletics = 2;
  v2.skills.dodge = 7;
  v2.attributes.strength = 3;

  const migrated = migrateBleachWtmToV3(v2, null, null);
  assert.equal(migrated.schemaVersion, 3);
  assert.equal(migrated.skills.athletics, 2);
  assert.equal(migrated.attributes.strength, 3);
  assert.equal(
    BLEACH_WTM_SKILL_DEFINITIONS.filter((definition) => definition.category === 'physical').length,
    8,
  );
  assert.equal(Object.keys(migrated.skills).length, BLEACH_WTM_SKILL_DEFINITIONS.length);
  assert.equal('dodge' in migrated.skills, false);
  assert.ok(!Object.keys(migrated.skills).includes('dodge'));
  // Уклонение — не компенсируется и не переносится в другой навык.
  assert.equal(Object.values(migrated.skills).reduce((sum, value) => sum + value, 0), 2);

  const parsed = parseBleachWtmV3SheetData(JSON.parse(JSON.stringify(migrated)));
  assert.equal('dodge' in parsed.skills, false);
  assert.equal(
    BLEACH_WTM_SKILL_DEFINITIONS.filter((definition) => definition.category === 'physical').length,
    8,
  );
  assert.equal(Object.keys(parsed.skills).length, BLEACH_WTM_SKILL_DEFINITIONS.length);
});

test('миграция 1.0.0 → 1.2.0 сразу даёт схему 3 без Уклонения', () => {
  const migrated = migrateBleachWtmToV3(
    { schemaVersion: 1, images: [{ id: 'extra-id', assetId: 'extra-art' }] },
    'old-portrait',
    'old-token',
  );
  assert.equal(migrated.schemaVersion, 3);
  assert.deepEqual(migrated.images.map((image) => image.assetId), ['old-portrait', 'extra-art', 'old-token']);
  assert.equal('dodge' in migrated.skills, false);
  assert.equal(
    BLEACH_WTM_SKILL_DEFINITIONS.filter((definition) => definition.category === 'physical').length,
    8,
  );
});

test('комнатная миграция переводит лист на схему 3 и повторяется без изменений', () =>
  withStore('room-migration', '1.1.0', async (store) => {
    const sheetId = await createCharacter(store, gm, 'Ichigo');
    const v2 = createDefaultBleachWtmV2SheetData();
    v2.skills.dodge = 9;
    v2.skills.melee = 3;
    store.updateSheet(sheetId, { systemData: v2 });

    const target = { id: 'bleach-wtm', version: '1.2.0', schemaVersion: 3 };
    const report = bleachV3.migrateRoomSheets!({ store, target });
    assert.ok(report.migratedSheetIds.includes(sheetId));

    const sheet = store.getSheet(sheetId)!;
    assert.equal(sheet.systemVersion, '1.2.0');
    assert.equal(sheet.schemaVersion, 3);
    const data = parseBleachWtmV3SheetData(sheet.systemData);
    assert.equal(data.skills.melee, 3);
    assert.equal('dodge' in data.skills, false);

    const second = bleachV3.migrateRoomSheets!({ store, target });
    assert.equal(second.migratedSheetIds.length, 0);
    assert.ok(second.unchangedSheetIds.includes(sheetId));
  }));

/* ---------- Выбор показателей ---------- */

test('Сила → Атлетика → Ловкость → Выносливость оставляет Ловкость + Выносливость', () => {
  let selection: BleachStatRef[] = [];
  for (const ref of [
    { kind: 'attribute', key: 'strength' },
    { kind: 'skill', key: 'athletics' },
    { kind: 'attribute', key: 'agility' },
    { kind: 'attribute', key: 'stamina' },
  ] as BleachStatRef[]) {
    selection = toggleBleachStatSelection(selection, ref);
  }
  assert.deepEqual(selectionKeys(selection), ['attribute:agility', 'attribute:stamina']);
});

test('Сила → Атлетика → Ближний бой оставляет Сила + Ближний бой', () => {
  let selection: BleachStatRef[] = [];
  for (const ref of [
    { kind: 'attribute', key: 'strength' },
    { kind: 'skill', key: 'athletics' },
    { kind: 'skill', key: 'melee' },
  ] as BleachStatRef[]) {
    selection = toggleBleachStatSelection(selection, ref);
  }
  assert.deepEqual(selectionKeys(selection), ['attribute:strength', 'skill:melee']);
  assert.equal(validateBleachRollSelection(selection, defenderData()).label, 'Сила + Ближний бой');
});

test('Сила → Ловкость → Атлетика оставляет Ловкость + Атлетика', () => {
  let selection: BleachStatRef[] = [];
  for (const ref of [
    { kind: 'attribute', key: 'strength' },
    { kind: 'attribute', key: 'agility' },
    { kind: 'skill', key: 'athletics' },
  ] as BleachStatRef[]) {
    selection = toggleBleachStatSelection(selection, ref);
  }
  assert.deepEqual(selectionKeys(selection), ['attribute:agility', 'skill:athletics']);
});

test('Атлетика → Ближний бой оставляет только Ближний бой', () => {
  let selection: BleachStatRef[] = [];
  selection = toggleBleachStatSelection(selection, { kind: 'skill', key: 'athletics' });
  selection = toggleBleachStatSelection(selection, { kind: 'skill', key: 'melee' });
  assert.deepEqual(selectionKeys(selection), ['skill:melee']);
});

test('Сила → Ловкость → Харизма оставляет Ловкость + Харизма', () => {
  let selection: BleachStatRef[] = [];
  for (const ref of [
    { kind: 'attribute', key: 'strength' },
    { kind: 'attribute', key: 'agility' },
    { kind: 'attribute', key: 'charisma' },
  ] as BleachStatRef[]) {
    selection = toggleBleachStatSelection(selection, ref);
  }
  assert.deepEqual(selectionKeys(selection), ['attribute:agility', 'attribute:charisma']);
});

test('повторное нажатие снимает показатель, два навыка одновременно невозможны', () => {
  let selection = toggleBleachStatSelection([], { kind: 'attribute', key: 'strength' });
  selection = toggleBleachStatSelection(selection, { kind: 'skill', key: 'melee' });
  selection = toggleBleachStatSelection(selection, { kind: 'attribute', key: 'strength' });
  assert.deepEqual(selectionKeys(selection), ['skill:melee']);

  const twoSkills = toggleBleachStatSelection(
    [{ kind: 'skill', key: 'athletics' }],
    { kind: 'skill', key: 'block' },
  );
  assert.deepEqual(selectionKeys(twoSkills), ['skill:block']);
});

/* ---------- Формулы защитных реакций ---------- */

test('кубики блока: урон оружия защищающегося + Блок + 1', () => {
  const data = defenderData();
  const derived = calculateBleachWtmDerived(data);
  assert.equal(derived.weaponDamage, 5);
  assert.equal(bleachBlockBaseDiceCount({ weaponDamage: derived.weaponDamage, block: data.skills.block }), 10);
  assert.equal(resolveBleachBlockDamage(4, 5, 6), 3);
  assert.equal(resolveBleachBlockDamage(4, 5, 20), 1, 'входящий урон не может быть меньше 1');
});

test('кубики уклонения: Ловкость + Хохо, сравнение с атакой за вычетом Скорости', () => {
  assert.equal(bleachDodgeBaseDiceCount({ agility: 3, hoho: 2 }), 5);
  // A = 5, W = 5, S = 3: порог сравнения A − S = 2.
  assert.deepEqual(resolveBleachDodgeDamage(5, 5, 5, 3), { dodged: true, damage: 0 });
  assert.deepEqual(resolveBleachDodgeDamage(5, 5, 3, 3), { dodged: true, damage: 0 });
  assert.deepEqual(resolveBleachDodgeDamage(5, 5, 2, 3), { dodged: false, damage: 7 });
  assert.deepEqual(resolveBleachDodgeDamage(5, 5, 1, 3), { dodged: false, damage: 7 });
  // Неуспешное уклонение с нулевым итогом не опускается ниже нуля.
  assert.deepEqual(resolveBleachDodgeDamage(0, 0, 0, 0), { dodged: false, damage: 0 });
});

test('Принять не бросает кубики, вычитает Скорость и не опускает урон ниже нуля', () => {
  assert.equal(resolveBleachAcceptDamage(5, 5, 3), 7);
  assert.equal(resolveBleachAcceptDamage(0, 0, 3), 0);
  assert.equal(resolveBleachAcceptDamage(1, 1, 10), 0);
});

test('карточки защитных реакций показывают формулу и результат', () => {
  const dodged = describeBleachDodgeResult(5, 5, 5, 3);
  assert.equal(dodged.condition, '5 − 3 = 2; 5 > 2');
  assert.equal(dodged.result, 'успешное уклонение');
  assert.equal(dodged.damage, 0);

  const hit = describeBleachDodgeResult(5, 5, 1, 3);
  assert.equal(hit.condition, '5 − 3 = 2; 1 ≤ 2');
  assert.equal(hit.result, 'уклонение не удалось');
  assert.equal(hit.damage, 7);

  const equal = describeBleachDodgeResult(5, 5, 2, 3);
  assert.equal(equal.condition, '5 − 3 = 2; 2 ≤ 2');
  assert.equal(equal.result, 'уклонение не удалось');
  assert.equal(equal.damage, 7);

  const accept = describeBleachAcceptResult(5, 5, 3);
  assert.equal(accept.formula, '5 + 5 − 3 = 7');
  assert.equal(accept.damage, 7);
});

/* ---------- Рейреку в защитных реакциях ---------- */

test('защитный бросок распределяет Рейреку по общему алгоритму', () => {
  const result = rollBleachReactionDice(
    10,
    0,
    3,
    sequenceRandom([5, 9, 2, 4, 3, 1, 3, 3, 2, 5]),
  );
  // Общий алгоритм сначала улучшает две натуральные 5 (по 1 единице),
  // после чего оставшейся единицы не хватает на натуральную 4 (нужно 2).
  assert.deepEqual(result.dice.map((die) => die.final), [6, 9, 2, 4, 3, 1, 3, 3, 2, 6]);
  assert.deepEqual(result.dice.map((die) => die.bonus), [1, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  assert.equal(result.reiryokuLevel, 3);
  assert.equal(result.reiryokuUsed, 2);
  assert.equal(result.reiryokuRemaining, 1);
  assert.equal(result.successes, 3);
  assert.equal(result.criticalFailures, 1);
  assert.equal(result.criticalSuccesses, 0);
  assert.equal(result.dice[5]!.outcome, 'critical-failure');
});

test('защитный бросок не тратит Рейреку частично и сохраняет 1 и 10', () => {
  const partial = rollBleachReactionDice(3, 0, 3, sequenceRandom([2, 2, 2]));
  assert.equal(partial.reiryokuUsed, 0);
  assert.equal(partial.reiryokuRemaining, 3);
  assert.deepEqual(partial.dice.map((die) => die.final), [2, 2, 2]);

  const extremes = rollBleachReactionDice(2, 0, 3, sequenceRandom([1, 10]));
  assert.equal(extremes.dice[0]!.outcome, 'critical-failure');
  assert.equal(extremes.dice[0]!.bonus, 0);
  assert.equal(extremes.dice[1]!.outcome, 'critical-success');
  assert.equal(extremes.dice[1]!.bonus, 0);
  assert.equal(extremes.successes, 2, 'натуральная 10 даёт два успеха');
  assert.equal(extremes.reiryokuUsed, 0);
  assert.equal(extremes.reiryokuRemaining, 3);
  assert.equal(countBleachDieSuccesses({ natural: 5, final: 10 }), 1, 'улучшенная до 10 десятка даёт один успех');
  assert.equal(countBleachDieSuccesses({ natural: 10, final: 10 }), 2);
});

/* ---------- Атака, снимок, реакции и отмена ---------- */

test('атака сохраняет снимок, урон оружия и идемпотентность по requestId', () =>
  withStore('attack', '1.2.0', async (store) => {
    const sheetId = await createCharacter(store, player, 'Ari');
    storeSheetData(store, sheetId, defenderData());
    const layer = store.getLayers('board')[0]!;
    store.createBoardToken({
      id: 'token-attack', tokenId: null, sheetId, layerId: layer.id,
      x: 0, y: 0, width: 64, height: 64,
    });

    const command = {
      type: 'dice:bleach',
      requestId: 'req-attack-1',
      sheetId,
      tokenId: 'token-attack',
      mode: 'components',
      selection: [
        { kind: 'attribute', key: 'strength' },
        { kind: 'skill', key: 'melee' },
      ],
      diceModifier: 0,
      rollType: 'attack',
      attackDamageModifier: 2,
    };
    const attack = bleachV3.createRoll!({
      store,
      identity: player,
      command,
      activeSystem,
      randomInt: sequenceRandom([10, 6, 5, 1, 2, 7]),
    });
    assert.equal(attack.bleachAttack?.successes, 4);
    assert.equal(attack.bleachAttack?.criticalSuccesses, 1);
    assert.equal(attack.bleachAttack?.criticalFailures, 1);
    assert.equal(attack.bleachAttack?.weaponDamage, 7);
    assert.equal(attack.bleachAttack?.strength, 3);
    assert.equal(attack.bleachAttack?.strengthModifier, 0);
    assert.equal(attack.bleachAttack?.weaponDamageModifier, 2);
    assert.equal(attack.bleachAttack?.attackDamageModifier, 2);
    assert.equal(attack.bleachAttack?.sheetId, sheetId);
    assert.equal(attack.bleachAttack?.tokenId, 'token-attack');
    assert.equal(attack.bleachAttack?.label, 'Сила + Ближний бой');
    assert.equal(attack.requestId, 'req-attack-1');
    const unchanged = parseBleachWtmV3SheetData(store.getSheet(sheetId)!.systemData);
    assert.equal(unchanged.weaponDamageModifier, 2, 'временный модификатор атаки не меняет лист');
    assert.equal(calculateBleachWtmDerived(unchanged).weaponDamage, 5);
    store.saveDiceRoll(attack);

    const changedSheet = defenderData();
    changedSheet.weaponDamageModifier = 9;
    storeSheetData(store, sheetId, changedSheet);
    assert.equal(
      store.getDiceRoll(attack.id)!.bleachAttack?.weaponDamage,
      7,
      'опубликованная атака хранит собственный снимок урона',
    );

    const duplicate = bleachV3.createRoll!({
      store,
      identity: player,
      command,
      activeSystem,
      randomInt: sequenceRandom([]),
    });
    assert.equal(duplicate.id, attack.id);
    assert.equal(store.getDiceRolls().filter((entry) => entry.bleachAttack).length, 1);

    assert.throws(
      () => bleachV3.createRoll!({
        store,
        identity: player,
        command: { ...command, requestId: 'req-check-damage', rollType: 'check' },
        activeSystem,
        randomInt: sequenceRandom([]),
      }),
      /Модификатор урона оружия доступен только для атаки/,
    );
  }));

test('реакции: формула, независимые записи, идемпотентность и отмена', () =>
  withStore('reactions', '1.2.0', async (store) => {
    const sheetId = await createCharacter(store, player, 'Ari');
    storeSheetData(store, sheetId, defenderData());
    const sheet = store.getSheet(sheetId)!;

    const attack = bleachV3.createRoll!({
      store,
      identity: player,
      command: {
        type: 'dice:bleach',
        sheetId,
        mode: 'components',
        selection: [
          { kind: 'attribute', key: 'strength' },
          { kind: 'skill', key: 'melee' },
        ],
        diceModifier: 0,
        rollType: 'attack',
        attackDamageModifier: 2,
      },
      activeSystem,
      randomInt: sequenceRandom([10, 6, 5, 1, 2, 7]),
    });
    assert.equal(attack.bleachAttack?.successes, 4);
    assert.equal(attack.bleachAttack?.weaponDamage, 7);
    assert.equal(attack.bleachAttack?.attackDamageModifier, 2);
    store.saveDiceRoll(attack);

    const createReaction = (identity: Identity, command: Record<string, unknown>) => {
      const context: SystemSheetCommandContext = { store, identity, command: { type: 'sheet:bleach:reaction:create', sheetId, ...command }, sheet };
      bleachV3.executeSheetCommand!(context);
      return context.result as { reactionId: string; incomingDamage: number };
    };

    // Блок: 5 + 4 + 1 = 10 кубиков; входящий урон = 4 + 7 − успехи, минимум 1.
    const blockResult = createReaction(player, {
      requestId: 'req-block-1',
      attackId: attack.id,
      kind: 'block',
      diceModifier: 0,
    });
    const block = store.getDiceRoll(blockResult.reactionId)!;
    const blockSuccesses = block.bleachReaction!.successes;
    const blockDamage = Math.max(1, 4 + 7 - blockSuccesses);
    assert.equal(block.bleachReaction?.kind, 'block');
    assert.equal(block.bleachReaction?.baseDiceCount, 10);
    assert.equal(block.bleachReaction?.diceCount, 10);
    assert.equal(block.bleachReaction?.attackWeaponDamage, 7);
    assert.equal(block.bleachReaction?.incomingDamage, blockDamage);
    assert.equal(block.bleachReaction?.sheetId, sheetId);
    assert.equal(block.bleachReaction?.userId, player.participantId);
    assert.equal(block.bleachReaction?.characterName, 'Ari');
    assert.equal(block.bleachReaction?.status, 'active');
    assert.equal(block.bleachReaction?.reiryokuLevel, 0);
    assert.equal(block.bleachReaction?.reiryokuUsed, 0);
    assert.equal(block.bleachReaction?.reiryokuRemaining, 0);
    assert.equal(block.bleachReaction?.speed, 3);
    assert.equal(blockResult.incomingDamage, blockDamage);

    // Повтор с тем же requestId не создаёт вторую запись.
    const repeated = createReaction(player, {
      requestId: 'req-block-1',
      attackId: attack.id,
      kind: 'block',
      diceModifier: 0,
    });
    assert.equal(repeated.reactionId, block.id);
    const reactionCount = () => (store.getDiceRolls()).filter((entry) => entry.bleachReaction).length;
    const afterBlock = reactionCount();

    // Уклонение — независимая запись, кнопки не блокируются первой реакцией.
    const dodgeResult = createReaction(player, {
      requestId: 'req-dodge-1',
      attackId: attack.id,
      kind: 'dodge',
      diceModifier: 0,
    });
    const dodge = store.getDiceRoll(dodgeResult.reactionId)!;
    const dodgeSuccesses = dodge.bleachReaction!.successes;
    const dodgeDamage = dodgeSuccesses > 4 - 3
      ? 0
      : Math.max(0, 4 + 7 - 3);
    assert.equal(dodge.bleachReaction?.kind, 'dodge');
    assert.equal(dodge.bleachReaction?.baseDiceCount, 5);
    assert.equal(dodge.bleachReaction?.diceCount, 5);
    assert.equal(dodge.bleachReaction?.attackWeaponDamage, 7);
    assert.equal(dodge.bleachReaction?.speed, 3);
    assert.equal(dodge.bleachReaction?.incomingDamage, dodgeDamage);

    // Принять: без броска, без Реяцу, урон 4 + 7.
    const acceptResult = createReaction(player, {
      requestId: 'req-accept-1',
      attackId: attack.id,
      kind: 'accept',
    });
    const accept = store.getDiceRoll(acceptResult.reactionId)!;
    assert.equal(accept.bleachReaction?.kind, 'accept');
    assert.equal(accept.bleachReaction?.diceCount, 0);
    assert.deepEqual(accept.bleachReaction?.dice, []);
    assert.equal(accept.bleachReaction?.successes, 0);
    assert.equal(accept.bleachReaction?.incomingDamage, 8);
    assert.equal(reactionCount(), afterBlock + 2);

    // Чужой игрок не может отменить реакцию.
    assert.throws(
      () => bleachV3.executeSheetCommand!({
        store, identity: otherPlayer,
        command: { type: 'sheet:bleach:reaction:cancel', sheetId, reactionId: block.id },
        sheet,
      }),
      /только свою защитную реакцию/,
    );

    // Автор отменяет свою реакцию: запись остаётся, статус меняется.
    bleachV3.executeSheetCommand!({
      store, identity: player,
      command: { type: 'sheet:bleach:reaction:cancel', sheetId, reactionId: block.id },
      sheet,
    });
    const cancelled = store.getDiceRoll(block.id)!;
    assert.equal(cancelled.bleachReaction?.status, 'cancelled');
    assert.equal(cancelled.bleachReaction?.incomingDamage, blockDamage);
    assert.equal(cancelled.bleachReaction?.cancelledByUserId, player.participantId);
    assert.ok(cancelled.bleachReaction?.cancelledAt);

    // Отмена не влияет на атаку и другие реакции.
    assert.equal(store.getDiceRoll(attack.id)!.bleachAttack?.successes, 4);
    assert.equal(store.getDiceRoll(dodge.id)!.bleachReaction?.status, 'active');

    // GM может отменить чужую реакцию.
    bleachV3.executeSheetCommand!({
      store, identity: gm,
      command: { type: 'sheet:bleach:reaction:cancel', sheetId, reactionId: dodge.id },
      sheet,
    });
    assert.equal(store.getDiceRoll(dodge.id)!.bleachReaction?.status, 'cancelled');
    assert.equal(store.getDiceRoll(dodge.id)!.bleachReaction?.cancelledByUserId, gm.participantId);
  }));

test('реакция недоступна для чужого листа и без подходящего листа', () =>
  withStore('reaction-rights', '1.2.0', async (store) => {
    const sheetId = await createCharacter(store, player, 'Ari');
    storeSheetData(store, sheetId, defenderData());
    const sheet = store.getSheet(sheetId)!;
    const attack = bleachV3.createRoll!({
      store,
      identity: player,
      command: {
        type: 'dice:bleach',
        sheetId,
        mode: 'components',
        selection: [
          { kind: 'attribute', key: 'strength' },
          { kind: 'skill', key: 'melee' },
        ],
        diceModifier: 0,
        rollType: 'attack',
      },
      activeSystem,
      randomInt: sequenceRandom([10, 6, 5, 1, 2, 7]),
    });

    assert.throws(
      () => bleachV3.executeSheetCommand!({
        store,
        identity: otherPlayer,
        command: {
          type: 'sheet:bleach:reaction:create',
          sheetId,
          attackId: attack.id,
          kind: 'block',
        },
        sheet,
      }),
      /Откройте лист своего персонажа или подходящего токена/,
    );
  }));

test('GM использует Рейреку открытого NPC-листа для блока и уклонения, а не Рейреку атакующего', () =>
  withStore('reaction-reiryoku-npc', '1.2.0', async (store) => {
    createAsset(store, 'npc-art');

    const attackerSheetId = await createCharacter(store, player, 'Attacker');
    const attackerData = defenderData();
    attackerData.reiryokuLevel = 9;
    storeSheetData(store, attackerSheetId, attackerData);

    const token = await executeTokenCommand(store, gm, {
      type: 'token:create',
      name: 'Hollow',
      assetId: 'npc-art',
    }) as { tokenId: string; sheetId: string };

    const npcData = defenderData();
    npcData.reiryokuLevel = 3;
    npcData.skills.block = 50;
    npcData.attributes.agility = 20;
    npcData.skills.hoho = 20;
    storeSheetData(store, token.sheetId, npcData);

    const attack = bleachV3.createRoll!({
      store,
      identity: player,
      command: {
        type: 'dice:bleach',
        sheetId: attackerSheetId,
        mode: 'components',
        selection: [
          { kind: 'attribute', key: 'strength' },
          { kind: 'skill', key: 'melee' },
        ],
        diceModifier: 0,
        rollType: 'attack',
      },
      activeSystem,
      randomInt: sequenceRandom([10, 6, 5, 1, 2, 7]),
    });
    store.saveDiceRoll(attack);

    const createNpcReaction = async (kind: 'block' | 'dodge') => {
      const result = await executeSheetCommand(store, gm, {
        type: 'sheet:bleach:reaction:create',
        sheetId: token.sheetId,
        attackId: attack.id,
        kind,
        diceModifier: 0,
      }) as { reactionId: string; incomingDamage: number };
      return store.getDiceRoll(result.reactionId)!;
    };

    for (const kind of ['block', 'dodge'] as const) {
      const reaction = await createNpcReaction(kind);
      const snapshot = reaction.bleachReaction!;
      assert.equal(snapshot.kind, kind);
      assert.equal(snapshot.reiryokuLevel, 3);
      const expected = distributeReiryoku(
        snapshot.dice.map((die) => die.natural),
        npcData.reiryokuLevel,
      );
      assert.equal(snapshot.reiryokuUsed, expected.reiryokuUsed);
      assert.equal(snapshot.reiryokuRemaining, expected.reiryokuRemaining);
      assert.equal(snapshot.reiryokuUsed + snapshot.reiryokuRemaining, 3);
      assert.ok(snapshot.reiryokuUsed > 0, 'защитный бросок должен использовать доступный Рейреку');
      assert.deepEqual(snapshot.dice.map((die) => die.final), expected.dice.map((die) => die.final));
      assert.equal(snapshot.successes, expected.successes);
    }
    assert.equal(
      parseBleachWtmV3SheetData(store.getSheet(token.sheetId)!.systemData).reiryokuLevel,
      3,
      'Рейреку не уменьшается после защитного броска',
    );
  }));

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  BLEACH_WTM_MECHANIC_IDS,
  type BleachWtmMechanicId,
} from '../src/modules/system/bleach-wtm/mechanics.js';
import {
  BLEACH_WTM_LIMITS,
  createDefaultBleachWtmV3SheetData,
} from '../src/modules/system/bleach-wtm/schema-1.2.0.js';
import {
  createDefaultBleachWtmV4SheetData,
  defaultBleachWtmRollPresetOptions,
  migrateBleachWtmToV4,
  parseBleachWtmV4SheetData,
  type BleachWtmAbility,
  type BleachWtmRollPreset,
  type BleachWtmV4SheetData,
} from '../src/modules/system/bleach-wtm/schema-1.3.0.js';
import { systemServerModule as bleachV4 } from './modules/bleach-wtm/server-1.3.0.js';
import { executeSheetCommand } from './sheets.js';
import { RoomStore, type Identity } from './store.js';
import { executeTokenCommand } from './tokens.js';

const gm: Identity = { participantId: 'gm-bleach-presets', name: 'Keeper', role: 'gm' };
const player: Identity = { participantId: 'player-bleach-presets', name: 'Ari', role: 'player' };
const otherPlayer: Identity = { participantId: 'other-bleach-presets', name: 'Rin', role: 'player' };
const activeSystem = { id: 'bleach-wtm', version: '1.3.0' };

function withStore(label: string, run: (store: RoomStore) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), `tabletop-bleach-presets-${label}-`));
  return (async () => {
    const store = new RoomStore(dir, 'Bleach-WTM');
    try {
      store.initializeSystem('bleach-wtm', '1.3.0');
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

async function createToken(store: RoomStore, name: string, assetId = 'npc-preset-art'): Promise<{ tokenId: string; sheetId: string }> {
  store.createAsset({ id: assetId, sha256: `sha-${assetId}`, mimeType: 'image/png', originalName: `${assetId}.png`, size: 64, width: 32, height: 32 });
  return await executeTokenCommand(store, gm, { type: 'token:create', name, assetId }) as { tokenId: string; sheetId: string };
}

function dataOf(store: RoomStore, sheetId: string): BleachWtmV4SheetData {
  const sheet = store.getSheet(sheetId);
  assert.ok(sheet, 'лист должен существовать');
  return parseBleachWtmV4SheetData(sheet.systemData);
}

function storeData(store: RoomStore, sheetId: string, data: BleachWtmV4SheetData): void {
  store.updateSheet(sheetId, { systemData: data });
}

function mechanicAbility(mechanicId: BleachWtmMechanicId, index = 0): BleachWtmAbility {
  return {
    id: `mechanic-ability-${index}`,
    name: 'Игромех',
    description: '',
    imageAssetId: null,
    catalogPresetId: `bleach-mechanic:${mechanicId}`,
    tier: null,
    orderIndex: index,
    mechanicId,
  };
}

function rollData(): BleachWtmV4SheetData {
  const data = createDefaultBleachWtmV4SheetData();
  data.reiryokuLevel = 1;
  data.attributes = { ...data.attributes, strength: 3, agility: 2 };
  data.skills = { ...data.skills, melee: 2, ranged: 1, reiatsuControl: 3 };
  data.weaponDamageModifier = 2;
  data.resources = { ...data.resources, reiatsu: 8 };
  return data;
}

const strengthMelee = [
  { kind: 'attribute' as const, key: 'strength' },
  { kind: 'skill' as const, key: 'melee' },
];

function preset(
  id: string,
  overrides: Partial<BleachWtmRollPreset> = {},
): BleachWtmRollPreset {
  return {
    id,
    name: `Пресет ${id}`,
    abilityId: null,
    mode: 'components',
    selection: strengthMelee.map((entry) => ({ ...entry })),
    rollType: 'check',
    options: defaultBleachWtmRollPresetOptions(),
    orderIndex: 0,
    ...overrides,
  };
}

async function createAbility(store: RoomStore, sheetId: string, name: string): Promise<string> {
  const result = await executeSheetCommand(store, gm, {
    type: 'sheet:bleach:ability:create',
    sheetId,
    name,
    description: `${name} description`,
    imageAssetId: null,
  }) as { id: string };
  return result.id;
}

async function createPreset(
  store: RoomStore,
  identity: Identity,
  sheetId: string,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const result = await executeSheetCommand(store, identity, {
    type: 'sheet:bleach:preset:create',
    sheetId,
    name: 'Сохранённый бросок',
    abilityId: null,
    selection: strengthMelee,
    rollType: 'check',
    options: defaultBleachWtmRollPresetOptions(),
    ...overrides,
  }) as { id: string };
  return result.id;
}

/* ---------- Storage and compatibility ---------- */

test('старый лист без пресетов парсится, миграция v3 добавляет пустой список', () => {
  const raw = createDefaultBleachWtmV4SheetData() as unknown as Record<string, unknown>;
  delete raw.presets;
  assert.deepEqual(parseBleachWtmV4SheetData(raw).presets, []);

  const v3 = createDefaultBleachWtmV3SheetData();
  v3.abilities = [{ id: 'old-ability', name: 'Старая способность', description: '', imageAssetId: null }];
  const migrated = migrateBleachWtmToV4(v3, null, null);
  assert.deepEqual(migrated.presets, []);
  assert.equal(migrated.abilities[0]?.linkedAbilityIds, undefined);
});

test('старые пресеты без стоимости Реяцу читаются как нулевые, некорректные значения зажимаются', () => {
  const raw = createDefaultBleachWtmV4SheetData() as unknown as Record<string, unknown>;
  const base = preset('legacy-cost') as unknown as Record<string, unknown>;
  delete base.reiatsuCost;
  raw.presets = [base];
  assert.equal(parseBleachWtmV4SheetData(raw).presets?.[0]?.reiatsuCost, 0);

  raw.presets = [{ ...base, id: 'negative-cost', reiatsuCost: -5 }];
  assert.equal(parseBleachWtmV4SheetData(raw).presets?.[0]?.reiatsuCost, 0);

  raw.presets = [{ ...base, id: 'huge-cost', reiatsuCost: BLEACH_WTM_LIMITS.statMax + 1 }];
  assert.equal(parseBleachWtmV4SheetData(raw).presets?.[0]?.reiatsuCost, BLEACH_WTM_LIMITS.statMax);
});

test('пресет сохраняется, переживает правку других разделов, редактируется и удаляется', () =>
  withStore('crud', async (store) => {
    const sheetId = await createCharacter(store, player, 'Круз');
    storeData(store, sheetId, rollData());
    const abilityId = await createAbility(store, sheetId, 'Сокрушение');

    const presetId = await createPreset(store, player, sheetId, {
      name: 'Сокрушение',
      abilityId,
      rollType: 'attack',
      reiatsuCost: 2,
      options: {
        diceModifier: 2,
        attackDamageModifier: 3,
        hadoEnabled: false,
        hadoDamage: 0,
        heiligPfeil: 0,
      },
    });
    let data = dataOf(store, sheetId);
    assert.equal(data.presets?.length, 1);
    assert.equal(data.presets?.[0]?.id, presetId);
    assert.equal(data.presets?.[0]?.abilityId, abilityId);
    assert.deepEqual(data.presets?.[0]?.abilityIds, [abilityId], 'legacy abilityId нормализуется в abilityIds');
    assert.deepEqual(data.presets?.[0]?.selection, strengthMelee);
    assert.equal(data.presets?.[0]?.orderIndex, 0);
    assert.equal(data.presets?.[0]?.reiatsuCost, 2, 'стоимость Реяцу сохраняется вместе с пресетом');
    assert.deepEqual(data.presets?.[0]?.options, {
      diceModifier: 2,
      attackDamageModifier: 3,
      hadoEnabled: false,
      hadoDamage: 0,
      heiligPfeil: 0,
    }, 'все пользовательские модификаторы сохраняются в пресете');

    // Any other sheet section can be saved without losing the preset.
    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:resource:set',
      sheetId,
      hp: 5,
    });
    data = dataOf(store, sheetId);
    assert.equal(data.presets?.length, 1, 'saveData() не теряет пресеты');
    assert.equal(data.resources.hp, 5);

    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:preset:update',
      sheetId,
      id: presetId,
      changes: { name: 'Новое имя', options: { diceModifier: 4 }, reiatsuCost: 5 },
    });
    data = dataOf(store, sheetId);
    assert.equal(data.presets?.[0]?.name, 'Новое имя');
    assert.equal(data.presets?.[0]?.rollType, 'attack');
    assert.equal(data.presets?.[0]?.options.diceModifier, 4, 'частичное обновление меняет только переданное поле');
    assert.equal(data.presets?.[0]?.options.attackDamageModifier, 3, 'остальные сохранённые опции не теряются');
    assert.equal(data.presets?.[0]?.reiatsuCost, 5, 'стоимость Реяцу редактируется');

    await assert.rejects(() => executeSheetCommand(store, player, {
      type: 'sheet:bleach:preset:update',
      sheetId,
      id: presetId,
      changes: { reiatsuCost: -1 },
    }), /стоимость Реяцу/);
    await assert.rejects(() => executeSheetCommand(store, player, {
      type: 'sheet:bleach:preset:create',
      sheetId,
      name: 'Отрицательная стоимость',
      selection: strengthMelee,
      rollType: 'check',
      reiatsuCost: 1.5,
    }), /стоимость Реяцу/);

    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:preset:update',
      sheetId,
      id: presetId,
      changes: { rollType: 'check' },
    });
    data = dataOf(store, sheetId);
    assert.equal(data.presets?.[0]?.rollType, 'check');
    assert.equal(data.presets?.[0]?.options.diceModifier, 4, 'модификатор кубиков общий для проверки и атаки');
    assert.equal(data.presets?.[0]?.options.attackDamageModifier, 0, 'опции атаки очищаются при смене типа');
    assert.equal(data.presets?.[0]?.options.hadoEnabled, false);
    assert.equal(data.presets?.[0]?.options.hadoDamage, 0);
    assert.equal(data.presets?.[0]?.options.heiligPfeil, 0);

    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:preset:delete',
      sheetId,
      id: presetId,
    });
    data = dataOf(store, sheetId);
    assert.deepEqual(data.presets, []);
    assert.equal(data.abilities.length, 1, 'удаление пресета не трогает способность');
  }));

test('несколько способностей для чата не меняют бросок, восстанавливаются и безопасно удаляются', () =>
  withStore('multi-abilities', async (store) => {
    const sheetId = await createCharacter(store, player, 'Множество');
    storeData(store, sheetId, rollData());
    const first = await createAbility(store, sheetId, 'Первая');
    const second = await createAbility(store, sheetId, 'Вторая');
    const third = await createAbility(store, sheetId, 'Третья');
    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:ability:update',
      sheetId,
      id: first,
      changes: { linkedAbilityIds: [third] },
    });

    const presetId = await createPreset(store, player, sheetId, {
      name: 'Способности',
      abilityIds: [first, second, third],
    });
    const plainPresetId = await createPreset(store, player, sheetId, { name: 'Без способностей' });

    let data = dataOf(store, sheetId);
    const saved = data.presets?.find((entry) => entry.id === presetId);
    assert.deepEqual(saved?.abilityIds, [first, second, third]);
    assert.equal(saved?.abilityId, first, 'первая выбранная способность остаётся legacy-ссылкой');

    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:preset:update',
      sheetId,
      id: presetId,
      changes: { abilityIds: [second, first] },
    });
    data = dataOf(store, sheetId);
    const edited = data.presets?.find((entry) => entry.id === presetId);
    assert.deepEqual(edited?.abilityIds, [second, first]);
    assert.equal(edited?.abilityId, second);
    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:preset:update',
      sheetId,
      id: presetId,
      changes: { abilityIds: [first, second, third] },
    });

    const roll = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId },
    });
    const plain = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId: plainPresetId },
    });
    assert.equal(roll.reference?.itemId, first);
    assert.deepEqual(roll.bleachRoll?.linkedAbilities?.map((entry) => entry.name), ['Вторая', 'Третья']);
    assert.equal(roll.bleachRoll?.baseDiceCount, plain.bleachRoll?.baseDiceCount);
    assert.equal(roll.bleachRoll?.diceCount, plain.bleachRoll?.diceCount);
    assert.equal(roll.bleachRoll?.label, plain.bleachRoll?.label);
    assert.equal(store.getDiceRolls().length, 0, 'способности не создают отдельных бросков');

    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:ability:delete',
      sheetId,
      id: second,
    });
    data = dataOf(store, sheetId);
    const afterDelete = data.presets?.find((entry) => entry.id === presetId);
    assert.deepEqual(afterDelete?.abilityIds, [first, third]);
    assert.equal(afterDelete?.abilityId, first);
    const afterDeleteRoll = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId },
    });
    assert.deepEqual(afterDeleteRoll.bleachRoll?.linkedAbilities?.map((entry) => entry.name), ['Третья']);

    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:ability:delete',
      sheetId,
      id: first,
    });
    data = dataOf(store, sheetId);
    const promoted = data.presets?.find((entry) => entry.id === presetId);
    assert.deepEqual(promoted?.abilityIds, [third]);
    assert.equal(promoted?.abilityId, third, 'следующая выбранная способность становится основной');
    const promotedRoll = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId },
    });
    assert.equal(promotedRoll.reference?.itemId, third);
    assert.equal(promotedRoll.bleachRoll?.linkedAbilities, undefined);

    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:ability:delete',
      sheetId,
      id: third,
    });
    data = dataOf(store, sheetId);
    const empty = data.presets?.find((entry) => entry.id === presetId);
    assert.deepEqual(empty?.abilityIds, []);
    assert.equal(empty?.abilityId, null);
    const emptyRoll = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId },
    });
    assert.equal(emptyRoll.reference, null, 'удалённые способности не ломают выполнение пресета');
  }));

test('лимиты, уникальность идентификаторов и валидация пресетов', () =>
  withStore('limits', async (store) => {
    const sheetId = await createCharacter(store, player, 'Лимит');
    storeData(store, sheetId, rollData());
    const firstAbility = await createAbility(store, sheetId, 'Первая');
    const secondAbility = await createAbility(store, sheetId, 'Вторая');

    await assert.rejects(
      () => createPreset(store, player, sheetId, { name: 'x'.repeat(BLEACH_WTM_LIMITS.presetName + 1) }),
      /Название пресета/,
    );
    await assert.rejects(
      () => createPreset(store, player, sheetId, { selection: [{ kind: 'attribute', key: 'strength' }] }),
      /показател/i,
    );
    await assert.rejects(
      () => createPreset(store, player, sheetId, { selection: [{ kind: 'skill', key: 'melee' }, { kind: 'skill', key: 'ranged' }] }),
      /навык/i,
    );
    await assert.rejects(
      () => createPreset(store, player, sheetId, { abilityId: 'missing-ability' }),
      /способность/i,
    );
    await assert.rejects(
      () => createPreset(store, player, sheetId, { abilityIds: 'not-an-array' }),
      /списком/i,
    );
    await assert.rejects(
      () => createPreset(store, player, sheetId, { abilityIds: ['missing-ability'] }),
      /не найдена/i,
    );
    await assert.rejects(
      () => createPreset(store, player, sheetId, { abilityIds: [firstAbility, firstAbility] }),
      /не должны повторяться/i,
    );
    await assert.rejects(
      () => createPreset(store, player, sheetId, { abilityIds: [firstAbility], abilityId: secondAbility }),
      /первой в списке/i,
    );
    await assert.rejects(
      () => createPreset(store, player, sheetId, { options: { hadoEnabled: true } }),
      /Хадо/i,
    );
    await assert.rejects(
      () => createPreset(store, player, sheetId, { options: { surprise: true } }),
      /недопустимые поля/i,
    );
    await assert.rejects(
      () => createPreset(store, player, sheetId, { options: { diceModifier: BLEACH_WTM_LIMITS.modifierMax + 1 } }),
      /модификатор количества кубиков/i,
    );
    await assert.rejects(
      () => createPreset(store, player, sheetId, { options: { attackDamageModifier: 2 } }),
      /только для типа броска «Атака»/i,
    );
    await assert.rejects(
      () => createPreset(store, player, sheetId, { options: { hadoDamage: 2 } }),
      /Хадо/i,
    );
    await assert.rejects(
      () => createPreset(store, player, sheetId, { options: { heiligPfeil: 2 } }),
      /Heilig Pfeil/i,
    );

    const full = dataOf(store, sheetId);
    full.presets = Array.from({ length: BLEACH_WTM_LIMITS.maxPresets }, (_, index) => preset(`full-${index}`, { orderIndex: index }));
    storeData(store, sheetId, full);
    await assert.rejects(
      () => createPreset(store, player, sheetId, { name: 'Лишний' }),
      /лимит пресетов/i,
    );

    const duplicated = dataOf(store, sheetId) as BleachWtmV4SheetData & { presets: BleachWtmRollPreset[] };
    duplicated.presets = [preset('same-id'), preset('same-id')];
    storeData(store, sheetId, duplicated);
    assert.equal(dataOf(store, sheetId).presets?.length, 1, 'дубли ID отбрасываются парсером');
  }));

/* ---------- Execution ---------- */

test('пресет не ограничивает число способностей для чата и сохраняет порядок', () =>
  withStore('unlimited-abilities', async (store) => {
    const sheetId = await createCharacter(store, player, 'Без лимита');
    const data = rollData();
    data.abilities = Array.from({ length: 25 }, (_, index) => ({
      id: `extra-ability-${index}`,
      name: `Способность ${index}`,
      description: '',
      imageAssetId: null,
      catalogPresetId: null,
      tier: null,
      orderIndex: index,
      mechanicId: null,
    }));
    storeData(store, sheetId, data);
    const abilityIds = data.abilities.map((ability) => ability.id);

    const presetId = await createPreset(store, player, sheetId, { abilityIds });
    const saved = dataOf(store, sheetId).presets?.find((entry) => entry.id === presetId);
    assert.deepEqual(saved?.abilityIds, abilityIds, 'все способности сохранены без искусственного лимита');
    assert.equal(saved?.abilityId, abilityIds[0]);

    const roll = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId },
    });
    assert.equal(roll.reference?.itemId, abilityIds[0]);
    assert.equal(roll.bleachRoll?.linkedAbilities?.length, abilityIds.length - 1);
    assert.equal(store.getDiceRolls().length, 0, 'все способности попадают в один результат броска');
  }));

test('бросок по пресету использует сохранённую комбинацию, актуальные характеристики и динамический модификатор', () =>
  withStore('run-check', async (store) => {
    const sheetId = await createCharacter(store, player, 'Проверка');
    storeData(store, sheetId, rollData());
    const presetId = await createPreset(store, player, sheetId, {
      options: { diceModifier: 2 },
    });

    const roll = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: {
        type: 'dice:bleach',
        sheetId,
        presetId,
        tokenId: undefined,
      },
    });
    assert.equal(roll.bleachRoll?.label, 'Сила + Ближний бой');
    assert.equal(roll.bleachRoll?.baseDiceCount, 5);
    assert.equal(roll.bleachRoll?.diceCount, 7);
    assert.equal(roll.bleachRoll?.presetName, 'Сохранённый бросок');
    assert.equal(roll.reference, null, 'без основной способности карточка способности не создаётся');

    // Клиент не может подменить сохранённую конфигурацию.
    assert.throws(() => bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: {
        type: 'dice:bleach',
        sheetId,
        presetId,
        selection: [{ kind: 'attribute', key: 'agility' }, { kind: 'attribute', key: 'strength' }],
      } as Record<string, unknown>,
    }), /Пресет сам задаёт/);
    assert.throws(() => bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId, rollType: 'attack' },
    }), /Пресет сам задаёт/);
    for (const override of [
      { diceModifier: 1 },
      { attackDamageModifier: 1 },
      { hadoEnabled: false },
      { hadoDamage: 1 },
      { heiligPfeil: 1 },
    ]) {
      assert.throws(() => bleachV4.createRoll!({
        store,
        identity: player,
        activeSystem,
        randomInt: (min: number) => min,
        command: { type: 'dice:bleach', sheetId, presetId, ...override },
      }), /Пресет сам задаёт/, `клиент не может переопределить ${Object.keys(override)[0]}`);
    }

    // Актуальный лист: изменили силу после создания пресета.
    const changed = dataOf(store, sheetId);
    changed.attributes.strength = 6;
    storeData(store, sheetId, changed);
    const afterChange = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId },
    });
    assert.equal(afterChange.bleachRoll?.baseDiceCount, 8);
  }));

test('атака по пресету пересчитывает урон от текущего листа', () =>
  withStore('run-attack', async (store) => {
    const sheetId = await createCharacter(store, player, 'Атака');
    const data = rollData();
    storeData(store, sheetId, data);
    const presetId = await createPreset(store, player, sheetId, {
      rollType: 'attack',
      options: { attackDamageModifier: 2 },
    });

    const first = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: {
        type: 'dice:bleach',
        sheetId,
        presetId,
      },
    });
    // 3 сила + 2 модификатор оружия + 2 сохранённый модификатор атаки.
    assert.equal(first.bleachAttack?.weaponDamage, 7);
    assert.equal(first.bleachAttack?.attackDamageModifier, 2);

    const changed = dataOf(store, sheetId);
    changed.attributes.strength = 5;
    changed.modifiers.strength = 1;
    storeData(store, sheetId, changed);
    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:preset:update',
      sheetId,
      id: presetId,
      changes: { options: { attackDamageModifier: 1 } },
    });
    const second = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId },
    });
    // 5 сила + 1 ситуационный + 2 оружие + 1 сохранённый модификатор атаки.
    assert.equal(second.bleachAttack?.weaponDamage, 9);
    assert.equal(second.bleachAttack?.attackDamageModifier, 1);
  }));

test('недоступная опция Хадо отклоняется при выполнении, хотя пресет сохранён', () =>
  withStore('stale-hado', async (store) => {
    const sheetId = await createCharacter(store, player, 'Хадо');
    const data = rollData();
    data.abilities = [mechanicAbility(BLEACH_WTM_MECHANIC_IDS.hado)];
    storeData(store, sheetId, data);
    const presetId = await createPreset(store, player, sheetId, {
      rollType: 'attack',
      options: { hadoEnabled: true, hadoDamage: 4 },
    });

    const withHado = dataOf(store, sheetId);
    assert.deepEqual(withHado.presets?.find((entry) => entry.id === presetId)?.options, {
      diceModifier: 0,
      attackDamageModifier: 0,
      hadoEnabled: true,
      hadoDamage: 4,
      heiligPfeil: 0,
    });

    const withoutHado = dataOf(store, sheetId);
    withoutHado.abilities = [];
    storeData(store, sheetId, withoutHado);

    assert.throws(() => bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: {
        type: 'dice:bleach',
        sheetId,
        presetId,
      },
    }), /Хадо/);
  }));

test('пресет применяет сохранённый урон Хадо без повторного ввода', () =>
  withStore('preset-hado', async (store) => {
    const sheetId = await createCharacter(store, player, 'Хадо-пресет');
    const data = rollData();
    data.abilities = [mechanicAbility(BLEACH_WTM_MECHANIC_IDS.hado)];
    storeData(store, sheetId, data);
    const presetId = await createPreset(store, player, sheetId, {
      rollType: 'attack',
      options: { hadoEnabled: true, hadoDamage: 5 },
    });

    const roll = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId },
    });
    assert.equal(roll.bleachAttack?.hadoEnabled, true);
    assert.equal(roll.bleachAttack?.hadoDamage, 5);
    assert.equal(roll.bleachAttack?.weaponDamage, 5, 'Хадо заменяет базовый урон оружия сохранённым значением');
  }));

test('Heilig Pfeil через пресет проверяет Реяцу и не списывает её повторно при том же requestId', () =>
  withStore('preset-heilig', async (store) => {
    const sheetId = await createCharacter(store, player, 'Исида');
    const data = rollData();
    data.abilities = [mechanicAbility(BLEACH_WTM_MECHANIC_IDS.ishidaHeiligBogen)];
    data.skills.ranged = 1;
    data.attributes.wits = 5;
    storeData(store, sheetId, data);
    const presetId = await createPreset(store, player, sheetId, {
      selection: [
        { kind: 'attribute', key: 'strength' },
        { kind: 'skill', key: 'ranged' },
      ],
      rollType: 'attack',
      options: { heiligPfeil: 3 },
    });

    await assert.rejects(() => executeSheetCommand(store, player, {
      type: 'sheet:bleach:preset:update',
      sheetId,
      id: presetId,
      changes: { options: { heiligPfeil: 4 } },
    }), /Heilig Pfeil/);

    const attack = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: {
        type: 'dice:bleach',
        sheetId,
        presetId,
        requestId: 'preset-heilig-1',
      },
    });
    assert.equal(attack.bleachAttack?.heiligPfeil, 3);
    assert.equal(dataOf(store, sheetId).resources.reiatsu, 5);
    store.saveDiceRoll(attack);

    const repeated = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: {
        type: 'dice:bleach',
        sheetId,
        presetId,
        requestId: 'preset-heilig-1',
      },
    });
    assert.equal(repeated.id, attack.id);
    assert.equal(dataOf(store, sheetId).resources.reiatsu, 5, 'Реяцу не списывается повторно');

    const lowReiatsu = dataOf(store, sheetId);
    lowReiatsu.resources.reiatsu = 1;
    storeData(store, sheetId, lowReiatsu);
    assert.throws(() => bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: {
        type: 'dice:bleach',
        sheetId,
        presetId,
      },
    }), /Недостаточно/);

    const withoutMechanic = dataOf(store, sheetId);
    withoutMechanic.abilities = [];
    withoutMechanic.resources.reiatsu = 8;
    storeData(store, sheetId, withoutMechanic);
    assert.throws(() => bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: {
        type: 'dice:bleach',
        sheetId,
        presetId,
      },
    }), /Heilig Bogen|Heilig Pfeil/);
  }));

/* ---------- Reiatsu cost ---------- */

test('пресет списывает Реяцу только при использовании, один раз и без частичного выполнения', () =>
  withStore('preset-cost', async (store) => {
    const sheetId = await createCharacter(store, player, 'Реяцу');
    const data = rollData();
    data.attributes.wits = 5;
    storeData(store, sheetId, data);
    const freeId = await createPreset(store, player, sheetId, { name: 'Бесплатный' });
    const paidId = await createPreset(store, player, sheetId, { name: 'Платный', reiatsuCost: 3 });

    const free = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId: freeId },
    });
    assert.equal(free.bleachRoll?.presetName, 'Бесплатный');
    assert.equal(dataOf(store, sheetId).resources.reiatsu, 8, 'нулевая стоимость не расходует Реяцу');

    const paid = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId: paidId, requestId: 'preset-cost-1' },
    });
    assert.equal(dataOf(store, sheetId).resources.reiatsu, 5, 'стоимость списывается сервером при броске');
    store.saveDiceRoll(paid);

    const repeated = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId: paidId, requestId: 'preset-cost-1' },
    });
    assert.equal(repeated.id, paid.id);
    assert.equal(dataOf(store, sheetId).resources.reiatsu, 5, 'повторный requestId не списывает Реяцу дважды');

    const low = dataOf(store, sheetId);
    low.resources.reiatsu = 2;
    storeData(store, sheetId, low);
    assert.throws(() => bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId: paidId },
    }), /Недостаточно текущего Реяцу/);
    assert.equal(dataOf(store, sheetId).resources.reiatsu, 2, 'при нехватке Реяцу лист не меняется');

    // A later edit of the cost is used by subsequent rolls.
    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:preset:update',
      sheetId,
      id: paidId,
      changes: { reiatsuCost: 1 },
    });
    const afterEdit = dataOf(store, sheetId);
    afterEdit.resources.reiatsu = 4;
    storeData(store, sheetId, afterEdit);
    bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId: paidId },
    });
    assert.equal(dataOf(store, sheetId).resources.reiatsu, 3, 'используется обновлённая стоимость пресета');
  }));

test('стоимость пресета складывается с Heilig Pfeil и проверяется до броска', () =>
  withStore('preset-cost-heilig', async (store) => {
    const sheetId = await createCharacter(store, player, 'Сумма');
    const data = rollData();
    data.abilities = [mechanicAbility(BLEACH_WTM_MECHANIC_IDS.ishidaHeiligBogen)];
    data.skills.ranged = 1;
    data.attributes.wits = 5;
    storeData(store, sheetId, data);
    const presetId = await createPreset(store, player, sheetId, {
      selection: [
        { kind: 'attribute', key: 'strength' },
        { kind: 'skill', key: 'ranged' },
      ],
      rollType: 'attack',
      reiatsuCost: 4,
      options: { heiligPfeil: 3 },
    });

    const roll = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId },
    });
    assert.equal(roll.bleachAttack?.heiligPfeil, 3);
    assert.equal(dataOf(store, sheetId).resources.reiatsu, 1, 'списывается суммарная стоимость 4 + 3');

    const low = dataOf(store, sheetId);
    low.resources.reiatsu = 6;
    storeData(store, sheetId, low);
    assert.throws(() => bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId },
    }), /Недостаточно текущего Реяцу/);
    assert.equal(dataOf(store, sheetId).resources.reiatsu, 6, 'Heilig Pfeil не списывается, если не хватает на всю стоимость');
  }));

/* ---------- Roll history ---------- */

test('история Bleach-WTM хранит 20 последних бросков и удаляет самый старый 21-й', () =>
  withStore('history-20', async (store) => {
    const sheetId = await createCharacter(store, player, 'История');
    storeData(store, sheetId, rollData());
    const presetId = await createPreset(store, player, sheetId, { name: 'История' });
    const ids: string[] = [];
    for (let index = 0; index < 21; index += 1) {
      const roll = bleachV4.createRoll!({
        store,
        identity: player,
        activeSystem,
        randomInt: (min: number) => min,
        command: {
          type: 'dice:bleach',
          sheetId,
          presetId,
          requestId: `history-20-${index}`,
        },
      });
      store.saveDiceRoll(roll);
      ids.push(roll.id);
    }

    const history = store.getDiceRolls();
    assert.equal(history.length, 20, 'Bleach-WTM сохраняет 20 записей');
    assert.equal(history[0]?.id, ids[20], 'самый новый бросок остаётся первым');
    assert.equal(history.some((entry) => entry.id === ids[0]), false, 'самый старый бросок удалён');
    assert.equal(history.some((entry) => entry.id === ids[1]), true, 'предыдущие записи сохраняются');
  }));

/* ---------- Linked abilities ---------- */

test('связанные способности сохраняются, валидируются и не запускают отдельные броски', () =>
  withStore('links', async (store) => {
    const sheetId = await createCharacter(store, player, 'Связи');
    storeData(store, sheetId, rollData());
    const main = await createAbility(store, sheetId, 'Основная');
    const second = await createAbility(store, sheetId, 'Вторая');
    const third = await createAbility(store, sheetId, 'Третья');

    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:ability:update',
      sheetId,
      id: main,
      changes: { linkedAbilityIds: [second, third] },
    });
    let data = dataOf(store, sheetId);
    assert.deepEqual(data.abilities.find((entry) => entry.id === main)?.linkedAbilityIds, [second, third]);

    await assert.rejects(() => executeSheetCommand(store, player, {
      type: 'sheet:bleach:ability:update',
      sheetId,
      id: main,
      changes: { linkedAbilityIds: [main] },
    }), /саму себя/);
    await assert.rejects(() => executeSheetCommand(store, player, {
      type: 'sheet:bleach:ability:update',
      sheetId,
      id: main,
      changes: {
        linkedAbilityIds: Array.from({ length: BLEACH_WTM_LIMITS.maxLinkedAbilities + 1 }, (_, index) => `id-${index}`),
      },
    }), /не более 20/);
    await assert.rejects(() => executeSheetCommand(store, player, {
      type: 'sheet:bleach:ability:update',
      sheetId,
      id: main,
      changes: { linkedAbilityIds: [second, second] },
    }), /повторяться/);
    await assert.rejects(() => executeSheetCommand(store, player, {
      type: 'sheet:bleach:ability:update',
      sheetId,
      id: main,
      changes: { linkedAbilityIds: ['missing-id'] },
    }), /не найдена/);

    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:ability:update',
      sheetId,
      id: second,
      changes: { linkedAbilityIds: [third] },
    });
    await assert.rejects(() => executeSheetCommand(store, player, {
      type: 'sheet:bleach:ability:update',
      sheetId,
      id: third,
      changes: { linkedAbilityIds: [main] },
    }), /цикл/);

    const presetId = await createPreset(store, player, sheetId, { abilityId: main });
    const roll = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId },
    });
    assert.equal(roll.reference?.itemId, main);
    assert.equal(roll.reference?.name, 'Основная');
    assert.deepEqual(roll.bleachRoll?.linkedAbilities?.map((entry) => entry.name), ['Вторая', 'Третья']);
    assert.equal(store.getDiceRolls().length, 0, 'связи не создают отдельных записей броска');

    store.saveDiceRoll(roll);
    const history = store.getDiceRolls().find((entry) => entry.id === roll.id);
    assert.ok(history);
    assert.equal(history.reference?.itemId, main);
    assert.equal(history.bleachRoll?.presetName, 'Сохранённый бросок');
    assert.deepEqual(history.bleachRoll?.linkedAbilities?.map((entry) => entry.name), ['Вторая', 'Третья']);

    // Удаление связанной способности очищает ссылку и не блокирует бросок.
    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:ability:delete',
      sheetId,
      id: second,
    });
    data = dataOf(store, sheetId);
    assert.deepEqual(data.abilities.find((entry) => entry.id === main)?.linkedAbilityIds, [third]);
    const afterDelete = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId, presetId },
    });
    assert.deepEqual(afterDelete.bleachRoll?.linkedAbilities?.map((entry) => entry.name), ['Третья']);
  }));

/* ---------- NPC and duplication ---------- */

test('GM создаёт и выполняет пресет NPC, игрок не получает пресеты и связи в проекции', () =>
  withStore('npc', async (store) => {
    const token = await createToken(store, 'Полый');
    const data = rollData();
    data.abilities = [
      { id: 'npc-main', name: 'Серо', description: 'Луч.', imageAssetId: null, catalogPresetId: null, tier: null, orderIndex: 0, mechanicId: null, linkedAbilityIds: ['npc-link'] },
      { id: 'npc-link', name: 'Иера', description: '', imageAssetId: null, catalogPresetId: null, tier: null, orderIndex: 1, mechanicId: null },
    ];
    data.presets = [preset('npc-preset', { name: 'Заряд Серо', abilityId: 'npc-main' })];
    storeData(store, token.sheetId, data);

    await executeTokenCommand(store, gm, {
      type: 'token:visibility:set',
      tokenId: token.tokenId,
      visibleToPlayers: true,
    });

    const gmSheet = store.getSheet(token.sheetId);
    const gmData = parseBleachWtmV4SheetData(gmSheet!.systemData);
    assert.equal(gmData.presets?.length, 1);
    assert.deepEqual(gmData.presets?.[0]?.abilityIds, ['npc-main'], 'legacy abilityId NPC мигрирует в abilityIds');

    const roll = bleachV4.createRoll!({
      store,
      identity: gm,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId: token.sheetId, presetId: 'npc-preset' },
    });
    assert.equal(roll.reference?.itemId, 'npc-main');
    assert.deepEqual(roll.bleachRoll?.linkedAbilities?.map((entry) => entry.name), ['Иера']);

    await assert.rejects(() => executeSheetCommand(store, player, {
      type: 'sheet:bleach:preset:create',
      sheetId: token.sheetId,
      name: 'Взлом',
      abilityId: null,
      selection: strengthMelee,
      rollType: 'check',
      options: defaultBleachWtmRollPresetOptions(),
    }), /назначенный вам лист/i);
    await assert.rejects(() => executeSheetCommand(store, otherPlayer, {
      type: 'sheet:bleach:preset:update',
      sheetId: token.sheetId,
      id: 'npc-preset',
      changes: { name: 'Взлом' },
    }), /назначенный вам лист/i);
    assert.throws(() => bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: { type: 'dice:bleach', sheetId: token.sheetId, presetId: 'npc-preset' },
    }), /назначенного вам персонажа/);

    const projected = store.getSheetFor(token.sheetId, player);
    assert.ok(projected);
    const projectedData = parseBleachWtmV4SheetData(projected.systemData);
    assert.equal(projectedData.viewer?.restricted, true);
    assert.deepEqual(projectedData.abilities, []);
    assert.deepEqual(projectedData.presets, []);
  }));

test('дублирование токена переназначает ID способностей, связей и пресетов', () =>
  withStore('duplicate', async (store) => {
    const token = await createToken(store, 'Оригинал');
    const data = rollData();
    data.abilities = [
      { id: 'orig-main', name: 'Основная', description: '', imageAssetId: null, catalogPresetId: null, tier: null, orderIndex: 0, mechanicId: null, linkedAbilityIds: ['orig-link'] },
      { id: 'orig-link', name: 'Связанная', description: '', imageAssetId: null, catalogPresetId: null, tier: null, orderIndex: 1, mechanicId: null },
    ];
    data.presets = [preset('orig-preset', {
      name: 'Копия',
      abilityId: 'orig-main',
      abilityIds: ['orig-main', 'orig-link'],
    })];
    storeData(store, token.sheetId, data);

    const copied = await executeTokenCommand(store, gm, {
      type: 'token:duplicate',
      id: token.tokenId,
    }) as { tokenId: string; sheetId: string };
    const copy = dataOf(store, copied.sheetId);

    const copiedMain = copy.abilities.find((entry) => entry.name === 'Основная');
    const copiedLink = copy.abilities.find((entry) => entry.name === 'Связанная');
    assert.ok(copiedMain && copiedLink);
    assert.notEqual(copiedMain.id, 'orig-main');
    assert.notEqual(copiedLink.id, 'orig-link');
    assert.deepEqual(copiedMain.linkedAbilityIds, [copiedLink.id]);
    assert.equal(copy.presets?.[0]?.id === 'orig-preset', false);
    assert.equal(copy.presets?.[0]?.abilityId, copiedMain.id);
    assert.deepEqual(copy.presets?.[0]?.abilityIds, [copiedMain.id, copiedLink.id]);

    assert.ok(!JSON.stringify(copy).includes('orig-main'));
    assert.ok(!JSON.stringify(copy).includes('orig-link'));
    assert.ok(!JSON.stringify(copy).includes('orig-preset'));
  }));

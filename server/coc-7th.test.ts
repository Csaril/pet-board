import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { clientLoaderKeys, loadSystemClient } from '../src/modules/client-registry.js';
import { findLatestSystemMetadata, findSystemMetadata } from '../src/modules/manifest.js';
import {
  COC_CHARACTERISTIC_KEYS,
  COC_SKILL_COLUMNS,
  parseCoc7thSheetData,
} from '../src/modules/system/coc-7th/schema.js';
import { cocBaseSanity, cocInsanityThreshold, cocSanityMax } from '../src/modules/system/coc-7th/derived.js';
import { executeSheetCommand } from './sheets.js';
import { RoomStore, type Identity } from './store.js';
import { loadSystemServer, serverLoaderKeys } from './system-registry.js';
import { executeTokenCommand } from './tokens.js';

const gm: Identity = { participantId: 'gm-1', name: 'Keeper', role: 'gm' };
const player: Identity = { participantId: 'player-1', name: 'Ari', role: 'player' };
const otherPlayer: Identity = { participantId: 'player-2', name: 'Bo', role: 'player' };

function tempDir(label: string): string {
  return mkdtempSync(join(tmpdir(), `tabletop-coc-7th-${label}-`));
}

function withStore(label: string, run: (store: RoomStore) => void | Promise<void>): Promise<void> {
  return (async () => {
    const dataDir = tempDir(label);
    const store = new RoomStore(dataDir, 'CoC-7th');
    try {
      store.initializeSystem('coc-7th', '1.0.0');
      await run(store);
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  })();
}

function createAsset(store: RoomStore, id: string): void {
  store.createAsset({
    id, sha256: `hash-${id}`, mimeType: 'image/png', originalName: `${id}.png`,
    size: 4, width: 100, height: 100,
  });
}

async function createPlayerSheet(store: RoomStore, identity: Identity, characterName: string): Promise<string> {
  const before = new Set(store.getSheets().map((sheet) => sheet.id));
  await executeSheetCommand(store, identity, { type: 'sheet:create', characterName });
  const created = store.getSheets().find((sheet) => !before.has(sheet.id));
  assert.ok(created, 'sheet:create must persist a sheet');
  return created.id;
}

test('CoC-7th is an exact registered pair with a structural advanced sheet', async () => {
  assert.deepEqual(findSystemMetadata('coc-7th', '1.0.0'), {
    id: 'coc-7th',
    version: '1.0.0',
    name: 'Зов Ктулху — 7-я редакция',
    sheetSchemaVersion: 1,
    capabilities: { battleMap: true, tokens: true },
  });
  assert.equal(findLatestSystemMetadata('coc-7th')?.version, '1.0.0');
  assert.equal(findSystemMetadata('coc-7th', '1.1.0'), undefined);
  assert.ok(clientLoaderKeys.includes('coc-7th@1.0.0'));
  assert.ok(serverLoaderKeys.includes('coc-7th@1.0.0'));

  const server = await loadSystemServer('coc-7th', '1.0.0');
  assert.equal(server.id, 'coc-7th');
  assert.equal(server.version, '1.0.0');
  assert.equal(server.advancedSheet, true);
  const defaults = server.sheetDefaults();
  assert.deepEqual(defaults.characteristics, {}, 'no PbtA characteristics are initialized');
  assert.equal(defaults.fate, 0);
  const defaultData = parseCoc7thSheetData(defaults.systemData);
  assert.equal(defaultData.schemaVersion, 1);
  assert.equal(Object.keys(defaultData.characteristics).length, COC_CHARACTERISTIC_KEYS.length);
  assert.equal(Object.keys(defaultData.skills).length, 41);
  assert.equal(defaultData.health.current, null, 'no health formula or guessed value');
  assert.equal(defaultData.luck, null, 'no luck formula or guessed value');
  assert.ok(Object.values(defaultData.skills).every((value) => value === null));
  assert.deepEqual(defaultData.customSkills, [], 'no user skills by default');
  assert.deepEqual(
    defaultData.conditions,
    { wounded: false, dying: false, temporaryInsanity: false, indefiniteInsanity: false },
    'manual condition switches start off',
  );
  assert.equal(typeof server.applySheetChanges, 'function');
  assert.equal(typeof server.executeSheetCommand, 'function');
  assert.equal(typeof server.migrateRoomSheets, 'function');
  assert.equal(typeof server.verifyRoomSheets, 'function');
  assert.equal(typeof server.createRoll, 'function', 'the universal d100 check is implemented');
  assert.equal(server.handlesRollCommand?.('dice:coc'), true);

  // The three columns are exactly the sketch, including its order.
  assert.deepEqual(
    COC_SKILL_COLUMNS.map((column) => column.map((skill) => skill.label)),
    [
      ['Бух. учет', 'Антропология', 'Оценка', 'Археология', 'Обаяние', 'Лазание', 'Кредитоспособность', 'Мифы Ктулху', 'Маскировка', 'Уворот', 'Управление Авто', 'Электрика', 'Красноречие', 'Ближний бой(драка)', 'Стрельба(пистолет)', 'Стрельба(винт/дроб)', 'Первая помощь', 'История'],
      ['Запугивание', 'Прыжки', 'Язык(Родной)', 'Юриспруденция', 'Библиотечное дело', 'Слух', 'Взлом', 'Механика', 'Медицина', 'Естествознание', 'Ориентирование', 'Оккультизм', 'Упр. Тяж. Машинами', 'Убеждение', 'Психоанализ', 'Психология', 'Верховая езда', 'Ловкость рук'],
      ['Внимание', 'Скрытность', 'Плавание', 'Метание', 'Чтение следов'],
    ],
  );

  const factory = await loadSystemClient('coc-7th', '1.0.0');
  const left = factory.createClientModule();
  const right = factory.createClientModule();
  assert.notEqual(left, right, 'rooms must never share mutable client instances');
  assert.equal(typeof left.mount, 'function');
  assert.equal(typeof left.dispose, 'function');
  left.dispose();
  right.dispose();

  const clientSource = readFileSync('src/modules/system/coc-7th/client.ts', 'utf8');
  assert.match(clientSource, /coc7th-tabs/);
  assert.match(clientSource, /tabPanel\('notes', buildNotes\(data, options\)\)/);
  assert.doesNotMatch(clientSource, /Раздел находится в разработке/);
  assert.match(clientSource, /sheet:coc:field/, 'fields persist through the system command');
  assert.match(clientSource, /dice:coc/, 'the client submits the universal d100 command');
  assert.match(clientSource, /renderSheetSettings/, 'the settings window is rendered by the module');
  assert.match(clientSource, /coc-settings-state-btn/, 'manual state switches are rendered');
  assert.match(clientSource, /conditions\.\$\{key\}/, 'condition switches use the existing field command');
  assert.match(clientSource, /settingsEditableBlock|coc-settings-base-input/, 'base sanity is an editable settings field');
  assert.match(clientSource, /cocInsanityThreshold/, 'the 1/5 threshold is derived on the main sheet');
  assert.doesNotMatch(clientSource, /Лист персонажа находится в разработке/);
  assert.doesNotMatch(clientSource, /Math\.random|openRoll|prepareRoll/);
  assert.doesNotMatch(clientSource, /pbta-2d6|nechronica|bleach-wtm/i);

  const serverSource = readFileSync('server/modules/coc-7th/server.ts', 'utf8');
  assert.match(serverSource, /advancedSheet:\s*true/);
  assert.match(serverSource, /executeSheetCommand/);
  assert.match(serverSource, /migrateRoomSheets/);
  assert.match(serverSource, /baseSanity/, 'the server persists the manual base sanity field');
  assert.doesNotMatch(serverSource, /pbta-2d6|nechronica|bleach-wtm/i);
});

test('CoC-7th sheets use core CRUD and reject mechanics that are not implemented yet', () => withStore('sheets', async (store) => {
  await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Инспектор' });
  const sheet = store.getSheetsFor(gm)[0]!;
  assert.equal(sheet.systemId, 'coc-7th');
  assert.equal(sheet.systemVersion, '1.0.0');
  assert.equal(sheet.schemaVersion, 1);
  assert.deepEqual(sheet.characteristics, {});
  assert.equal(sheet.fate, 0);
  assert.ok(sheet.systemData, 'a new advanced sheet gets current-schema systemData');
  const data = parseCoc7thSheetData(sheet.systemData);
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.state, '');
  assert.deepEqual(data.parameters, {});

  await executeSheetCommand(store, gm, { type: 'sheet:update', id: sheet.id, changes: { characterName: 'Инспектор Леграсс' } });
  assert.equal(store.getSheet(sheet.id)?.characterName, 'Инспектор Леграсс');

  await assert.rejects(
    () => executeSheetCommand(store, gm, { type: 'sheet:update', id: sheet.id, changes: { characteristics: { might: 1 } } }),
    /не использует общие характеристики PbtA/,
  );
  await assert.rejects(
    () => executeSheetCommand(store, gm, { type: 'sheet:update', id: sheet.id, changes: { fate: 2 } }),
    /не использует общие характеристики PbtA/,
  );
  await assert.rejects(
    () => executeSheetCommand(store, gm, { type: 'sheet:ability:create', sheetId: sheet.id, name: 'Бегство' }),
    /Неизвестная команда листа персонажа/,
  );
  await assert.rejects(
    () => executeSheetCommand(store, gm, { type: 'sheet:fate:update', sheetId: sheet.id, value: 1 }),
    /Неизвестная команда листа персонажа/,
  );
}));

test('CoC-7th fields are stored as entered, validated, and resource maximums are derived', () => withStore('fields', async (store) => {
  await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Учёный' });
  const sheetId = store.getSheetsFor(gm)[0]!.id;

  const setField = (field: string, value: unknown) =>
    executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });

  await setField('characteristics.str', 55);
  await setField('skills.accounting', 40);
  await setField('skills.cthulhu_mythos', 7);
  await setField('health.current', 9);
  await setField('magic.current', 5);
  await setField('luck', 45);
  await setField('sanity.current', 50);
  await assert.rejects(
    () => setField('sanity.max', 99),
    /Максимум рассудка рассчитывается автоматически: 99 − значение навыка «Мифы Ктулху»/,
  );
  await setField('madness.current', 3);
  await setField('madness.summary', 'Ночные кошмары');
  await setField('state', 'Ранен');
  await setField('conditions.wounded', true);
  await setField('conditions.temporaryInsanity', true);

  const data = parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);
  assert.equal(data.characteristics.str, 55);
  assert.equal(data.characteristics.con, null, 'other characteristics stay empty');
  assert.equal(data.skills.accounting, 40);
  assert.equal(data.skills.cthulhu_mythos, 7);
  assert.equal(data.skills.anthropology, null, 'skills are not back-filled with base values');
  assert.deepEqual(data.health, { current: 9, max: null });
  assert.deepEqual(data.magic, { current: 5, max: null });
  assert.equal(data.luck, 45);
  assert.deepEqual(data.sanity, { current: 50, max: null });
  assert.equal(cocSanityMax(data), 92, 'maximum sanity is 99 minus Cthulhu Mythos (7)');
  assert.deepEqual(data.madness, { current: 3, summary: 'Ночные кошмары' });
  assert.equal(data.state, 'Ранен');
  assert.deepEqual(data.conditions, {
    wounded: true,
    dying: false,
    temporaryInsanity: true,
    indefiniteInsanity: false,
  });

  // Empty input clears a value instead of guessing a default.
  await setField('skills.accounting', null);
  assert.equal(parseCoc7thSheetData(store.getSheet(sheetId)?.systemData).skills.accounting, null);

  // Unknown top-level data written by a future release is preserved by a patch.
  store.updateSheetSystemData(sheetId, {
    ...parseCoc7thSheetData(store.getSheet(sheetId)?.systemData),
    futureField: { keep: true },
  });
  await setField('luck', 50);
  const preserved = store.getSheet(sheetId)?.systemData as Record<string, unknown>;
  assert.deepEqual(preserved.futureField, { keep: true });
  assert.equal(parseCoc7thSheetData(preserved).luck, 50);

  for (const value of [-1, 1.5, 10_000, '12']) {
    await assert.rejects(() => setField('luck', value), /целым числом от 0 до 9999/);
  }
  await assert.rejects(() => setField('unknown.field', 1), /Неизвестное поле/);
  await assert.rejects(() => setField('state', 42), /Текст должен быть строкой/);
  for (const value of [1, 0, 'true', null]) {
    await assert.rejects(() => setField('conditions.dying', value), /переключателем true или false/);
  }
  await assert.rejects(
    () => executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field: 'luck', value: 1, extra: true }),
    /Некорректная команда/,
  );
}));

test('CoC-7th custom skills are ordered, editable and never touch the standard list', () => withStore('custom-skills', async (store) => {
  await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Фотограф' });
  const sheetId = store.getSheetsFor(gm)[0]!.id;
  const setField = (field: string, value: unknown) =>
    executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
  const read = () => parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);
  const standardSkills = { ...read().skills };

  await setField('customSkills.add', { name: 'Фотография', value: 30 });
  await setField('customSkills.add', { name: 'Вождение мотоцикла', value: null });
  let data = read();
  assert.equal(data.customSkills.length, 2, 'each add creates exactly one row');
  assert.deepEqual(data.customSkills.map((skill) => skill.name), ['Фотография', 'Вождение мотоцикла']);
  assert.equal(data.customSkills[0]!.value, 30);
  assert.equal(data.customSkills[1]!.value, null);
  assert.notEqual(data.customSkills[0]!.id, data.customSkills[1]!.id, 'ids are unique');
  assert.deepEqual(data.skills, standardSkills, 'the standard skill list is untouched');

  const firstId = data.customSkills[0]!.id;
  await setField(`customSkills.${firstId}.name`, 'Астрономия');
  await setField(`customSkills.${firstId}.value`, 45);
  data = read();
  assert.equal(data.customSkills[0]!.name, 'Астрономия');
  assert.equal(data.customSkills[0]!.value, 45);
  assert.equal(data.customSkills[0]!.id, firstId, 'editing keeps the row id');

  await setField(`customSkills.${firstId}.remove`, true);
  data = read();
  assert.deepEqual(data.customSkills.map((skill) => skill.name), ['Вождение мотоцикла']);
  assert.deepEqual(data.skills, standardSkills, 'removing a custom skill leaves the standard list intact');

  // Existing sheets without the field parse as an empty list, not as an error.
  const legacy = read() as unknown as Record<string, unknown>;
  delete legacy.customSkills;
  store.updateSheetSystemData(sheetId, legacy);
  assert.deepEqual(read().customSkills, []);
  assert.deepEqual(read().skills, standardSkills);

  await assert.rejects(() => setField('customSkills.add', { name: 'Навык', extra: true }), /Некорректные данные нового навыка/);
  await assert.rejects(() => setField('customSkills.add', { name: 'x'.repeat(121) }), /Название навыка/);
  await assert.rejects(() => setField('customSkills.missing.name', 'Тест'), /не найден/);
}));

test('CoC-7th custom skills survive a store restart', async () => {
  const dataDir = tempDir('custom-skills-reload');
  let store = new RoomStore(dataDir, 'CoC-7th');
  try {
    store.initializeSystem('coc-7th', '1.0.0');
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Астроном' });
    const sheetId = store.getSheetsFor(gm)[0]!.id;
    await executeSheetCommand(store, gm, {
      type: 'sheet:coc:field', sheetId, field: 'customSkills.add', value: { name: 'Астрономия', value: 40 },
    });
    store.close();

    store = new RoomStore(dataDir, 'CoC-7th');
    const data = parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);
    assert.deepEqual(data.customSkills.map((skill) => [skill.name, skill.value]), [['Астрономия', 40]]);
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('CoC-7th base sanity is independent and the 1/5 threshold is derived from it', () => {
  // Legacy sheet: no stored Base Sanity yet -> keep the old POW-derived value.
  const legacy = parseCoc7thSheetData({
    schemaVersion: 1,
    characteristics: { pow: 47 },
    sanity: { current: 5, max: 99 },
  });
  assert.equal(legacy.baseSanity, null, 'a legacy sheet has no stored base sanity');
  assert.equal(cocBaseSanity(legacy), 47, 'legacy fallback stays POW until initialized');
  assert.equal(cocInsanityThreshold(legacy), 9, '47 / 5 rounded down');
  assert.equal(legacy.sanity.current, 5, 'current sanity never replaces base sanity');

  // A stored value wins over POW and is independent of it.
  const manual = parseCoc7thSheetData({ schemaVersion: 1, characteristics: { pow: 10 }, baseSanity: 60 });
  assert.equal(cocBaseSanity(manual), 60);
  assert.equal(cocInsanityThreshold(manual), 12);

  const sixtyFive = parseCoc7thSheetData({ schemaVersion: 1, characteristics: { pow: 10 }, baseSanity: 65 });
  assert.equal(cocInsanityThreshold(sixtyFive), 13, '65 / 5 rounded down');

  const zero = parseCoc7thSheetData({ schemaVersion: 1, baseSanity: 0 });
  assert.equal(cocBaseSanity(zero), 0, 'an explicit zero is preserved, not replaced by POW');
  assert.equal(cocInsanityThreshold(zero), 0);

  const empty = parseCoc7thSheetData({ schemaVersion: 1 });
  assert.equal(cocBaseSanity(empty), null);
  assert.equal(cocInsanityThreshold(empty), null, 'no invented threshold without any value');
});

test('CoC-7th manual base sanity persists and no longer follows POW', () => withStore('base-sanity', async (store) => {
  await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Аналитик' });
  const sheetId = store.getSheetsFor(gm)[0]!.id;
  const setField = (field: string, value: unknown) =>
    executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
  const read = () => parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);

  // The first POW write initializes Base Sanity from it.
  await setField('characteristics.pow', 50);
  assert.equal(read().baseSanity, 50);
  assert.equal(cocInsanityThreshold(read()), 10);

  // A manual edit is stored as its own value.
  await setField('baseSanity', 60);
  assert.equal(read().baseSanity, 60);
  assert.equal(cocInsanityThreshold(read()), 12);

  // Changing POW after initialization must not touch Base Sanity.
  await setField('characteristics.pow', 65);
  assert.equal(read().characteristics.pow, 65);
  assert.equal(read().baseSanity, 60, 'POW never rewrites a stored Base Sanity');
  assert.equal(cocInsanityThreshold(read()), 12);

  await setField('baseSanity', 65);
  assert.equal(cocInsanityThreshold(read()), 13);
}));

test('CoC-7th legacy sheets initialize base sanity from POW exactly once', () => withStore('legacy-base-sanity', async (store) => {
  await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Архивист' });
  const sheetId = store.getSheetsFor(gm)[0]!.id;
  // Simulate a sheet written before Base Sanity became a stored field.
  store.updateSheetSystemData(sheetId, {
    schemaVersion: 1,
    characteristics: { pow: 50 },
    sanity: { current: 50, max: 99 },
  });
  const setField = (field: string, value: unknown) =>
    executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
  const read = () => parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);

  assert.equal(read().baseSanity, null, 'legacy data starts without the field');
  // The first write initializes it from the POW that already existed.
  await setField('luck', 47);
  assert.equal(read().baseSanity, 50);
  assert.equal(cocInsanityThreshold(read()), 10);

  // Once initialized, a later POW change leaves it alone.
  await setField('characteristics.pow', 65);
  assert.equal(read().baseSanity, 50, 'no re-initialization from the new POW');
  assert.equal(cocInsanityThreshold(read()), 10);
}));

test('CoC-7th condition switches survive a store restart', async () => {
  const dataDir = tempDir('conditions-reload');
  let store = new RoomStore(dataDir, 'CoC-7th');
  try {
    store.initializeSystem('coc-7th', '1.0.0');
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Свидетель' });
    const sheetId = store.getSheetsFor(gm)[0]!.id;
    for (const [field, value] of [
      ['conditions.wounded', true],
      ['conditions.indefiniteInsanity', true],
    ] as const) {
      await executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
    }
    store.close();

    store = new RoomStore(dataDir, 'CoC-7th');
    const data = parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);
    assert.deepEqual(data.conditions, {
      wounded: true,
      dying: false,
      temporaryInsanity: false,
      indefiniteInsanity: true,
    });
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('CoC-7th migration fills missing systemData without rewriting valid sheets', () => withStore('migration', async (store) => {
  const server = await loadSystemServer('coc-7th', '1.0.0');
  const target = { id: 'coc-7th', version: '1.0.0', schemaVersion: 1 };
  await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Старый лист' });
  const sheetId = store.getSheetsFor(gm)[0]!.id;

  // Simulate a sheet created before the structural schema existed.
  store.updateSheetSystemData(sheetId, null);
  assert.equal(store.getSheet(sheetId)?.systemData, null);

  const report = server.migrateRoomSheets!({ store, target });
  assert.deepEqual(report.migratedSheetIds, [sheetId]);
  const migrated = parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);
  assert.equal(migrated.schemaVersion, 1);
  assert.equal(Object.keys(migrated.skills).length, 41);
  assert.deepEqual(server.verifyRoomSheets!({ store, target }), []);

  const again = server.migrateRoomSheets!({ store, target });
  assert.deepEqual(again.migratedSheetIds, []);
  assert.deepEqual(again.unchangedSheetIds, [sheetId]);
}));

test('CoC-7th reuses shared tokens and the battle map for GM and player placements', () => withStore('tokens', async (store) => {
  assert.equal(store.capabilities.tokens, true);
  assert.equal(store.capabilities.battleMap, true);

  createAsset(store, 'art');
  const created = await executeTokenCommand(store, gm, { type: 'token:create', name: 'Культист', assetId: 'art' }) as
    { tokenId: string; sheetId: string };
  const token = store.getToken(created.tokenId);
  const tokenSheet = store.getSheet(created.sheetId);
  assert.ok(token);
  assert.ok(tokenSheet);
  assert.equal(tokenSheet.kind, 'token');
  assert.equal(tokenSheet.systemId, 'coc-7th');
  assert.equal(tokenSheet.systemVersion, '1.0.0');
  assert.equal(tokenSheet.schemaVersion, 1);
  assert.equal(tokenSheet.portraitAssetId, 'art');
  assert.deepEqual(tokenSheet.characteristics, {});
  const tokenData = parseCoc7thSheetData(tokenSheet.systemData);
  assert.equal(tokenData.schemaVersion, 1);
  assert.equal(Object.keys(tokenData.skills).length, 41);

  const boardPlacement = await executeTokenCommand(store, gm, {
    type: 'token:place', tokenId: created.tokenId, x: 10, y: 20, size: 64,
  }) as { boardTokenId: string };
  assert.ok(store.getBoardToken(boardPlacement.boardTokenId));
  assert.equal(store.getBoardTokens('board').length, 1);

  store.setActiveScene('battle');
  const battlePlacement = await executeTokenCommand(store, gm, {
    type: 'token:place', tokenId: created.tokenId, scene: 'battle', x: 300, y: 400, size: 96,
  }) as { boardTokenId: string };
  const battleToken = store.getBoardToken(battlePlacement.boardTokenId);
  assert.ok(battleToken);
  assert.equal(battleToken.width, 96);
  assert.equal(store.getBoardTokens('board').length, 1, 'the board placement must stay independent');
  const battleSnapshot = store.snapshot(gm);
  assert.equal(battleSnapshot.activeScene, 'battle');
  assert.equal(battleSnapshot.system.capabilities.battleMap, true);
  assert.ok(battleSnapshot.battle);
  assert.ok(battleSnapshot.battle?.boardTokens.some((entry) => entry.id === battlePlacement.boardTokenId));

  // A player places only their own sheet token; another player is rejected.
  createAsset(store, 'portrait');
  store.recordAssetUploader('portrait', player.participantId);
  const sheetId = await createPlayerSheet(store, player, 'Следователь');
  await executeSheetCommand(store, player, { type: 'sheet:update', id: sheetId, changes: { portraitAssetId: 'portrait' } });
  const playerPlacement = await executeTokenCommand(store, player, {
    type: 'sheet:token:place', sheetId, x: 100, y: 100, size: 64,
  }) as { boardTokenId: string };
  const playerToken = store.getBoardToken(playerPlacement.boardTokenId);
  assert.ok(playerToken);
  assert.equal(playerToken.sheetId, sheetId);
  assert.equal(playerToken.ownerId, player.participantId);
  await assert.rejects(
    () => executeTokenCommand(store, otherPlayer, { type: 'sheet:token:place', sheetId }),
    /назначенный вам лист/,
  );
}));

test('two CoC-7th rooms share code but never share sheets, tokens or scenes', async () => {
  const leftDir = tempDir('left');
  const rightDir = tempDir('right');
  const pbtaDir = tempDir('pbta');
  const left = new RoomStore(leftDir, 'Left CoC');
  const right = new RoomStore(rightDir, 'Right CoC');
  const pbta = new RoomStore(pbtaDir, 'PbtA');
  try {
    left.initializeSystem('coc-7th', '1.0.0');
    right.initializeSystem('coc-7th', '1.0.0');
    pbta.initializeSystem('pbta-2d6', '1.0.0');

    await executeSheetCommand(left, gm, { type: 'sheet:create', characterName: 'Left investigator' });
    await executeSheetCommand(right, gm, { type: 'sheet:create', characterName: 'Right investigator' });
    await executeSheetCommand(pbta, gm, { type: 'sheet:create', characterName: 'PbtA hero' });

    assert.deepEqual(left.getSheetsFor(gm).map((sheet) => sheet.characterName), ['Left investigator']);
    assert.deepEqual(right.getSheetsFor(gm).map((sheet) => sheet.characterName), ['Right investigator']);
    assert.deepEqual(pbta.getSheetsFor(gm).map((sheet) => sheet.characterName), ['PbtA hero']);
    assert.equal(left.getSheetsFor(gm)[0]?.systemId, 'coc-7th');
    assert.equal(pbta.getSheetsFor(gm)[0]?.systemId, 'pbta-2d6');
    assert.notEqual(left.getSheetsFor(gm)[0]?.id, right.getSheetsFor(gm)[0]?.id);

    createAsset(left, 'left-art');
    createAsset(right, 'right-art');
    await executeTokenCommand(left, gm, { type: 'token:create', name: 'Left cultist', assetId: 'left-art' });
    await executeTokenCommand(right, gm, { type: 'token:create', name: 'Right cultist', assetId: 'right-art' });
    assert.deepEqual(left.getTokens().map((token) => token.name), ['Left cultist']);
    assert.deepEqual(right.getTokens().map((token) => token.name), ['Right cultist']);

    left.setActiveScene('battle');
    assert.equal(left.activeScene, 'battle');
    assert.equal(right.activeScene, 'board');
    assert.equal(pbta.activeScene, 'board');

    assert.equal(left.capabilities.battleMap, true);
    assert.equal(right.capabilities.tokens, true);
    assert.equal(pbta.capabilities.battleMap, false);
    assert.equal(pbta.capabilities.tokens, false);
  } finally {
    left.close();
    right.close();
    pbta.close();
    rmSync(leftDir, { recursive: true, force: true });
    rmSync(rightDir, { recursive: true, force: true });
    rmSync(pbtaDir, { recursive: true, force: true });
  }
});

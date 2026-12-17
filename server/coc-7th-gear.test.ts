import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseCoc7thSheetData } from '../src/modules/system/coc-7th/schema.js';
import { RoomStore, type Identity } from './store.js';
import { executeSheetCommand } from './sheets.js';

const GM: Identity = { participantId: 'gm-1', name: 'Keeper', role: 'gm' };
const PLAYER: Identity = { participantId: 'player-1', name: 'Ari', role: 'player' };

function tempDir(label: string): string {
  return mkdtempSync(join(tmpdir(), `tabletop-coc-gear-${label}-`));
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

test('legacy sheets parse with empty gear fields and malformed items are dropped', () => {
  const legacy = parseCoc7thSheetData({ schemaVersion: 1 });
  assert.equal(legacy.spendingLevel, '');
  assert.equal(legacy.cash, null);
  assert.equal(legacy.assets, '');
  assert.equal(legacy.equipment, '');
  assert.equal(legacy.property, '');
  assert.deepEqual(legacy.importantItems, []);

  const parsed = parseCoc7thSheetData({
    schemaVersion: 1,
    spendingLevel: 'Зажиточный',
    cash: 120,
    assets: 'Дом с мастерской',
    equipment: 'Фонарь, верёвка',
    property: 'Автомобиль',
    importantItems: [
      {
        id: 'medallion',
        name: 'Медальон',
        summary: 'Семейная реликвия',
        description: 'Подробное описание',
        imageAssetId: 'image-1',
      },
      { id: 'medallion', name: 'Дубликат' },
      { name: 'Без id' },
      42,
    ],
  });
  assert.equal(parsed.spendingLevel, 'Зажиточный');
  assert.equal(parsed.cash, 120);
  assert.equal(parsed.assets, 'Дом с мастерской');
  assert.equal(parsed.equipment, 'Фонарь, верёвка');
  assert.equal(parsed.property, 'Автомобиль');
  assert.deepEqual(parsed.importantItems, [{
    id: 'medallion',
    name: 'Медальон',
    summary: 'Семейная реликвия',
    description: 'Подробное описание',
    imageAssetId: 'image-1',
  }]);
});

test('gear money, separate kit texts and important item CRUD use the sheet command path', () =>
  withStore('crud', async (store) => {
    const gm = store.getSession('gm-session')!;
    const player = store.getSession('player-session')!;
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Следователь' });
    const sheetId = store.getSheetsFor(gm)[0]!.id;
    const setField = (field: string, value: unknown) =>
      executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });
    const read = () => parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);

    await setField('spendingLevel', 'Средний');
    await setField('cash', 75);
    await setField('assets', 'Дом с мастерской\nи редкие книги');
    await setField('equipment', 'Фонарь, верёвка');
    await setField('property', 'Автомобиль');
    await setField('skills.credit_rating', 55);

    let data = read();
    assert.equal(data.spendingLevel, 'Средний');
    assert.equal(data.cash, 75);
    assert.equal(data.assets, 'Дом с мастерской\nи редкие книги');
    assert.equal(data.equipment, 'Фонарь, верёвка');
    assert.equal(data.property, 'Автомобиль');
    assert.equal(data.skills.credit_rating, 55);
    assert.equal((data as unknown as Record<string, unknown>).creditRating, undefined);

    await setField('importantItems.add', {
      name: 'Медальон',
      summary: 'Семейная реликвия',
      description: 'Подробное описание',
    });
    const firstId = read().importantItems[0]!.id;
    await setField('importantItems.add', {});
    data = read();
    assert.equal(data.importantItems.length, 2);
    assert.equal(data.importantItems[0]!.name, 'Медальон');
    const secondId = data.importantItems[1]!.id;
    assert.notEqual(firstId, secondId);

    await setField(`importantItems.${firstId}.name`, 'Медальон деда');
    await setField(`importantItems.${firstId}.summary`, 'Круглая подвеска');
    await setField(`importantItems.${firstId}.description`, 'Длинное описание\nс переносом');
    await setField(`importantItems.${secondId}.name`, 'Ключ');
    data = read();
    assert.equal(data.importantItems[0]!.name, 'Медальон деда');
    assert.equal(data.importantItems[0]!.summary, 'Круглая подвеска');
    assert.equal(data.importantItems[0]!.description, 'Длинное описание\nс переносом');
    assert.equal(data.importantItems[1]!.name, 'Ключ');

    await assert.rejects(() => setField('cash', -1), /целым числом/);
    await assert.rejects(() => setField('cash', '10'), /целым числом/);
    await assert.rejects(() => setField('spendingLevel', 12), /Уровень затрат/);
    await assert.rejects(() => setField('assets', 10), /Активы/);
    await assert.rejects(() => setField('importantItems.add', { extra: true }), /Некорректные данные/);
    await assert.rejects(() => setField(`importantItems.${firstId}.imageAssetId`, 'missing-asset'), /изображение/i);
    await assert.rejects(() => setField(`importantItems.${firstId}.unknown`, 'x'), /Неизвестное поле/);
    await assert.rejects(() => setField('importantItems.missing.name', 'x'), /не найден/i);
    await assert.rejects(
      () => executeSheetCommand(store, player, { type: 'sheet:coc:field', sheetId, field: 'cash', value: 1 }),
      /назначенный вам лист/,
    );
    await assert.rejects(
      () => executeSheetCommand(store, player, { type: 'sheet:coc:field', sheetId, field: 'assets', value: 'Чужой текст' }),
      /назначенный вам лист/,
    );

    await setField(`importantItems.${firstId}.remove`, true);
    assert.deepEqual(read().importantItems.map((item) => item.name), ['Ключ']);
  }));

test('gear fields and important items survive a room restart', async () => {
  const dataDir = tempDir('restart');
  let store = new RoomStore(dataDir, 'Campaign');
  try {
    store.initializeSystem('coc-7th', '1.0.0');
    store.createSession('gm-session', { name: GM.name, role: 'gm' }, Date.now() + 60_000);
    const gm = store.getSession('gm-session')!;
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Архивариус' });
    const sheetId = store.getSheetsFor(gm)[0]!.id;
    const setField = (field: string, value: unknown) =>
      executeSheetCommand(store, gm, { type: 'sheet:coc:field', sheetId, field, value });

    await setField('spendingLevel', 'Богатый');
    await setField('cash', 300);
    await setField('assets', 'Библиотека');
    await setField('equipment', 'Лупа');
    await setField('property', 'Дом');
    await setField('importantItems.add', { name: 'Дневник', summary: 'Личные записи', description: 'Тонкая тетрадь' });
    const itemId = parseCoc7thSheetData(store.getSheet(sheetId)?.systemData).importantItems[0]!.id;
    await setField(`importantItems.${itemId}.summary`, 'Записи о ритуале');

    store.close();
    store = new RoomStore(dataDir, 'Campaign');
    const reloaded = parseCoc7thSheetData(store.getSheet(sheetId)?.systemData);
    assert.equal(reloaded.spendingLevel, 'Богатый');
    assert.equal(reloaded.cash, 300);
    assert.equal(reloaded.assets, 'Библиотека');
    assert.equal(reloaded.equipment, 'Лупа');
    assert.equal(reloaded.property, 'Дом');
    assert.equal(reloaded.importantItems.length, 1);
    assert.equal(reloaded.importantItems[0]!.name, 'Дневник');
    assert.equal(reloaded.importantItems[0]!.summary, 'Записи о ритуале');
    assert.equal(reloaded.importantItems[0]!.description, 'Тонкая тетрадь');
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('the gear UI keeps the requested blocks, credit-rating link and floating item cards', () => {
  const client = readFileSync('src/modules/system/coc-7th/client.ts', 'utf8');
  const server = readFileSync('server/modules/coc-7th/server.ts', 'utf8');
  const css = readFileSync('src/styles/global.css', 'utf8');

  assert.match(client, /tabPanel\('gear', buildGear\(data, options\)\)/);
  assert.match(client, /'Деньги и Активы'/);
  assert.match(client, /'Снаряжение и имущество'/);
  assert.match(client, /'Важные предметы'/);
  assert.match(client, /'Уровень затрат'/);
  assert.match(client, /gearCash\(data\.cash, editing\)/);
  assert.match(client, /gearCreditRating\(data, canRoll\)/);
  assert.match(client, /data\.skills\.credit_rating/);
  assert.match(client, /attachCheckTrigger\(row, 'skill', 'credit_rating', canRoll\)/);
  assert.doesNotMatch(client, /creditRating|commit\([^)]*credit_rating/);
  assert.doesNotMatch(server, /creditRating/);

  assert.match(client, /const textEditable = options\.canEdit;/);
  assert.match(client, /gearTextArea\('Активы', data\.assets, 'assets', textEditable/);
  assert.match(client, /gearTextArea\('Снаряжение', data\.equipment, 'equipment', textEditable/);
  assert.match(client, /gearTextArea\('Имущество', data\.property, 'property', textEditable/);
  const gearTextArea = client.slice(client.indexOf('function gearTextArea'), client.indexOf('function gearSpendingLevel'));
  assert.match(gearTextArea, /textarea\.addEventListener\('change', \(\) => void commit\(field, textarea\.value\)\)/);
  assert.match(client, /combatTable\(\['Название', 'Краткое описание', 'Карточка'\]\)/);
  assert.match(client, /showCombatCard\('item', item\.id\)/);
  assert.match(client, /importantItemCard/);
  assert.match(client, /card\.data\.importantItems\.find/);
  assert.match(client, /coc7th-floating-card/);
  assert.doesNotMatch(client, /aria-modal/);

  assert.match(css, /\.coc7th-gear-textarea \{[^}]*overflow-y:\s*auto/);
  assert.match(css, /\.coc7th-gear-text \{[^}]*overflow-y:\s*auto/);
  assert.match(css, /\.coc7th-gear-items-scroll \{[^}]*overflow-y:\s*auto/);
  assert.match(css, /\.coc7th-item-card-description \.coc7th-card-value,\s*\.coc7th-item-card-description \.coc7th-card-textarea \{[^}]*overflow-y:\s*auto/);
  assert.match(css, /\.coc7th-gear-kit > \.coc7th-section-title \{[^}]*justify-content:\s*center/);
  assert.match(css, /\.coc7th-gear-assets > \.coc7th-field-label,[\s\S]*?\.coc7th-gear-two \.coc7th-gear-field > \.coc7th-field-label \{[^}]*text-align:\s*center/);
  assert.match(css, /\.coc7th-weapons-table th:nth-child\(1\), \.coc7th-weapons-table td:nth-child\(1\) \{ width: calc\(19% - 3px\); \}/);
  assert.match(css, /\.coc7th-weapons-table th:nth-child\(2\), \.coc7th-weapons-table td:nth-child\(2\) \{ width: calc\(11% \+ 3px\); \}/);
  assert.match(css, /\.coc7th-combat-type \{ white-space: nowrap; \}/);
});

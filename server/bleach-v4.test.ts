import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  BLEACH_CATALOG_SECTION_DEFINITIONS,
  type BleachCatalog,
  type BleachCatalogEntry,
  type BleachCatalogTier,
} from '../src/shared/bleach-catalog.js';
import {
  BLEACH_WTM_MECHANIC_IDS,
  bleachWtmQuincyTechniques,
  bleachWtmResolveQuincyEffects,
  bleachWtmFinalizeIncomingDamage,
  bleachWtmBlockDamageAbsorbed,
  bleachWtmOnEncounterStart,
  type BleachWtmMechanicId,
} from '../src/modules/system/bleach-wtm/mechanics.js';
import {
  calculateBleachWtmDerived,
  clampBleachWtmResources,
  createDefaultBleachWtmV4SheetData,
  defaultBleachWtmRollPresetOptions,
  migrateBleachWtmToV4,
  parseBleachWtmV4SheetData,
  type BleachWtmAbility,
  type BleachWtmV4SheetData,
} from '../src/modules/system/bleach-wtm/schema-1.3.0.js';
import {
  createDefaultBleachWtmV3SheetData,
  type BleachWtmV3SheetData,
} from '../src/modules/system/bleach-wtm/schema-1.2.0.js';
import { executeBleachCatalogCommand, ensureBleachCatalogSchema, ensureBleachCatalogSeeded, getBleachCatalogFor } from './bleach-catalog.js';
import { executeInitiativeCommand } from './initiative.js';
import { systemServerModule as bleachV4 } from './modules/bleach-wtm/server-1.3.0.js';
import { executeSheetCommand } from './sheets.js';
import { RoomStore, type Identity } from './store.js';
import type { SystemSheetCommandContext } from './system-contract.js';
import { executeTokenCommand } from './tokens.js';

const gm: Identity = { participantId: 'gm-bleach-v4', name: 'Keeper', role: 'gm' };
const player: Identity = { participantId: 'player-bleach-v4', name: 'Ari', role: 'player' };
const activeSystem = { id: 'bleach-wtm', version: '1.3.0' };
const CHAD_SEED_ID = 'bleach-seed-personal_chad-1';
const BLEACH_CLIENT_SOURCE = readFileSync('src/modules/system/bleach-wtm/client-1.3.0.ts', 'utf8');
const BLEACH_CATALOG_UI_SOURCE = readFileSync('src/modules/system/bleach-wtm/catalog-ui.ts', 'utf8');
const BLEACH_GLOBAL_STYLE_SOURCE = readFileSync('src/styles/global.css', 'utf8');

test('Bleach-WTM UI: механики скрыты из обычной классификации, папка задаётся в редакторе, пресет бросает сразу', () => {
  assert.doesNotMatch(BLEACH_CLIENT_SOURCE, /BLEACH_ABILITY_TYPES|bleach-wtm-ability-type-select/);
  assert.doesNotMatch(BLEACH_CATALOG_UI_SOURCE, /typeSelect|field\('Тип',/);
  assert.match(BLEACH_CLIENT_SOURCE, /labeled\('Папка', folderSelect\)/);
  assert.doesNotMatch(BLEACH_CLIENT_SOURCE, /quincyEffectPreview|К атаке применится:/);
  const runStart = BLEACH_CLIENT_SOURCE.indexOf("runBtn.addEventListener('click'");
  const runEnd = BLEACH_CLIENT_SOURCE.indexOf('actions.append(runBtn)', runStart);
  assert.ok(runStart >= 0 && runEnd > runStart, 'обработчик запуска пресета найден');
  const runHandler = BLEACH_CLIENT_SOURCE.slice(runStart, runEnd);
  assert.match(runHandler, /services\(\)\.command\('dice:bleach'/);
  assert.match(runHandler, /presetId: preset\.id/);
  assert.doesNotMatch(runHandler, /openComponentRollPopover/);
});

test('Bleach-WTM UI: цена Реяцу получает цветовой акцент, список Квинси ограничен двумя прокручиваемыми строками', () => {
  assert.match(BLEACH_CLIENT_SOURCE, /bleach-wtm-quincy-technique-list bleach-wtm-quincy-technique-list-compact/);
  assert.match(BLEACH_GLOBAL_STYLE_SOURCE, /\.bleach-wtm-quincy-technique-list-compact\s*\{[^}]*max-height:\s*60px[^}]*overflow-y:\s*auto[^}]*overscroll-behavior:\s*contain/s);
  assert.match(BLEACH_GLOBAL_STYLE_SOURCE, /\.bleach-wtm-ability-reiatsu-note,\s*\.bleach-catalog-reiatsu-note\s*\{[^}]*border-color:\s*var\(--accent-border\)[^}]*background:\s*var\(--accent-soft\)[^}]*color:\s*var\(--accent-text\)/s);
  assert.match(BLEACH_CLIENT_SOURCE, /if \(ability\.reiatsuCostNote\)\s*\{\s*badges\.append/);
});

function withStore(label: string, run: (store: RoomStore) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), `tabletop-bleach-v4-${label}-`));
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

async function createToken(store: RoomStore, name: string, assetId = 'npc-art'): Promise<{ tokenId: string; sheetId: string }> {
  store.createAsset({ id: assetId, sha256: `sha-${assetId}`, mimeType: 'image/png', originalName: `${assetId}.png`, size: 64, width: 32, height: 32 });
  return await executeTokenCommand(store, gm, { type: 'token:create', name, assetId }) as { tokenId: string; sheetId: string };
}

function catalogFor(store: RoomStore, identity: Identity): BleachCatalog {
  const catalog = getBleachCatalogFor(store, identity);
  assert.ok(catalog, 'каталог Bleach-WTM должен быть доступен в комнате 1.3.0');
  return catalog;
}

function findEntry(store: RoomStore, identity: Identity, id: string): BleachCatalogEntry {
  const entry = catalogFor(store, identity).entries.find((item) => item.id === id);
  assert.ok(entry, `запись каталога ${id} должна существовать`);
  return entry;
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

function place(store: RoomStore, placementId: string, sheetId: string): void {
  const layer = store.getLayers('board').find((entry) => entry.audience === 'all-players' && entry.visible);
  assert.ok(layer, 'слой игроков должен существовать');
  store.createBoardToken({ id: placementId, tokenId: null, sheetId, layerId: layer.id, x: 0, y: 0, width: 64, height: 64 });
}

function seededEntries(store: RoomStore): BleachCatalogEntry[] {
  return catalogFor(store, gm).entries.filter((entry) => entry.mechanicId === null);
}

function createTierEntry(store: RoomStore, tier: BleachCatalogTier, imageAssetId: string | null = null): string {
  const created = executeBleachCatalogCommand(store, gm, {
    type: 'catalog:entry:create',
    section: 'personal_ichigo',
    tier,
    item: { name: `Тестовый ранг ${tier}${imageAssetId ? ' с изображением' : ''}`, description: '', imageAssetId },
  }) as { id: string };
  return created.id;
}

/** Rows inserted/updated/deleted on this connection; reads must not move it. */
function totalWrites(store: RoomStore): number {
  return (store.db.prepare('SELECT total_changes() AS changes').get() as { changes: number }).changes;
}

function categoryIds(store: RoomStore): string[] {
  return (store.db.prepare('SELECT id FROM bleach_catalog_categories ORDER BY id ASC').all() as Array<{ id: string }>)
    .map((row) => row.id);
}

/* ---------- Catalog ---------- */

test('каталог: реальные способности загружены из файлов по разделам и тирам', () =>
  withStore('seed', async (store) => {
    const entries = seededEntries(store);
    assert.equal(entries.length, 110);
    assert.ok(!entries.some((entry) => entry.name.startsWith('Тестовая запись')));
    assert.equal(new Set(entries.map((entry) => `${entry.section}:${entry.name}`)).size, entries.length);
    for (const section of BLEACH_CATALOG_SECTION_DEFINITIONS) {
      const rows = entries.filter((entry) => entry.section === section.id);
      assert.equal(rows.length, ({
        personal_rukia: 5,
        personal_ichigo: 17,
        personal_chad: 21,
        personal_inoue: 19,
        personal_ishida: 27,
        techniques: 5,
        kido_hado: 8,
        kido_bakudo: 6,
        kido_kaido: 2,
      } as Partial<Record<typeof section.id, number>>)[section.id] ?? 0, `неожиданное число способностей в ${section.id}`);
      if (section.personal) assert.ok(rows.every((entry) => entry.tier !== null));
      else assert.ok(rows.every((entry) => entry.tier === null));
    }
    assert.equal(catalogFor(store, gm).entries.filter((entry) => entry.mechanicId).length, 12);
    const ichigo = catalogFor(store, gm).entries.filter((entry) => entry.section === 'personal_ichigo');
    assert.ok(ichigo.some((entry) => entry.name === 'Комплекс защитника' && entry.tier === 0 && !entry.mechanicId));
    assert.ok(ichigo.some((entry) => entry.name === 'Обладатель огромного Занпакто' && entry.tier === 0 && entry.mechanicId === BLEACH_WTM_MECHANIC_IDS.ichigoZanpakuto));
    const mechanics = catalogFor(store, gm).entries.filter((entry) => entry.mechanicId);
    const expectedTiers = new Map<BleachWtmMechanicId, number>([
      [BLEACH_WTM_MECHANIC_IDS.ichigoZanpakuto, 0],
      [BLEACH_WTM_MECHANIC_IDS.ichigoFuriousFighter, 0],
      [BLEACH_WTM_MECHANIC_IDS.inoueDragonPrincess, 0],
      [BLEACH_WTM_MECHANIC_IDS.inoueFirstTransformation, 1],
      [BLEACH_WTM_MECHANIC_IDS.inoueSecondTransformation, 1],
      [BLEACH_WTM_MECHANIC_IDS.chadMightyPhysique, 0],
      [BLEACH_WTM_MECHANIC_IDS.chadRevancha, 0],
      [BLEACH_WTM_MECHANIC_IDS.chadTransformedArm, 0],
      [BLEACH_WTM_MECHANIC_IDS.ishidaHeiligBogen, 0],
      [BLEACH_WTM_MECHANIC_IDS.ishidaGinto, 0],
    ]);
    for (const [mechanicId, tier] of expectedTiers) {
      assert.equal(mechanics.find((entry) => entry.mechanicId === mechanicId)?.tier, tier);
    }
  }));

test('каталог: удалённая запись не возвращается после повторного сидирования', () =>
  withStore('seed-once', async (store) => {
    executeBleachCatalogCommand(store, gm, { type: 'catalog:entry:delete', id: 'bleach-seed-personal_ichigo-1' });
    ensureBleachCatalogSeeded(store.db);
    const entries = seededEntries(store);
    assert.equal(entries.length, 109);
    assert.ok(!entries.some((entry) => entry.id === 'bleach-seed-personal_ichigo-1'));
  }));

test('каталог: загруженные способности сохраняются после повторного открытия комнаты', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tabletop-bleach-v4-catalog-restart-'));
  let store: RoomStore | undefined;
  try {
    store = new RoomStore(dir, 'Bleach-WTM');
    store.initializeSystem('bleach-wtm', '1.3.0');
    const before = getBleachCatalogFor(store, gm);
    assert.ok(before);
    assert.equal(before.entries.filter((entry) => entry.mechanicId === null).length, 110);
    store.close();
    store = undefined;

    store = new RoomStore(dir, 'Bleach-WTM');
    const after = getBleachCatalogFor(store, gm);
    assert.ok(after);
    assert.equal(after.entries.filter((entry) => entry.mechanicId === null).length, 110);
    assert.ok(after.entries.some((entry) => entry.name === 'Хадо номер 1 Сё'));
  } finally {
    store?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('каталог: миграция удаляет заглушки и сохраняет пользовательские записи', () =>
  withStore('seed-migration', async (store) => {
    getBleachCatalogFor(store, gm);
    const db = store.db;
    db.prepare('DELETE FROM bleach_catalog_entries WHERE id LIKE ?').run('bleach-seed-%');
    db.prepare(`INSERT INTO bleach_catalog_entries
      (id, section, category_id, tier, image_asset_id, name, description, order_index)
      VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`)
      .run('bcat-personal_ichigo-1', 'personal_ichigo', 'bleach-cat-personal-ichigo', 1, 'Тестовая запись «Ичиго» 1', 'Тестовая запись каталога. Не влияет на игровые правила', 0);
    db.prepare(`INSERT INTO bleach_catalog_entries
      (id, section, category_id, tier, image_asset_id, name, description, order_index)
      VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`)
      .run('user-created-ability', 'personal_ichigo', 'bleach-cat-personal-ichigo', 2, 'Пользовательская способность', 'Не удалять', 1);
    db.prepare(`UPDATE bleach_catalog_meta SET value = '1' WHERE key = 'seed_version'`).run();

    ensureBleachCatalogSeeded(db);
    const entries = catalogFor(store, gm).entries.filter((entry) => entry.mechanicId === null);
    assert.equal(entries.length, 111);
    assert.ok(!entries.some((entry) => entry.id.startsWith('bcat-')));
    assert.equal(entries.find((entry) => entry.id === 'user-created-ability')?.name, 'Пользовательская способность');
    assert.ok(entries.some((entry) => entry.id === 'bleach-seed-personal_ichigo-1'));
  }));

test('каталог: тир 0 включён миграцией без потери записей', () =>
  withStore('tier-zero-migration', async (store) => {
    const db = store.db;
    db.exec(`
      DROP TABLE bleach_catalog_entries;
      CREATE TABLE bleach_catalog_entries (
        id TEXT PRIMARY KEY,
        section TEXT NOT NULL CHECK (section IN ('personal_ichigo', 'personal_rukia', 'personal_inoue', 'personal_chad', 'personal_ishida', 'techniques', 'kido_hado', 'kido_bakudo', 'kido_kaido', 'npc_hollow', 'npc_shinigami', 'npc_quincy', 'npc_general')),
        tier INTEGER CHECK (tier IN (1, 2, 3, 4, 5)),
        image_asset_id TEXT REFERENCES assets(id) ON DELETE RESTRICT,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        order_index INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        category_id TEXT REFERENCES bleach_catalog_categories(id) ON DELETE SET NULL
      );
      INSERT INTO bleach_catalog_entries (id, section, tier, name, description, order_index)
      VALUES ('tier-one-existing', 'personal_ichigo', 1, 'Существующая способность', 'Сохранить текст', 0);
    `);

    ensureBleachCatalogSchema(db);
    db.prepare(`INSERT INTO bleach_catalog_entries (id, section, tier, name, description, order_index)
      VALUES ('tier-zero-new', 'personal_ichigo', 0, 'Способность нулевого тира', 'Описание', 1)`).run();
    assert.equal((db.prepare('SELECT tier FROM bleach_catalog_entries WHERE id = ?').get('tier-one-existing') as { tier: number }).tier, 1);
    assert.equal((db.prepare('SELECT tier FROM bleach_catalog_entries WHERE id = ?').get('tier-zero-new') as { tier: number }).tier, 0);
  }));

test('каталог: игрок не получает NPC-раздел, ведущий получает оба', () =>
  withStore('scope', async (store) => {
    const playerCatalog = catalogFor(store, player);
    assert.ok(playerCatalog.entries.length > 0);
    assert.ok(playerCatalog.entries.every((entry) => entry.scope === 'player'));
    assert.ok(!playerCatalog.entries.some((entry) => entry.section.startsWith('npc_')));
    assert.ok(!playerCatalog.entries.some((entry) => entry.mechanicId === BLEACH_WTM_MECHANIC_IDS.hollowHierro));
    assert.equal(playerCatalog.entries.filter((entry) => entry.mechanicId).length, 11);

    const gmCatalog = catalogFor(store, gm);
    assert.ok(gmCatalog.entries.some((entry) => entry.scope === 'npc'));
    assert.ok(gmCatalog.entries.some((entry) => entry.mechanicId === BLEACH_WTM_MECHANIC_IDS.hollowHierro));
  }));

test('каталог: доступ игроков настраивается отдельно для каждого ранга 2–5, GM не ограничен', () =>
  withStore('tier-access', async (store) => {
    assert.deepEqual(catalogFor(store, gm).settings, {
      allowTier2: true,
      allowTier3: true,
      allowTier4: true,
      allowTier5: true,
    }, 'для старых комнат все ранги по умолчанию открыты');

    const tier2 = createTierEntry(store, 2);
    const tier3 = createTierEntry(store, 3);
    const tier4 = createTierEntry(store, 4);
    const tier5 = createTierEntry(store, 5);
    const lowTier = catalogFor(store, gm).entries.find(
      (entry) => entry.scope === 'player' && entry.tier !== null && entry.tier < 2 && entry.mechanicId === null,
    );
    assert.ok(lowTier, 'в каталоге есть способность 1-го ранга');

    const sheetId = await createCharacter(store, player, 'Доступ');
    const add = (presetId: string) => executeSheetCommand(store, player, {
      type: 'sheet:bleach:catalog:add',
      sheetId,
      entries: [{ presetId }],
    });

    await add(tier2);
    assert.ok(
      dataOf(store, sheetId).abilities.some((ability) => ability.catalogPresetId === tier2),
      'при открытом доступе игрок добавляет способность 2-го ранга',
    );

    executeBleachCatalogCommand(store, gm, {
      type: 'catalog:settings:update',
      changes: { allowTier3: false, allowTier4: false },
    });

    const restricted = catalogFor(store, player);
    assert.deepEqual(restricted.settings, {
      allowTier2: true,
      allowTier3: false,
      allowTier4: false,
      allowTier5: true,
    });
    const visibleTiers = new Set(restricted.entries
      .filter((entry) => entry.section === 'personal_ichigo' && entry.mechanicId === null)
      .map((entry) => entry.tier));
    assert.ok(visibleTiers.has(2), '2-й ранг остаётся виден');
    assert.ok(!visibleTiers.has(3), '3-й ранг скрыт в снимке игрока');
    assert.ok(!visibleTiers.has(4), '4-й ранг скрыт в снимке игрока');
    assert.ok(visibleTiers.has(5), '5-й ранг остаётся виден');
    assert.ok(
      lowTier && restricted.entries.some((entry) => entry.id === lowTier.id),
      'способности 1-го ранга остаются доступны',
    );
    assert.ok(
      [tier3, tier4, tier5].every((id) => catalogFor(store, gm).entries.some((entry) => entry.id === id)),
      'GM продолжает видеть все ранги',
    );
    assert.ok(
      dataOf(store, sheetId).abilities.some((ability) => ability.catalogPresetId === tier2),
      'уже добавленная способность не исчезает с листа',
    );

    await assert.rejects(() => add(tier3), /3-го ранга/, 'прямая команда не обходит запрет 3-го ранга');
    await assert.rejects(() => add(tier4), /4-го ранга/, 'прямая команда не обходит запрет 4-го ранга');
    const tier5Added = await add(tier5) as { added: number };
    assert.equal(tier5Added.added, 1, '5-й ранг по-прежнему добавляется');
    await add(tier2);
    await add(lowTier!.id);

    const gmSheetId = await createCharacter(store, gm, 'Мастер');
    await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:catalog:add',
      sheetId: gmSheetId,
      entries: [{ presetId: tier3 }, { presetId: tier4 }],
    });
    assert.ok(
      [tier3, tier4].every((id) => dataOf(store, gmSheetId).abilities.some((ability) => ability.catalogPresetId === id)),
      'GM добавляет закрытые для игроков ранги',
    );

    executeBleachCatalogCommand(store, gm, {
      type: 'catalog:settings:update',
      changes: { allowTier2: false, allowTier3: true, allowTier4: true, allowTier5: false },
    });
    const swapped = catalogFor(store, player);
    assert.deepEqual(swapped.settings, {
      allowTier2: false,
      allowTier3: true,
      allowTier4: true,
      allowTier5: false,
    });
    const swappedTiers = new Set(swapped.entries
      .filter((entry) => entry.section === 'personal_ichigo' && entry.mechanicId === null)
      .map((entry) => entry.tier));
    assert.ok(!swappedTiers.has(2) && !swappedTiers.has(5), '2-й и 5-й ранги скрыты');
    assert.ok(swappedTiers.has(3) && swappedTiers.has(4), '3-й и 4-й ранги видны');
    await assert.rejects(() => add(tier2), /2-го ранга/);
    await assert.rejects(() => add(tier5), /5-го ранга/);
    const tier3Added = await add(tier3) as { added: number };
    const tier4Added = await add(tier4) as { added: number };
    assert.equal(tier3Added.added, 1, '3-й ранг добавляется после открытия');
    assert.equal(tier4Added.added, 1, '4-й ранг добавляется после открытия');

    assert.throws(
      () => executeBleachCatalogCommand(store, player, {
        type: 'catalog:settings:update',
        changes: { allowTier2: true },
      }),
      /только ведущий/,
      'настройку меняет только GM',
    );

    executeBleachCatalogCommand(store, gm, {
      type: 'catalog:settings:update',
      changes: { allowTier2: true, allowTier3: true, allowTier4: true, allowTier5: true },
    });
    const reopened = catalogFor(store, player);
    assert.ok(
      [tier2, tier3, tier4, tier5].every((id) => reopened.entries.some((entry) => entry.id === id)),
      'после повторного открытия все ранги снова видны игроку',
    );
  }));

test('каталог: закрытие одного ранга скрывает только изображения записей этого ранга', () =>
  withStore('tier-assets', async (store) => {
    store.createAsset({ id: 'tier-art', sha256: 'sha-tier-art', mimeType: 'image/png', originalName: 'tier.png', size: 8, width: 4, height: 4 });
    createTierEntry(store, 4, 'tier-art');
    assert.equal(store.canReadAsset('tier-art', player), true, 'при открытом доступе изображение читается');

    executeBleachCatalogCommand(store, gm, {
      type: 'catalog:settings:update',
      changes: { allowTier5: false },
    });
    assert.equal(store.canReadAsset('tier-art', player), true, 'закрытие другого ранга не скрывает изображение');

    executeBleachCatalogCommand(store, gm, {
      type: 'catalog:settings:update',
      changes: { allowTier4: false },
    });
    assert.equal(store.canReadAsset('tier-art', player), false, 'закрытый 4-й ранг скрывает изображение');
    assert.equal(store.canReadAsset('tier-art', gm), true, 'GM всегда читает изображение');

    executeBleachCatalogCommand(store, gm, {
      type: 'catalog:settings:update',
      changes: { allowTier4: true },
    });
    assert.equal(store.canReadAsset('tier-art', player), true, 'открытие ранга возвращает изображение');
  }));

test('каталог: настройки каждого ранга сохраняются после перезапуска комнаты', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tabletop-bleach-v4-tier-restart-'));
  let store: RoomStore | undefined;
  try {
    store = new RoomStore(dir, 'Bleach-WTM');
    store.initializeSystem('bleach-wtm', '1.3.0');
    assert.deepEqual(catalogFor(store, gm).settings, {
      allowTier2: true,
      allowTier3: true,
      allowTier4: true,
      allowTier5: true,
    });
    createTierEntry(store, 5);
    executeBleachCatalogCommand(store, gm, {
      type: 'catalog:settings:update',
      changes: { allowTier3: false, allowTier5: false },
    });
    store.close();
    store = undefined;

    store = new RoomStore(dir, 'Bleach-WTM');
    const restored = catalogFor(store, player);
    assert.deepEqual(restored.settings, {
      allowTier2: true,
      allowTier3: false,
      allowTier4: true,
      allowTier5: false,
    }, 'настройки каждого ранга читаются после перезапуска');
    assert.ok(
      !restored.entries.some((entry) => entry.tier === 3),
      'закрытый 3-й ранг применяется сразу после перезапуска',
    );
    assert.ok(
      !restored.entries.some((entry) => entry.tier === 5),
      'закрытый 5-й ранг применяется сразу после перезапуска',
    );
  } finally {
    store?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('каталог: старый общий ключ доступа 2+ используется как запасное значение', () =>
  withStore('tier-legacy', async (store) => {
    store.db.prepare("INSERT OR REPLACE INTO bleach_catalog_meta (key, value) VALUES ('allow_high_tier_abilities', '0')").run();
    assert.deepEqual(catalogFor(store, player).settings, {
      allowTier2: false,
      allowTier3: false,
      allowTier4: false,
      allowTier5: false,
    }, 'старый закрытый ключ закрывает все ранги 2–5');
    executeBleachCatalogCommand(store, gm, {
      type: 'catalog:settings:update',
      changes: { allowTier2: true },
    });
    assert.deepEqual(catalogFor(store, player).settings, {
      allowTier2: true,
      allowTier3: false,
      allowTier4: false,
      allowTier5: false,
    }, 'новый ключ перекрывает старое значение только для своего ранга');
  }));

test('каталог: настройки рангов не влияют на другие комнаты', () => {
  const firstDir = mkdtempSync(join(tmpdir(), 'tabletop-bleach-v4-tier-room-a-'));
  const secondDir = mkdtempSync(join(tmpdir(), 'tabletop-bleach-v4-tier-room-b-'));
  let first: RoomStore | undefined;
  let second: RoomStore | undefined;
  try {
    first = new RoomStore(firstDir, 'Bleach-WTM');
    first.initializeSystem('bleach-wtm', '1.3.0');
    second = new RoomStore(secondDir, 'Bleach-WTM');
    second.initializeSystem('bleach-wtm', '1.3.0');

    executeBleachCatalogCommand(first, gm, {
      type: 'catalog:settings:update',
      changes: { allowTier4: false, allowTier5: false },
    });

    assert.deepEqual(catalogFor(first, player).settings, {
      allowTier2: true,
      allowTier3: true,
      allowTier4: false,
      allowTier5: false,
    });
    assert.deepEqual(catalogFor(second, player).settings, {
      allowTier2: true,
      allowTier3: true,
      allowTier4: true,
      allowTier5: true,
    }, 'другая комната сохраняет открытый доступ ко всем рангам');
    assert.ok(
      catalogFor(second, player).entries.some((entry) => entry.tier === 3),
      'в другой комнате способности 3-го ранга остаются видны игроку',
    );
  } finally {
    first?.close();
    second?.close();
    rmSync(firstDir, { recursive: true, force: true });
    rmSync(secondDir, { recursive: true, force: true });
  }
});

test('каталог: CRUD, перенос между разделами и drag-and-drop порядок', () =>
  withStore('crud', async (store) => {
    const created = executeBleachCatalogCommand(store, gm, {
      type: 'catalog:entry:create',
      section: 'techniques',
      tier: null,
      item: { name: 'Новый приём', description: 'Описание', imageAssetId: null },
    }) as { id: string };

    executeBleachCatalogCommand(store, gm, {
      type: 'catalog:entry:update',
      id: created.id,
      changes: { section: 'personal_chad', tier: 3, name: 'Перенесённый приём' },
    });
    const moved = findEntry(store, gm, created.id);
    assert.equal(moved.section, 'personal_chad');
    assert.equal(moved.scope, 'player');
    assert.equal(moved.tier, 3);
    assert.equal(moved.name, 'Перенесённый приём');

    // Drop the moved row before the first seeded Chad entry.
    executeBleachCatalogCommand(store, gm, {
      type: 'catalog:entry:move',
      id: created.id,
      beforeId: CHAD_SEED_ID,
    });
    const chadRows = catalogFor(store, gm).entries
      .filter((entry) => entry.section === 'personal_chad' && entry.mechanicId === null)
      .map((entry) => entry.id);
    assert.deepEqual(chadRows.slice(0, 3), [created.id, CHAD_SEED_ID, 'bleach-seed-personal_chad-2']);

    executeBleachCatalogCommand(store, gm, { type: 'catalog:entry:delete', id: created.id });
    assert.ok(!catalogFor(store, gm).entries.some((entry) => entry.id === created.id));
  }));

test('каталог: игрок читает изображения только из доступных ему разделов', () =>
  withStore('assets', async (store) => {
    store.createAsset({ id: 'player-catalog-art', sha256: 'sha-player-art', mimeType: 'image/png', originalName: 'a.png', size: 8, width: 4, height: 4 });
    store.createAsset({ id: 'npc-catalog-art', sha256: 'sha-npc-art', mimeType: 'image/png', originalName: 'b.png', size: 8, width: 4, height: 4 });
    executeBleachCatalogCommand(store, gm, {
      type: 'catalog:entry:create',
      section: 'techniques',
      tier: null,
      item: { name: 'С картинкой', description: '', imageAssetId: 'player-catalog-art' },
    });
    executeBleachCatalogCommand(store, gm, {
      type: 'catalog:entry:create',
      section: 'npc_hollow',
      tier: null,
      item: { name: 'Скрытая картинка', description: '', imageAssetId: 'npc-catalog-art' },
    });

    assert.equal(store.canReadAsset('player-catalog-art', player), true);
    assert.equal(store.canReadAsset('npc-catalog-art', player), false);
    assert.equal(store.canReadAsset('npc-catalog-art', gm), true);
  }));

/* ---------- Catalog initialization ---------- */

test('каталог: первичная инициализация создаёт стандартные категории без дублей', () =>
  withStore('init-categories', async (store) => {
    catalogFor(store, gm);
    const ids = categoryIds(store);
    for (const id of [
      'bleach-cat-player',
      'bleach-cat-npc',
      'bleach-cat-personal',
      'bleach-cat-general',
      'bleach-cat-kido',
      'bleach-cat-personal-ichigo',
      'bleach-cat-kido-hado',
      'bleach-cat-npc-hollow',
    ]) {
      assert.ok(ids.includes(id), `категория ${id} должна существовать`);
    }
    assert.equal(new Set(ids).size, ids.length, 'стандартные категории не должны дублироваться');

    const entryCount = (store.db.prepare('SELECT COUNT(*) AS count FROM bleach_catalog_entries').get() as { count: number }).count;
    const categoryCount = ids.length;
    ensureBleachCatalogSeeded(store.db);
    ensureBleachCatalogSeeded(store.db);
    assert.equal(categoryIds(store).length, categoryCount, 'повторная инициализация не добавляет категории');
    assert.equal(
      (store.db.prepare('SELECT COUNT(*) AS count FROM bleach_catalog_entries').get() as { count: number }).count,
      entryCount,
      'повторная инициализация не дублирует записи',
    );
  }));

test('каталог: повторное чтение не пишет в БД и не меняет данные', () =>
  withStore('read-only', async (store) => {
    // The first read performs the one-time seed.
    const gmCatalog = catalogFor(store, gm);
    const playerCatalog = catalogFor(store, player);
    const writesAfterSeed = totalWrites(store);
    const categoriesAfterSeed = categoryIds(store);

    for (let index = 0; index < 5; index += 1) {
      assert.deepEqual(catalogFor(store, gm), gmCatalog);
      assert.deepEqual(catalogFor(store, player), playerCatalog);
    }
    ensureBleachCatalogSeeded(store.db);

    assert.equal(totalWrites(store), writesAfterSeed, 'повторное чтение каталога не должно изменять БД');
    assert.deepEqual(categoryIds(store), categoriesAfterSeed);
    assert.ok(playerCatalog.entries.length > 0);
    assert.ok(playerCatalog.entries.every((entry) => entry.scope === 'player'), 'NPC-записи не должны попадать игроку');
  }));

test('каталог: пользовательская категория сохраняется при чтении и перезапуске', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tabletop-bleach-v4-user-category-'));
  let store: RoomStore | undefined;
  try {
    store = new RoomStore(dir, 'Bleach-WTM');
    store.initializeSystem('bleach-wtm', '1.3.0');
    catalogFor(store, gm);

    const category = executeBleachCatalogCommand(store, gm, {
      type: 'catalog:category:create',
      scope: 'player',
      parentId: 'bleach-cat-techniques',
      name: 'Мои приёмы',
    }) as { id: string };
    const targetId = 'bleach-seed-techniques-1';
    executeBleachCatalogCommand(store, gm, {
      type: 'catalog:entry:update',
      id: targetId,
      changes: { categoryId: category.id },
    });
    assert.equal(findEntry(store, gm, targetId).categoryId, category.id);

    for (let index = 0; index < 3; index += 1) catalogFor(store, gm);
    ensureBleachCatalogSeeded(store.db);
    assert.equal(findEntry(store, gm, targetId).categoryId, category.id, 'чтение не должно сбрасывать категорию');

    store.close();
    store = undefined;

    store = new RoomStore(dir, 'Bleach-WTM');
    assert.equal(findEntry(store, gm, targetId).categoryId, category.id, 'перезапуск не должен сбрасывать категорию');
    assert.ok(catalogFor(store, gm).categories.some((entry) => entry.id === category.id && entry.name === 'Мои приёмы'));
  } finally {
    store?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('каталог: миграция старого seed сохраняет пользовательские категории и записи', () =>
  withStore('seed-legacy-user-category', async (store) => {
    catalogFor(store, gm);
    const db = store.db;
    const category = executeBleachCatalogCommand(store, gm, {
      type: 'catalog:category:create',
      scope: 'player',
      parentId: 'bleach-cat-techniques',
      name: 'Старая пользовательская',
    }) as { id: string };
    const created = executeBleachCatalogCommand(store, gm, {
      type: 'catalog:entry:create',
      section: 'techniques',
      tier: null,
      item: { name: 'Пользовательский приём', description: 'Не удалять', imageAssetId: null, categoryId: category.id },
    }) as { id: string };
    db.prepare(`UPDATE bleach_catalog_entries SET ability_type = 'igromekhan' WHERE id = ?`).run(created.id);

    // Simulate a room left by a previous seed version: no current seed rows.
    db.prepare('DELETE FROM bleach_catalog_entries WHERE id LIKE ?').run('bleach-seed-%');
    db.prepare(`INSERT INTO bleach_catalog_entries
      (id, section, category_id, tier, image_asset_id, name, description, order_index)
      VALUES ('legacy-null-category', 'techniques', NULL, NULL, NULL, 'Старая запись без категории', '', 1)`).run();
    db.prepare(`UPDATE bleach_catalog_meta SET value = '1' WHERE key = 'seed_version'`).run();

    ensureBleachCatalogSeeded(db);

    const preserved = db.prepare('SELECT category_id, name, ability_type FROM bleach_catalog_entries WHERE id = ?')
      .get(created.id) as { category_id: string; name: string; ability_type: string | null } | undefined;
    assert.ok(preserved, 'пользовательская запись должна сохраниться');
    assert.equal(preserved.category_id, category.id, 'пользовательская категория не должна сбрасываться');
    assert.equal(preserved.name, 'Пользовательский приём');
    assert.equal(preserved.ability_type, null, 'устаревшая возможность назначить «Игромехан» удаляется контролируемой миграцией');
    const bound = db.prepare('SELECT category_id FROM bleach_catalog_entries WHERE id = ?')
      .get('legacy-null-category') as { category_id: string } | undefined;
    assert.equal(bound?.category_id, 'bleach-cat-techniques', 'старая запись без категории получает стандартную привязку');
    assert.ok(catalogFor(store, gm).categories.some((entry) => entry.id === category.id));
    assert.equal(
      (db.prepare('SELECT value FROM bleach_catalog_meta WHERE key = ?').get('seed_version') as { value: string }).value,
      '4',
      'после миграции версия seed должна обновиться',
    );

    const writesAfterMigration = totalWrites(store);
    for (let index = 0; index < 3; index += 1) catalogFor(store, gm);
    ensureBleachCatalogSeeded(db);
    assert.equal(totalWrites(store), writesAfterMigration, 'после миграции чтение не должно писать');
  }));

/* ---------- Sheet copies ---------- */

test('лист: копия каталога независима от записи в обе стороны', () =>
  withStore('copy', async (store) => {
    const sheetId = await createCharacter(store, player, 'Чад');
    const added = await executeSheetCommand(store, player, {
      type: 'sheet:bleach:catalog:add',
      sheetId,
      entries: [
        { presetId: 'bleach-mechanic:chad_mighty_physique' },
        { presetId: CHAD_SEED_ID },
      ],
    }) as { added: number; skipped: number };
    assert.deepEqual(added, { added: 2, skipped: 0 });

    const data = dataOf(store, sheetId);
    assert.equal(data.abilities.length, 2);
    const mechanic = data.abilities.find((entry) => entry.mechanicId === BLEACH_WTM_MECHANIC_IDS.chadMightyPhysique);
    assert.ok(mechanic);
    assert.equal(mechanic.id === 'bleach-mechanic:chad_mighty_physique', false, 'копия получает новый ID');
    assert.equal(mechanic.catalogPresetId, 'bleach-mechanic:chad_mighty_physique');
    assert.equal(mechanic.name, 'Могучее телосложение');
    assert.equal(mechanic.tier, 0);

    const originalPreset = findEntry(store, gm, CHAD_SEED_ID);
    const ordinary = data.abilities.find((entry) => entry.catalogPresetId === CHAD_SEED_ID);
    assert.ok(ordinary);
    assert.notEqual(ordinary.id, CHAD_SEED_ID);
    assert.equal(ordinary.mechanicId, null);
    assert.equal(ordinary.tier, 0);
    assert.equal(ordinary.name, originalPreset.name);
    assert.equal(ordinary.description, originalPreset.description);

    // Catalog edits never reach an existing copy.
    executeBleachCatalogCommand(store, gm, {
      type: 'catalog:entry:update',
      id: CHAD_SEED_ID,
      changes: { name: 'Изменено в каталоге', description: 'Новое описание' },
    });
    const afterCatalogEdit = dataOf(store, sheetId)
      .abilities.find((entry) => entry.catalogPresetId === CHAD_SEED_ID);
    assert.equal(afterCatalogEdit?.name, originalPreset.name);
    assert.equal(afterCatalogEdit?.description, originalPreset.description);

    // Sheet edits never reach the catalog either.
    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:ability:update',
      sheetId,
      id: ordinary.id,
      changes: { name: 'Переименовано в листе' },
    });
    assert.equal(findEntry(store, gm, CHAD_SEED_ID).name, 'Изменено в каталоге');

    // Deleting the preset keeps the independent copy and its binding id.
    executeBleachCatalogCommand(store, gm, { type: 'catalog:entry:delete', id: CHAD_SEED_ID });
    const surviving = dataOf(store, sheetId).abilities.find((entry) => entry.catalogPresetId === CHAD_SEED_ID);
    assert.ok(surviving);
    assert.equal(surviving.name, 'Переименовано в листе');

    // Mechanic binding is immutable through the sheet command.
    await assert.rejects(
      executeSheetCommand(store, player, {
        type: 'sheet:bleach:ability:update',
        sheetId,
        id: mechanic.id,
        changes: { mechanicId: null },
      }),
      /недопустимые поля/,
    );
  }));

test('лист: игровая способность создаётся только программным mechanicId; папка и пользовательские теги сохраняются', () =>
  withStore('ability-editor-registration-folder', async (store) => {
    const sheetId = await createCharacter(store, gm, 'Редактор способностей');
    const folder = await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:ability-folder:create', sheetId, name: 'Квинси',
    }) as { id: string };
    const created = await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:ability:create',
      sheetId,
      name: 'Обычная запись',
      description: '',
      imageAssetId: null,
      folderId: folder.id,
      tags: ['Игромехан', 'Прием Квинси', 'Атака'],
    }) as { id: string };
    let ability = dataOf(store, sheetId).abilities.find((entry) => entry.id === created.id);
    assert.ok(ability);
    assert.equal(ability.mechanicId, null);
    assert.equal(ability.folderId, folder.id);
    assert.deepEqual(ability.tags, ['Прием Квинси', 'Атака']);
    assert.deepEqual(bleachWtmQuincyTechniques([ability]), [], 'пользовательские теги не создают игровую механику');

    await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:ability:update',
      sheetId,
      id: ability.id,
      changes: { folderId: null, tags: ['Игромехан', 'Ручной тег'] },
    });
    ability = dataOf(store, sheetId).abilities.find((entry) => entry.id === created.id);
    assert.ok(ability);
    assert.equal(ability.folderId, undefined);
    assert.deepEqual(ability.tags, ['Ручной тег']);

    await assert.rejects(executeSheetCommand(store, gm, {
      type: 'sheet:bleach:ability:create',
      sheetId,
      name: 'Поддельная механика',
      description: '',
      imageAssetId: null,
      abilityType: 'igromekhan',
    }), /недопустимые поля/);
  }));

test('лист: права на добавление проверяются на сервере', () =>
  withStore('rights', async (store) => {
    const ownSheet = await createCharacter(store, player, 'Свой');
    const gmSheet = await createCharacter(store, gm, 'Чужой');
    const token = await createToken(store, 'Hollow');

    await assert.rejects(
      executeSheetCommand(store, player, {
        type: 'sheet:bleach:catalog:add',
        sheetId: ownSheet,
        entries: [{ presetId: 'bleach-mechanic:hollow_hierro' }],
      }),
      /недоступен игрокам/,
    );
    await assert.rejects(
      executeSheetCommand(store, player, {
        type: 'sheet:bleach:catalog:add',
        sheetId: gmSheet,
        entries: [{ presetId: 'bleach-seed-techniques-1' }],
      }),
      /назначенный вам лист/,
    );
    await assert.rejects(
      executeSheetCommand(store, gm, {
        type: 'sheet:bleach:catalog:add',
        sheetId: gmSheet,
        entries: [{ presetId: 'bleach-mechanic:hollow_hierro' }],
      }),
      /только в лист NPC-токена/,
    );

    await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:catalog:add',
      sheetId: token.sheetId,
      entries: [{ presetId: 'bleach-mechanic:hollow_hierro' }],
    });
    const tokenData = dataOf(store, token.sheetId);
    assert.equal(tokenData.abilities[0]?.mechanicId, BLEACH_WTM_MECHANIC_IDS.hollowHierro);
  }));

/* ---------- Mechanics ---------- */

test('механика: Могучее телосложение даёт +5 максимума без авто-лечения и обрезается при снижении', () => {
  const data = createDefaultBleachWtmV4SheetData();
  data.attributes = { ...data.attributes, stamina: 2 };
  const base = calculateBleachWtmDerived(data);
  data.resources.hp = base.maxHp - 3;
  const before = data.resources.hp;

  data.abilities = [mechanicAbility(BLEACH_WTM_MECHANIC_IDS.chadMightyPhysique)];
  const boosted = calculateBleachWtmDerived(data);
  assert.equal(boosted.maxHp, base.maxHp + 5);
  assert.equal(boosted.abilityHpBonus, 5);
  assert.equal(data.resources.hp, before, 'увеличение максимума не лечит');

  data.resources.hp = boosted.maxHp;
  data.abilities = [];
  clampBleachWtmResources(data);
  assert.equal(calculateBleachWtmDerived(data).maxHp, base.maxHp);
  assert.equal(data.resources.hp, base.maxHp);
});

test('механика: удаление способности обрезает HP и сбрасывает Revancha', () =>
  withStore('delete-clamp', async (store) => {
    const sheetId = await createCharacter(store, gm, 'Удаление механики');
    const data = createDefaultBleachWtmV4SheetData();
    data.attributes = { ...data.attributes, stamina: 2, wits: 4 };
    data.abilities = [
      mechanicAbility(BLEACH_WTM_MECHANIC_IDS.chadMightyPhysique, 0),
      mechanicAbility(BLEACH_WTM_MECHANIC_IDS.chadRevancha, 1),
    ];
    const boosted = calculateBleachWtmDerived(data);
    data.resources.hp = boosted.maxHp;
    data.resources.revancha = 5;
    storeData(store, sheetId, data);

    await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:ability:delete',
      sheetId,
      id: data.abilities[0]!.id,
    });
    let current = dataOf(store, sheetId);
    assert.equal(calculateBleachWtmDerived(current).maxHp, boosted.maxHp - 5);
    assert.equal(current.resources.hp, boosted.maxHp - 5);

    await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:ability:delete',
      sheetId,
      id: data.abilities[1]!.id,
    });
    current = dataOf(store, sheetId);
    assert.equal(current.resources.revancha, 0);
  }));

test('механика: Занпакто Ичиго добавляет ровно +2 к урону оружия, не к блоку', () => {
  const data = createDefaultBleachWtmV4SheetData();
  data.attributes.strength = 3;
  data.modifiers.strength = 1;
  data.weaponDamageModifier = 2;
  data.abilities = [mechanicAbility(BLEACH_WTM_MECHANIC_IDS.ichigoZanpakuto)];
  const derived = calculateBleachWtmDerived(data);
  assert.equal(derived.weaponDamageBonus, 2);
  assert.equal(derived.weaponDamage, 8);
  assert.equal(derived.blockWeaponDamage, 8);
  assert.equal(derived.blockDiceBonus, 0);
});

test('механика: Хадо заменяет базовый урон атаки и сохраняется в snapshot', () =>
  withStore('hado', async (store) => {
    const sheetId = await createCharacter(store, player, 'Хадо');
    const data = createDefaultBleachWtmV4SheetData();
    data.attributes = { ...data.attributes, strength: 2 };
    data.modifiers = { ...data.modifiers, strength: 0 };
    data.weaponDamageModifier = 1;
    data.abilities = [mechanicAbility(BLEACH_WTM_MECHANIC_IDS.hado)];
    storeData(store, sheetId, data);

    const attack = bleachV4.createRoll!({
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
        attackDamageModifier: 0,
        hadoEnabled: true,
        hadoDamage: 6,
      },
      activeSystem,
      randomInt: (min: number) => min,
    });
    assert.equal(attack.bleachAttack?.weaponDamage, 6);
    assert.equal(attack.bleachAttack?.hadoEnabled, true);
    assert.equal(attack.bleachAttack?.hadoDamage, 6);

    const ordinary = bleachV4.createRoll!({
      ...{ store, identity: player, activeSystem, randomInt: (min: number) => min },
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
        attackDamageModifier: 0,
      },
    });
    assert.equal(ordinary.bleachAttack?.weaponDamage, 3);
  }));

test('механика: Принцесса-дракон и независимые трансформации Орихимэ', () =>
  withStore('inoue-transformations', async (store) => {
    const sheetId = await createCharacter(store, player, 'Орихимэ');
    const data = createDefaultBleachWtmV4SheetData();
    data.reiryokuLevel = 0;
    data.attributes.intelligence = 0;
    data.abilities = [
      mechanicAbility(BLEACH_WTM_MECHANIC_IDS.inoueDragonPrincess, 0),
      mechanicAbility(BLEACH_WTM_MECHANIC_IDS.inoueFirstTransformation, 1),
      mechanicAbility(BLEACH_WTM_MECHANIC_IDS.inoueSecondTransformation, 2),
    ];
    storeData(store, sheetId, data);

    await executeSheetCommand(store, player, { type: 'sheet:bleach:resource:set', sheetId, dragonScales: 12 });
    assert.equal(dataOf(store, sheetId).resources.dragonScales, 12);

    await executeSheetCommand(store, player, { type: 'sheet:bleach:resource:set', sheetId, firstTransformation: true });
    let current = dataOf(store, sheetId);
    assert.equal(current.resources.firstTransformation, true);
    assert.equal(calculateBleachWtmDerived(current).maxReiatsu, 10);
    assert.equal(current.resources.reiatsu, 10);
    assert.equal(calculateBleachWtmDerived(current).weaponDamageBonus >= 1, true);

    await executeSheetCommand(store, player, { type: 'sheet:bleach:resource:set', sheetId, secondTransformation: true });
    current = dataOf(store, sheetId);
    assert.equal(current.resources.firstTransformation, true);
    assert.equal(current.resources.secondTransformation, true);
    assert.equal(calculateBleachWtmDerived(current).maxReiatsu, 15);
    assert.equal(current.resources.reiatsu, 15);

    await executeSheetCommand(store, player, { type: 'sheet:bleach:resource:set', sheetId, firstTransformation: false });
    current = dataOf(store, sheetId);
    assert.equal(current.resources.firstTransformation, false);
    assert.equal(current.resources.secondTransformation, true);
    assert.equal(calculateBleachWtmDerived(current).maxReiatsu, 10);
    assert.equal(calculateBleachWtmDerived(current).weaponDamageBonus, 0);

    await executeSheetCommand(store, player, { type: 'sheet:bleach:resource:set', sheetId, secondTransformation: false });
    current = dataOf(store, sheetId);
    assert.equal(calculateBleachWtmDerived(current).maxReiatsu, 5);
    assert.equal(current.resources.reiatsu, 5);

    const placedAsset = 'inoue-art';
    store.createAsset({ id: placedAsset, sha256: placedAsset, mimeType: 'image/png', originalName: 'inoue.png', size: 64, width: 32, height: 32 });
    store.updateSheet(sheetId, { portraitAssetId: placedAsset, tokenAssetId: placedAsset });
    await executeTokenCommand(store, player, { type: 'sheet:token:place', sheetId, x: 10, y: 10, size: 64 });
    await executeSheetCommand(store, player, { type: 'sheet:bleach:resource:set', sheetId, dragonScales: 6, firstTransformation: true, secondTransformation: true });
    await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });
    current = dataOf(store, sheetId);
    assert.equal(current.resources.dragonScales, 0);
    assert.equal(current.resources.firstTransformation, false);
    assert.equal(current.resources.secondTransformation, false);

    current.resources.firstTransformation = true;
    current.resources.secondTransformation = true;
    current.resources.dragonScales = 5;
    current.abilities = [];
    storeData(store, sheetId, current);
    current = dataOf(store, sheetId);
    assert.equal(current.resources.dragonScales, 0);
    assert.equal(current.resources.firstTransformation, false);
    assert.equal(current.resources.secondTransformation, false);
  }));

test('механика: Комбо ограничено 0–4, сбрасывается в начале боя и удаляется вместе со способностью', () =>
  withStore('combo', async (store) => {
    const sheetId = await createCharacter(store, player, 'Ичиго');
    const data = createDefaultBleachWtmV4SheetData();
    data.abilities = [mechanicAbility(BLEACH_WTM_MECHANIC_IDS.ichigoFuriousFighter)];
    data.resources.combo = 3;
    storeData(store, sheetId, data);

    await assert.rejects(() => executeSheetCommand(store, player, {
      type: 'sheet:bleach:resource:set',
      sheetId,
      combo: 7,
    }));
    assert.equal(dataOf(store, sheetId).resources.combo, 3);

    await assert.rejects(() => executeSheetCommand(store, player, {
      type: 'sheet:bleach:resource:set',
      sheetId,
      combo: -1,
    }));
    assert.equal(dataOf(store, sheetId).resources.combo, 3);

    await executeSheetCommand(store, player, { type: 'sheet:bleach:resource:set', sheetId, combo: 4 });
    assert.equal(dataOf(store, sheetId).resources.combo, 4);

    const placedAsset = 'combo-art';
    store.createAsset({ id: placedAsset, sha256: placedAsset, mimeType: 'image/png', originalName: 'combo.png', size: 64, width: 32, height: 32 });
    store.updateSheet(sheetId, { portraitAssetId: placedAsset, tokenAssetId: placedAsset });
    await executeTokenCommand(store, player, { type: 'sheet:token:place', sheetId, x: 10, y: 10, size: 64 });
    await executeSheetCommand(store, player, { type: 'sheet:bleach:resource:set', sheetId, combo: 4 });
    await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });
    assert.equal(dataOf(store, sheetId).resources.combo, 0);

    const afterRemoval = dataOf(store, sheetId);
    afterRemoval.resources.combo = 3;
    afterRemoval.abilities = [];
    storeData(store, sheetId, afterRemoval);
    await executeSheetCommand(store, player, { type: 'sheet:bleach:resource:set', sheetId, combo: 2 }).catch(() => undefined);
    assert.equal(dataOf(store, sheetId).resources.combo, 0);
  }));

test('механика: Heilig Pfeil списывает Реяцу один раз и сохраняет итоговый урон', () =>
  withStore('heilig-pfeil', async (store) => {
    const sheetId = await createCharacter(store, player, 'Исида');
    const data = createDefaultBleachWtmV4SheetData();
    data.reiryokuLevel = 1;
    data.resources.reiatsu = 8;
    data.attributes.strength = 10;
    data.modifiers.strength = 20;
    data.skills.reiatsuControl = 3;
    data.weaponDamageModifier = 2;
    data.skills.ranged = 1;
    data.abilities = [mechanicAbility(BLEACH_WTM_MECHANIC_IDS.ishidaHeiligBogen, 0)];
    storeData(store, sheetId, data);

    const attack = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: {
        type: 'dice:bleach',
        sheetId,
        mode: 'components',
        selection: [
          { kind: 'attribute', key: 'strength' },
          { kind: 'skill', key: 'ranged' },
        ],
        diceModifier: 0,
        rollType: 'attack',
        attackDamageModifier: 0,
        hadoEnabled: false,
        heiligPfeil: 3,
        requestId: 'heilig-1',
      },
    });
    assert.equal(attack.bleachAttack?.weaponDamage, 5);
    assert.equal(attack.bleachAttack?.hadoEnabled, false);
    assert.equal(dataOf(store, sheetId).resources.reiatsu, 4);
    store.saveDiceRoll(attack);

    const repeated = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: {
        type: 'dice:bleach',
        sheetId,
        mode: 'components',
        selection: [
          { kind: 'attribute', key: 'strength' },
          { kind: 'skill', key: 'ranged' },
        ],
        diceModifier: 0,
        rollType: 'attack',
        attackDamageModifier: 0,
        heiligPfeil: 3,
        requestId: 'heilig-1',
      },
    });
    assert.equal(repeated.id, attack.id);
    assert.equal(dataOf(store, sheetId).resources.reiatsu, 4);

    assert.throws(() => bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem,
      randomInt: (min: number) => min,
      command: {
        type: 'dice:bleach',
        sheetId,
        mode: 'components',
        selection: [
          { kind: 'attribute', key: 'strength' },
          { kind: 'skill', key: 'ranged' },
        ],
        diceModifier: 0,
        rollType: 'attack',
        attackDamageModifier: 0,
        heiligPfeil: 6,
      },
    }), /Контроль Реяцу|Недостаточно/);
  }));

test('механика: Гинто хранится вручную и не сбрасывается инициативой', () =>
  withStore('ginto', async (store) => {
    const sheetId = await createCharacter(store, player, 'Исида Гинто');
    const data = createDefaultBleachWtmV4SheetData();
    data.abilities = [mechanicAbility(BLEACH_WTM_MECHANIC_IDS.ishidaGinto, 0)];
    storeData(store, sheetId, data);

    await executeSheetCommand(store, player, { type: 'sheet:bleach:resource:set', sheetId, ginto: 7 });
    assert.equal(dataOf(store, sheetId).resources.ginto, 7);

    await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });
    assert.equal(dataOf(store, sheetId).resources.ginto, 7);

    data.abilities = [];
    storeData(store, sheetId, data);
    assert.equal(dataOf(store, sheetId).resources.ginto, 0);
  }));

test('механика: Трансформированная рука добавляет бонусы к урону и блоку', () => {
  const data = createDefaultBleachWtmV4SheetData();
  data.attributes = { ...data.attributes, strength: 5 };
  data.weaponDamageModifier = 2;

  const base = calculateBleachWtmDerived(data);
  assert.equal(base.weaponDamageBonus, 0);
  assert.equal(base.blockDiceBonus, 0);
  assert.equal(base.weaponDamage, 7);
  assert.equal(base.blockWeaponDamage, 7);
  assert.equal(base.weaponProfileName, null);

  data.abilities = [mechanicAbility(BLEACH_WTM_MECHANIC_IDS.chadTransformedArm)];
  const transformed = calculateBleachWtmDerived(data);
  assert.equal(transformed.effectiveStrength, 5);
  assert.equal(transformed.weaponDamageBase, 5);
  assert.equal(transformed.weaponDamageBonus, 1);
  assert.equal(transformed.blockDiceBonus, 1);
  assert.equal(transformed.weaponDamage, 8);
  assert.equal(transformed.blockWeaponDamage, 8);
  assert.equal(transformed.weaponProfileName, 'Трансформированная правая рука');
});

test('механика: Первая трансформация даёт +1 к блоку только в активном состоянии', () => {
  const data = createDefaultBleachWtmV4SheetData();
  data.abilities = [mechanicAbility(BLEACH_WTM_MECHANIC_IDS.inoueFirstTransformation)];

  assert.equal(calculateBleachWtmDerived(data).blockDiceBonus, 0);

  data.resources.firstTransformation = true;
  const transformed = calculateBleachWtmDerived(data);
  assert.equal(transformed.blockDiceBonus, 1);
  assert.equal(transformed.weaponDamageBonus, 1);
  assert.equal(calculateBleachWtmDerived(data).blockDiceBonus, 1);

  data.abilities.push(mechanicAbility(BLEACH_WTM_MECHANIC_IDS.chadTransformedArm));
  const combined = calculateBleachWtmDerived(data);
  assert.equal(combined.blockDiceBonus, 2);
  assert.equal(combined.weaponDamageBonus, 2);

  data.abilities = [];
  assert.equal(calculateBleachWtmDerived(data).blockDiceBonus, 0);
});

test('механика: Иерро уменьшает уже итоговый урон и может свести блок к нулю', () => {
  const hierro = [{ mechanicId: BLEACH_WTM_MECHANIC_IDS.hollowHierro }];
  assert.deepEqual(bleachWtmFinalizeIncomingDamage(hierro, 5), { damage: 4, reduced: 1 });
  assert.deepEqual(bleachWtmFinalizeIncomingDamage(hierro, 1), { damage: 0, reduced: 1 });
  assert.deepEqual(bleachWtmFinalizeIncomingDamage([], 5), { damage: 5, reduced: 0 });
});

test('Revancha: поглощённый блок начисляет разницу исходящего и полученного урона', () => {
  const carriers = [{ mechanicId: BLEACH_WTM_MECHANIC_IDS.chadRevancha }];
  assert.equal(bleachWtmBlockDamageAbsorbed(carriers, 8, 1), 7);
  assert.equal(bleachWtmBlockDamageAbsorbed(carriers, 8, 3), 5);
  assert.equal(bleachWtmBlockDamageAbsorbed(carriers, 8, 6), 2);
  assert.equal(bleachWtmBlockDamageAbsorbed(carriers, 8, 8), 0);
  assert.equal(bleachWtmBlockDamageAbsorbed([], 8, 1), 0);
});

test('механика: Revancha ограничена максимумом Реяцу и сбрасывается в начале встречи', () => {
  const data = createDefaultBleachWtmV4SheetData();
  data.attributes = { ...data.attributes, wits: 4 };
  data.reiryokuLevel = 0;
  data.abilities = [mechanicAbility(BLEACH_WTM_MECHANIC_IDS.chadRevancha)];
  const maxReiatsu = calculateBleachWtmDerived(data).maxReiatsu;
  data.resources.revancha = maxReiatsu + 100;
  clampBleachWtmResources(data);
  assert.equal(data.resources.revancha, maxReiatsu);

  data.abilities = [];
  clampBleachWtmResources(data);
  assert.equal(data.resources.revancha, 0);
  assert.equal(bleachWtmOnEncounterStart([{ mechanicId: BLEACH_WTM_MECHANIC_IDS.chadRevancha }]), 0);
});

test('статусы: GM и игрок переключают статусы размещённого Bleach-токена', () =>
  withStore('statuses', async (store) => {
    const sheetId = await createCharacter(store, player, 'Статусный персонаж');
    store.createAsset({ id: 'status-art', sha256: 'status-art', mimeType: 'image/png', originalName: 'status.png', size: 64, width: 32, height: 32 });
    store.updateSheet(sheetId, { portraitAssetId: 'status-art', tokenAssetId: 'status-art' });
    const placed = await executeTokenCommand(store, player, {
      type: 'sheet:token:place',
      sheetId,
      x: 100,
      y: 100,
      size: 64,
    }) as { boardTokenId: string };
    assert.ok(placed.boardTokenId);

    await executeTokenCommand(store, gm, {
      type: 'board-token:status:toggle',
      id: placed.boardTokenId,
      status: 'entangled',
    });
    await executeTokenCommand(store, player, {
      type: 'board-token:status:toggle',
      id: placed.boardTokenId,
      status: 'stunned',
    });
    let token = store.getBoardToken(placed.boardTokenId);
    assert.deepEqual(token?.statuses, ['entangled', 'stunned']);

    await executeTokenCommand(store, player, {
      type: 'board-token:status:toggle',
      id: placed.boardTokenId,
      status: 'entangled',
    });
    token = store.getBoardToken(placed.boardTokenId);
    assert.deepEqual(token?.statuses, ['stunned']);

    await executeTokenCommand(store, gm, {
      type: 'board-token:delete',
      id: placed.boardTokenId,
    });
    assert.equal(store.getBoardToken(placed.boardTokenId), undefined);
  }));

test('статусы: Отравлен, Подожжён и Повержен нарративны, сохраняются и синхронизируются', () =>
  withStore('narrative-statuses', async (store) => {
    const attackerId = await createCharacter(store, player, 'Атакующий нарративных статусов');
    const defenderId = await createCharacter(store, player, 'Защитник нарративных статусов');
    store.createAsset({ id: 'narrative-status-art', sha256: 'narrative-status-art', mimeType: 'image/png', originalName: 'narrative-status.png', size: 64, width: 32, height: 32 });
    store.updateSheet(defenderId, { portraitAssetId: 'narrative-status-art', tokenAssetId: 'narrative-status-art' });
    const attackerData = createDefaultBleachWtmV4SheetData();
    attackerData.attributes = { ...attackerData.attributes, strength: 10 };
    attackerData.skills = { ...attackerData.skills, melee: 1 };
    storeData(store, attackerId, attackerData);
    const defenderData = createDefaultBleachWtmV4SheetData();
    defenderData.attributes = { ...defenderData.attributes, agility: 5 };
    defenderData.skills = { ...defenderData.skills, hoho: 4 };
    defenderData.modifiers = { ...defenderData.modifiers, speed: 0 };
    storeData(store, defenderId, defenderData);

    const placed = await executeTokenCommand(store, player, {
      type: 'sheet:token:place',
      sheetId: defenderId,
      x: 120,
      y: 120,
      size: 64,
    }) as { boardTokenId: string };
    const expected = ['poisoned', 'burning', 'defeated'];
    for (const [identity, status] of [[gm, 'poisoned'], [player, 'burning'], [gm, 'defeated']] as const) {
      await executeTokenCommand(store, identity, {
        type: 'board-token:status:toggle',
        id: placed.boardTokenId,
        status,
      });
    }
    assert.deepEqual(store.getBoardToken(placed.boardTokenId)?.statuses, expected);
    assert.deepEqual(
      store.snapshot(gm).boardTokens.find((entry) => entry.id === placed.boardTokenId)?.statuses,
      expected,
      'GM получает новые статусы в снимке комнаты',
    );
    assert.deepEqual(
      store.snapshot(player).boardTokens.find((entry) => entry.id === placed.boardTokenId)?.statuses,
      expected,
      'игрок получает новые статусы в снимке комнаты',
    );

    const attack = bleachV4.createRoll!({
      store,
      identity: player,
      command: {
        type: 'dice:bleach',
        sheetId: attackerId,
        mode: 'components',
        selection: [
          { kind: 'attribute', key: 'strength' },
          { kind: 'skill', key: 'melee' },
        ],
        diceModifier: 0,
        rollType: 'attack',
        attackDamageModifier: 0,
      },
      activeSystem,
      randomInt: (min: number) => min,
    });
    store.saveDiceRoll(attack);
    const defenderSheet = store.getSheet(defenderId);
    assert.ok(defenderSheet);
    const dodge: SystemSheetCommandContext = {
      store,
      identity: player,
      command: {
        type: 'sheet:bleach:reaction:create',
        sheetId: defenderId,
        attackId: attack.id,
        kind: 'dodge',
        tokenId: placed.boardTokenId,
        diceModifier: 0,
        requestId: 'narrative-status-dodge',
      },
      sheet: defenderSheet,
    };
    bleachV4.executeSheetCommand!(dodge);
    const dodgeRoll = store.getDiceRoll((dodge.result as { reactionId: string }).reactionId)!;
    assert.equal(dodgeRoll.bleachReaction!.baseDiceCount, 9, 'Отравлен и Подожжён не меняют кубики уклонения');
    assert.equal(dodgeRoll.bleachReaction!.speed, 5, 'новые статусы не меняют скорость защиты');
    const accept: SystemSheetCommandContext = {
      ...dodge,
      command: { ...dodge.command, kind: 'accept', requestId: 'narrative-status-accept' },
    };
    bleachV4.executeSheetCommand!(accept);
    const acceptRoll = store.getDiceRoll((accept.result as { reactionId: string }).reactionId)!;
    assert.equal(acceptRoll.bleachReaction!.speed, 5, 'Повержен не меняет принятие атаки');

    await executeTokenCommand(store, gm, {
      type: 'board-token:status:toggle',
      id: placed.boardTokenId,
      status: 'defeated',
    });
    assert.deepEqual(
      store.getBoardToken(placed.boardTokenId)?.statuses,
      ['poisoned', 'burning'],
      'Повержен снимается через тот же механизм',
    );
  }));

test('статусы: Опутан и Ошеломлён применяются только к уклонению и принятию атаки', () =>
  withStore('status-reactions', async (store) => {
    const attackerId = await createCharacter(store, player, 'Атакующий статусы');
    const defenderId = await createCharacter(store, player, 'Защитник статусы');
    store.createAsset({ id: 'status-defender-art', sha256: 'status-defender-art', mimeType: 'image/png', originalName: 'status-defender.png', size: 64, width: 32, height: 32 });
    store.updateSheet(defenderId, { portraitAssetId: 'status-defender-art', tokenAssetId: 'status-defender-art' });
    const attackerData = createDefaultBleachWtmV4SheetData();
    attackerData.attributes = { ...attackerData.attributes, strength: 10 };
    attackerData.skills = { ...attackerData.skills, melee: 1 };
    storeData(store, attackerId, attackerData);

    const defenderData = createDefaultBleachWtmV4SheetData();
    defenderData.attributes = { ...defenderData.attributes, agility: 5 };
    defenderData.skills = { ...defenderData.skills, hoho: 4 };
    defenderData.modifiers = { ...defenderData.modifiers, speed: 0 };
    storeData(store, defenderId, defenderData);

    const placed = await executeTokenCommand(store, player, {
      type: 'sheet:token:place',
      sheetId: defenderId,
      x: 120,
      y: 120,
      size: 64,
    }) as { boardTokenId: string };
    await executeTokenCommand(store, player, {
      type: 'board-token:status:toggle',
      id: placed.boardTokenId,
      status: 'entangled',
    });
    await executeTokenCommand(store, player, {
      type: 'board-token:status:toggle',
      id: placed.boardTokenId,
      status: 'stunned',
    });

    const attack = bleachV4.createRoll!({
      store,
      identity: player,
      command: {
        type: 'dice:bleach',
        sheetId: attackerId,
        mode: 'components',
        selection: [
          { kind: 'attribute', key: 'strength' },
          { kind: 'skill', key: 'melee' },
        ],
        diceModifier: 0,
        rollType: 'attack',
        attackDamageModifier: 0,
      },
      activeSystem,
      randomInt: (min: number) => min,
    });
    store.saveDiceRoll(attack);

    const defenderSheet = store.getSheet(defenderId);
    assert.ok(defenderSheet);
    const dodge: SystemSheetCommandContext = {
      store,
      identity: player,
      command: {
        type: 'sheet:bleach:reaction:create',
        sheetId: defenderId,
        attackId: attack.id,
        kind: 'dodge',
        tokenId: placed.boardTokenId,
        diceModifier: 0,
        requestId: 'status-dodge',
      },
      sheet: defenderSheet,
    };
    bleachV4.executeSheetCommand!(dodge);
    const dodgeRoll = store.getDiceRoll((dodge.result as { reactionId: string }).reactionId)!;
    assert.equal(dodgeRoll.bleachReaction!.baseDiceCount, 7);
    assert.equal(dodgeRoll.bleachReaction!.speed, 2);

    const accept: SystemSheetCommandContext = {
      ...dodge,
      command: {
        ...dodge.command,
        kind: 'accept',
        requestId: 'status-accept',
      },
    };
    bleachV4.executeSheetCommand!(accept);
    const acceptRoll = store.getDiceRoll((accept.result as { reactionId: string }).reactionId)!;
    assert.equal(acceptRoll.bleachReaction!.speed, 2);
  }));

test('реакция: блок Чада поглощает урон до Иерро и не дублируется по requestId', () =>
  withStore('reaction', async (store) => {
    const attackerId = await createCharacter(store, player, 'Атакующий');
    const attackerData = createDefaultBleachWtmV4SheetData();
    attackerData.skills = { ...attackerData.skills, melee: 1 };
    storeData(store, attackerId, attackerData);

    const defenderId = await createCharacter(store, gm, 'Защитник');
    const defenderData = createDefaultBleachWtmV4SheetData();
    defenderData.attributes = { ...defenderData.attributes, wits: 10, resolve: 10 };
    defenderData.skills = { ...defenderData.skills, block: 60 };
    defenderData.abilities = [
      mechanicAbility(BLEACH_WTM_MECHANIC_IDS.chadRevancha, 0),
      mechanicAbility(BLEACH_WTM_MECHANIC_IDS.chadTransformedArm, 1),
    ];
    defenderData.resources.revancha = 0;
    storeData(store, defenderId, defenderData);
    const defenderSheet = store.getSheet(defenderId);
    assert.ok(defenderSheet);

    const attack = bleachV4.createRoll!({
      store,
      identity: player,
      command: {
        type: 'dice:bleach',
        sheetId: attackerId,
        mode: 'components',
        selection: [
          { kind: 'attribute', key: 'strength' },
          { kind: 'skill', key: 'melee' },
        ],
        diceModifier: 0,
        rollType: 'attack',
        attackDamageModifier: 0,
      },
      activeSystem,
      randomInt: (min: number) => min,
    });
    store.saveDiceRoll(attack);

    const context: SystemSheetCommandContext = {
      store,
      identity: gm,
      command: {
        type: 'sheet:bleach:reaction:create',
        sheetId: defenderId,
        attackId: attack.id,
        kind: 'block',
        diceModifier: 0,
        requestId: 'v4-block-1',
      },
      sheet: defenderSheet,
    };
    bleachV4.executeSheetCommand!(context);
    const reactionId = (context.result as { reactionId: string }).reactionId;
    const reaction = store.getDiceRoll(reactionId)!.bleachReaction!;
    const derived = calculateBleachWtmDerived(parseBleachWtmV4SheetData(defenderSheet.systemData));
    assert.equal(reaction.weaponDamage, derived.blockWeaponDamage);
    assert.equal(reaction.rawIncomingDamage, 1);
    assert.equal(reaction.incomingDamage, 1);
    assert.equal(reaction.revanchaGained, 0);
    assert.equal(reaction.hierroReduced, 0);
    assert.equal(dataOf(store, defenderId).resources.revancha, 0);

    // The same requestId returns the existing reaction without a second charge.
    const repeated: SystemSheetCommandContext = {
      ...context,
      command: { ...context.command },
    };
    bleachV4.executeSheetCommand!(repeated);
    assert.equal((repeated.result as { reactionId: string }).reactionId, reactionId);
    assert.equal(dataOf(store, defenderId).resources.revancha, 0);
  }));

test('реакция: Иерро NPC сводит минимальный блок 1 к 0', () =>
  withStore('hierro', async (store) => {
    const attackerId = await createCharacter(store, player, 'Атакующий');
    const attackerData = createDefaultBleachWtmV4SheetData();
    attackerData.skills = { ...attackerData.skills, melee: 1 };
    storeData(store, attackerId, attackerData);

    const token = await createToken(store, 'Hollow');
    const defenderData = createDefaultBleachWtmV4SheetData();
    defenderData.skills = { ...defenderData.skills, block: 60 };
    defenderData.abilities = [mechanicAbility(BLEACH_WTM_MECHANIC_IDS.hollowHierro)];
    storeData(store, token.sheetId, defenderData);
    const defenderSheet = store.getSheet(token.sheetId);
    assert.ok(defenderSheet);

    const attack = bleachV4.createRoll!({
      store,
      identity: player,
      command: {
        type: 'dice:bleach',
        sheetId: attackerId,
        mode: 'components',
        selection: [
          { kind: 'attribute', key: 'strength' },
          { kind: 'skill', key: 'melee' },
        ],
        diceModifier: 0,
        rollType: 'attack',
        attackDamageModifier: 0,
      },
      activeSystem,
      randomInt: (min: number) => min,
    });
    store.saveDiceRoll(attack);

    const context: SystemSheetCommandContext = {
      store,
      identity: gm,
      command: {
        type: 'sheet:bleach:reaction:create',
        sheetId: token.sheetId,
        attackId: attack.id,
        kind: 'block',
        diceModifier: 0,
        requestId: 'v4-hierro-1',
      },
      sheet: defenderSheet,
    };
    bleachV4.executeSheetCommand!(context);
    const reactionId = (context.result as { reactionId: string }).reactionId;
    const reaction = store.getDiceRoll(reactionId)!.bleachReaction!;
    assert.equal(reaction.rawIncomingDamage, 1);
    assert.equal(reaction.incomingDamage, 0);
    assert.equal(reaction.hierroReduced, 1);
    assert.equal(reaction.revanchaGained, 0);
  }));

/* ---------- Encounter reset ---------- */

test('Revancha: сбрасывается только генерацией инициативы, один раз на лист', () =>
  withStore('encounter', async (store) => {
    const data = createDefaultBleachWtmV4SheetData();
    data.abilities = [mechanicAbility(BLEACH_WTM_MECHANIC_IDS.chadRevancha)];
    data.resources.revancha = 5;
    const sheetId = 'chad-encounter';
    store.createSheet({
      id: sheetId,
      creatorId: player.participantId,
      creatorName: player.name,
      assignedPlayerId: player.participantId,
      assignedPlayerName: player.name,
      systemId: 'bleach-wtm',
      systemVersion: '1.3.0',
      schemaVersion: 4,
      characterName: 'Чад',
      portraitAssetId: null,
      characteristics: { might: 0, insight: 0, glory: 0, will: 0 },
      fate: 0,
      systemData: data,
    });
    const unplacedId = 'chad-unplaced';
    const unplaced = { ...data, resources: { ...data.resources, revancha: 4 } };
    store.createSheet({
      id: unplacedId,
      creatorId: player.participantId,
      creatorName: player.name,
      assignedPlayerId: player.participantId,
      assignedPlayerName: player.name,
      systemId: 'bleach-wtm',
      systemVersion: '1.3.0',
      schemaVersion: 4,
      characterName: 'Неразмещённый',
      portraitAssetId: null,
      characteristics: { might: 0, insight: 0, glory: 0, will: 0 },
      fate: 0,
      systemData: unplaced,
    });
    place(store, 'place-chad-1', sheetId);
    place(store, 'place-chad-2', sheetId);

    await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });
    assert.equal(dataOf(store, sheetId).resources.revancha, 0);
    assert.equal(dataOf(store, unplacedId).resources.revancha, 4, 'неразмещённый лист не трогается');

    // Panel reads, reorder and round end must not reset the counter.
    const three = dataOf(store, sheetId);
    three.resources.revancha = 3;
    storeData(store, sheetId, three);
    const order = store.getInitiative().entries.map((entry) => entry.id).reverse();
    await executeInitiativeCommand(store, gm, { type: 'initiative:reorder', order });
    assert.equal(dataOf(store, sheetId).resources.revancha, 3);
    store.snapshot(gm);
    assert.equal(dataOf(store, sheetId).resources.revancha, 3);
    await executeInitiativeCommand(store, gm, { type: 'initiative:end-round' });
    assert.equal(dataOf(store, sheetId).resources.revancha, 3);
  }));

/* ---------- Migration and visibility ---------- */

test('миграция: схема 3 сохраняет способности, изображения, эффекты и ресурсы', () => {
  const v3: BleachWtmV3SheetData = createDefaultBleachWtmV3SheetData();
  v3.reiryokuLevel = 2;
  v3.abilities = [{ id: 'legacy-ability', name: 'Старый приём', description: 'Описание', imageAssetId: null }];
  v3.effects = [{ id: 'legacy-effect', name: 'Эффект', description: 'Текст', source: 'Источник' }];
  v3.experienceExpenses = [{ id: 'legacy-expense', name: 'Опыт', description: '', amount: 4 }];
  v3.images = [{ id: 'legacy-image', assetId: 'legacy-art' }];
  v3.resources = { hp: 12, reiatsu: 9 };

  const v4 = migrateBleachWtmToV4(v3, null, null);
  assert.equal(v4.schemaVersion, 4);
  assert.deepEqual(v4.images, v3.images);
  assert.equal(v4.abilities[0]?.id, 'legacy-ability');
  assert.equal(v4.abilities[0]?.name, 'Старый приём');
  assert.equal(v4.abilities[0]?.catalogPresetId, null);
  assert.equal(v4.abilities[0]?.tier, null);
  assert.equal(v4.abilities[0]?.mechanicId, null);
  assert.equal(v4.effects[0]?.name, 'Эффект');
  assert.equal(v4.experienceExpenses[0]?.amount, 4);
  assert.equal(v4.resources.hp, 12);
  assert.equal(v4.resources.reiatsu, 9);
  assert.equal(v4.resources.revancha, 0);

  // Unknown mechanic ids and invalid tiers are dropped on parse.
  const parsed = parseBleachWtmV4SheetData({
    ...v4,
    abilities: [
      { ...v4.abilities[0], mechanicId: BLEACH_WTM_MECHANIC_IDS.chadRevancha, tier: 4 },
      { ...v4.abilities[0], id: 'bad-ability', mechanicId: 'not_registered', tier: 9 },
    ],
  });
  assert.equal(parsed.abilities[0]?.mechanicId, BLEACH_WTM_MECHANIC_IDS.chadRevancha);
  assert.equal(parsed.abilities[0]?.tier, 4);
  assert.equal(parsed.abilities[1]?.mechanicId, null);
  assert.equal(parsed.abilities[1]?.tier, null);
});

test('видимость: игрок получает ограниченную проекцию NPC-листа схемы 4', () =>
  withStore('visibility', async (store) => {
    const token = await createToken(store, 'Hollow');
    const full = createDefaultBleachWtmV4SheetData();
    full.abilities = [mechanicAbility(BLEACH_WTM_MECHANIC_IDS.hollowHierro)];
    full.effects = [{ id: 'secret-effect', name: 'Скрыто', description: 'Текст', source: 'NPC' }];
    full.resources.revancha = 7;
    storeData(store, token.sheetId, full);
    place(store, 'place-hollow', token.sheetId);

    const gmSheet = store.getSheetFor(token.sheetId, gm);
    assert.ok(gmSheet);
    assert.equal(parseBleachWtmV4SheetData(gmSheet.systemData).abilities.length, 1);

    const playerSheet = store.getSheetFor(token.sheetId, player);
    assert.ok(playerSheet);
    const projected = parseBleachWtmV4SheetData(playerSheet.systemData);
    assert.equal(projected.viewer?.restricted, true);
    assert.deepEqual(projected.abilities, []);
    assert.deepEqual(projected.effects, []);
    assert.deepEqual(projected.images, []);
    assert.equal(projected.resources.revancha, 0);
    assert.equal(projected.viewer?.maxHp, calculateBleachWtmDerived(full).maxHp);

    assert.ok(!catalogFor(store, player).entries.some((entry) => entry.scope === 'npc'));
  }));

test('Квинси: сиды сохраняют три техники с теми же mechanicId и тегами', () =>
  withStore('quincy-catalog-seed', async (store) => {
    catalogFor(store, gm);
    store.db.prepare(`UPDATE bleach_catalog_entries SET ability_type = 'igromekhan'
      WHERE mechanic_id IN (?, ?, ?, ?)`).run(
      BLEACH_WTM_MECHANIC_IDS.ishidaAimShot,
      BLEACH_WTM_MECHANIC_IDS.ishidaDurchschlag,
      BLEACH_WTM_MECHANIC_IDS.ishidaLongShot,
      BLEACH_WTM_MECHANIC_IDS.ishidaQuincyCombatStyle,
    );
    store.db.prepare(`UPDATE bleach_catalog_meta SET value = '3' WHERE key = 'seed_version'`).run();
    ensureBleachCatalogSeeded(store.db);
    const expected = [
      [BLEACH_WTM_MECHANIC_IDS.ishidaAimShot, 'Прицельный выстрел'],
      [BLEACH_WTM_MECHANIC_IDS.ishidaDurchschlag, 'Durchschlag'],
      [BLEACH_WTM_MECHANIC_IDS.ishidaLongShot, 'Дальний выстрел'],
    ] as const;
    for (const [mechanicId, name] of expected) {
      const matches = catalogFor(store, gm).entries.filter((entry) => entry.mechanicId === mechanicId);
      assert.equal(matches.length, 1, `${name} обновлена на месте, без дубликата`);
      assert.equal(matches[0]!.name, name);
      assert.ok(matches[0]!.mechanicId, 'механика определяется программным mechanicId');
      const legacyType = store.db.prepare('SELECT ability_type FROM bleach_catalog_entries WHERE id = ?')
        .get(matches[0]!.id) as { ability_type: string | null };
      assert.equal(legacyType.ability_type, null, 'обновление seed удаляет устаревшую пользовательскую классификацию');
      assert.ok(matches[0]!.tags?.includes('Прием Квинси'));
      assert.ok(matches[0]!.reiatsuCostNote);
    }
  }));

test('Квинси: фильтр и общий резолвер эффектов ограничивают техники листом и не складывают повторный выбор', () => {
  const base = createDefaultBleachWtmV4SheetData();
  base.abilities = [
    {
      ...mechanicAbility(BLEACH_WTM_MECHANIC_IDS.ishidaQuincyCombatStyle, 0),
      tags: [],
    },
    {
      ...mechanicAbility(BLEACH_WTM_MECHANIC_IDS.ishidaAimShot, 1),
      id: 'aim-shot',
      name: 'Прицельный выстрел',
      tags: ['Прием Квинси'],
      reiatsuCostNote: 'x',
    },
    {
      ...mechanicAbility(BLEACH_WTM_MECHANIC_IDS.ishidaDurchschlag, 2),
      id: 'durchschlag',
      name: 'Durchschlag',
      tags: ['Прием Квинси'],
    },
    {
      ...mechanicAbility(BLEACH_WTM_MECHANIC_IDS.ishidaLongShot, 3),
      id: 'long-shot',
      tags: ['Прием Квинси'],
    },
    {
      id: 'manual-pretender',
      name: 'Самодельная метка',
      description: '',
      imageAssetId: null,
      catalogPresetId: null,
      tier: null,
      orderIndex: 4,
      mechanicId: null,
      tags: ['Прием Квинси'],
    },
  ];
  const available = bleachWtmQuincyTechniques(base.abilities);
  assert.deepEqual(available.map((entry) => entry.id), ['aim-shot', 'durchschlag', 'long-shot']);
  const effects = bleachWtmResolveQuincyEffects(base.abilities, ['aim-shot', 'aim-shot', 'durchschlag']);
  assert.equal(effects.diceBonus, 2);
  assert.equal(effects.unblockable, true);
  assert.equal(effects.appliedTechniqueIds.filter((id) => id === 'aim-shot').length, 1);

  const legacy = parseBleachWtmV4SheetData({
    ...base,
    abilities: [{
      id: 'legacy', name: 'Старая способность', description: '', imageAssetId: null,
      tags: ['Игромехан', 'Прием Квинси'],
    }],
  });
  assert.deepEqual(legacy.abilities[0]?.tags, ['Прием Квинси']);
  assert.equal(legacy.abilities[0]?.mechanicId, null);
  assert.deepEqual(bleachWtmQuincyTechniques(legacy.abilities), []);
});

test('Квинси: обычные и preset-атаки применяют техники один раз; Durchschlag блокирует только этот бросок', () =>
  withStore('quincy-rolls', async (store) => {
    const attackerId = await createCharacter(store, player, 'Исида');
    const defenderId = await createCharacter(store, player, 'Цель атаки');
    const data = createDefaultBleachWtmV4SheetData();
    data.attributes = { ...data.attributes, strength: 3 };
    data.skills = { ...data.skills, melee: 1 };
    data.resources.reiatsu = 17;
    data.abilities = [
      {
        ...mechanicAbility(BLEACH_WTM_MECHANIC_IDS.ishidaQuincyCombatStyle, 0),
        tags: [], name: 'Стиль боя Квинси',
      },
      {
        ...mechanicAbility(BLEACH_WTM_MECHANIC_IDS.ishidaAimShot, 1),
        id: 'aim-shot', tags: ['Прием Квинси'], name: 'Прицельный выстрел', reiatsuCostNote: '4',
      },
      {
        ...mechanicAbility(BLEACH_WTM_MECHANIC_IDS.ishidaDurchschlag, 2),
        id: 'durchschlag', tags: ['Прием Квинси'], name: 'Durchschlag',
      },
      {
        ...mechanicAbility(BLEACH_WTM_MECHANIC_IDS.ishidaLongShot, 3),
        id: 'long-shot', tags: ['Прием Квинси'], name: 'Дальний выстрел',
      },
    ];
    storeData(store, attackerId, data);
    const reiatsuBeforeAttack = dataOf(store, attackerId).resources.reiatsu;

    const createAttack = (extra: Record<string, unknown> = {}) => {
      const command: Record<string, unknown> = {
        type: 'dice:bleach',
        sheetId: attackerId,
        mode: 'components',
        selection: [
          { kind: 'attribute', key: 'strength' },
          { kind: 'skill', key: 'melee' },
        ],
        diceModifier: 0,
        rollType: 'attack',
        attackDamageModifier: 0,
        ...extra,
      };
      if (typeof extra.presetId === 'string') {
        delete command.mode;
        delete command.selection;
        delete command.rollType;
        delete command.diceModifier;
        delete command.attackDamageModifier;
      }
      return bleachV4.createRoll!({
        store,
        identity: player,
        command,
        activeSystem,
        randomInt: (min: number) => min,
      });
    };

    const ordinary = createAttack();
    const quincy = createAttack({ quincyTechniqueIds: ['aim-shot', 'aim-shot', 'durchschlag', 'long-shot'] });
    assert.equal(quincy.bleachRoll?.diceCount, ordinary.bleachRoll!.diceCount + 2);
    assert.deepEqual(quincy.bleachAttack?.quincyTechniqueIds, ['aim-shot', 'durchschlag', 'long-shot']);
    assert.equal(quincy.bleachAttack?.quincyDiceBonus, 2);
    assert.equal(quincy.bleachAttack?.unblockable, true);
    assert.equal(quincy.bleachAttack?.rangeBonus, 1);
    assert.equal(dataOf(store, attackerId).resources.reiatsu, reiatsuBeforeAttack, 'информационная стоимость способности не списывает Реяцу');

    data.presets = [{
      id: 'ishida-attack-preset',
      name: 'Выстрел Исиды',
      abilityIds: ['aim-shot'],
      abilityId: 'aim-shot',
      mode: 'components',
      selection: [{ kind: 'attribute', key: 'strength' }, { kind: 'skill', key: 'melee' }],
      rollType: 'attack',
      options: defaultBleachWtmRollPresetOptions(),
      reiatsuCost: 0,
      orderIndex: 0,
    }];
    storeData(store, attackerId, data);
    const presetAttack = createAttack({
      presetId: 'ishida-attack-preset',
      quincyTechniqueIds: ['aim-shot', 'durchschlag', 'long-shot'],
    });
    assert.deepEqual(presetAttack.bleachAttack?.quincyTechniqueIds, ['aim-shot', 'durchschlag', 'long-shot']);
    assert.equal(presetAttack.bleachAttack?.quincyDiceBonus, 2, 'связанная способность и выбор меню не применяются повторно');

    store.saveDiceRoll(quincy);
    await assert.rejects(() => executeSheetCommand(store, player, {
      type: 'sheet:bleach:reaction:create',
      sheetId: defenderId,
      attackId: quincy.id,
      kind: 'block',
    }), /нельзя заблокировать/i);

    store.saveDiceRoll(ordinary);
    const reaction = await executeSheetCommand(store, player, {
      type: 'sheet:bleach:reaction:create',
      sheetId: defenderId,
      attackId: ordinary.id,
      kind: 'block',
    }) as { reactionId: string };
    assert.ok(store.getDiceRoll(reaction.reactionId)?.bleachReaction, 'следующая обычная атака снова допускает блок');
  }));

test('кадрирование: сохранение метаданных, совместимость со старыми изображениями и сохранение при переключении галереи', () =>
  withStore('image-crop', async (store) => {
    const sheetId = await createCharacter(store, player, 'Ichigo');
    store.createAsset({ id: 'art-a', sha256: 'sha-art-a', mimeType: 'image/png', originalName: 'art-a.png', size: 64, width: 32, height: 32 });
    store.createAsset({ id: 'art-b', sha256: 'sha-art-b', mimeType: 'image/png', originalName: 'art-b.png', size: 64, width: 32, height: 32 });
    store.recordAssetUploader('art-a', player.participantId);
    store.recordAssetUploader('art-b', player.participantId);
    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:images:set',
      sheetId,
      assetIds: ['art-a', 'art-b'],
      selectedAssetId: 'art-a',
    });
    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:image:crop',
      sheetId,
      assetId: 'art-a',
      crop: { x: 0.25, y: 0.75, zoom: 1.8 },
    });
    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:images:set',
      sheetId,
      assetIds: ['art-a', 'art-b'],
      selectedAssetId: 'art-b',
    });
    const saved = parseBleachWtmV4SheetData(store.getSheet(sheetId)!.systemData);
    assert.deepEqual(saved.images.find((entry) => entry.assetId === 'art-a')?.crop, { x: 0.25, y: 0.75, zoom: 1.8 });
    assert.equal(saved.images.find((entry) => entry.assetId === 'art-b')?.crop, undefined);
  }));

test('переименование: игрок переименовывает свой назначенный лист, но не чужой', () =>
  withStore('player-rename', async (store) => {
    const secondPlayer: Identity = { participantId: 'player-2', name: 'Rukia', role: 'player' };
    const ownId = await createCharacter(store, player, 'Ичиго');
    const otherId = await createCharacter(store, secondPlayer, 'Рукия');
    await executeSheetCommand(store, player, {
      type: 'sheet:update',
      id: ownId,
      changes: { characterName: 'Куросаки Ичиго' },
    });
    assert.equal(store.getSheet(ownId)?.characterName, 'Куросаки Ичиго');
    await assert.rejects(() => executeSheetCommand(store, player, {
      type: 'sheet:update',
      id: otherId,
      changes: { characterName: 'Взлом' },
    }), /назначенный вам лист/i);
  }));

test('сортировка способностей: reorder сохраняет порядок и folderId, отклоняет неполные списки', () =>
  withStore('ability-reorder', async (store) => {
    const sheetId = await createCharacter(store, player, 'Ishida');
    const fRes = await executeSheetCommand(store, player, { type: 'sheet:bleach:ability-folder:create', sheetId, name: 'Папка 1' }) as { id: string };
    const a1 = await executeSheetCommand(store, player, { type: 'sheet:bleach:ability:create', sheetId, name: 'Первая', description: '', imageAssetId: null }) as { id: string };
    const a2 = await executeSheetCommand(store, player, { type: 'sheet:bleach:ability:create', sheetId, name: 'Вторая', description: '', imageAssetId: null, folderId: fRes.id }) as { id: string };
    const a3 = await executeSheetCommand(store, player, { type: 'sheet:bleach:ability:create', sheetId, name: 'Третья', description: '', imageAssetId: null, folderId: fRes.id }) as { id: string };

    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:ability:reorder',
      sheetId,
      orderedIds: [a1.id, a3.id, a2.id],
    });
    const reordered = parseBleachWtmV4SheetData(store.getSheet(sheetId)!.systemData);
    assert.deepEqual(reordered.abilities.map((entry) => entry.id), [a1.id, a3.id, a2.id]);
    assert.equal(reordered.abilities.find((entry) => entry.id === a3.id)?.folderId, fRes.id);

    await assert.rejects(() => executeSheetCommand(store, player, {
      type: 'sheet:bleach:ability:reorder',
      sheetId,
      orderedIds: [a1.id, a3.id],
    }), /неполный/i);
  }));

test('калькулятор: фиксированный урон создаёт атаку с 0 кубиков, без уклонения, с блоком и полным принятием', () =>
  withStore('fixed-damage-attack', async (store) => {
    const secondPlayer: Identity = { participantId: 'player-2', name: 'Orihime', role: 'player' };
    const defenderOneId = await createCharacter(store, player, 'Chad');
    const defenderTwoId = await createCharacter(store, secondPlayer, 'Orihime');
    const d1 = createDefaultBleachWtmV4SheetData();
    d1.attributes.strength = 4;
    d1.skills.block = 2;
    storeData(store, defenderOneId, d1);
    const d2 = createDefaultBleachWtmV4SheetData();
    d2.attributes.agility = 5;
    storeData(store, defenderTwoId, d2);

    const activeSystem = {
      id: 'bleach-wtm',
      version: '1.3.0',
      name: 'Bleach',
      fixed: true,
      sheetSchemaVersion: 4,
      capabilities: { battleMap: true, tokens: true },
    };
    const attack = bleachV4.createRoll!({
      store,
      identity: gm,
      activeSystem,
      command: { type: 'dice:bleach', mode: 'fixed-damage', damage: 10 },
      randomInt: () => 6,
    });
    store.saveDiceRoll(attack);
    assert.equal(attack.bleachAttack?.diceCount, 0);
    assert.equal(attack.bleachAttack?.successes, 0);
    assert.equal(attack.bleachAttack?.weaponDamage, 10);
    assert.equal(attack.bleachAttack?.undodgeable, true);
    assert.equal(attack.bleachAttack?.fixedDamage, true);

    await assert.rejects(() => executeSheetCommand(store, player, {
      type: 'sheet:bleach:reaction:create',
      sheetId: defenderOneId,
      attackId: attack.id,
      kind: 'dodge',
    }), /нельзя уклониться/i);

    const blockResult = await executeSheetCommand(store, player, {
      type: 'sheet:bleach:reaction:create',
      sheetId: defenderOneId,
      attackId: attack.id,
      kind: 'block',
    }) as { reactionId: string; incomingDamage: number };
    const blockEntry = store.getDiceRoll(blockResult.reactionId)!;
    assert.equal(blockEntry.bleachReaction?.attackSuccesses, 0);
    assert.equal(blockEntry.bleachReaction?.attackWeaponDamage, 10);
    assert.ok(blockResult.incomingDamage >= 1);

    await assert.rejects(() => executeSheetCommand(store, player, {
      type: 'sheet:bleach:reaction:create',
      sheetId: defenderOneId,
      attackId: attack.id,
      kind: 'accept',
    }), /уже выполнена/i);

    const acceptResult = await executeSheetCommand(store, secondPlayer, {
      type: 'sheet:bleach:reaction:create',
      sheetId: defenderTwoId,
      attackId: attack.id,
      kind: 'accept',
    }) as { reactionId: string; incomingDamage: number };
    assert.equal(acceptResult.incomingDamage, 10, 'принятие наносит полный фиксированный урон без вычитания скорости');
  }));

test('пользовательские счётчики: CRUD для игрока и NPC, списание через пресет без частичного списания', () =>
  withStore('custom-counters', async (store) => {
    const sheetId = await createCharacter(store, player, 'Ishida');
    const npc = await createToken(store, 'Arrancar');
    const created = await executeSheetCommand(store, player, {
      type: 'sheet:bleach:custom-counter:create',
      sheetId,
      name: 'Печати',
      current: 5,
      max: 5,
    }) as { id: string };
    await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:custom-counter:create',
      sheetId: npc.sheetId,
      name: 'Заряды',
      current: 3,
      max: null,
    });
    assert.equal(dataOf(store, npc.sheetId).customCounters?.length, 1);

    const d = dataOf(store, sheetId);
    d.resources.reiatsu = 10;
    d.attributes.strength = 3;
    d.skills.melee = 2;
    storeData(store, sheetId, d);

    const preset = await executeSheetCommand(store, player, {
      type: 'sheet:bleach:preset:create',
      name: 'Техника с печатью',
      selection: [{ kind: 'attribute', key: 'strength' }, { kind: 'skill', key: 'melee' }],
      rollType: 'check',
      reiatsuCost: 2,
      customCounterCosts: [{ counterId: created.id, amount: 4 }],
    }) as { id: string };

    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:custom-counter:update',
      sheetId,
      id: created.id,
      name: 'Печати Квинси',
    });

    const roll = bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem: {
        id: 'bleach-wtm',
        version: '1.3.0',
        name: 'Bleach',
        fixed: true,
        sheetSchemaVersion: 4,
        capabilities: { battleMap: true, tokens: true },
      },
      command: { type: 'dice:bleach', sheetId, presetId: preset.id },
      randomInt: () => 6,
    });
    store.saveDiceRoll(roll);
    assert.equal(dataOf(store, sheetId).customCounters?.[0]?.current, 1);
    assert.equal(dataOf(store, sheetId).resources.reiatsu, 8);

    assert.throws(() => bleachV4.createRoll!({
      store,
      identity: player,
      activeSystem: {
        id: 'bleach-wtm',
        version: '1.3.0',
        name: 'Bleach',
        fixed: true,
        sheetSchemaVersion: 4,
        capabilities: { battleMap: true, tokens: true },
      },
      command: { type: 'dice:bleach', sheetId, presetId: preset.id },
      randomInt: () => 6,
    }), /Недостаточно «Печати Квинси»/);
    assert.equal(dataOf(store, sheetId).resources.reiatsu, 8, 'при нехватке счётчика Реяцу тоже не списывается');

    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:custom-counter:delete',
      sheetId,
      id: created.id,
    });
    assert.equal(dataOf(store, sheetId).customCounters?.length, 0);
    assert.equal(dataOf(store, sheetId).presets?.[0]?.customCounterCosts, undefined);
  }));

test('Природа Квинси: восстановление Реяцу по Контролю Реяцу и отправка ссылки в чат', () =>
  withStore('quincy-nature', async (store) => {
    const entry = catalogFor(store, gm).entries.find((item) => item.mechanicId === BLEACH_WTM_MECHANIC_IDS.ishidaQuincyNature);
    assert.ok(entry);
    assert.equal(entry.name, 'Природа Квинси');
    assert.equal(entry.tier, 0);

    const sheetId = await createCharacter(store, player, 'Исида');
    await executeSheetCommand(store, player, {
      type: 'sheet:bleach:catalog:add',
      sheetId,
      entries: [{ presetId: entry.id }],
    });
    const d = dataOf(store, sheetId);
    d.attributes.intelligence = 4;
    d.reiryokuLevel = 2;
    d.skills.reiatsuControl = 4;
    d.resources.reiatsu = 14; // max = 5 + (2 + 4) * 2 = 17
    storeData(store, sheetId, d);

    const res1 = await executeSheetCommand(store, player, {
      type: 'sheet:bleach:quincy-nature:absorb',
      sheetId,
    }) as { restored: number; reiatsu: number; maxReiatsu: number };
    assert.equal(res1.restored, 3);
    assert.equal(res1.reiatsu, 17);
    assert.equal(store.getDiceRolls().at(-1)?.reference?.abilityName, 'Природа Квинси');

    const res2 = await executeSheetCommand(store, player, {
      type: 'sheet:bleach:quincy-nature:absorb',
      sheetId,
    }) as { restored: number; reiatsu: number };
    assert.equal(res2.restored, 0);
    assert.equal(res2.reiatsu, 17);
  }));

test('саундборд: автоматический пример Awkward Moment и удаление трека', () =>
  withStore('soundboard', (store) => {
    const tracks = store.getSoundboardTracks();
    assert.ok(tracks.some((track) => track.name === 'Awkward Moment'));
    const created = store.createSoundboardTrack({
      id: 'track-custom',
      name: 'Custom Sound',
      fileId: 'sb-custom.mp3',
      mimeType: 'audio/mpeg',
      size: 128,
    });
    assert.equal(store.getSoundboardTrack(created.id)?.name, 'Custom Sound');
    store.deleteSoundboardTrack(created.id);
    assert.equal(store.getSoundboardTrack(created.id), undefined);
  }));

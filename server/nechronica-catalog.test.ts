import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { findSystemMetadata } from '../src/modules/manifest.js';
import { parseNechronicaSheetData, type NechronicaSheetData } from '../src/modules/system/nechronica/schema.js';
import type { CharacterSheet } from '../src/shared/board.js';
import type { NechronicaCatalog, NechronicaCatalogAddResult } from '../src/shared/nechronica-catalog.js';
import {
  executeNechronicaCatalogCommand,
  getNechronicaCatalogFor,
} from './nechronica-catalog.js';
import { executeSheetCommand } from './sheets.js';
import { RoomStore, type Identity } from './store.js';
import { loadSystemServer } from './system-registry.js';

const gm: Identity = { participantId: 'gm-1', name: 'Keeper', role: 'gm' };
const player: Identity = { participantId: 'player-1', name: 'Ari', role: 'player' };

function withStore(label: string, run: (store: RoomStore) => void | Promise<void>): Promise<void> {
  return (async () => {
    const dataDir = mkdtempSync(join(tmpdir(), `tabletop-nechronica-catalog-${label}-`));
    const store = new RoomStore(dataDir, 'Campaign');
    try {
      store.initializeSystem('nechronica', '1.3.0');
      await run(store);
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  })();
}

async function createSheet(store: RoomStore, identity: Identity, characterName = 'Doll'): Promise<CharacterSheet> {
  const before = new Set(store.getSheets().map((sheet) => sheet.id));
  await executeSheetCommand(store, identity, { type: 'sheet:create', characterName });
  const created = store.getSheets().find((sheet) => !before.has(sheet.id));
  assert.ok(created, 'sheet:create must persist a sheet');
  return created;
}

async function createTokenSheet(store: RoomStore, characterName = 'NPC'): Promise<CharacterSheet> {
  const module = await loadSystemServer('nechronica', '1.3.0');
  const defaults = module.sheetDefaults();
  const id = 'catalog-token-sheet';
  store.createSheet({
    id,
    creatorId: gm.participantId,
    creatorName: gm.name,
    assignedPlayerId: null,
    assignedPlayerName: null,
    systemId: 'nechronica',
    systemVersion: '1.3.0',
    schemaVersion: findSystemMetadata('nechronica', '1.3.0')?.sheetSchemaVersion ?? 3,
    characterName,
    portraitAssetId: null,
    characteristics: defaults.characteristics,
    fate: defaults.fate,
    systemData: defaults.systemData,
    kind: 'token',
  });
  const sheet = store.getSheet(id);
  assert.ok(sheet, 'token sheet must exist');
  return sheet;
}

function dataOf(store: RoomStore, sheetId: string): NechronicaSheetData {
  const sheet = store.getSheet(sheetId);
  assert.ok(sheet, 'sheet must exist');
  return parseNechronicaSheetData(sheet.systemData);
}

function catalogFor(store: RoomStore, identity: Identity): NechronicaCatalog {
  const catalog = getNechronicaCatalogFor(store, identity);
  assert.ok(catalog, 'Ne chronica catalog must be present');
  return catalog;
}

async function add(store: RoomStore, identity: Identity, sheetId: string, entries: unknown[]): Promise<NechronicaCatalogAddResult> {
  const result = await executeSheetCommand(store, identity, {
    type: 'sheet:nechronica:catalog:add', sheetId, entries,
  });
  return result as NechronicaCatalogAddResult;
}

function management(store: RoomStore, command: Record<string, unknown>): Record<string, unknown> {
  return executeNechronicaCatalogCommand(store, gm, command) as Record<string, unknown>;
}

function enableAllPlayerPermissions(store: RoomStore): void {
  management(store, {
    type: 'catalog:settings:update',
    changes: {
      allowSpecialAbilities: true,
      allowDodAbilities: true,
      allowDodArmaments: true,
      allowDodMutations: true,
      allowDodEnhancements: true,
    },
  });
}

function createAsset(store: RoomStore, id: string): void {
  store.createAsset({
    id, sha256: `hash-${id}`, mimeType: 'image/png', originalName: `${id}.png`,
    size: 4, width: 10, height: 10,
  });
}

test('catalog seeds placeholder groups, abilities and body presets exactly once', () =>
  withStore('seed', async (store) => {
    const catalog = catalogFor(store, gm);
    assert.equal(catalog.groups.filter((group) => group.scope === 'player').length, 4);
    assert.equal(catalog.groups.filter((group) => group.scope === 'npc').length, 4);
    assert.equal(catalog.abilities.length, 8);
    assert.deepEqual(
      [...new Set(catalog.abilities.filter((ability) => ability.scope === 'player').map((ability) => ability.type))].sort(),
      ['dod', 'hidden', 'ordinary', 'special'],
    );
    assert.equal(catalog.bodyPresets.filter((preset) => preset.category === 'basic').length, 8);
    for (const category of ['armaments', 'mutations', 'enhancements'] as const) {
      assert.equal(catalog.bodyPresets.filter((preset) => preset.category === category).length, 18);
    }
    for (const entry of [...catalog.groups, ...catalog.abilities, ...catalog.bodyPresets]) {
      assert.match(entry.name, /Тестов/);
    }
    assert.ok(catalog.settings, 'GM receives settings');

    management(store, { type: 'catalog:ability:delete', id: 'ncat-p-pos-1-a' });
    const afterDelete = catalogFor(store, gm);
    assert.equal(afterDelete.abilities.some((ability) => ability.id === 'ncat-p-pos-1-a'), false, 'deleted seed is never restored');
  }));

test('players never receive NPC, hidden or disabled preset data', () =>
  withStore('filter', async (store) => {
    const initial = catalogFor(store, player);
    assert.equal(initial.settings, undefined);
    assert.ok(initial.groups.every((group) => group.scope === 'player'));
    assert.ok(initial.abilities.every((ability) => ability.scope === 'player' && ability.type === 'ordinary'));
    assert.ok(initial.bodyPresets.every((preset) => preset.category === 'basic' || (preset.scope === 'player' && preset.type === 'ordinary')));
    assert.equal(initial.bodyPresets.some((preset) => preset.scope === 'npc'), false);

    enableAllPlayerPermissions(store);
    const permitted = catalogFor(store, player);
    assert.ok(permitted.abilities.some((ability) => ability.type === 'special'));
    assert.ok(permitted.abilities.some((ability) => ability.type === 'dod'));
    assert.equal(permitted.abilities.some((ability) => ability.type === 'hidden'), false);
    assert.equal(permitted.abilities.some((ability) => ability.scope === 'npc'), false);
    assert.ok(permitted.bodyPresets.some((preset) => preset.category === 'armaments' && preset.type === 'dod'));
    assert.equal(permitted.bodyPresets.some((preset) => preset.scope === 'npc' || preset.type === 'hidden'), false);
  }));

test('catalog management is GM-only and group deletion never cascades', () =>
  withStore('manage', async (store) => {
    assert.throws(() => executeNechronicaCatalogCommand(store, player, { type: 'catalog:group:create', scope: 'player', kind: 'position', name: 'Запрет' }), /только ведущий/);

    const created = management(store, { type: 'catalog:group:create', scope: 'player', kind: 'position', name: 'Тестовая новая группа' });
    const groupId = created.id as string;
    management(store, { type: 'catalog:group:rename', id: groupId, name: 'Тестовая переименованная группа' });
    assert.equal(catalogFor(store, gm).groups.find((group) => group.id === groupId)?.name, 'Тестовая переименованная группа');

    const ability = management(store, {
      type: 'catalog:ability:create', groupId, catalogType: 'ordinary', item: { name: 'Тестовая способность группы' },
    });
    assert.throws(() => management(store, { type: 'catalog:group:delete', id: groupId }), /Сначала удалите/);

    management(store, { type: 'catalog:ability:delete', id: ability.id });
    management(store, { type: 'catalog:group:delete', id: groupId });
    assert.equal(catalogFor(store, gm).groups.some((group) => group.id === groupId), false);
  }));

test('adding a preset creates an independent sheet copy', () =>
  withStore('independent', async (store) => {
    const sheet = await createSheet(store, player);
    const result = await add(store, player, sheet.id, [{ kind: 'ability', presetId: 'ncat-p-pos-1-a' }]);
    assert.deepEqual(result, { added: 1, skipped: 0 });
    const added = dataOf(store, sheet.id).abilities[0]!;
    assert.notEqual(added.id, 'ncat-p-pos-1-a');
    assert.match(added.name, /Тестовая способность/);

    management(store, {
      type: 'catalog:ability:update', id: 'ncat-p-pos-1-a', changes: { name: 'Тестовое изменённое имя' },
    });
    assert.match(dataOf(store, sheet.id).abilities[0]!.name, /Тестовая способность/);

    management(store, { type: 'catalog:ability:delete', id: 'ncat-p-pos-1-a' });
    assert.match(dataOf(store, sheet.id).abilities[0]!.name, /Тестовая способность/);
  }));

test('players cannot add hidden or DoD presets until the GM allows them', () =>
  withStore('permissions', async (store) => {
    const sheet = await createSheet(store, player);
    await assert.rejects(add(store, player, sheet.id, [{ kind: 'ability', presetId: 'ncat-p-pos-2-a' }]), /особые способности/);
    await assert.rejects(add(store, player, sheet.id, [{ kind: 'ability', presetId: 'ncat-p-cls-2-a' }]), /Скрытые/);

    enableAllPlayerPermissions(store);
    const result = await add(store, player, sheet.id, [
      { kind: 'ability', presetId: 'ncat-p-pos-2-a' },
      { kind: 'ability', presetId: 'ncat-p-cls-1-a' },
    ]);
    assert.deepEqual(result, { added: 2, skipped: 0 });

    const gmSheet = await createSheet(store, gm);
    const hidden = await add(store, gm, gmSheet.id, [{ kind: 'ability', presetId: 'ncat-p-cls-2-a' }]);
    assert.deepEqual(hidden, { added: 1, skipped: 0 });
    assert.equal(dataOf(store, gmSheet.id).abilities[0]!.hidden, false);
  }));

test('Any placement asks for a zone and basic sets skip already added parts', () =>
  withStore('placement', async (store) => {
    const sheet = await createSheet(store, player);
    enableAllPlayerPermissions(store);
    await assert.rejects(add(store, player, sheet.id, [{ kind: 'body', presetId: 'ncat-p-arm-t2-dod' }]), /Выберите часть тела/);

    const placed = await add(store, player, sheet.id, [{ kind: 'body', presetId: 'ncat-p-arm-t2-dod', zone: 'legs' }]);
    assert.deepEqual(placed, { added: 1, skipped: 0 });
    assert.equal(dataOf(store, sheet.id).bodyParts.legs.length, 1);

    const firstSet = await add(store, player, sheet.id, [{ kind: 'basic-set' }]);
    assert.deepEqual(firstSet, { added: 8, skipped: 0 });
    const secondSet = await add(store, player, sheet.id, [{ kind: 'basic-set' }]);
    assert.deepEqual(secondSet, { added: 0, skipped: 8 });
    const body = dataOf(store, sheet.id).bodyParts;
    const basicPresetIds = Object.values(body).flat().map((part) => part.catalogPresetId).filter((id): id is string => typeof id === 'string');
    assert.equal(basicPresetIds.length, 8);
    assert.equal(new Set(basicPresetIds).size, 8);
  }));

test('NPC presets stay hidden, need a token sheet and are absent from player snapshots', () =>
  withStore('npc', async (store) => {
    const normal = await createSheet(store, gm);
    await assert.rejects(add(store, gm, normal.id, [{ kind: 'ability', presetId: 'ncat-n-pos-1-a' }]), /NPC-токена/);
    await assert.rejects(add(store, player, normal.id, [{ kind: 'ability', presetId: 'ncat-n-pos-1-a' }]), /лист персонажа|назначенный/);

    const token = await createTokenSheet(store);
    const result = await add(store, gm, token.id, [{ kind: 'ability', presetId: 'ncat-n-pos-1-a' }]);
    assert.deepEqual(result, { added: 1, skipped: 0 });
    assert.equal(dataOf(store, token.id).abilities[0]!.hidden, true);

    const playerCatalog = catalogFor(store, player);
    assert.equal(playerCatalog.groups.some((group) => group.scope === 'npc'), false);
    assert.equal(playerCatalog.abilities.some((ability) => ability.scope === 'npc'), false);
  }));

test('catalog images participate in asset usage and follow visibility', () =>
  withStore('assets', async (store) => {
    createAsset(store, 'asset-catalog-ordinary');
    createAsset(store, 'asset-catalog-hidden');
    const ordinary = management(store, {
      type: 'catalog:ability:create', groupId: 'ncat-p-pos-1', catalogType: 'ordinary',
      item: { name: 'Тестовая способность с картинкой', imageAssetId: 'asset-catalog-ordinary' },
    });
    management(store, {
      type: 'catalog:ability:create', groupId: 'ncat-p-cls-2', catalogType: 'hidden',
      item: { name: 'Тестовая скрытая способность с картинкой', imageAssetId: 'asset-catalog-hidden' },
    });
    assert.ok(ordinary.id);
    assert.ok(store.getAssetUsage('asset-catalog-ordinary').some((usage) => usage.kind === 'catalog-preset'));
    assert.equal(store.deleteAssetIfUnused('asset-catalog-ordinary'), false);
    assert.equal(store.canReadAsset('asset-catalog-ordinary', player), true);
    assert.equal(store.canReadAsset('asset-catalog-hidden', player), false);
    assert.equal(store.canReadAsset('asset-catalog-hidden', gm), true);
  }));

test('Nechronica catalog entry opens the shared catalog list', () => {
  const client = readFileSync('src/modules/system/nechronica/client-1.3.0.ts', 'utf8');
  const ui = readFileSync('src/modules/system/nechronica/catalog-ui.ts', 'utf8');
  assert.match(client, /openCatalog\(\) \{\s*catalogUi\.openList\(\);\s*\}/);
  assert.match(ui, /function openList\(\): void \{[\s\S]*?mountOverlay\(\);/);
  assert.match(ui, /title\.append\(el\('h2', '', 'Каталог Nechronica'\)\)/);
});

test('catalog persists across reopen and stays isolated per room', async () => {
  const firstDir = mkdtempSync(join(tmpdir(), 'tabletop-nechronica-catalog-persist-a-'));
  const secondDir = mkdtempSync(join(tmpdir(), 'tabletop-nechronica-catalog-persist-b-'));
  try {
    const first = new RoomStore(firstDir, 'First');
    first.initializeSystem('nechronica', '1.3.0');
    const created = executeNechronicaCatalogCommand(first, gm, {
      type: 'catalog:group:create', scope: 'player', kind: 'class', name: 'Тестовая сохраняемая группа',
    }) as { id: string };
    first.close();

    const reopened = new RoomStore(firstDir, 'First');
    try {
      assert.equal(getNechronicaCatalogFor(reopened, gm)?.groups.some((group) => group.id === created.id), true);
    } finally {
      reopened.close();
    }

    const second = new RoomStore(secondDir, 'Second');
    try {
      second.initializeSystem('nechronica', '1.3.0');
      assert.equal(getNechronicaCatalogFor(second, gm)?.groups.some((group) => group.id === created.id), false);
    } finally {
      second.close();
    }
  } finally {
    rmSync(firstDir, { recursive: true, force: true });
    rmSync(secondDir, { recursive: true, force: true });
  }
});

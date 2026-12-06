import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { executeSheetCommand } from './sheets.js';
import { executeTokenCommand } from './tokens.js';
import { RoomStore, type Identity } from './store.js';
import {
  calculateBleachWtmDerived,
  createDefaultAttributes,
  createDefaultBleachWtmV3SheetData,
  createDefaultSkills,
  parseBleachWtmV3SheetData,
  type BleachWtmV3SheetData,
} from '../src/modules/system/bleach-wtm/schema-1.2.0.js';

const gm: Identity = { participantId: 'gm-npc-visibility', name: 'Keeper', role: 'gm' };
const player: Identity = { participantId: 'player-npc-visibility', name: 'Ari', role: 'player' };

function withStore(label: string, run: (store: RoomStore) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), `tabletop-bleach-npc-${label}-`));
  return (async () => {
    const store = new RoomStore(dir, 'Bleach-WTM');
    try {
      store.initializeSystem('bleach-wtm', '1.2.0');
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

function npcData(): BleachWtmV3SheetData {
  const data = createDefaultBleachWtmV3SheetData();
  data.reiryokuLevel = 3;
  data.attributes = {
    ...data.attributes,
    strength: 4,
    agility: 5,
    stamina: 2,
    intelligence: 1,
    wits: 3,
    resolve: 4,
  };
  data.skills = { ...data.skills, melee: 4, hoho: 3, block: 2 };
  data.modifiers = { hp: 2, reiatsu: 1, speed: 1, strength: 1 };
  data.resources = { hp: 22, reiatsu: 18 };
  data.abilities = [{
    id: 'ability-secret',
    name: 'Секретный приём',
    description: 'Скрытое описание способности.',
    imageAssetId: null,
  }];
  data.effects = [{ id: 'effect-secret', name: 'Скрытый эффект', description: 'Скрытое описание', source: 'NPC' }];
  data.images = [{ id: 'image-secret', assetId: 'npc-art' }];
  data.experienceExpenses = [{ id: 'expense-secret', name: 'Скрытый опыт', description: '', amount: 5 }];
  return data;
}

async function createVisibleNpc(store: RoomStore): Promise<{ tokenId: string; sheetId: string }> {
  createAsset(store, 'npc-art');
  const token = await executeTokenCommand(store, gm, {
    type: 'token:create',
    name: 'Hollow',
    assetId: 'npc-art',
  }) as { tokenId: string; sheetId: string };
  await executeTokenCommand(store, gm, {
    type: 'token:visibility:set',
    tokenId: token.tokenId,
    visibleToPlayers: true,
  });
  store.updateSheet(token.sheetId, { systemData: npcData() });
  const layer = store.getLayers('board').find((entry) => entry.audience === 'all-players' && entry.visible);
  assert.ok(layer, 'в комнате должен быть видимый слой игроков');
  await executeTokenCommand(store, gm, {
    type: 'token:place',
    tokenId: token.tokenId,
    layerId: layer.id,
    x: 0,
    y: 0,
  });
  return token;
}

test('GM видит полный NPC-лист, игрок — только публичную проекцию', () =>
  withStore('projection', async (store) => {
    const token = await createVisibleNpc(store);
    const full = npcData();
    const derived = calculateBleachWtmDerived(full);

    const gmSheet = store.getSheetFor(token.sheetId, gm);
    assert.ok(gmSheet);
    const gmData = gmSheet.systemData as BleachWtmV3SheetData;
    assert.equal(gmData.abilities.length, 1);
    assert.equal(gmData.skills.melee, 4);
    assert.equal(gmData.attributes.agility, 5);

    const playerSheet = store.getSheetFor(token.sheetId, player);
    assert.ok(playerSheet);
    assert.equal(playerSheet.characterName, 'Hollow');
    assert.equal(playerSheet.portraitAssetId, 'npc-art');
    assert.equal(playerSheet.assignedPlayerId, null);

    const projected = playerSheet.systemData as BleachWtmV3SheetData;
    assert.equal(projected.viewer?.restricted, true);
    assert.equal(projected.viewer?.maxHp, derived.maxHp);
    assert.equal(projected.viewer?.maxReiatsu, derived.maxReiatsu);
    assert.equal(projected.viewer?.speed, derived.speed);
    assert.equal(projected.resources.hp, full.resources.hp);
    assert.equal(projected.resources.reiatsu, full.resources.reiatsu);
    assert.equal(projected.reiryokuLevel, full.reiryokuLevel);
    assert.deepEqual(projected.abilities, []);
    assert.deepEqual(projected.effects, []);
    assert.deepEqual(projected.images, []);
    assert.deepEqual(projected.experienceExpenses, []);
    assert.deepEqual(projected.attributes, createDefaultAttributes());
    assert.deepEqual(projected.skills, createDefaultSkills());
    assert.deepEqual(playerSheet.abilities, []);
    assert.deepEqual(playerSheet.counters, []);
    assert.deepEqual(playerSheet.characteristics, { might: 0, insight: 0, glory: 0, will: 0 });

    // The projected payload round-trips through the schema parser with the
    // same public maximums, so the compact panel shows real values.
    const parsed = parseBleachWtmV3SheetData(projected);
    assert.equal(calculateBleachWtmDerived(parsed).maxHp, derived.maxHp);
    assert.equal(calculateBleachWtmDerived(parsed).maxReiatsu, derived.maxReiatsu);
    assert.equal(calculateBleachWtmDerived(parsed).speed, derived.speed);

    // Room snapshot (initial load and WebSocket state) uses the same path.
    const playerSnapshot = store.snapshot(player);
    const snapshotSheet = playerSnapshot.sheets.find((entry) => entry.id === token.sheetId);
    assert.ok(snapshotSheet);
    const snapshotData = snapshotSheet.systemData as BleachWtmV3SheetData;
    assert.equal(snapshotData.viewer?.restricted, true);
    assert.deepEqual(snapshotData.abilities, []);
    assert.deepEqual(snapshotData.effects, []);

    const gmSnapshot = store.snapshot(gm);
    const gmSnapshotSheet = gmSnapshot.sheets.find((entry) => entry.id === token.sheetId);
    assert.ok(gmSnapshotSheet);
    assert.equal((gmSnapshotSheet.systemData as BleachWtmV3SheetData).abilities.length, 1);
  }));

test('обновление публичных параметров синхронизируется, игрок не может их менять', () =>
  withStore('public-update', async (store) => {
    const token = await createVisibleNpc(store);

    await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:resource:set',
      sheetId: token.sheetId,
      hp: 7,
      reiatsu: 6,
    });
    await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:stats:update',
      sheetId: token.sheetId,
      reiryokuLevel: 4,
      attributes: { agility: 6 },
    });

    const full = store.getSheet(token.sheetId)!.systemData as BleachWtmV3SheetData;
    const projected = store.getSheetFor(token.sheetId, player)!.systemData as BleachWtmV3SheetData;
    assert.equal(projected.resources.hp, 7);
    assert.equal(projected.resources.reiatsu, 6);
    assert.equal(projected.reiryokuLevel, 4);
    assert.equal(projected.viewer?.speed, calculateBleachWtmDerived(full).speed);
    assert.deepEqual(projected.abilities, []);

    for (const command of [
      { type: 'sheet:bleach:resource:set', sheetId: token.sheetId, hp: 1 },
      { type: 'sheet:bleach:stats:update', sheetId: token.sheetId, reiryokuLevel: 9 },
      { type: 'sheet:bleach:resource:set', sheetId: token.sheetId, reiatsu: 0 },
    ]) {
      await assert.rejects(
        () => executeSheetCommand(store, player, command),
        /только назначенный вам лист/i,
      );
    }

    // Hidden edits also stay out of the player projection.
    await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:ability:create',
      sheetId: token.sheetId,
      name: 'Новая тайна',
      description: 'Не публиковать.',
      imageAssetId: null,
    });
    const afterHiddenEdit = store.getSheetFor(token.sheetId, player)!.systemData as BleachWtmV3SheetData;
    assert.deepEqual(afterHiddenEdit.abilities, []);
  }));

test('опубликованная способность NPC остаётся отдельной карточкой и не открывает лист', () =>
  withStore('ability-reference', async (store) => {
    const token = await createVisibleNpc(store);
    const created = await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:ability:create',
      sheetId: token.sheetId,
      name: 'Серо',
      description: 'Луч разрушения.',
      imageAssetId: null,
    }) as { id: string };
    await executeSheetCommand(store, gm, {
      type: 'sheet:bleach:ability:reference',
      sheetId: token.sheetId,
      id: created.id,
    });

    const reference = store.getDiceRolls().find((entry) =>
      entry.kind === 'sheet-reference' && entry.reference?.itemId === created.id);
    assert.ok(reference, 'карточка опубликованной способности должна быть в истории');
    assert.equal(reference.reference?.name, 'Серо');
    assert.equal(reference.reference?.description, 'Луч разрушения.');

    const projected = store.getSheetFor(token.sheetId, player)!.systemData as BleachWtmV3SheetData;
    assert.deepEqual(projected.abilities, [], 'публикация одной способности не раскрывает список');
    assert.deepEqual(projected.effects, []);
    assert.equal(projected.viewer?.restricted, true);

    await assert.rejects(
      () => executeSheetCommand(store, player, {
        type: 'sheet:bleach:ability:update',
        sheetId: token.sheetId,
        id: created.id,
        changes: { name: 'Взлом' },
      }),
      /только назначенный вам лист/i,
    );
  }));

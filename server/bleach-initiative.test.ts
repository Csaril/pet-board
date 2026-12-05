import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { executeInitiativeCommand } from './initiative.js';
import { RoomStore, type Identity } from './store.js';
import {
  calculateBleachWtmDerived,
  createDefaultBleachWtmV3SheetData,
  defaultBleachWtmV3Characteristics,
  parseBleachWtmV3SheetData,
  type BleachWtmV3SheetData,
} from '../src/modules/system/bleach-wtm/schema-1.2.0.js';

const gm: Identity = { participantId: 'gm-initiative', name: 'Keeper', role: 'gm' };
const player: Identity = { participantId: 'player-initiative', name: 'Ari', role: 'player' };

function withStore(label: string, run: (store: RoomStore) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), `tabletop-initiative-${label}-`));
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

interface SheetOptions {
  id: string;
  name: string;
  speed: number;
  npc: boolean;
  reiatsu?: number;
}

function createSheet(store: RoomStore, options: SheetOptions): string {
  const data = createDefaultBleachWtmV3SheetData();
  data.attributes = { ...data.attributes, agility: options.speed, intelligence: 5, wits: 5, resolve: 5 };
  const derived = calculateBleachWtmDerived(data);
  data.resources = {
    hp: derived.maxHp,
    reiatsu: options.reiatsu ?? derived.maxReiatsu,
  };
  store.createSheet({
    id: options.id,
    creatorId: gm.participantId,
    creatorName: gm.name,
    assignedPlayerId: options.npc ? null : player.participantId,
    assignedPlayerName: options.npc ? null : player.name,
    systemId: 'bleach-wtm',
    systemVersion: '1.2.0',
    schemaVersion: 3,
    characterName: options.name,
    portraitAssetId: null,
    tokenAssetId: null,
    characteristics: defaultBleachWtmV3Characteristics(),
    fate: 0,
    systemData: data,
    kind: options.npc ? 'token' : 'character',
  });
  return options.id;
}

function place(store: RoomStore, placementId: string, sheetId: string, layerId?: string): void {
  const layer = layerId ? store.getLayer(layerId) : store.getLayers('board')[0];
  assert.ok(layer, 'слой размещения должен существовать');
  store.createBoardToken({
    id: placementId,
    tokenId: null,
    sheetId,
    layerId: layer.id,
    x: 0,
    y: 0,
    width: 64,
    height: 64,
  });
}

function reiatsu(store: RoomStore, sheetId: string): number {
  const sheet = store.getSheet(sheetId);
  assert.ok(sheet, 'лист должен существовать');
  return parseBleachWtmV3SheetData(sheet.systemData).resources.reiatsu;
}

function setAgility(store: RoomStore, sheetId: string, agility: number): void {
  const sheet = store.getSheet(sheetId);
  assert.ok(sheet, 'лист должен существовать');
  const data: BleachWtmV3SheetData = parseBleachWtmV3SheetData(sheet.systemData);
  data.attributes = { ...data.attributes, agility };
  store.updateSheet(sheetId, { systemData: data });
}

test('генерация: отдельные размещения, сортировка по Скорости и игрок выше NPC при равенстве', async () => {
  await withStore('generate', async (store) => {
    createSheet(store, { id: 'sheet-zleyka', name: 'Злейка', speed: 8, npc: false });
    createSheet(store, { id: 'sheet-ichigo', name: 'Ичиго', speed: 7, npc: false });
    createSheet(store, { id: 'sheet-ghoul', name: 'Гуль', speed: 7, npc: true });
    createSheet(store, { id: 'sheet-chad', name: 'Чад', speed: 4, npc: false });
    place(store, 'place-zleyka', 'sheet-zleyka');
    place(store, 'place-ichigo', 'sheet-ichigo');
    place(store, 'place-ghoul-1', 'sheet-ghoul');
    place(store, 'place-ghoul-2', 'sheet-ghoul');
    place(store, 'place-chad', 'sheet-chad');

    await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });

    const initiative = store.getInitiative();
    assert.equal(initiative.round, 1);
    assert.deepEqual(initiative.entries.map((entry) => entry.name), ['Злейка', 'Ичиго', 'Гуль', 'Гуль', 'Чад']);
    assert.deepEqual(initiative.entries.map((entry) => entry.speed), [8, 7, 7, 7, 4]);
    assert.deepEqual(initiative.entries.map((entry) => entry.kind), ['player', 'player', 'npc', 'npc', 'player']);
    assert.deepEqual(initiative.entries.map((entry) => entry.instanceLabel), [null, null, 1, 2, null]);
    assert.deepEqual(
      initiative.entries.map((entry) => entry.placementId),
      ['place-zleyka', 'place-ichigo', 'place-ghoul-1', 'place-ghoul-2', 'place-chad'],
    );
    // Both copies of one NPC sheet stay separate participants with the same Speed.
    assert.equal(initiative.entries.filter((entry) => entry.sheetId === 'sheet-ghoul').length, 2);
  });
});

test('снимок Скорости: изменение Ловкости после генерации не пересортировывает список', async () => {
  await withStore('speed-snapshot', async (store) => {
    createSheet(store, { id: 'sheet-fast', name: 'Быстрый', speed: 9, npc: false });
    createSheet(store, { id: 'sheet-slow', name: 'Медленный', speed: 3, npc: true });
    place(store, 'place-fast', 'sheet-fast');
    place(store, 'place-slow', 'sheet-slow');

    await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });
    setAgility(store, 'sheet-fast', 1);
    setAgility(store, 'sheet-slow', 12);

    const initiative = store.getInitiative();
    assert.deepEqual(initiative.entries.map((entry) => entry.name), ['Быстрый', 'Медленный']);
    assert.deepEqual(initiative.entries.map((entry) => entry.speed), [9, 3]);
  });
});

test('ручная перестановка сохраняется, не меняет Скорость и запрещена игроку', async () => {
  await withStore('reorder', async (store) => {
    createSheet(store, { id: 'sheet-a', name: 'A', speed: 9, npc: false });
    createSheet(store, { id: 'sheet-b', name: 'B', speed: 5, npc: true });
    place(store, 'place-a', 'sheet-a');
    place(store, 'place-b', 'sheet-b');
    await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });

    const generated = store.getInitiative().entries;
    const reversed = generated.map((entry) => entry.id).reverse();
    await executeInitiativeCommand(store, gm, { type: 'initiative:reorder', order: reversed });

    const reordered = store.getInitiative();
    assert.deepEqual(reordered.entries.map((entry) => entry.name), ['B', 'A']);
    assert.deepEqual(reordered.entries.map((entry) => entry.speed), [5, 9]);
    assert.equal(reordered.round, 1);

    await assert.rejects(
      executeInitiativeCommand(store, player, { type: 'initiative:reorder', order: generated.map((entry) => entry.id) }),
      /только ведущий/,
    );
  });
});

test('очистка сбрасывает раунд и не трогает токены, листы и Реяцу', async () => {
  await withStore('clear', async (store) => {
    createSheet(store, { id: 'sheet-clear', name: 'Цель', speed: 5, npc: false, reiatsu: 6 });
    place(store, 'place-clear', 'sheet-clear');
    await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });

    await executeInitiativeCommand(store, gm, { type: 'initiative:clear' });

    const initiative = store.getInitiative();
    assert.equal(initiative.round, 0);
    assert.deepEqual(initiative.entries, []);
    assert.equal(store.getBoardTokens('board').length, 1);
    assert.ok(store.getSheet('sheet-clear'));
    assert.equal(reiatsu(store, 'sheet-clear'), 6);
  });
});

test('конец раунда: +1 текущей Реяцу уникальным листам, с максимумом, отрицательной и новыми токенами', async () => {
  await withStore('end-round', async (store) => {
    createSheet(store, { id: 'sheet-spent', name: 'Потраченный', speed: 8, npc: false, reiatsu: 6 });
    createSheet(store, { id: 'sheet-full', name: 'Полный', speed: 7, npc: true });
    createSheet(store, { id: 'sheet-negative', name: 'Отрицательный', speed: 6, npc: false, reiatsu: -2 });
    createSheet(store, { id: 'sheet-copy', name: 'Копия', speed: 5, npc: true, reiatsu: 4 });
    createSheet(store, { id: 'sheet-late', name: 'Новый', speed: 4, npc: false, reiatsu: 2 });
    createSheet(store, { id: 'sheet-removed', name: 'Ушедший', speed: 3, npc: true, reiatsu: 5 });

    place(store, 'place-spent', 'sheet-spent');
    place(store, 'place-full', 'sheet-full');
    place(store, 'place-negative', 'sheet-negative');
    place(store, 'place-copy-1', 'sheet-copy');
    place(store, 'place-copy-2', 'sheet-copy');
    place(store, 'place-removed', 'sheet-removed');
    await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });

    // A token removed after generation must not receive recovery from the snapshot.
    store.deleteBoardToken('place-removed');
    // A token placed after generation must still be recovered from current placements.
    place(store, 'place-late', 'sheet-late');

    const result = await executeInitiativeCommand(store, gm, { type: 'initiative:end-round' }) as { round: number; restored: number };
    assert.equal(result.round, 2);
    assert.equal(result.restored, 4);
    assert.equal(store.getInitiative().round, 2);
    assert.equal(reiatsu(store, 'sheet-spent'), 7);
    assert.equal(reiatsu(store, 'sheet-full'), 15);
    assert.equal(reiatsu(store, 'sheet-negative'), -1);
    // Two placements of one sheet restore exactly +1, not +2.
    assert.equal(reiatsu(store, 'sheet-copy'), 5);
    assert.equal(reiatsu(store, 'sheet-late'), 3);
    assert.equal(reiatsu(store, 'sheet-removed'), 5);
  });
});

test('конец раунда недоступен для пустой инициативы', async () => {
  await withStore('end-round-empty', async (store) => {
    createSheet(store, { id: 'sheet-empty', name: 'Пусто', speed: 5, npc: false, reiatsu: 3 });
    place(store, 'place-empty', 'sheet-empty');

    await assert.rejects(
      executeInitiativeCommand(store, gm, { type: 'initiative:end-round' }),
      /не сгенерирована/,
    );
    await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });
    await executeInitiativeCommand(store, gm, { type: 'initiative:clear' });
    await assert.rejects(
      executeInitiativeCommand(store, gm, { type: 'initiative:end-round' }),
      /не сгенерирована/,
    );
    assert.equal(reiatsu(store, 'sheet-empty'), 3);
  });
});

test('повторный requestId не начисляет Реяцу второй раз', async () => {
  await withStore('idempotent', async (store) => {
    createSheet(store, { id: 'sheet-idem', name: 'Идем', speed: 5, npc: false, reiatsu: 5 });
    place(store, 'place-idem', 'sheet-idem');
    await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });

    const first = await executeInitiativeCommand(store, gm, { type: 'initiative:end-round', requestId: 'round-request-1' }) as {
      round: number; applied: boolean;
    };
    const second = await executeInitiativeCommand(store, gm, { type: 'initiative:end-round', requestId: 'round-request-1' }) as {
      round: number; applied: boolean;
    };

    assert.equal(first.round, 2);
    assert.equal(first.applied, true);
    assert.equal(second.round, 2);
    assert.equal(second.applied, false);
    assert.equal(store.getInitiative().round, 2);
    assert.equal(reiatsu(store, 'sheet-idem'), 6);
  });
});

test('игрок не может генерировать, очищать и завершать раунд', async () => {
  await withStore('gm-only', async (store) => {
    createSheet(store, { id: 'sheet-rights', name: 'Права', speed: 5, npc: false });
    place(store, 'place-rights', 'sheet-rights');
    await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });

    for (const command of [
      { type: 'initiative:generate' },
      { type: 'initiative:clear' },
      { type: 'initiative:end-round' },
    ]) {
      await assert.rejects(executeInitiativeCommand(store, player, command), /только ведущий/);
    }
    assert.equal(store.getInitiative().round, 1);
  });
});

test('игрок видит только инициативу доступных ему листов', async () => {
  await withStore('visibility', async (store) => {
    createSheet(store, { id: 'sheet-own', name: 'Свой', speed: 7, npc: false });
    createSheet(store, { id: 'sheet-secret', name: 'Секретный NPC', speed: 9, npc: true });
    const hiddenLayer = store.createLayer('Скрытый', 'gm-only', 'board');
    place(store, 'place-own', 'sheet-own');
    place(store, 'place-secret', 'sheet-secret', hiddenLayer.id);
    await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });

    assert.equal(store.snapshot(gm).initiative.entries.length, 2);
    assert.deepEqual(
      store.snapshot(player).initiative.entries.map((entry) => entry.sheetId),
      ['sheet-own'],
    );
  });
});

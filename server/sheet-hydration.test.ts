import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { RoomStore, type Identity } from './store.js';

const gm: Identity = { participantId: 'gm-hydration', name: 'Keeper', role: 'gm' };
const player: Identity = { participantId: 'player-hydration', name: 'Ari', role: 'player' };

function withStore(label: string, run: (store: RoomStore) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), `tabletop-hydration-${label}-`));
  return (async () => {
    const store = new RoomStore(dir, 'Campaign');
    try {
      store.initializeSystem('pbta-2d6', '1.0.0');
      await run(store);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  })();
}

function createSheet(store: RoomStore, id: string, name: string, assignedPlayerId: string | null = null): void {
  store.createSheet({
    id,
    creatorId: gm.participantId,
    creatorName: gm.name,
    assignedPlayerId,
    assignedPlayerName: assignedPlayerId ? player.name : null,
    systemId: 'pbta-2d6',
    systemVersion: '1.0.0',
    schemaVersion: 1,
    characterName: name,
    portraitAssetId: null,
    tokenAssetId: null,
    characteristics: { might: 0, insight: 0, glory: 0, will: 0 },
    fate: 0,
  });
}

function createCounter(store: RoomStore, sheetId: string, id: string, name: string, value: number): void {
  store.createCounter(sheetId, { id, name, value });
}

function createAbility(store: RoomStore, sheetId: string, id: string, name: string): void {
  store.createAbility(sheetId, {
    id,
    name,
    description: '',
    assetId: null,
    counterEnabled: false,
    counterName: '',
    counterValue: 0,
    checkboxEnabled: false,
    checkboxLabel: '',
    checked: false,
  });
}

test('batch hydration keeps each sheet\'s own counters and abilities in order', () =>
  withStore('multiple', (store) => {
    createSheet(store, 'sheet-a', 'Ari', player.participantId);
    createSheet(store, 'sheet-b', 'Unassigned Bea');
    createSheet(store, 'sheet-c', 'Cora', player.participantId);
    createSheet(store, 'sheet-d', 'Empty Dan');

    // Reordered on purpose: hydration must keep the stored order, not create order.
    createCounter(store, 'sheet-a', 'counter-a1', 'Первый', 1);
    createCounter(store, 'sheet-a', 'counter-a2', 'Второй', 2);
    createCounter(store, 'sheet-a', 'counter-a3', 'Третий', 3);
    store.reorderCounters('sheet-a', ['counter-a3', 'counter-a1', 'counter-a2']);

    createAbility(store, 'sheet-a', 'ability-a1', 'Первый приём');
    createAbility(store, 'sheet-a', 'ability-a2', 'Второй приём');
    store.reorderAbilities('sheet-a', ['ability-a2', 'ability-a1']);

    createCounter(store, 'sheet-b', 'counter-b1', 'Энергия', 4);
    createAbility(store, 'sheet-c', 'ability-c1', 'Единственный приём');

    const all = store.getSheets();
    const byId = new Map(all.map((sheet) => [sheet.id, sheet]));

    assert.deepEqual(byId.get('sheet-a')!.counters.map((counter) => [counter.id, counter.name, counter.value, counter.orderIndex]), [
      ['counter-a3', 'Третий', 3, 0],
      ['counter-a1', 'Первый', 1, 1],
      ['counter-a2', 'Второй', 2, 2],
    ]);
    assert.deepEqual(byId.get('sheet-a')!.abilities.map((ability) => [ability.id, ability.name, ability.orderIndex]), [
      ['ability-a2', 'Второй приём', 0],
      ['ability-a1', 'Первый приём', 1],
    ]);
    assert.deepEqual(byId.get('sheet-b')!.counters.map((counter) => counter.id), ['counter-b1']);
    assert.deepEqual(byId.get('sheet-b')!.abilities, []);
    assert.deepEqual(byId.get('sheet-c')!.counters, []);
    assert.deepEqual(byId.get('sheet-c')!.abilities.map((ability) => ability.id), ['ability-c1']);
    assert.deepEqual(byId.get('sheet-d')!.counters, []);
    assert.deepEqual(byId.get('sheet-d')!.abilities, []);

    // The same rows also flow through the batch paths used by snapshots.
    const gmSheets = new Map(store.getSheetsFor(gm).map((sheet) => [sheet.id, sheet]));
    assert.deepEqual(gmSheets.get('sheet-a')!.counters.map((counter) => counter.id), ['counter-a3', 'counter-a1', 'counter-a2']);
    assert.deepEqual(gmSheets.get('sheet-b')!.counters.map((counter) => counter.id), ['counter-b1']);
    assert.deepEqual(gmSheets.get('sheet-c')!.abilities.map((ability) => ability.id), ['ability-c1']);

    const playerSheets = new Map(store.getSheetsFor(player).map((sheet) => [sheet.id, sheet]));
    assert.deepEqual([...playerSheets.keys()].sort(), ['sheet-a', 'sheet-c']);
    assert.deepEqual(playerSheets.get('sheet-a')!.counters.map((counter) => counter.id), ['counter-a3', 'counter-a1', 'counter-a2']);
    assert.deepEqual(playerSheets.get('sheet-c')!.abilities.map((ability) => ability.id), ['ability-c1']);
    assert.equal(playerSheets.has('sheet-b'), false, 'unassigned sheets stay hidden from players');

    const assigned = new Map(store.getSheetsByAssignedPlayer(player.participantId).map((sheet) => [sheet.id, sheet]));
    assert.deepEqual([...assigned.keys()].sort(), ['sheet-a', 'sheet-c']);
    assert.deepEqual(assigned.get('sheet-a')!.abilities.map((ability) => ability.id), ['ability-a2', 'ability-a1']);
  }));

test('single-sheet hydration returns the same object as the batch path', () =>
  withStore('single', (store) => {
    createSheet(store, 'sheet-one', 'Ari', player.participantId);
    createCounter(store, 'sheet-one', 'counter-1', 'Энергия', 7);
    createAbility(store, 'sheet-one', 'ability-1', 'Щит');

    const fromBatch = store.getSheets().find((sheet) => sheet.id === 'sheet-one');
    const fromSingle = store.getSheet('sheet-one');
    assert.ok(fromBatch);
    assert.ok(fromSingle);
    assert.deepEqual(fromSingle, fromBatch);
    assert.equal(fromSingle.counters[0]!.value, 7);
    assert.equal(fromSingle.abilities[0]!.name, 'Щит');
  }));

test('batch hydration does not mix rooms or expose hidden sheets', () => {
  const leftDir = mkdtempSync(join(tmpdir(), 'tabletop-hydration-left-'));
  const rightDir = mkdtempSync(join(tmpdir(), 'tabletop-hydration-right-'));
  const left = new RoomStore(leftDir, 'Left');
  const right = new RoomStore(rightDir, 'Right');
  try {
    left.initializeSystem('pbta-2d6', '1.0.0');
    right.initializeSystem('pbta-2d6', '1.0.0');

    createSheet(left, 'left-sheet', 'Left hero', player.participantId);
    createCounter(left, 'left-sheet', 'left-counter', 'Левая энергия', 1);
    createAbility(left, 'left-sheet', 'left-ability', 'Левый приём');
    createSheet(right, 'right-sheet', 'Right hero');
    createCounter(right, 'right-sheet', 'right-counter', 'Правая энергия', 2);
    createAbility(right, 'right-sheet', 'right-ability', 'Правый приём');

    const leftSheets = left.getSheetsFor(gm);
    const rightSheets = right.getSheetsFor(gm);
    assert.deepEqual(leftSheets.map((sheet) => sheet.id), ['left-sheet']);
    assert.deepEqual(rightSheets.map((sheet) => sheet.id), ['right-sheet']);
    assert.deepEqual(leftSheets[0]!.counters.map((counter) => counter.id), ['left-counter']);
    assert.deepEqual(leftSheets[0]!.abilities.map((ability) => ability.id), ['left-ability']);
    assert.deepEqual(rightSheets[0]!.counters.map((counter) => counter.id), ['right-counter']);
    assert.deepEqual(rightSheets[0]!.abilities.map((ability) => ability.id), ['right-ability']);

    // The right room's unassigned sheet never reaches the player.
    assert.deepEqual(right.getSheetsFor(player), []);
    assert.deepEqual(left.getSheetsFor(player).map((sheet) => sheet.id), ['left-sheet']);
  } finally {
    left.close();
    right.close();
    rmSync(leftDir, { recursive: true, force: true });
    rmSync(rightDir, { recursive: true, force: true });
  }
});

test('batch hydration uses one counters and one abilities query regardless of sheet count', () =>
  withStore('query-count', (store) => {
    const addSheets = (prefix: string, count: number) => {
      for (let index = 0; index < count; index += 1) {
        const id = `${prefix}-${index}`;
        createSheet(store, id, id, player.participantId);
        createCounter(store, id, `${id}-counter`, 'Счётчик', index);
        createAbility(store, id, `${id}-ability`, 'Приём');
      }
    };
    addSheets('small', 2);

    const database = store.db as unknown as { prepare: typeof store.db.prepare };
    const originalPrepare = database.prepare;
    let counterQueries = 0;
    let abilityQueries = 0;
    const instrumented: typeof store.db.prepare = function (this: typeof store.db, sql: string) {
      if (sql.includes('FROM character_counters')) counterQueries += 1;
      if (sql.includes('FROM character_abilities')) abilityQueries += 1;
      return originalPrepare.call(this, sql);
    };
    database.prepare = instrumented;
    try {
      const reset = () => { counterQueries = 0; abilityQueries = 0; };

      reset();
      store.getSheets();
      assert.deepEqual({ counters: counterQueries, abilities: abilityQueries }, { counters: 1, abilities: 1 });

      reset();
      store.getSheetsFor(gm);
      assert.deepEqual({ counters: counterQueries, abilities: abilityQueries }, { counters: 1, abilities: 1 });

      reset();
      store.getSheetsFor(player);
      assert.deepEqual({ counters: counterQueries, abilities: abilityQueries }, { counters: 1, abilities: 1 });

      // Adding more sheets must not add more related-data queries.
      addSheets('large', 12);
      reset();
      store.getSheets();
      assert.deepEqual({ counters: counterQueries, abilities: abilityQueries }, { counters: 1, abilities: 1 });
      reset();
      store.getSheetsFor(player);
      assert.deepEqual({ counters: counterQueries, abilities: abilityQueries }, { counters: 1, abilities: 1 });
    } finally {
      database.prepare = originalPrepare;
    }
  }));

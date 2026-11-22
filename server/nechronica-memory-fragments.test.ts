import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { executeSheetCommand } from './sheets.js';
import { RoomStore, type Identity } from './store.js';
import { loadMemoryFragments, pickRandomMemoryFragment } from './modules/nechronica/memory-fragments.js';

const gm: Identity = { participantId: 'gm-1', name: 'Keeper', role: 'gm' };
const player: Identity = { participantId: 'player-1', name: 'Ari', role: 'player' };
const otherPlayer: Identity = { participantId: 'player-2', name: 'Bo', role: 'player' };

type Version = '1.1.0' | '1.2.0' | '1.3.0';
type RawMemory = { id: string; name: string; number: number; content: string; fontFamily?: string; [key: string]: unknown };
type RawSheetData = { memories: RawMemory[]; [key: string]: unknown };

function withStore(label: string, version: Version, run: (store: RoomStore) => Promise<void>): Promise<void> {
  return (async () => {
    const dataDir = mkdtempSync(join(tmpdir(), `tabletop-nechronica-memory-${label}-`));
    const store = new RoomStore(dataDir, 'Campaign');
    try {
      store.initializeSystem('nechronica', version);
      await run(store);
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  })();
}

async function command(store: RoomStore, identity: Identity, value: Record<string, unknown>): Promise<void> {
  await executeSheetCommand(store, identity, value);
}

async function createSheet(store: RoomStore, identity: Identity): Promise<string> {
  const before = new Set(store.getSheets().map((sheet) => sheet.id));
  await command(store, identity, { type: 'sheet:create', characterName: 'Doll' });
  const created = store.getSheets().find((sheet) => !before.has(sheet.id));
  assert.ok(created, 'sheet:create must persist a sheet');
  return created.id;
}

function rawData(store: RoomStore, sheetId: string): RawSheetData {
  const sheet = store.getSheet(sheetId);
  assert.ok(sheet, 'sheet must exist');
  return sheet.systemData as RawSheetData;
}

test('memory fragment catalog is loaded from XLSX with unique, complete records', () => {
  const fragments = loadMemoryFragments();
  assert.ok(fragments.length > 0);
  assert.equal(new Set(fragments.map((fragment) => fragment.number)).size, fragments.length);
  assert.ok(fragments.every((fragment) => fragment.number >= 0 && fragment.name.length > 0 && fragment.content.length > 0));
});

test('random selection never returns a used number and reports exhaustion', () => {
  const fragments = [
    { number: 1, name: 'One', content: 'First' },
    { number: 2, name: 'Two', content: 'Second' },
    { number: 3, name: 'Three', content: 'Third' },
    { number: 4, name: 'Four', content: 'Fourth' },
    { number: 5, name: 'Five', content: 'Fifth' },
  ];
  assert.equal(pickRandomMemoryFragment(fragments, new Set([1, 3, 4, 5]), () => 0)?.number, 2);
  assert.equal(pickRandomMemoryFragment(fragments, new Set([1, 2, 3, 4]))?.number, 5);
  assert.equal(pickRandomMemoryFragment(fragments, new Set([1, 2, 3, 4, 5])), undefined);
});

for (const version of ['1.1.0', '1.2.0', '1.3.0'] as const) {
  test(`random memory command adds unique catalog entries for ${version}`, () =>
    withStore(`command-${version}`, version, async (store) => {
      const sheetId = await createSheet(store, gm);
      await command(store, gm, { type: 'sheet:nechronica:random-memory', sheetId });
      const first = rawData(store, sheetId).memories;
      assert.equal(first.length, 1);
      assert.ok(loadMemoryFragments().some((fragment) => fragment.number === first[0]!.number));

      await command(store, gm, { type: 'sheet:nechronica:random-memory', sheetId });
      const second = rawData(store, sheetId).memories;
      assert.equal(second.length, 2);
      assert.notEqual(second[0]!.number, second[1]!.number);
    }));
}

test('random memory command keeps the sheet unchanged when the catalog is exhausted', () =>
  withStore('exhausted', '1.3.0', async (store) => {
    const sheetId = await createSheet(store, gm);
    const catalog = loadMemoryFragments();
    const data = rawData(store, sheetId);
    data.memories = catalog.map((fragment, index) => ({
      id: `memory-${index}`,
      name: fragment.name,
      number: fragment.number,
      content: fragment.content,
      fontFamily: 'amatic',
    }));
    store.updateSheetSystemData(sheetId, data);
    const before = rawData(store, sheetId).memories.length;

    await assert.rejects(
      () => command(store, gm, { type: 'sheet:nechronica:random-memory', sheetId }),
      /Все доступные фрагменты воспоминаний уже получены/,
    );
    assert.equal(rawData(store, sheetId).memories.length, before);
  }));

test('random memory command follows existing sheet permissions', () =>
  withStore('permissions', '1.3.0', async (store) => {
    const sheetId = await createSheet(store, player);
    await command(store, player, { type: 'sheet:nechronica:random-memory', sheetId });
    assert.equal(rawData(store, sheetId).memories.length, 1);

    await assert.rejects(
      () => command(store, otherPlayer, { type: 'sheet:nechronica:random-memory', sheetId }),
      /назначенный/,
    );
    assert.equal(rawData(store, sheetId).memories.length, 1);

    await command(store, gm, { type: 'sheet:nechronica:random-memory', sheetId });
    assert.equal(rawData(store, sheetId).memories.length, 2);
  }));

test('a random memory survives closing and reopening the room store', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-nechronica-memory-persist-'));
  let store = new RoomStore(dataDir, 'Campaign');
  try {
    store.initializeSystem('nechronica', '1.3.0');
    const sheetId = await createSheet(store, gm);
    await command(store, gm, { type: 'sheet:nechronica:random-memory', sheetId });
    const number = rawData(store, sheetId).memories[0]!.number;
    store.close();

    store = new RoomStore(dataDir, 'Campaign');
    assert.equal(rawData(store, sheetId).memories[0]!.number, number);
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('note markers expose the note font family for the Konva canvas', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-note-marker-font-'));
  const store = new RoomStore(dataDir, 'Campaign');
  try {
    const layer = store.getLayers()[0]!;
    store.createNote({
      id: 'font-note', title: 'Font', body: '', access: 'all-players', selectedParticipantIds: [],
      creatorId: gm.participantId, assetIds: [], fontFamily: 'amatic',
    });
    store.createNoteMarker({ id: 'font-marker', noteId: 'font-note', layerId: layer.id, x: 0, y: 0 });
    assert.equal(store.getNoteMarker('font-marker')?.fontFamily, 'amatic');
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

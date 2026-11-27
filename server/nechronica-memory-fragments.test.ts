import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { executeSheetCommand } from './sheets.js';
import { RoomStore, type Identity } from './store.js';
import {
  initializeMemoryFragments,
  loadMemoryFragments,
  memoryFragmentByNumber,
  pickRandomMemoryFragment,
} from './modules/nechronica/memory-fragments.js';
import { clearProcessedRandomMemories } from './modules/nechronica/memory-links.js';
import { parseSheetMemoryHash, sheetMemoryHash, sheetMemoryUrl } from '../src/shared/sheet-links.js';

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

test('catalog initialization is eager, idempotent and indexed by number', () => {
  const first = initializeMemoryFragments();
  const second = initializeMemoryFragments();
  assert.equal(first, second, 'the prepared list is reused instead of re-reading the workbook');
  const sample = first[0]!;
  assert.equal(memoryFragmentByNumber(sample.number), sample);
  assert.equal(memoryFragmentByNumber(-1), undefined);
});

test('memory links round-trip through a room-local hash', () => {
  const hash = sheetMemoryHash('sheet-1', 'memory-1');
  assert.deepEqual(parseSheetMemoryHash(`#${hash}`), { sheetId: 'sheet-1', memoryId: 'memory-1' });
  assert.equal(parseSheetMemoryHash('#sheet=only'), undefined);
  assert.equal(
    sheetMemoryUrl('https://example.test/room/room-1?old=1#sheet=old&memory=old', 'sheet-1', 'memory-1'),
    'https://example.test/room/room-1#sheet=sheet-1&memory=memory-1',
  );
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

test('existing memories can be sent to the shared history as stable links', () =>
  withStore('memory-reference', '1.3.0', async (store) => {
    const sheetId = await createSheet(store, player);
    await command(store, player, {
      type: 'sheet:nechronica:create',
      sheetId,
      collection: 'memories',
      item: { name: 'Moon', number: 7, content: 'A remembered sky.' },
    });
    const memory = rawData(store, sheetId).memories[0]!;
    await command(store, player, { type: 'sheet:nechronica:reference', sheetId, kind: 'memory', id: memory.id });

    const roll = store.getDiceRolls()[0]!;
    assert.equal(roll.kind, 'sheet-reference');
    assert.equal(roll.reference?.type, 'memory');
    assert.equal(roll.reference?.name, 'Moon');
    assert.equal(roll.reference?.number, 7);
    assert.equal(roll.reference?.sheetId, sheetId);
    assert.equal(roll.reference?.itemId, memory.id);
    assert.equal(roll.reference?.description, '', 'the card links to the sheet instead of copying its body');
    assert.equal(roll.actorName, player.name);
  }));

test('random memory creates exactly one shared link and retries are idempotent', () =>
  withStore('random-memory-link', '1.3.0', async (store) => {
    clearProcessedRandomMemories();
    const sheetId = await createSheet(store, player);
    await command(store, player, { type: 'sheet:nechronica:random-memory', sheetId, requestId: 'fragment-once' });
    await command(store, player, { type: 'sheet:nechronica:random-memory', sheetId, requestId: 'fragment-once' });

    const memories = rawData(store, sheetId).memories;
    assert.equal(memories.length, 1, 'a repeated request must not add a second fragment');
    const cards = store.getDiceRolls().filter((roll) => roll.reference?.type === 'memory');
    assert.equal(cards.length, 1, 'a repeated request must not create a second shared message');
    assert.equal(cards[0]!.authorName, player.name);
    assert.equal(cards[0]!.actorName, player.name);
    assert.equal(cards[0]!.reference?.itemId, memories[0]!.id);
    assert.equal(cards[0]!.reference?.number, memories[0]!.number);
    assert.equal(cards[0]!.reference?.sheetId, sheetId);
  }));

test('concurrent random memory requests never issue the same number', () =>
  withStore('random-memory-concurrent', '1.3.0', async (store) => {
    clearProcessedRandomMemories();
    const sheetId = await createSheet(store, player);
    await Promise.all([
      command(store, player, { type: 'sheet:nechronica:random-memory', sheetId, requestId: 'fragment-a' }),
      command(store, player, { type: 'sheet:nechronica:random-memory', sheetId, requestId: 'fragment-b' }),
    ]);
    const memories = rawData(store, sheetId).memories;
    assert.equal(memories.length, 2);
    assert.equal(new Set(memories.map((memory) => memory.number)).size, 2);
    assert.equal(store.getDiceRolls().filter((roll) => roll.reference?.type === 'memory').length, 2);
  }));

test('memory links keep the existing sheet permissions', () =>
  withStore('memory-reference-permissions', '1.3.0', async (store) => {
    const sheetId = await createSheet(store, player);
    await command(store, player, { type: 'sheet:nechronica:create', sheetId, collection: 'memories', item: { name: 'Private', number: 3, content: 'Only mine.' } });
    const memory = rawData(store, sheetId).memories[0]!;

    await assert.rejects(
      () => command(store, otherPlayer, { type: 'sheet:nechronica:reference', sheetId, kind: 'memory', id: memory.id }),
      /назначенный/,
    );
    assert.equal(store.getDiceRolls().length, 0);
  }));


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
    assert.equal(store.getDiceRolls().filter((roll) => roll.reference?.type === 'memory').length, 0);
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

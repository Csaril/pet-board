import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { parseNechronicaSheetData, type NechronicaSheetData } from '../src/modules/system/nechronica/schema.js';
import type { CharacterSheet, DiceRollEntry, RoomInitiative } from '../src/shared/board.js';
import { executeBoardCommand } from './board.js';
import { executeInitiativeCommand } from './initiative.js';
import { reconcileSystemInitiative } from './initiative-sync.js';
import { buildServer } from './index.js';
import { executeSheetCommand } from './sheets.js';
import { RoomStore, type Identity } from './store.js';
import { configFor, nextMessage } from './test-helpers.js';
import { executeTokenCommand } from './tokens.js';
import { loadSystemServer } from './system-registry.js';

interface Identities {
  gm: Identity;
  playerA: Identity;
  playerB: Identity;
}

function withStore(
  label: string,
  run: (store: RoomStore, identities: Identities) => void | Promise<void>,
): Promise<void> {
  return (async () => {
    const dataDir = mkdtempSync(join(tmpdir(), `tabletop-nechronica-initiative-${label}-`));
    const store = new RoomStore(dataDir, 'Nechronica Initiative');
    try {
      store.initializeSystem('nechronica', '1.3.0');
      store.createSession('gm-session', { name: 'Keeper', role: 'gm' }, Date.now() + 60_000);
      store.createSession('player-a-session', { name: 'Ari', role: 'player' }, Date.now() + 60_000);
      store.createSession('player-b-session', { name: 'Bo', role: 'player' }, Date.now() + 60_000);
      store.createAsset({
        id: 'art', sha256: 'hash-art', mimeType: 'image/png', originalName: 'art.png',
        size: 4, width: 100, height: 100,
      });
      const gm = store.getSession('gm-session')!;
      const playerA = store.getSession('player-a-session')!;
      const playerB = store.getSession('player-b-session')!;
      await run(store, { gm, playerA, playerB });
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  })();
}

async function createCharacter(
  store: RoomStore,
  creator: Identity,
  name: string,
  owner?: Identity,
): Promise<string> {
  const before = new Set(store.getSheets().map((sheet) => sheet.id));
  await executeSheetCommand(store, creator, { type: 'sheet:create', characterName: name });
  const created = store.getSheets().find((sheet) => !before.has(sheet.id));
  assert.ok(created, 'sheet:create must persist a sheet');
  if (owner) {
    await executeSheetCommand(store, creator, { type: 'sheet:assign', id: created.id, playerId: owner.participantId });
  }
  return created.id;
}

async function setAp(
  store: RoomStore,
  identity: Identity,
  sheetId: string,
  value: { maxAp?: number; currentAp?: number; currentApDelta?: number },
): Promise<void> {
  await executeSheetCommand(store, identity, { type: 'sheet:nechronica:ap', sheetId, ...value });
}

async function createToken(
  store: RoomStore,
  identity: Identity,
  name: string,
  ap?: { maxAp: number; currentAp: number },
): Promise<{ tokenId: string; sheetId: string }> {
  const token = await executeTokenCommand(store, identity, {
    type: 'token:create', name, assetId: 'art',
  }) as { tokenId: string; sheetId: string };
  if (ap) await setAp(store, identity, token.sheetId, ap);
  return token;
}

async function placeToken(
  store: RoomStore,
  identity: Identity,
  tokenId: string,
  scene?: 'board' | 'battle',
): Promise<string> {
  const result = await executeTokenCommand(store, identity, {
    type: 'token:place', tokenId, ...(scene ? { scene } : {}), x: 0, y: 0,
  }) as { boardTokenId: string };
  return result.boardTokenId;
}

async function placePlayerSheet(
  store: RoomStore,
  player: Identity,
  sheetId: string,
  scene?: 'board' | 'battle',
): Promise<string> {
  store.updateSheet(sheetId, { portraitAssetId: 'art' });
  const result = await executeTokenCommand(store, player, {
    type: 'sheet:token:place', sheetId, ...(scene ? { scene } : {}), x: 0, y: 0,
  }) as { boardTokenId: string };
  return result.boardTokenId;
}

async function generate(store: RoomStore, gm: Identity): Promise<RoomInitiative> {
  await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });
  return store.getInitiative();
}

function sheetData(store: RoomStore, sheetId: string): NechronicaSheetData {
  const sheet: CharacterSheet | undefined = store.getSheet(sheetId);
  assert.ok(sheet, `sheet ${sheetId} must exist`);
  return parseNechronicaSheetData(sheet.systemData);
}

function fixedRandom(value: number): (min: number, max: number) => number {
  return (min, max) => {
    assert.equal(min, 1);
    assert.equal(max, 11);
    return value;
  };
}

async function roll(
  store: RoomStore,
  identity: Identity,
  command: Record<string, unknown>,
  natural = 5,
): Promise<DiceRollEntry> {
  const module = await loadSystemServer('nechronica', '1.3.0');
  assert.ok(module.createRoll);
  return module.createRoll({
    store, identity, command, activeSystem: { id: 'nechronica', version: '1.3.0' }, randomInt: fixedRandom(natural),
  });
}

/* ---------- Participants, sorting and active scene ---------- */

test('Nechronica initiative: active-scene placements form participants with real ids and AP sorting', () =>
  withStore('composition', async (store, { gm, playerA, playerB }) => {
    const echoPlayer = await createCharacter(store, gm, 'Echo', playerA);
    const twinPlayer = await createCharacter(store, gm, 'Twin', playerB);
    const ghostPlayer = await createCharacter(store, gm, 'Ghost', playerB);
    await setAp(store, gm, echoPlayer, { maxAp: 7, currentAp: 7 });
    await setAp(store, gm, twinPlayer, { maxAp: 5, currentAp: 5 });
    await setAp(store, gm, ghostPlayer, { maxAp: 9, currentAp: 9 });

    const echoNpc = await createToken(store, gm, 'Echo', { maxAp: 7, currentAp: 7 });
    const twinNpc = await createToken(store, gm, 'Twin', { maxAp: 5, currentAp: 5 });
    const weakNpc = await createToken(store, gm, 'Weak', { maxAp: 3, currentAp: 1 });
    const benchNpc = await createToken(store, gm, 'Bench', { maxAp: 9, currentAp: 9 });
    const battleNpc = await createToken(store, gm, 'BattleOnly', { maxAp: 9, currentAp: 9 });

    const echoPlayerPlacement = await placePlayerSheet(store, playerA, echoPlayer);
    const twinPlayerPlacement = await placePlayerSheet(store, playerB, twinPlayer);
    const echoPlacement = await placeToken(store, gm, echoNpc.tokenId);
    const twinPlacement = await placeToken(store, gm, twinNpc.tokenId);
    const twinCopy = await executeTokenCommand(store, gm, {
      type: 'board-token:duplicate', id: twinPlacement,
    }) as { boardTokenId: string };
    const weakPlacement = await placeToken(store, gm, weakNpc.tokenId);
    await placeToken(store, gm, battleNpc.tokenId, 'battle');

    // Decorative images are not board tokens and must never join initiative.
    const layer = store.getLayers('board')[0]!;
    executeBoardCommand(store, gm, { type: 'object:create', assetId: 'art', layerId: layer.id, x: 0, y: 0 });

    const initiative = await generate(store, gm);
    assert.equal(initiative.round, 1);
    assert.deepEqual(
      initiative.entries.map((entry) => entry.name),
      ['Echo', 'Echo', 'Twin', 'Twin', 'Twin', 'Weak'],
      'AP descending, player before NPC on ties, stable placement order on full ties',
    );
    assert.deepEqual(initiative.entries.map((entry) => entry.kind), ['player', 'npc', 'player', 'npc', 'npc', 'npc']);
    assert.deepEqual(initiative.entries.map((entry) => entry.currentAp), [7, 7, 5, 5, 5, 1]);
    assert.deepEqual(initiative.entries.map((entry) => entry.maxAp), [7, 7, 5, 5, 5, 3]);
    assert.deepEqual(initiative.entries.map((entry) => entry.round), [1, 1, 1, 1, 1, 1]);
    assert.deepEqual(initiative.entries.map((entry) => entry.instanceLabel), [1, 2, 1, 2, 3, null]);
    assert.equal(initiative.currentEntryId, initiative.entries[0]!.id);

    const byName = initiative.entries;
    assert.equal(byName[0]!.sheetId, echoPlayer);
    assert.equal(byName[0]!.placementId, echoPlayerPlacement);
    assert.equal(byName[0]!.tokenId, null);
    assert.equal(byName[1]!.sheetId, echoNpc.sheetId);
    assert.equal(byName[1]!.placementId, echoPlacement);
    assert.equal(byName[1]!.tokenId, echoNpc.tokenId);
    assert.equal(byName[2]!.sheetId, twinPlayer);
    assert.equal(byName[2]!.placementId, twinPlayerPlacement);
    assert.equal(byName[2]!.tokenId, null);
    assert.equal(byName[3]!.sheetId, twinNpc.sheetId);
    assert.equal(byName[3]!.placementId, twinPlacement);
    assert.equal(byName[4]!.sheetId, twinNpc.sheetId);
    assert.equal(byName[4]!.placementId, twinCopy.boardTokenId);
    assert.equal(byName[4]!.tokenId, twinNpc.tokenId);
    assert.equal(byName[5]!.sheetId, weakNpc.sheetId);
    assert.equal(byName[5]!.placementId, weakPlacement);
    assert.equal(new Set(initiative.entries.map((entry) => entry.id)).size, 6);
    assert.equal(new Set(initiative.entries.map((entry) => entry.placementId)).size, 6);
    assert.equal(initiative.entries.some((entry) => entry.sheetId === ghostPlayer), false, 'unplaced player is excluded');
    assert.equal(initiative.entries.some((entry) => entry.sheetId === benchNpc.sheetId), false, 'unplaced NPC is excluded');
    assert.equal(initiative.entries.some((entry) => entry.sheetId === battleNpc.sheetId), false, 'other scene is excluded');
    assert.equal(initiative.entries.some((entry) => entry.name === 'art'), false, 'decorative object is excluded');

    // Switching the active scene keeps only placements of that scene.
    store.setActiveScene('battle');
    await reconcileSystemInitiative(store);
    const battleInitiative = store.getInitiative();
    assert.deepEqual(battleInitiative.entries.map((entry) => entry.sheetId), [battleNpc.sheetId]);
    store.setActiveScene('board');
    await reconcileSystemInitiative(store);
    assert.equal(store.getInitiative().entries.length, 6);
    assert.equal(new Set(store.getInitiative().entries.map((entry) => entry.id)).size, 6);
  }));

test('Nechronica initiative: sheet AP, delta and Maximum AP changes re-sort immediately without duplicates', () =>
  withStore('auto-sort', async (store, { gm, playerA, playerB }) => {
    const ari = await createCharacter(store, gm, 'Ari', playerA);
    const bo = await createCharacter(store, gm, 'Bo', playerB);
    const npc = await createToken(store, gm, 'Enemy', { maxAp: 6, currentAp: 4 });
    await setAp(store, gm, ari, { maxAp: 6, currentAp: 4 });
    await setAp(store, gm, bo, { maxAp: 6, currentAp: 4 });
    await placePlayerSheet(store, playerA, ari);
    await placePlayerSheet(store, playerB, bo);
    await placeToken(store, gm, npc.tokenId);

    const generated = await generate(store, gm);
    assert.deepEqual(generated.entries.map((entry) => entry.name), ['Ari', 'Bo', 'Enemy'], 'player tie order before NPC');
    const ids = generated.entries.map((entry) => entry.id).sort();

    // Player edits own sheet through the same sheet command as the sheet form.
    await setAp(store, playerB, bo, { currentAp: 5 });
    let initiative = store.getInitiative();
    assert.deepEqual(initiative.entries.map((entry) => entry.name), ['Bo', 'Ari', 'Enemy']);
    assert.equal(initiative.entries[0]!.currentAp, 5);
    assert.equal(sheetData(store, bo).profile.currentAp, 5);
    assert.deepEqual(initiative.entries.map((entry) => entry.id).sort(), ids);

    // Delta keeps rapid changes additive and never overwrites a fresher value.
    await Promise.all([
      executeSheetCommand(store, playerB, { type: 'sheet:nechronica:ap', sheetId: bo, currentApDelta: -1 }),
      executeSheetCommand(store, playerB, { type: 'sheet:nechronica:ap', sheetId: bo, currentApDelta: -1 }),
    ]);
    initiative = store.getInitiative();
    assert.equal(sheetData(store, bo).profile.currentAp, 3);
    assert.equal(initiative.entries.find((entry) => entry.sheetId === bo)!.currentAp, 3);
    assert.deepEqual(initiative.entries.map((entry) => entry.name), ['Ari', 'Enemy', 'Bo']);

    // Maximum AP is mirrored and changing it re-sorts on ties.
    await setAp(store, gm, npc.sheetId, { maxAp: 10, currentAp: 4 });
    initiative = store.getInitiative();
    assert.equal(initiative.entries.find((entry) => entry.sheetId === npc.sheetId)!.maxAp, 10);
    assert.equal(sheetData(store, npc.sheetId).profile.maxAp, 10);
    assert.deepEqual(initiative.entries.map((entry) => entry.name), ['Ari', 'Enemy', 'Bo']);
    await setAp(store, gm, npc.sheetId, { currentAp: 6 });
    initiative = store.getInitiative();
    assert.deepEqual(initiative.entries.map((entry) => entry.name), ['Enemy', 'Ari', 'Bo']);
    assert.equal(initiative.round, 1);
    assert.equal(initiative.currentEntryId, initiative.entries[0]!.id);
    assert.deepEqual(initiative.entries.map((entry) => entry.id).sort(), ids);
  }));

/* ---------- Round transitions and negative AP ---------- */

test('Nechronica initiative: AP <= 0 advances rounds with overspend carry and active-round ordering', () =>
  withStore('rounds', async (store, { gm, playerA, playerB }) => {
    const ari = await createCharacter(store, gm, 'Ari', playerA);
    const bo = await createCharacter(store, gm, 'Bo', playerB);
    const npc = await createToken(store, gm, 'Enemy', { maxAp: 3, currentAp: 3 });
    await setAp(store, gm, ari, { maxAp: 5, currentAp: 5 });
    await setAp(store, gm, bo, { maxAp: 4, currentAp: 4 });
    await placePlayerSheet(store, playerA, ari);
    await placePlayerSheet(store, playerB, bo);
    await placeToken(store, gm, npc.tokenId);

    let initiative = await generate(store, gm);
    assert.deepEqual(initiative.entries.map((entry) => entry.name), ['Ari', 'Bo', 'Enemy']);

    // Current AP 0 moves to the next round with full Maximum AP.
    await setAp(store, gm, ari, { currentAp: 0 });
    initiative = store.getInitiative();
    assert.equal(initiative.round, 1, 'others are still in round 1');
    assert.equal(sheetData(store, ari).profile.currentAp, 5);
    assert.deepEqual(
      initiative.entries.map((entry) => [entry.name, entry.round, entry.currentAp]),
      [['Bo', 1, 4], ['Enemy', 1, 3], ['Ari', 2, 5]],
      'future round stays after all active current-round participants',
    );
    assert.equal(initiative.currentEntryId, initiative.entries.find((entry) => entry.name === 'Bo')!.id);

    // Negative AP pays the overspend out of the next round's Maximum AP.
    await setAp(store, gm, bo, { currentAp: -2 });
    initiative = store.getInitiative();
    assert.equal(initiative.round, 1, 'Enemy is still in round 1');
    assert.equal(sheetData(store, bo).profile.currentAp, 2, '4 Maximum AP - 2 overspend = 2');
    assert.deepEqual(
      initiative.entries.map((entry) => [entry.name, entry.round, entry.currentAp]),
      [['Enemy', 1, 3], ['Ari', 2, 5], ['Bo', 2, 2]],
    );

    // Finishing the last current-round participant advances the global round.
    await setAp(store, gm, npc.sheetId, { currentAp: 0 });
    initiative = store.getInitiative();
    assert.equal(initiative.round, 2);
    assert.deepEqual(
      initiative.entries.map((entry) => [entry.name, entry.round, entry.currentAp]),
      [['Ari', 2, 5], ['Enemy', 2, 3], ['Bo', 2, 2]],
    );
    assert.equal(initiative.currentEntryId, initiative.entries[0]!.id);

    // Overspend exactly equal to Maximum AP skips one extra round instead of
    // landing on 0 AP again (Ari 2 -> 3 would be 0, so the next round is 4).
    await setAp(store, gm, ari, { currentAp: -5 });
    initiative = store.getInitiative();
    const ariEntry = initiative.entries.find((entry) => entry.sheetId === ari)!;
    assert.deepEqual([ariEntry.round, ariEntry.currentAp], [4, 5]);
    assert.equal(sheetData(store, ari).profile.currentAp, 5);
    assert.equal(initiative.round, 2);

    // Larger overspend carries through several full rounds until positive.
    // Bo at round 2 with Maximum 4: -9 => next AP -5, two extra rounds => round 5, AP 3.
    await setAp(store, gm, bo, { currentAp: -9 });
    initiative = store.getInitiative();
    const boEntry = initiative.entries.find((entry) => entry.sheetId === bo)!;
    assert.deepEqual([boEntry.round, boEntry.currentAp], [5, 3]);
    assert.equal(sheetData(store, bo).profile.currentAp, 3);

    // Enemy at round 2 finishes; global round becomes 3 even while others are ahead.
    await setAp(store, gm, npc.sheetId, { currentAp: 0 });
    initiative = store.getInitiative();
    assert.equal(initiative.round, 3);
    assert.deepEqual(
      initiative.entries.map((entry) => [entry.name, entry.round, entry.currentAp]),
      [['Enemy', 3, 3], ['Ari', 4, 5], ['Bo', 5, 3]],
    );
    assert.equal(new Set(initiative.entries.map((entry) => entry.id)).size, 3);
  }));

test('Nechronica initiative: zero Maximum AP never enters an endless transition', () =>
  withStore('zero-max', async (store, { gm }) => {
    const npc = await createToken(store, gm, 'Statue', { maxAp: 0, currentAp: 0 });
    await placeToken(store, gm, npc.tokenId);
    const initiative = await generate(store, gm);
    assert.equal(initiative.round, 1);
    assert.equal(initiative.entries.length, 1);
    assert.equal(initiative.entries[0]!.round, 1);
    assert.equal(initiative.entries[0]!.currentAp, 0);
    assert.equal(initiative.entries[0]!.maxAp, 0);
    await reconcileSystemInitiative(store);
    await reconcileSystemInitiative(store);
    assert.equal(store.getInitiative().entries[0]!.round, 1);
    assert.equal(sheetData(store, npc.sheetId).profile.currentAp, 0);
  }));

/* ---------- Destroyed and restore ---------- */

test('Nechronica initiative: destroyed tokens leave the active ladder, keep max AP and restore into a permissible round', () =>
  withStore('destroyed', async (store, { gm, playerA, playerB }) => {
    const ari = await createCharacter(store, gm, 'Ari', playerA);
    const npc = await createToken(store, gm, 'Enemy', { maxAp: 4, currentAp: 4 });
    await setAp(store, gm, ari, { maxAp: 5, currentAp: 5 });
    await placePlayerSheet(store, playerA, ari);
    await placeToken(store, gm, npc.tokenId);
    const initiative = await generate(store, gm);
    const ariEntry = initiative.entries.find((entry) => entry.sheetId === ari)!;
    const npcEntry = initiative.entries.find((entry) => entry.sheetId === npc.sheetId)!;

    // Only the GM may manage destruction.
    await assert.rejects(
      () => executeInitiativeCommand(store, playerA, { type: 'initiative:set-destroyed', entryId: ariEntry.id, destroyed: true }),
      /только ведущий/i,
    );
    await assert.rejects(
      () => executeInitiativeCommand(store, playerA, { type: 'initiative:generate' }),
      /только ведущий/i,
    );
    await assert.rejects(
      () => executeInitiativeCommand(store, playerA, { type: 'initiative:clear' }),
      /только ведущий/i,
    );

    await executeInitiativeCommand(store, gm, { type: 'initiative:set-destroyed', entryId: ariEntry.id, destroyed: true });
    let state = store.getInitiative();
    const destroyedAri = state.entries.find((entry) => entry.id === ariEntry.id)!;
    assert.equal(destroyedAri.destroyed, true);
    assert.equal(destroyedAri.currentAp, 0);
    assert.equal(destroyedAri.maxAp, 5);
    assert.equal(sheetData(store, ari).profile.currentAp, 0);
    assert.equal(sheetData(store, ari).profile.maxAp, 5);

    // Destroyed participant does not block the active round from advancing.
    await setAp(store, gm, npc.sheetId, { currentAp: 0 });
    state = store.getInitiative();
    assert.equal(state.round, 2, 'only active Enemy determines the active round');
    assert.equal(state.entries.find((entry) => entry.id === npcEntry.id)!.round, 2);
    assert.equal(sheetData(store, npc.sheetId).profile.currentAp, 4);

    // Restore: full Maximum AP and at least the current active round (not its
    // old round 1, and never an unstarted round beyond the current one).
    await executeInitiativeCommand(store, gm, { type: 'initiative:set-destroyed', entryId: ariEntry.id, destroyed: false });
    state = store.getInitiative();
    const restoredAri = state.entries.find((entry) => entry.id === ariEntry.id)!;
    assert.equal(restoredAri.destroyed, false);
    assert.equal(restoredAri.round, 2);
    assert.equal(restoredAri.currentAp, 5);
    assert.equal(restoredAri.maxAp, 5);
    assert.equal(sheetData(store, ari).profile.currentAp, 5);
    assert.deepEqual(state.entries.map((entry) => [entry.name, entry.round, entry.currentAp]), [
      ['Ari', 2, 5], ['Enemy', 2, 4],
    ]);
    assert.equal(state.currentEntryId, restoredAri.id);

    // Destroy everyone: entries stay in battle state and are not removed.
    await executeInitiativeCommand(store, gm, { type: 'initiative:set-destroyed', entryId: ariEntry.id, destroyed: true });
    await executeInitiativeCommand(store, gm, { type: 'initiative:set-destroyed', entryId: npcEntry.id, destroyed: true });
    state = store.getInitiative();
    assert.equal(state.round, 2);
    assert.equal(state.entries.length, 2);
    assert.equal(state.entries.every((entry) => entry.destroyed === true && entry.currentAp === 0), true);
    assert.equal(state.currentEntryId, null);
    assert.equal(state.entries.find((entry) => entry.id === ariEntry.id)!.maxAp, 5);
    assert.equal(state.entries.find((entry) => entry.id === npcEntry.id)!.maxAp, 4);

    // Restoring while nobody else is active uses the current active round.
    await executeInitiativeCommand(store, gm, { type: 'initiative:set-destroyed', entryId: npcEntry.id, destroyed: false });
    state = store.getInitiative();
    assert.equal(state.entries.find((entry) => entry.id === npcEntry.id)!.round, 2);
    assert.equal(state.entries.find((entry) => entry.id === npcEntry.id)!.currentAp, 4);
    assert.equal(state.round, 2);

    // Repeated commands are idempotent and unknown entries/fields are rejected.
    const repeated = await executeInitiativeCommand(store, gm, {
      type: 'initiative:set-destroyed', entryId: npcEntry.id, destroyed: false,
    }) as RoomInitiative;
    assert.equal(repeated.entries.find((entry) => entry.id === npcEntry.id)!.currentAp, 4);
    await assert.rejects(
      () => executeInitiativeCommand(store, gm, { type: 'initiative:set-destroyed', entryId: 'missing', destroyed: true }),
      /не найден/i,
    );
    await assert.rejects(
      () => executeInitiativeCommand(store, gm, { type: 'initiative:set-destroyed', entryId: npcEntry.id, destroyed: 'yes' }),
      /состояние/i,
    );
    await assert.rejects(
      () => executeInitiativeCommand(store, gm, { type: 'initiative:set-destroyed', entryId: npcEntry.id, destroyed: true, extra: 1 }),
      /недопустимые поля/i,
    );
    void playerB;
  }));

/* ---------- Roll AP cost and idempotency ---------- */

test('Nechronica roll: AP cost deducts from the matching sheet atomically, is idempotent and updates initiative', () =>
  withStore('roll-ap', async (store, { gm, playerA, playerB }) => {
    const roller = await createCharacter(store, gm, 'Roller', playerA);
    await setAp(store, gm, roller, { maxAp: 5, currentAp: 3 });
    await placePlayerSheet(store, playerA, roller);
    const enemy = await createToken(store, gm, 'Enemy', { maxAp: 4, currentAp: 2 });
    await placeToken(store, gm, enemy.tokenId);
    await generate(store, gm);

    const selfNull = await roll(store, playerA, {
      type: 'dice:nechronica', bonus: 1, actorId: null, sheetId: roller, apCost: 0,
    });
    assert.equal(selfNull.actorId, playerA.participantId);
    assert.equal(selfNull.authorId, playerA.participantId);
    assert.equal(sheetData(store, roller).profile.currentAp, 3, 'zero AP cost changes nothing');
    const first = await roll(store, playerA, {
      type: 'dice:nechronica', bonus: 1, sheetId: roller, apCost: 2, requestId: 'roll-ap-1',
    });
    assert.equal(first.authorId, playerA.participantId);
    assert.equal(first.actorId, playerA.participantId);
    assert.equal(first.requestId, 'roll-ap-1');
    assert.equal(sheetData(store, roller).profile.currentAp, 1);
    assert.equal(store.getInitiative().entries.find((entry) => entry.sheetId === roller)!.currentAp, 1);
    assert.equal(store.getDiceRolls().length, 2, 'each accepted roll is persisted once');

    // Reprocessing the same request returns the stored event and never charges twice.
    const duplicate = await roll(store, playerA, {
      type: 'dice:nechronica', bonus: 1, sheetId: roller, apCost: 2, requestId: 'roll-ap-1',
    });
    assert.equal(duplicate.id, first.id);
    assert.equal(sheetData(store, roller).profile.currentAp, 1);
    assert.equal(store.getDiceRolls().length, 2);

    // Rerolls do not pay AP.
    const rerolled = await roll(store, playerA, { type: 'dice:reroll', rollId: first.id }, 8);
    assert.equal(rerolled.rerollOf, first.id);
    assert.equal(sheetData(store, roller).profile.currentAp, 1);
    assert.equal(store.getDiceRolls().length, 3);

    // Overspending carries into the next round immediately.
    await roll(store, playerA, {
      type: 'dice:nechronica', bonus: 0, sheetId: roller, apCost: 4, requestId: 'roll-ap-2',
    });
    assert.equal(sheetData(store, roller).profile.currentAp, 2, '1 - 4 = -3, then 5 - 3 = 2 next round');
    const rollerEntry = store.getInitiative().entries.find((entry) => entry.sheetId === roller)!;
    assert.deepEqual([rollerEntry.round, rollerEntry.currentAp], [2, 2]);
    assert.equal(store.getDiceRolls().length, 4);

    // A GM may pay from a concrete NPC token sheet.
    await roll(store, gm, {
      type: 'dice:nechronica', bonus: 1, actorId: enemy.sheetId, apCost: 2, requestId: 'gm-npc-ap-1',
    }, 6);
    assert.equal(sheetData(store, enemy.sheetId).profile.currentAp, 4, '2 - 2 = 0 transitions to round 2 with 4 AP');
    const enemyEntry = store.getInitiative().entries.find((entry) => entry.sheetId === enemy.sheetId)!;
    assert.deepEqual([enemyEntry.round, enemyEntry.currentAp], [2, 4]);
    assert.equal(store.getInitiative().round, 2);
    assert.equal(store.getDiceRolls().length, 5);
    const storedNpcRoll = store.getDiceRolls().find((entry) => entry.requestId === 'gm-npc-ap-1')!;
    assert.equal(storedNpcRoll.authorId, gm.participantId);
    assert.equal(storedNpcRoll.actorId, enemy.sheetId);
    const repeatedNpc = await roll(store, gm, {
      type: 'dice:nechronica', bonus: 1, actorId: enemy.sheetId, apCost: 2, requestId: 'gm-npc-ap-1',
    }, 6);
    assert.equal(repeatedNpc.id, storedNpcRoll.id);
    assert.equal(sheetData(store, enemy.sheetId).profile.currentAp, 4);
    assert.equal(store.getDiceRolls().length, 5);

    // Rejections leave AP and history untouched.
    const before = store.getDiceRolls().length;
    const apBefore = sheetData(store, roller).profile.currentAp;
    const enemyApBefore = sheetData(store, enemy.sheetId).profile.currentAp;
    for (const command of [
      { type: 'dice:nechronica', bonus: 0, apCost: 1 },
      { type: 'dice:nechronica', bonus: 0, sheetId: enemy.sheetId, apCost: 1 },
      { type: 'dice:nechronica', bonus: 0, actorId: enemy.sheetId, apCost: 1 },
      { type: 'dice:nechronica', bonus: 0, actorId: playerB.participantId, sheetId: roller, apCost: 1 },
      { type: 'dice:nechronica', bonus: 0, sheetId: roller, apCost: -1 },
      { type: 'dice:nechronica', bonus: 0, sheetId: roller, apCost: 1.5 },
      { type: 'dice:nechronica', bonus: 0, sheetId: roller, apCost: '1' },
      { type: 'dice:nechronica', bonus: 0, sheetId: roller, apCost: 1_000_000_001 },
      { type: 'dice:nechronica', bonus: 0, sheetId: roller, apCost: 1, requestId: 42 },
      { type: 'dice:nechronica', bonus: 0, sheetId: roller, apCost: 1, requestId: '' },
      { type: 'dice:nechronica', bonus: 0, sheetId: roller, apCost: 1, requestId: 'x'.repeat(97) },
    ]) {
      await assert.rejects(() => roll(store, playerA, command), (error: unknown) => error instanceof Error);
    }
    for (const command of [
      { type: 'dice:nechronica', bonus: 0, apCost: 1 },
      { type: 'dice:nechronica', bonus: 0, actorId: roller, apCost: 1 },
      { type: 'dice:nechronica', bonus: 0, actorId: enemy.sheetId, sheetId: enemy.sheetId, apCost: 1 },
    ]) {
      await assert.rejects(() => roll(store, gm, command), (error: unknown) => error instanceof Error);
    }
    assert.equal(sheetData(store, roller).profile.currentAp, apBefore);
    assert.equal(sheetData(store, enemy.sheetId).profile.currentAp, enemyApBefore);
    assert.equal(store.getDiceRolls().length, before);
  }));

/* ---------- WebSocket synchronization and reconnect ---------- */

interface TestClient {
  socket: WebSocket;
  messages: Record<string, unknown>[];
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`${label} timeout`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function connectClient(host: string, origin: string, cookie: string): Promise<{ client: TestClient; state: Record<string, unknown> }> {
  const socket = new WebSocket(`ws://${host}/ws`, { headers: { origin, cookie } });
  const client: TestClient = { socket, messages: [] };
  socket.on('message', (raw) => client.messages.push(JSON.parse(raw.toString()) as Record<string, unknown>));
  const initialState = nextMessage(socket, (message) => message.type === 'room:state', 'initial room state');
  await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  return { client, state: await initialState };
}

function sendWsCommand(client: TestClient, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const requestId = String(payload.requestId);
  const ack = nextMessage(
    client.socket,
    (message) => message.type === 'command:result' && message.requestId === requestId,
    `ack ${requestId}`,
  );
  client.socket.send(JSON.stringify(payload));
  return ack;
}

test('Nechronica initiative: WebSocket sync, AP deltas, destroy/restore and reconnect', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-nechronica-initiative-sync-'));
  const config = configFor(dataDir);
  const store = new RoomStore(dataDir, config.roomName);
  store.initializeSystem('nechronica', '1.3.0');
  const app = await buildServer({ config, store, logger: false });
  const sockets: WebSocket[] = [];
  try {
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const { host } = new URL(baseUrl);
    const origin = `http://${host}`;
    const login = async (name: string, role: 'gm' | 'player') => {
      const response = await app.inject({
        method: 'POST', url: '/api/session', headers: { origin, host },
        payload: { name, role, roomCode: config.roomCode, gmPassword: role === 'gm' ? config.gmPassword : undefined },
      });
      assert.equal(response.statusCode, 200);
      return {
        cookie: (response.headers['set-cookie'] as string).split(';')[0]!,
        identity: response.json().identity as { participantId: string },
      };
    };
    const gmLogin = await login('Keeper', 'gm');
    const playerLogin = await login('Ari', 'player');
    const gm: Identity = { participantId: gmLogin.identity.participantId, name: 'Keeper', role: 'gm' };
    const player: Identity = { participantId: playerLogin.identity.participantId, name: 'Ari', role: 'player' };

    store.createAsset({ id: 'art', sha256: 'sync-art', mimeType: 'image/png', originalName: 'art.png', size: 4, width: 8, height: 8 });
    const playerSheet = await createCharacter(store, gm, 'Doll', player);
    await setAp(store, gm, playerSheet, { maxAp: 5, currentAp: 5 });
    await placePlayerSheet(store, player, playerSheet);
    const enemy = await createToken(store, gm, 'Enemy', { maxAp: 4, currentAp: 2 });
    await executeTokenCommand(store, gm, { type: 'token:visibility:set', tokenId: enemy.tokenId, visibleToPlayers: true });
    await placeToken(store, gm, enemy.tokenId);

    const gmConnection = await connectClient(host, origin, gmLogin.cookie);
    const playerConnection = await connectClient(host, origin, playerLogin.cookie);
    sockets.push(gmConnection.client.socket, playerConnection.client.socket);
    await waitFor(
      () => gmConnection.client.messages.filter((message) => message.type === 'room:state').length >= 2,
      'initial GM broadcast',
    );
    gmConnection.client.messages.length = 0;
    playerConnection.client.messages.length = 0;

    const generatedState = nextMessage(gmConnection.client.socket, (message) => message.type === 'room:state', 'generated state');
    const generatedPlayerState = nextMessage(playerConnection.client.socket, (message) => message.type === 'room:state', 'generated player state');
    const generateAck = await sendWsCommand(gmConnection.client, { type: 'initiative:generate', requestId: 'generate-1' });
    assert.equal(generateAck.ok, true);
    const [generated, generatedForPlayer] = await Promise.all([generatedState, generatedPlayerState]) as [
      { initiative: RoomInitiative },
      { initiative: RoomInitiative },
    ];
    assert.deepEqual(generatedForPlayer.initiative.entries.map((entry) => entry.name), ['Doll', 'Enemy']);
    assert.deepEqual(generated.initiative.entries.map((entry) => entry.name), ['Doll', 'Enemy']);
    assert.equal(generated.initiative.entries.length, 2);
    const playerEntry = generated.initiative.entries.find((entry) => entry.sheetId === playerSheet)!;
    const enemyEntry = generated.initiative.entries.find((entry) => entry.sheetId === enemy.sheetId)!;

    // Player AP delta is broadcast incrementally with the re-sorted initiative.
    gmConnection.client.messages.length = 0;
    playerConnection.client.messages.length = 0;
    const gmSheetUpdate = nextMessage(gmConnection.client.socket, (message) => message.type === 'sheet:updated', 'GM sheet update');
    const playerSheetUpdate = nextMessage(playerConnection.client.socket, (message) => message.type === 'sheet:updated', 'player sheet update');
    const apAck = await sendWsCommand(playerConnection.client, {
      type: 'sheet:nechronica:ap', sheetId: playerSheet, currentApDelta: -1, requestId: 'ap-delta-1',
    });
    assert.equal(apAck.ok, true);
    const [gmUpdate, playerUpdate] = await Promise.all([gmSheetUpdate, playerSheetUpdate]);
    for (const update of [gmUpdate, playerUpdate]) {
      const sheet = update.sheet as CharacterSheet;
      const initiative = update.initiative as RoomInitiative;
      assert.equal((sheet.systemData as NechronicaSheetData).profile.currentAp, 4);
      assert.equal(initiative.entries.find((entry) => entry.id === playerEntry.id)!.currentAp, 4);
      assert.deepEqual(initiative.entries.map((entry) => entry.name), ['Doll', 'Enemy']);
    }
    assert.equal(gmConnection.client.messages.filter((message) => message.type === 'room:state').length, 0);
    assert.equal(playerConnection.client.messages.filter((message) => message.type === 'room:state').length, 0);

    // Players cannot generate or destroy, and a rejected command broadcasts nothing.
    const forbidden = await sendWsCommand(playerConnection.client, { type: 'initiative:generate', requestId: 'forbidden-1' });
    assert.equal(forbidden.ok, false);
    const forbiddenDestroy = await sendWsCommand(playerConnection.client, {
      type: 'initiative:set-destroyed', entryId: enemyEntry.id, destroyed: true, requestId: 'forbidden-2',
    });
    assert.equal(forbiddenDestroy.ok, false);

    // GM destroys the enemy; full state reaches both clients.
    const gmDestroyed = nextMessage(gmConnection.client.socket, (message) => message.type === 'room:state', 'GM destroyed state');
    const playerDestroyed = nextMessage(playerConnection.client.socket, (message) => message.type === 'room:state', 'player destroyed state');
    const destroyAck = await sendWsCommand(gmConnection.client, {
      type: 'initiative:set-destroyed', entryId: enemyEntry.id, destroyed: true, requestId: 'destroy-1',
    });
    assert.equal(destroyAck.ok, true);
    for (const message of await Promise.all([gmDestroyed, playerDestroyed])) {
      const initiative = (message as { initiative: RoomInitiative }).initiative;
      const entry = initiative.entries.find((candidate) => candidate.id === enemyEntry.id)!;
      assert.equal(entry.destroyed, true);
      assert.equal(entry.currentAp, 0);
      assert.equal(entry.maxAp, 4);
      assert.equal(initiative.entries.length, 2);
    }

    // Player AP reaches 0 through the sheet and advances the round in sync.
    gmConnection.client.messages.length = 0;
    playerConnection.client.messages.length = 0;
    const gmZero = nextMessage(gmConnection.client.socket, (message) => message.type === 'sheet:updated', 'GM zero update');
    const playerZero = nextMessage(playerConnection.client.socket, (message) => message.type === 'sheet:updated', 'player zero update');
    const zeroAck = await sendWsCommand(playerConnection.client, {
      type: 'sheet:nechronica:ap', sheetId: playerSheet, currentAp: 0, requestId: 'ap-zero-1',
    });
    assert.equal(zeroAck.ok, true);
    for (const update of await Promise.all([gmZero, playerZero])) {
      const sheet = update.sheet as CharacterSheet;
      const initiative = update.initiative as RoomInitiative;
      assert.equal((sheet.systemData as NechronicaSheetData).profile.currentAp, 5);
      assert.equal(initiative.round, 2);
      const entry = initiative.entries.find((candidate) => candidate.id === playerEntry.id)!;
      assert.deepEqual([entry.round, entry.currentAp], [2, 5]);
    }

    // Reconnect receives the persisted initiative, AP and destroyed state.
    playerConnection.client.socket.close();
    const reconnected = await connectClient(host, origin, playerLogin.cookie);
    sockets.push(reconnected.client.socket);
    const snapshot = reconnected.state as { initiative: RoomInitiative; sheets: CharacterSheet[] };
    assert.equal(snapshot.initiative.round, 2);
    assert.equal(snapshot.initiative.entries.length, 2);
    const restoredEnemy = snapshot.initiative.entries.find((entry) => entry.id === enemyEntry.id)!;
    assert.equal(restoredEnemy.destroyed, true);
    assert.equal(restoredEnemy.currentAp, 0);
    assert.equal(snapshot.initiative.entries.find((entry) => entry.id === playerEntry.id)!.round, 2);
    const restoredPlayerSheet = snapshot.sheets.find((sheet) => sheet.id === playerSheet)!;
    assert.equal((restoredPlayerSheet.systemData as NechronicaSheetData).profile.currentAp, 5);

    // GM restores the enemy over WebSocket and the player sees it active again.
    const restoreState = nextMessage(
      reconnected.client.socket,
      (message) => message.type === 'room:state'
        && ((message.initiative as RoomInitiative | undefined)?.entries
          .find((entry) => entry.id === enemyEntry.id)?.destroyed === false),
      'restore state',
    );
    const restoreAck = await sendWsCommand(gmConnection.client, {
      type: 'initiative:set-destroyed', entryId: enemyEntry.id, destroyed: false, requestId: 'restore-1',
    });
    assert.equal(restoreAck.ok, true);
    const restoredState = await restoreState as { initiative: RoomInitiative };
    const restoredEnemyEntry = restoredState.initiative.entries.find((entry) => entry.id === enemyEntry.id)!;
    assert.equal(restoredEnemyEntry.destroyed, false);
    assert.equal(restoredEnemyEntry.round, 2);
    assert.equal(restoredEnemyEntry.currentAp, 4);
  } finally {
    await Promise.all(sockets.map((socket) => new Promise<void>((resolve) => {
      if (socket.readyState === WebSocket.CLOSED) return resolve();
      socket.once('close', () => resolve());
      socket.close();
    })));
    await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

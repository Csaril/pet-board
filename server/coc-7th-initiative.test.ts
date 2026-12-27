import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { parseCoc7thSheetData } from '../src/modules/system/coc-7th/schema.js';
import { executeInitiativeCommand } from './initiative.js';
import { reconcileSystemInitiative } from './initiative-sync.js';
import { executeSheetCommand } from './sheets.js';
import { executeTokenCommand } from './tokens.js';
import { buildServer } from './index.js';
import { RoomStore, type Identity } from './store.js';
import { configFor, nextMessage } from './test-helpers.js';

const GM: Identity = { participantId: 'gm-coc-initiative', name: 'Keeper', role: 'gm' };

function tempDir(label: string): string {
  return mkdtempSync(join(tmpdir(), `tabletop-coc-initiative-${label}-`));
}

function withStore(
  label: string,
  run: (store: RoomStore, identities: { gm: Identity; playerA: Identity; playerB: Identity }) => void | Promise<void>,
): Promise<void> {
  return (async () => {
    const dataDir = tempDir(label);
    const store = new RoomStore(dataDir, 'CoC-7th Initiative');
    try {
      store.initializeSystem('coc-7th', '1.0.0');
      store.createSession('gm-session', { name: GM.name, role: 'gm' }, Date.now() + 60_000);
      store.createSession('player-a-session', { name: 'Ари', role: 'player' }, Date.now() + 60_000);
      store.createSession('player-b-session', { name: 'Бо', role: 'player' }, Date.now() + 60_000);
      store.createAsset({
        id: 'art', sha256: 'hash-art', mimeType: 'image/png', originalName: 'art.png',
        size: 4, width: 100, height: 100,
      });
      // Reset the cached GM identity to the real session participant id.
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

async function createCharacter(store: RoomStore, identity: Identity, name: string, owner: Identity): Promise<string> {
  const before = new Set(store.getSheets().map((sheet) => sheet.id));
  await executeSheetCommand(store, identity, { type: 'sheet:create', characterName: name });
  const created = store.getSheets().find((sheet) => !before.has(sheet.id));
  assert.ok(created, 'sheet:create must persist a character sheet');
  await executeSheetCommand(store, identity, { type: 'sheet:assign', id: created.id, playerId: owner.participantId });
  return created.id;
}

async function setField(
  store: RoomStore,
  identity: Identity,
  sheetId: string,
  field: string,
  value: unknown,
): Promise<void> {
  await executeSheetCommand(store, identity, { type: 'sheet:coc:field', sheetId, field, value });
}

async function createToken(
  store: RoomStore,
  identity: Identity,
  name: string,
): Promise<{ tokenId: string; sheetId: string }> {
  return await executeTokenCommand(store, identity, {
    type: 'token:create', name, assetId: 'art',
  }) as { tokenId: string; sheetId: string };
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

function sheetData(store: RoomStore, sheetId: string) {
  const sheet = store.getSheet(sheetId);
  assert.ok(sheet, `sheet ${sheetId} must exist`);
  return parseCoc7thSheetData(sheet.systemData);
}

async function prepareStats(
  store: RoomStore,
  identity: Identity,
  sheetId: string,
  dex: number,
  skills: Partial<Record<'fighting_brawl' | 'firearms_handgun' | 'firearms_rifle_shotgun', number>> = {},
): Promise<void> {
  await setField(store, identity, sheetId, 'characteristics.dex', dex);
  for (const [key, value] of Object.entries(skills)) {
    await setField(store, identity, sheetId, `skills.${key}`, value);
  }
}

/* ---------- Composition, sorting and +50 ---------- */

test('CoC-7th initiative: players and placed NPC tokens, sorting, +50 and active-scene rules', () => withStore('composition', async (store, { gm, playerA, playerB }) => {
  const playerSheetA = await createCharacter(store, gm, 'Следопыт', playerA);
  const playerSheetB = await createCharacter(store, gm, 'Без навыков', playerB);
  await prepareStats(store, gm, playerSheetA, 60, {
    fighting_brawl: 55,
    firearms_handgun: 30,
    firearms_rifle_shotgun: 20,
  });
  await prepareStats(store, gm, playerSheetB, 60);

  // Missing skills are zero and do not prevent generation.
  const gunner = await createToken(store, gm, 'Стрелок');
  await prepareStats(store, gm, gunner.sheetId, 70, { firearms_handgun: 35 });
  const brute = await createToken(store, gm, 'Громила');
  await prepareStats(store, gm, brute.sheetId, 60, {
    fighting_brawl: 55, firearms_handgun: 30, firearms_rifle_shotgun: 20,
  });
  const goblin = await createToken(store, gm, 'Гоблин');
  await prepareStats(store, gm, goblin.sheetId, 60);
  const hidden = await createToken(store, gm, 'Ненайденный');
  await prepareStats(store, gm, hidden.sheetId, 99);
  const battleOnly = await createToken(store, gm, 'Боевой');
  await prepareStats(store, gm, battleOnly.sheetId, 98);

  const gunnerPlacement = await placeToken(store, gm, gunner.tokenId);
  const brutePlacement = await placeToken(store, gm, brute.tokenId);
  const bruteCopy = await executeTokenCommand(store, gm, {
    type: 'board-token:duplicate', id: brutePlacement,
  }) as { boardTokenId: string };
  const goblinPlacement = await placeToken(store, gm, goblin.tokenId);
  await placeToken(store, gm, battleOnly.tokenId, 'battle');

  // Placing a player's own character sheet on the board must not duplicate the
  // player participant or treat it as an NPC token.
  store.createAsset({
    id: 'player-portrait', sha256: 'hash-player-portrait', mimeType: 'image/png',
    originalName: 'portrait.png', size: 4, width: 100, height: 100,
  });
  store.updateSheet(playerSheetA, { portraitAssetId: 'player-portrait' });
  const playerPlacement = await executeTokenCommand(store, playerA, {
    type: 'sheet:token:place', sheetId: playerSheetA, x: 10, y: 10,
  }) as { boardTokenId: string };

  await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });
  const initiative = store.getInitiative();
  assert.equal(initiative.round, 1);
  assert.deepEqual(
    initiative.entries.map((entry) => entry.name),
    ['Стрелок', 'Следопыт', 'Громила', 'Громила', 'Без навыков', 'Гоблин'],
    'effective DEX descending, max combat skill descending on ties, player above NPC on full ties; unplaced/hidden/battle-scene NPCs excluded',
  );
  assert.deepEqual(initiative.entries.map((entry) => entry.kind), ['npc', 'player', 'npc', 'npc', 'player', 'npc']);
  assert.deepEqual(
    initiative.entries.map((entry) => ({
      dexterity: entry.dexterity,
      topSkill: entry.topSkill,
      firearmReady: entry.firearmReady,
      speed: entry.speed,
    })),
    [
      { dexterity: 70, topSkill: 35, firearmReady: false, speed: 70 },
      { dexterity: 60, topSkill: 55, firearmReady: false, speed: 60 },
      { dexterity: 60, topSkill: 55, firearmReady: false, speed: 60 },
      { dexterity: 60, topSkill: 55, firearmReady: false, speed: 60 },
      { dexterity: 60, topSkill: 0, firearmReady: false, speed: 60 },
      { dexterity: 60, topSkill: 0, firearmReady: false, speed: 60 },
    ],
  );
  assert.equal(initiative.currentEntryId, initiative.entries[0]!.id, 'generation starts with the first participant current');
  // Each placement is its own participant; the same NPC token keeps its sheet link.
  const bruteEntries = initiative.entries.filter((entry) => entry.name === 'Громила');
  assert.equal(bruteEntries.length, 2);
  assert.deepEqual(bruteEntries.map((entry) => entry.instanceLabel), [1, 2]);
  assert.deepEqual(bruteEntries.map((entry) => entry.placementId).sort(), [brutePlacement, bruteCopy.boardTokenId].sort());
  assert.ok(bruteEntries.every((entry) => entry.sheetId === brute.sheetId));
  assert.ok(bruteEntries.every((entry) => entry.tokenId === brute.tokenId));
  // The player's board placement never creates a duplicate entry.
  assert.equal(initiative.entries.filter((entry) => entry.sheetId === playerSheetA).length, 1);
  assert.equal(initiative.entries.some((entry) => entry.placementId === playerPlacement.boardTokenId), false);
  assert.equal(initiative.entries.filter((entry) => entry.sheetId === playerSheetA)[0]!.placementId, `sheet:${playerSheetA}`);
  assert.equal(initiative.entries.some((entry) => entry.sheetId === hidden.sheetId), false);
  assert.equal(initiative.entries.some((entry) => entry.sheetId === battleOnly.sheetId), false);
  assert.ok(gunnerPlacement && goblinPlacement);
  // Every entry has a unique id, even two placements of one NPC.
  assert.equal(new Set(initiative.entries.map((entry) => entry.id)).size, initiative.entries.length);

  // Generating again rebuilds from the current roster and placements instead of duplicating.
  await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });
  assert.equal(store.getInitiative().entries.length, 6);
  assert.equal(new Set(store.getInitiative().entries.map((entry) => entry.id)).size, 6);

  // The +50 flag lives on the character sheet and never changes real DEX.
  await setField(store, playerA, playerSheetA, 'firearmReady', true);
  const updatedSheet = sheetData(store, playerSheetA);
  assert.equal(updatedSheet.firearmReady, true);
  assert.equal(updatedSheet.characteristics.dex, 60, 'real Dexterity stays untouched');
  const afterBonus = store.getInitiative();
  const scout = afterBonus.entries.find((entry) => entry.sheetId === playerSheetA)!;
  assert.equal(scout.dexterity, 60);
  assert.equal(scout.firearmReady, true);
  assert.equal(scout.speed, 110, '+50 applies only to effective initiative DEX');
  assert.equal(afterBonus.entries[0]!.sheetId, playerSheetA, 'editing the flag re-sorts the existing initiative');
  assert.equal(afterBonus.round, 1);
  assert.equal(afterBonus.entries.length, 6);
  // The flag is available to players for their own character sheet.
  await setField(store, playerA, playerSheetA, 'firearmReady', false);
  assert.equal(sheetData(store, playerSheetA).characteristics.dex, 60);
  const scoutOff = store.getInitiative().entries.find((entry) => entry.sheetId === playerSheetA)!;
  assert.equal(scoutOff.speed, 60);
  assert.equal(scoutOff.firearmReady, false);

  // Switching the active scene swaps NPC placements to that scene's tokens.
  store.setActiveScene('battle');
  await reconcileSystemInitiative(store);
  assert.deepEqual(store.getInitiative().entries.map((entry) => entry.name).sort(), ['Боевой', 'Без навыков', 'Следопыт'].sort());
  assert.equal(store.getInitiative().entries.some((entry) => entry.sheetId === battleOnly.sheetId), true);
  store.setActiveScene('board');
  await reconcileSystemInitiative(store);
  assert.equal(store.getInitiative().entries.length, 6);
}));

test('CoC-7th initiative: NPC firearm readiness is independent per token', () => withStore('independent-ready', async (store, { gm }) => {
  const original = await createToken(store, gm, 'Гуль');
  await prepareStats(store, gm, original.sheetId, 55, { firearms_handgun: 40 });
  await setField(store, gm, original.sheetId, 'firearmReady', true);
  const copy = await executeTokenCommand(store, gm, {
    type: 'token:duplicate', id: original.tokenId,
  }) as { tokenId: string; sheetId: string };
  assert.notEqual(copy.tokenId, original.tokenId);
  assert.notEqual(copy.sheetId, original.sheetId);
  await setField(store, gm, copy.sheetId, 'firearmReady', false);

  assert.equal(sheetData(store, original.sheetId).firearmReady, true);
  assert.equal(sheetData(store, copy.sheetId).firearmReady, false);
  assert.equal(sheetData(store, original.sheetId).characteristics.dex, 55);
  assert.equal(sheetData(store, copy.sheetId).characteristics.dex, 55);

  await placeToken(store, gm, original.tokenId);
  await placeToken(store, gm, copy.tokenId);
  await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });
  const entries = store.getInitiative().entries;
  assert.equal(entries.length, 2);
  const copyName = store.getSheet(copy.sheetId)!.characterName;
  assert.deepEqual(entries.map((entry) => entry.name), ['Гуль', copyName]);
  assert.deepEqual(entries.map((entry) => entry.instanceLabel), [null, null]);
  assert.deepEqual(entries.map((entry) => entry.firearmReady), [true, false]);
  assert.deepEqual(entries.map((entry) => entry.dexterity), [55, 55]);
  assert.deepEqual(entries.map((entry) => entry.topSkill), [40, 40]);
  assert.deepEqual(entries.map((entry) => entry.speed), [105, 55]);
  assert.equal(entries[0]!.sheetId, original.sheetId);
  assert.equal(entries[1]!.sheetId, copy.sheetId);

  // Turning the bonus off on the first token updates only that entry and re-sorts.
  await setField(store, gm, original.sheetId, 'firearmReady', false);
  const reconciled = store.getInitiative().entries;
  assert.deepEqual(reconciled.map((entry) => entry.firearmReady), [false, false]);
  assert.deepEqual(reconciled.map((entry) => entry.speed), [55, 55]);
  assert.equal(reconciled.length, 2);
  assert.equal(sheetData(store, copy.sheetId).firearmReady, false);
  assert.equal(sheetData(store, original.sheetId).characteristics.dex, 55);
}));

/* ---------- Automatic reconciliation and turn control ---------- */

test('CoC-7th initiative: sheet edits, skill ties, placements and turn state reconcile without duplicates', () => withStore('reconcile', async (store, { gm, playerA, playerB }) => {
  const sheetA = await createCharacter(store, gm, 'Ари', playerA);
  const sheetB = await createCharacter(store, gm, 'Бо', playerB);
  const npc = await createToken(store, gm, 'Культист');
  await prepareStats(store, gm, sheetA, 70, { fighting_brawl: 30 });
  await prepareStats(store, gm, sheetB, 50, { firearms_handgun: 45 });
  await prepareStats(store, gm, npc.sheetId, 60, { firearms_rifle_shotgun: 40 });
  const placement = await placeToken(store, gm, npc.tokenId);

  await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });
  assert.deepEqual(store.getInitiative().entries.map((entry) => entry.name), ['Ари', 'Культист', 'Бо']);
  const firstEntryId = store.getInitiative().entries[0]!.id;
  assert.equal(store.getInitiative().currentEntryId, firstEntryId);

  // Change DEX: initiative re-sorts immediately, keeps round and current participant.
  await setField(store, playerB, sheetB, 'characteristics.dex', 90);
  assert.deepEqual(store.getInitiative().entries.map((entry) => entry.name), ['Бо', 'Ари', 'Культист']);
  assert.equal(store.getInitiative().round, 1);
  assert.equal(store.getInitiative().currentEntryId, firstEntryId, 'current turn follows the same participant');
  assert.equal(store.getInitiative().entries.find((entry) => entry.id === firstEntryId)!.name, 'Ари');
  assert.equal(new Set(store.getInitiative().entries.map((entry) => entry.id)).size, 3);

  // Equal effective DEX: the max of the three combat skills decides.
  await setField(store, playerA, sheetA, 'characteristics.dex', 90);
  await setField(store, gm, npc.sheetId, 'characteristics.dex', 90);
  // B handgun 45, NPC rifle 40, A brawl 30.
  assert.deepEqual(store.getInitiative().entries.map((entry) => entry.name), ['Бо', 'Культист', 'Ари']);
  assert.deepEqual(store.getInitiative().entries.map((entry) => entry.topSkill), [45, 40, 30]);
  await setField(store, playerA, sheetA, 'skills.fighting_brawl', 60);
  assert.deepEqual(store.getInitiative().entries.map((entry) => entry.name), ['Ари', 'Бо', 'Культист']);
  assert.equal(store.getInitiative().entries[0]!.topSkill, 60);
  assert.equal(new Set(store.getInitiative().entries.map((entry) => entry.id)).size, 3);

  // Changing a different one of the three skills participates in the max.
  await setField(store, gm, npc.sheetId, 'skills.firearms_handgun', 65);
  assert.equal(store.getInitiative().entries.find((entry) => entry.sheetId === npc.sheetId)!.topSkill, 65);
  assert.deepEqual(store.getInitiative().entries.map((entry) => entry.name), ['Культист', 'Ари', 'Бо']);
  // The turn still belongs to Ари, now in second place.
  assert.equal(store.getInitiative().currentEntryId, firstEntryId);

  // A new NPC placement enters an already generated initiative without duplicates.
  const extra = await createToken(store, gm, 'Свидетель');
  await prepareStats(store, gm, extra.sheetId, 80);
  const extraPlacement = await placeToken(store, gm, extra.tokenId);
  assert.equal(store.getInitiative().entries.filter((entry) => entry.sheetId === extra.sheetId).length, 1);
  assert.equal(store.getInitiative().entries.length, 4);
  assert.equal(store.getInitiative().currentEntryId, firstEntryId);

  // Removing the placement removes the participant; another participant stays current.
  await executeTokenCommand(store, gm, { type: 'board-token:delete', id: extraPlacement });
  assert.equal(store.getInitiative().entries.some((entry) => entry.sheetId === extra.sheetId), false);
  assert.equal(store.getInitiative().entries.length, 3);
  assert.equal(store.getInitiative().currentEntryId, firstEntryId);

  // Repositioning an unrelated sheet (notes) keeps the GM's manual order.
  await executeInitiativeCommand(store, gm, {
    type: 'initiative:reorder',
    order: [...store.getInitiative().entries].reverse().map((entry) => entry.id),
  });
  const manualOrder = store.getInitiative().entries.map((entry) => entry.id);
  await setField(store, gm, sheetA, 'notesLeft', 'Заметка');
  assert.deepEqual(store.getInitiative().entries.map((entry) => entry.id), manualOrder,
    'unrelated edits update the displayed data without discarding a GM reorder');
  assert.equal(store.getInitiative().entries.find((entry) => entry.sheetId === sheetA)!.name, 'Ари');

  // Removing the current participant falls back to a valid entry.
  const currentBeforeRemoval = store.getInitiative().currentEntryId;
  assert.ok(currentBeforeRemoval);
  const npcEntry = store.getInitiative().entries.find((entry) => entry.sheetId === npc.sheetId)!;
  await executeInitiativeCommand(store, gm, { type: 'initiative:set-current', entryId: npcEntry.id });
  await executeTokenCommand(store, gm, { type: 'board-token:delete', id: placement });
  const afterRemoval = store.getInitiative();
  assert.equal(afterRemoval.entries.length, 2);
  assert.ok(afterRemoval.currentEntryId);
  assert.ok(afterRemoval.entries.some((entry) => entry.id === afterRemoval.currentEntryId));
  assert.equal(afterRemoval.currentEntryId === npcEntry.id, false);

  // Clearing leaves edits inert until the GM generates again.
  await executeInitiativeCommand(store, gm, { type: 'initiative:clear' });
  await setField(store, gm, sheetA, 'characteristics.dex', 20);
  assert.equal(store.getInitiative().round, 0);
  assert.deepEqual(store.getInitiative().entries, []);
  await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });
  assert.equal(store.getInitiative().round, 1);
  assert.equal(store.getInitiative().entries.length, 2);
}));

test('CoC-7th initiative: sequential turns, wrap, end-round, idempotency and permissions', () => withStore('turns', async (store, { gm, playerA }) => {
  const playerSheet = await createCharacter(store, gm, 'Ари', playerA);
  const npcA = await createToken(store, gm, 'Первый NPC');
  const npcB = await createToken(store, gm, 'Второй NPC');
  const visibleA = await createToken(store, gm, 'Видимый NPC');
  await prepareStats(store, gm, playerSheet, 80);
  await prepareStats(store, gm, npcA.sheetId, 70);
  await prepareStats(store, gm, npcB.sheetId, 60);
  await prepareStats(store, gm, visibleA.sheetId, 50);
  await placeToken(store, gm, npcA.tokenId);
  await placeToken(store, gm, npcB.tokenId);
  store.setTokenVisibility(visibleA.tokenId, true);
  await placeToken(store, gm, visibleA.tokenId);

  await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });
  const generated = store.getInitiative();
  assert.deepEqual(generated.entries.map((entry) => entry.name), ['Ари', 'Первый NPC', 'Второй NPC', 'Видимый NPC']);

  // A player controls no initiative, including current turn and advancement.
  for (const command of [
    { type: 'initiative:generate' },
    { type: 'initiative:clear' },
    { type: 'initiative:reorder', order: generated.entries.map((entry) => entry.id) },
    { type: 'initiative:end-round' },
    { type: 'initiative:next-turn' },
    { type: 'initiative:set-current', entryId: generated.entries[0]!.id },
  ]) {
    await assert.rejects(
      () => executeInitiativeCommand(store, playerA, command),
      /только ведущий/,
      `${String(command.type)} must be GM-only`,
    );
  }

  let step = await executeInitiativeCommand(store, gm, { type: 'initiative:next-turn', requestId: 'turn-1' }) as {
    round: number; applied: boolean; wrapped: boolean; currentEntryId: string; currentName: string;
  };
  assert.equal(step.applied, true);
  assert.equal(step.round, 1);
  assert.equal(step.wrapped, false);
  assert.equal(step.currentName, 'Первый NPC');
  // Duplicate request id is acknowledged without double advancing.
  const repeated = await executeInitiativeCommand(store, gm, { type: 'initiative:next-turn', requestId: 'turn-1' }) as {
    applied: boolean; currentEntryId: string;
  };
  assert.equal(repeated.applied, false);
  assert.equal(repeated.currentEntryId, step.currentEntryId);

  await executeInitiativeCommand(store, gm, { type: 'initiative:next-turn' });
  assert.equal(store.getInitiative().currentEntryId, generated.entries[2]!.id);
  await executeInitiativeCommand(store, gm, { type: 'initiative:next-turn' });
  assert.equal(store.getInitiative().currentEntryId, generated.entries[3]!.id);
  const wrapped = await executeInitiativeCommand(store, gm, { type: 'initiative:next-turn' }) as {
    round: number; wrapped: boolean; currentEntryId: string;
  };
  assert.equal(wrapped.round, 2);
  assert.equal(wrapped.wrapped, true);
  assert.equal(wrapped.currentEntryId, generated.entries[0]!.id);

  const selected = await executeInitiativeCommand(store, gm, {
    type: 'initiative:set-current', entryId: generated.entries[2]!.id,
  }) as { currentEntryId: string };
  assert.equal(selected.currentEntryId, generated.entries[2]!.id);

  const ended = await executeInitiativeCommand(store, gm, { type: 'initiative:end-round', requestId: 'round-1' }) as {
    round: number; applied: boolean; restored: number;
  };
  assert.deepEqual(ended, { round: 3, applied: true, restored: 0 });
  assert.equal(store.getInitiative().currentEntryId, store.getInitiative().entries[0]!.id);
  const repeatedRound = await executeInitiativeCommand(store, gm, {
    type: 'initiative:end-round', requestId: 'round-1',
  }) as { applied: boolean; round: number };
  assert.equal(repeatedRound.applied, false);
  assert.equal(store.getInitiative().round, 3);

  // Player projection hides an invisible NPC and never reports it as current.
  const hiddenEntry = store.getInitiative().entries.find((entry) => entry.sheetId === npcA.sheetId)!;
  await executeInitiativeCommand(store, gm, { type: 'initiative:set-current', entryId: hiddenEntry.id });
  const gmSnapshot = store.snapshot(gm);
  const playerSnapshot = store.snapshot(playerA);
  assert.deepEqual(
    playerSnapshot.initiative.entries.map((entry) => entry.name).sort(),
    ['Ари', 'Видимый NPC'].sort(),
  );
  assert.equal(gmSnapshot.initiative.entries.length, 4);
  assert.equal(gmSnapshot.initiative.currentEntryId, hiddenEntry.id);
  assert.equal(playerSnapshot.initiative.currentEntryId, null, 'hidden current entry is not disclosed');
  assert.equal(playerSnapshot.sheets.some((sheet) => sheet.id === npcA.sheetId), false);
}));

test('CoC-7th initiative: empty roster, deleting/unassigning characters and newly generated rounds', () => withStore('roster', async (store, { gm, playerA, playerB }) => {
  // With no participants generation still creates round 1 with an empty list.
  await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });
  assert.equal(store.getInitiative().round, 1);
  assert.deepEqual(store.getInitiative().entries, []);
  await assert.rejects(
    () => executeInitiativeCommand(store, gm, { type: 'initiative:next-turn' }),
    /Инициатива не сгенерирована/,
  );

  // Building the roster clears the empty zombie encounter until the GM
  // generates it again with actual participants.
  const sheetA = await createCharacter(store, gm, 'Ари', playerA);
  const sheetB = await createCharacter(store, gm, 'Бо', playerB);
  await prepareStats(store, gm, sheetA, 60);
  await prepareStats(store, gm, sheetB, 50);
  assert.equal(store.getInitiative().round, 0);
  await executeInitiativeCommand(store, gm, { type: 'initiative:generate' });
  let entries = store.getInitiative().entries;
  assert.deepEqual(entries.map((entry) => entry.name), ['Ари', 'Бо']);
  assert.equal(store.getInitiative().currentEntryId, entries[0]!.id);

  await executeSheetCommand(store, gm, { type: 'sheet:assign', id: sheetA, playerId: null });
  entries = store.getInitiative().entries;
  assert.deepEqual(entries.map((entry) => entry.name), ['Бо']);
  assert.equal(store.getInitiative().round, 1);
  assert.equal(store.getInitiative().currentEntryId, entries[0]!.id);

  await executeSheetCommand(store, gm, { type: 'sheet:update', id: sheetB, changes: { characterName: 'Бо Новый' } });
  assert.deepEqual(store.getInitiative().entries.map((entry) => entry.name), ['Бо Новый']);
  assert.equal(store.getInitiative().currentEntryId, entries[0]!.id);

  // Deleting the last character clears the empty generated list rather than keeping stale data.
  await executeSheetCommand(store, gm, { type: 'sheet:assign', id: sheetB, playerId: null });
  assert.equal(store.getInitiative().entries.length, 0);
  assert.equal(store.getInitiative().round, 0);
  await executeSheetCommand(store, gm, { type: 'sheet:delete', id: sheetB });
}));

/* ---------- WebSocket sync and reconnect ---------- */

interface TrackedClient {
  socket: WebSocket;
  messages: Array<Record<string, unknown>>;
}

function waitFor(predicate: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`${label} timeout`));
      }
    }, 5);
  });
}

test('CoC-7th initiative syncs through WS, sheet:updated, turn commands and reconnect', async () => {
  const dataDir = tempDir('ws');
  const config = configFor(dataDir, { roomName: 'CoC Campaign' });
  const store = new RoomStore(dataDir, config.roomName);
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
      return (response.headers['set-cookie'] as string).split(';')[0]!;
    };
    const connect = async (cookie: string): Promise<TrackedClient> => {
      const socket = new WebSocket(`ws://${host}/ws`, { headers: { origin, cookie } });
      sockets.push(socket);
      const client: TrackedClient = { socket, messages: [] };
      socket.on('message', (raw) => {
        client.messages.push(JSON.parse(raw.toString()) as Record<string, unknown>);
      });
      await new Promise<void>((resolve, reject) => {
        socket.once('open', resolve);
        socket.once('error', reject);
      });
      await waitFor(() => client.messages.some((message) => message.type === 'room:state'), 'initial room state');
      return client;
    };
    const send = async (client: TrackedClient, payload: Record<string, unknown>, requestId: string) => {
      const start = client.messages.length;
      client.socket.send(JSON.stringify({ ...payload, requestId }));
      await waitFor(() => client.messages.slice(start).some(
        (message) => message.type === 'command:result' && message.requestId === requestId,
      ), `ack ${requestId}`);
      const result = client.messages.slice(start).find(
        (message) => message.type === 'command:result' && message.requestId === requestId,
      )!;
      assert.equal(result.ok, true, `${requestId} must succeed: ${String(result.error ?? '')}`);
      return result;
    };

    const gmCookie = await login('Keeper', 'gm');
    const playerCookie = await login('Ари', 'player');
    const gm = await connect(gmCookie);
    const player = await connect(playerCookie);
    const playerId = (player.messages.find((message) => message.type === 'room:state')!.identity as { participantId: string }).participantId;

    await send(gm, { type: 'room:system:initialize', systemId: 'coc-7th', version: '1.0.0' }, 'init');
    await waitFor(() => store.fixedSystem?.id === 'coc-7th', 'system initialized');

    // Create and assign a player character through WS.
    await send(gm, { type: 'sheet:create', characterName: 'Инспектор' }, 'create-player');
    let playerSheetId = store.getSheets().find((sheet) => sheet.characterName === 'Инспектор')!.id;
    await send(gm, { type: 'sheet:assign', id: playerSheetId, playerId }, 'assign-player');
    const playerSheetBeforeUpdate = player.messages.length;
    await send(gm, { type: 'sheet:coc:field', sheetId: playerSheetId, field: 'characteristics.dex', value: 50 }, 'dex');
    await waitFor(() => player.messages.slice(playerSheetBeforeUpdate).some(
      (message) => message.type === 'sheet:updated' && (message.sheet as { id?: string }).id === playerSheetId,
    ), 'player receives own incremental update');

    store.createAsset({
      id: 'ws-art', sha256: 'hash-ws-art', mimeType: 'image/png', originalName: 'art.png',
      size: 4, width: 100, height: 100,
    });
    await send(gm, { type: 'token:create', name: 'Скрытый', assetId: 'ws-art' }, 'create-hidden');
    const hiddenToken = store.getTokens().find((token) => token.name === 'Скрытый')!;
    await send(gm, { type: 'token:place', tokenId: hiddenToken.id }, 'place-hidden');
    await send(gm, { type: 'token:create', name: 'Видимый', assetId: 'ws-art' }, 'create-visible');
    const visibleToken = store.getTokens().find((token) => token.name === 'Видимый')!;
    store.setTokenVisibility(visibleToken.id, true);
    await send(gm, { type: 'token:place', tokenId: visibleToken.id }, 'place-visible');

    const gmBeforeGenerate = gm.messages.length;
    const playerBeforeGenerate = player.messages.length;
    await send(gm, { type: 'initiative:generate' }, 'generate');
    await waitFor(() => gm.messages.slice(gmBeforeGenerate).some(
      (message) => message.type === 'room:state' && (message.initiative as { entries?: unknown[] }).entries?.length === 3,
    ), 'GM receives generated initiative');
    await waitFor(() => player.messages.slice(playerBeforeGenerate).some(
      (message) => message.type === 'room:state' && (message.initiative as { entries?: unknown[] }).entries?.length === 2,
    ), 'player receives filtered initiative');
    const gmState = gm.messages.slice(gmBeforeGenerate).find(
      (message) => message.type === 'room:state' && (message.initiative as { entries?: unknown[] }).entries?.length === 3,
    )!;
    const playerState = player.messages.slice(playerBeforeGenerate).find(
      (message) => message.type === 'room:state' && (message.initiative as { entries?: unknown[] }).entries?.length === 2,
    )!;
    const gmInitiative = gmState.initiative as {
      entries: Array<{ id: string; name: string; sheetId: string }>;
      currentEntryId: string | null;
    };
    const playerInitiative = playerState.initiative as {
      entries: Array<{ id: string; name: string; sheetId: string }>;
      currentEntryId: string | null;
    };
    assert.deepEqual(gmInitiative.entries.map((entry) => entry.name).sort(), ['Видимый', 'Инспектор', 'Скрытый'].sort());
    assert.deepEqual(playerInitiative.entries.map((entry) => entry.name).sort(), ['Видимый', 'Инспектор'].sort());
    assert.equal(gmInitiative.entries.some((entry) => entry.sheetId === hiddenToken.sheetId), true);
    assert.equal(playerInitiative.entries.some((entry) => entry.sheetId === hiddenToken.sheetId), false);
    assert.ok(gmInitiative.currentEntryId);
    assert.equal(playerState.identity && (playerState.identity as { role?: string }).role, 'player');

    // GM turns and hidden current entry projection.
    const hiddenEntry = gmInitiative.entries.find((entry) => entry.sheetId === hiddenToken.sheetId)!;
    const playerBeforeHiddenCurrent = player.messages.length;
    const gmBeforeHiddenCurrent = gm.messages.length;
    await send(gm, { type: 'initiative:set-current', entryId: hiddenEntry.id }, 'hidden-current');
    await waitFor(() => player.messages.slice(playerBeforeHiddenCurrent).some(
      (message) => message.type === 'room:state' && (message.initiative as { currentEntryId?: string | null }).currentEntryId === null,
    ), 'player current is hidden when targeted entry is hidden');
    await waitFor(() => gm.messages.slice(gmBeforeHiddenCurrent).some(
      (message) => message.type === 'room:state' && (message.initiative as { currentEntryId?: string | null }).currentEntryId === hiddenEntry.id,
    ), 'GM keeps hidden current turn');

    const playerEntry = playerInitiative.entries.find((entry) => entry.sheetId === playerSheetId)!;
    const playerBeforeVisibleCurrent = player.messages.length;
    await send(gm, { type: 'initiative:set-current', entryId: playerEntry.id }, 'visible-current');
    await waitFor(() => player.messages.slice(playerBeforeVisibleCurrent).some(
      (message) => message.type === 'room:state' && (message.initiative as { currentEntryId?: string | null }).currentEntryId === playerEntry.id,
    ), 'player sees own current turn');

    // Player cannot generate.
    const rejectStart = player.messages.length;
    player.socket.send(JSON.stringify({ type: 'initiative:generate', requestId: 'player-generate' }));
    await waitFor(() => player.messages.slice(rejectStart).some(
      (message) => message.type === 'command:result' && message.requestId === 'player-generate',
    ), 'player rejection');
    const rejected = player.messages.slice(rejectStart).find(
      (message) => message.type === 'command:result' && message.requestId === 'player-generate',
    )!;
    assert.equal(rejected.ok, false);
    assert.match(String(rejected.error), /только ведущий/);

    // A player field update (DEX + firearmReady) broadcasts sheet:updated with
    // the fresh filtered initiative to everyone, without a full room:state.
    const gmBeforeField = gm.messages.length;
    const playerBeforeField = player.messages.length;
    const roomStatesBefore = [gm.messages.filter((m) => m.type === 'room:state').length, player.messages.filter((m) => m.type === 'room:state').length];
    await send(gm, { type: 'sheet:coc:field', sheetId: playerSheetId, field: 'characteristics.dex', value: 95 }, 'dex-update');
    await waitFor(() => gm.messages.slice(gmBeforeField).some(
      (message) => message.type === 'sheet:updated' && (message.sheet as { id?: string }).id === playerSheetId,
    ), 'GM incremental DEX update');
    await waitFor(() => player.messages.slice(playerBeforeField).some(
      (message) => message.type === 'sheet:updated' && (message.sheet as { id?: string }).id === playerSheetId,
    ), 'player incremental DEX update');
    const gmDexUpdate = gm.messages.slice(gmBeforeField).find(
      (message) => message.type === 'sheet:updated' && (message.sheet as { id?: string }).id === playerSheetId,
    )!;
    const playerDexUpdate = player.messages.slice(playerBeforeField).find(
      (message) => message.type === 'sheet:updated' && (message.sheet as { id?: string }).id === playerSheetId,
    )!;
    const gmDexInit = gmDexUpdate.initiative as { entries: Array<{ sheetId: string; speed: number; dexterity: number }>; currentEntryId: string | null };
    const playerDexInit = playerDexUpdate.initiative as { entries: Array<{ sheetId: string; speed: number; dexterity: number }>; currentEntryId: string | null };
    assert.equal(gmDexInit.entries[0]!.sheetId, playerSheetId);
    assert.equal(gmDexInit.entries[0]!.speed, 95);
    assert.equal(gmDexInit.entries[0]!.dexterity, 95);
    assert.equal(gmDexInit.entries.some((entry) => entry.sheetId === hiddenToken.sheetId), true);
    assert.equal(playerDexInit.entries.some((entry) => entry.sheetId === hiddenToken.sheetId), false);
    assert.equal(playerDexInit.currentEntryId, playerEntry.id, 'current turn remains on the same participant');
    assert.deepEqual(
      [gm.messages.filter((m) => m.type === 'room:state').length, player.messages.filter((m) => m.type === 'room:state').length],
      roomStatesBefore,
      'incremental sheet updates do not resend room:state',
    );

    const gmBeforeReady = gm.messages.length;
    const playerBeforeReady = player.messages.length;
    await send(player, { type: 'sheet:coc:field', sheetId: playerSheetId, field: 'firearmReady', value: true }, 'ready-update');
    await waitFor(() => gm.messages.slice(gmBeforeReady).some(
      (message) => message.type === 'sheet:updated' && (message.sheet as { id?: string }).id === playerSheetId,
    ), 'GM incremental ready update');
    await waitFor(() => player.messages.slice(playerBeforeReady).some(
      (message) => message.type === 'sheet:updated' && (message.sheet as { id?: string }).id === playerSheetId,
    ), 'player incremental ready update');
    const readyUpdate = player.messages.slice(playerBeforeReady).find(
      (message) => message.type === 'sheet:updated' && (message.sheet as { id?: string }).id === playerSheetId,
    )!;
    const readyInitiative = readyUpdate.initiative as { entries: Array<{ sheetId: string; speed: number; dexterity: number; firearmReady: boolean }> };
    const readyEntry = readyInitiative.entries.find((entry) => entry.sheetId === playerSheetId)!;
    assert.equal(readyEntry?.speed, 145);
    assert.equal(readyEntry?.dexterity, 95);
    assert.equal(readyEntry?.firearmReady, true);
    // Real DEX in the sheet stays 95.
    assert.equal(parseCoc7thSheetData(store.getSheet(playerSheetId)!.systemData).characteristics.dex, 95);

    // GM advances the turn from the last visible participant, wrapping the
    // round back to the player; both clients receive the authoritative room:state.
    const visibleEntry = gmInitiative.entries.find((entry) => entry.sheetId === visibleToken.sheetId)!;
    await send(gm, { type: 'initiative:set-current', entryId: visibleEntry.id }, 'visible-before-advance');
    const gmBeforeNext = gm.messages.length;
    const playerBeforeNext = player.messages.length;
    await send(gm, { type: 'initiative:next-turn' }, 'next-turn');
    await waitFor(() => player.messages.slice(playerBeforeNext).some(
      (message) => message.type === 'room:state'
        && (message.initiative as { round?: number }).round === 2
        && (message.initiative as { currentEntryId?: string | null }).currentEntryId === playerEntry.id,
    ), 'player receives advanced turn');
    await waitFor(() => gm.messages.slice(gmBeforeNext).some(
      (message) => message.type === 'room:state'
        && (message.initiative as { round?: number }).round === 2
        && (message.initiative as { currentEntryId?: string | null }).currentEntryId === playerEntry.id,
    ), 'GM receives advanced turn');
    const playerAfterNext = player.messages.slice(playerBeforeNext).find(
      (message) => message.type === 'room:state' && (message.initiative as { round?: number }).round === 2,
    )!;
    const currentAfterNext = (playerAfterNext.initiative as { currentEntryId: string | null }).currentEntryId;
    assert.equal(currentAfterNext, playerEntry.id);

    // Reconnect with the same cookie restores the encounter, current turn and +50.
    player.socket.close();
    await new Promise<void>((resolve) => player.socket.once('close', () => resolve()));
    const reconnected = await connect(playerCookie);
    const restoredState = reconnected.messages.find((message) => message.type === 'room:state')!;
    const restoredInitiative = restoredState.initiative as {
      round: number;
      entries: Array<{ sheetId: string; speed: number; dexterity: number; firearmReady: boolean }>;
      currentEntryId: string | null;
    };
    assert.equal(restoredInitiative.round, 2);
    assert.equal(restoredInitiative.currentEntryId, currentAfterNext);
    assert.equal(restoredInitiative.entries.length, 2);
    const restoredPlayer = restoredInitiative.entries.find((entry) => entry.sheetId === playerSheetId)!;
    assert.equal(restoredPlayer.speed, 145);
    assert.equal(restoredPlayer.dexterity, 95);
    assert.equal(restoredPlayer.firearmReady, true);
    assert.equal(restoredInitiative.entries.some((entry) => entry.sheetId === hiddenToken.sheetId), false);

    // The next room:state still matches the direct HTTP snapshot.
    const snapshot = await app.inject({
      method: 'GET', url: '/api/board', headers: { origin, host, cookie: playerCookie },
    });
    assert.equal(snapshot.statusCode, 200);
    const snapshotInitiative = snapshot.json().initiative as { entries: Array<{ sheetId: string }>; currentEntryId: string | null };
    assert.equal(snapshotInitiative.entries.length, 2);
    assert.equal(snapshotInitiative.currentEntryId, currentAfterNext);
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

/* ---------- Client shell static contract ---------- */

test('CoC-7th initiative panel and token dialog expose the documented fields and controls', () => {
  const appSource = readFileSync('src/client/app.ts', 'utf8');
  const pageSource = readFileSync('src/pages/index.astro', 'utf8');
  const cocClientSource = readFileSync('src/modules/system/coc-7th/client.ts', 'utf8');
  const cocServerSource = readFileSync('server/modules/coc-7th/server.ts', 'utf8');

  assert.doesNotMatch(pageSource, /initiative-order-hint/);
  assert.doesNotMatch(appSource, /Порядок: эффективная Ловкость по убыванию/);
  assert.match(pageSource, /id="initiative-next-turn"/);
  assert.match(pageSource, /id="token-firearm-ready-row"[\s\S]*?id="token-firearm-ready"/);
  assert.match(appSource, /system\.id === 'bleach-wtm' \|\| roomState\.system\.id === 'coc-7th'/);
  assert.match(appSource, /Ловкость \$\{dex\} \+ 50 = \$\{entry\.speed\}/);
  assert.match(appSource, /Лучший навык \$\{topSkill\}/);
  assert.match(appSource, /initiative:next-turn/);
  assert.match(appSource, /initiative:set-current/);
  assert.match(appSource, /sheet:coc:field'[\s\S]{0,120}firearmReady/);
  assert.match(appSource, /applyInitiativeUpdate\(roomState, message\.initiative/);
  assert.doesNotMatch(cocClientSource, /coc-settings-ready/);
  assert.match(cocClientSource, /quickAccessPanel\(data: Coc7thSheetData, editing: boolean, canEdit: boolean\)/);
  assert.match(cocClientSource, /coc7th-firearm-ready/);
  assert.match(cocClientSource, /coc7th-firearm-ready-label', 'Огнестрел на изготовке'/);
  assert.match(cocClientSource, /meta\.append\(firearmReady, speedNode\)/);
  assert.match(cocClientSource, /commit\('firearmReady', firearmCheckbox\.checked\)/);
  assert.match(cocServerSource, /executeInitiativeCommand/);
  assert.match(cocServerSource, /function reconcileInitiative/);
  // Cross-system source isolation is still intact.
  assert.doesNotMatch(cocServerSource, /pbta-2d6|nechronica|bleach-wtm/i);
});

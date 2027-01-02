import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { executeSheetCommand } from './sheets.js';
import { RoomStore, type Identity } from './store.js';
import { executeTokenCommand } from './tokens.js';

const gm: Identity = { participantId: 'gm-1', name: 'Keeper', role: 'gm' };
const player: Identity = { participantId: 'player-1', name: 'Ari', role: 'player' };
const otherPlayer: Identity = { participantId: 'player-2', name: 'Bo', role: 'player' };

interface RawAbility { id: string; name?: string; effect?: string; hidden?: boolean }
interface RawBodyPart { id: string; name?: string; effect?: string; hidden?: boolean; used?: boolean; destroyed?: boolean }
interface RawSheetData {
  abilities: RawAbility[];
  bodyParts: Record<string, RawBodyPart[]>;
}

function withStore(label: string, run: (store: RoomStore) => void | Promise<void>): Promise<void> {
  return (async () => {
    const dataDir = mkdtempSync(join(tmpdir(), `tabletop-hidden-${label}-`));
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

function createAsset(store: RoomStore, id: string): void {
  store.createAsset({
    id, sha256: `hash-${id}`, mimeType: 'image/png', originalName: `${id}.png`,
    size: 4, width: 100, height: 100,
  });
}

function rawData(store: RoomStore, sheetId: string): RawSheetData {
  return store.getSheet(sheetId)?.systemData as RawSheetData;
}

function visibleLayer(store: RoomStore) {
  return store.getLayers('board').find((layer) => layer.audience === 'all-players' && layer.visible && !layer.locked)
    ?? store.createLayer('Токены игроков', 'all-players');
}

async function createPlacedToken(store: RoomStore) {
  createAsset(store, 'art');
  const created = await executeTokenCommand(store, gm, { type: 'token:create', name: 'Bone Doll', assetId: 'art' }) as { tokenId: string; sheetId: string };
  const placed = await executeTokenCommand(store, gm, {
    type: 'token:place', tokenId: created.tokenId, layerId: visibleLayer(store).id, x: 10, y: 20, size: 64,
  }) as { boardTokenId: string };
  return { ...created, ...placed };
}

async function addAbility(store: RoomStore, sheetId: string, name: string): Promise<string> {
  await executeSheetCommand(store, gm, {
    type: 'sheet:nechronica:create', sheetId, collection: 'abilities',
    item: { name, effect: `Секретный эффект: ${name}`, imageAssetId: 'art' },
  });
  return rawData(store, sheetId).abilities.find((entry) => entry.name === name)!.id;
}

async function addBodyPart(store: RoomStore, sheetId: string, name: string): Promise<string> {
  await executeSheetCommand(store, gm, {
    type: 'sheet:nechronica:create', sheetId, collection: 'body', zone: 'head',
    item: { name, effect: `Секретный эффект: ${name}`, imageAssetId: 'art' },
  });
  return rawData(store, sheetId).bodyParts.head.find((entry) => entry.name === name)!.id;
}

test('players receive stubs instead of hidden NPC abilities and body parts', () => withStore('projection', async (store) => {
  const { tokenId, sheetId } = await createPlacedToken(store);
  await executeTokenCommand(store, gm, { type: 'token:visibility:set', tokenId, visibleToPlayers: true });
  await addAbility(store, sheetId, 'Claw');
  await addBodyPart(store, sheetId, 'Bone Arm');

  const raw = rawData(store, sheetId);
  assert.equal(raw.abilities[0]?.hidden, true);
  assert.equal(raw.bodyParts.head[0]?.hidden, true);

  const gmSheet = store.getSheetFor(sheetId, gm);
  assert.equal((gmSheet?.systemData as RawSheetData).abilities[0]?.name, 'Claw');

  const sheet = store.getSheetFor(sheetId, player);
  assert.ok(sheet, 'a visible token exposes its sheet to players');
  const data = sheet.systemData as RawSheetData;
  assert.equal(data.abilities[0]?.hidden, true);
  assert.equal(data.abilities[0]?.name, undefined);
  assert.equal(data.abilities[0]?.effect, undefined);
  assert.equal(data.bodyParts.head[0]?.hidden, true);
  assert.equal(data.bodyParts.head[0]?.name, undefined);
  assert.equal(data.bodyParts.head[0]?.effect, undefined);

  const listSheet = store.getSheetsFor(player).find((entry) => entry.id === sheetId);
  assert.ok(listSheet);
  assert.equal((listSheet.systemData as RawSheetData).abilities[0]?.name, undefined);

  // Players cannot reveal or edit an NPC sheet themselves.
  await assert.rejects(
    () => executeSheetCommand(store, player, {
      type: 'sheet:nechronica:update', sheetId, collection: 'abilities',
      id: raw.abilities[0]!.id, changes: { hidden: false },
    }),
    /назначенный вам лист/i,
  );
}));

test('only the referenced ability and the used body part become visible', () => withStore('reveal', async (store) => {
  const { sheetId } = await createPlacedToken(store);
  const claw = await addAbility(store, sheetId, 'Claw');
  const bite = await addAbility(store, sheetId, 'Bite');
  const arm = await addBodyPart(store, sheetId, 'Bone Arm');
  const leg = await addBodyPart(store, sheetId, 'Bone Leg');

  await executeSheetCommand(store, gm, { type: 'sheet:nechronica:reference', sheetId, kind: 'ability', id: claw });
  let data = store.getSheetFor(sheetId, player)?.systemData as RawSheetData;
  assert.equal(data.abilities.find((entry) => entry.id === claw)?.name, 'Claw');
  assert.equal(data.abilities.find((entry) => entry.id === bite)?.name, undefined);
  assert.equal(data.bodyParts.head.find((entry) => entry.id === arm)?.name, undefined);

  await executeSheetCommand(store, gm, { type: 'sheet:nechronica:used', sheetId, collection: 'body', zone: 'head', id: arm, used: true });
  data = store.getSheetFor(sheetId, player)?.systemData as RawSheetData;
  assert.equal(data.bodyParts.head.find((entry) => entry.id === arm)?.name, 'Bone Arm');
  assert.equal(data.bodyParts.head.find((entry) => entry.id === leg)?.name, undefined);
  assert.equal(data.abilities.find((entry) => entry.id === bite)?.name, undefined);

  // Unchecking Used does not hide an already revealed record again.
  await executeSheetCommand(store, gm, { type: 'sheet:nechronica:used', sheetId, collection: 'body', zone: 'head', id: arm, used: false });
  data = store.getSheetFor(sheetId, player)?.systemData as RawSheetData;
  assert.equal(data.bodyParts.head.find((entry) => entry.id === arm)?.name, 'Bone Arm');

  await executeSheetCommand(store, gm, { type: 'sheet:nechronica:destroyed', sheetId, zone: 'head', id: leg, destroyed: true });
  data = store.getSheetFor(sheetId, player)?.systemData as RawSheetData;
  assert.equal(data.bodyParts.head.find((entry) => entry.id === leg)?.name, 'Bone Leg');

  // The PbtA-style apply command is accepted as an alias for applying an NPC ability.
  await executeSheetCommand(store, gm, { type: 'sheet:ability:apply', sheetId, id: bite });
  data = store.getSheetFor(sheetId, player)?.systemData as RawSheetData;
  assert.equal(data.abilities.find((entry) => entry.id === bite)?.name, 'Bite');
}));

test('revealed NPC records survive a store restart', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-hidden-restart-'));
  let store = new RoomStore(dataDir, 'Campaign');
  try {
    store.initializeSystem('nechronica', '1.3.0');
    const { sheetId } = await createPlacedToken(store);
    const claw = await addAbility(store, sheetId, 'Claw');
    await addAbility(store, sheetId, 'Bite');
    await executeSheetCommand(store, gm, { type: 'sheet:nechronica:reference', sheetId, kind: 'ability', id: claw });
    store.close();

    store = new RoomStore(dataDir, 'Campaign');
    const data = store.getSheetFor(sheetId, player)?.systemData as RawSheetData;
    assert.equal(data.abilities.find((entry) => entry.name === 'Claw')?.hidden, false);
    assert.equal(data.abilities.find((entry) => entry.hidden === true)?.name, undefined);
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a player can only delete their own token, and only the placement disappears', () => withStore('delete', async (store) => {
  createAsset(store, 'portrait');
  store.recordAssetUploader('portrait', player.participantId);
  await executeSheetCommand(store, player, { type: 'sheet:create', characterName: 'Ari Doll' });
  const sheet = store.getSheetsFor(player).find((entry) => entry.assignedPlayerId === player.participantId);
  assert.ok(sheet);
  await executeSheetCommand(store, player, { type: 'sheet:update', id: sheet.id, changes: { portraitAssetId: 'portrait' } });
  const placed = await executeTokenCommand(store, player, { type: 'sheet:token:place', sheetId: sheet.id, x: 1, y: 2, size: 64 }) as { boardTokenId: string };

  await assert.rejects(
    () => executeTokenCommand(store, otherPlayer, { type: 'board-token:delete', id: placed.boardTokenId }),
    /только свой токен/i,
  );

  const npc = await createPlacedToken(store);
  await assert.rejects(
    () => executeTokenCommand(store, player, { type: 'board-token:delete', id: npc.boardTokenId }),
    /только свой токен/i,
  );
  assert.ok(store.getBoardToken(npc.boardTokenId));

  await executeTokenCommand(store, player, { type: 'board-token:delete', id: placed.boardTokenId });
  assert.equal(store.getBoardToken(placed.boardTokenId), undefined);
  assert.ok(store.getSheet(sheet.id));
  assert.equal(store.getSheet(sheet.id)?.portraitAssetId, 'portrait');
}));

test('removing an NPC placement hides its sheet from players again', () => withStore('unplace', async (store) => {
  const { boardTokenId, sheetId } = await createPlacedToken(store);
  assert.ok(store.getSheetFor(sheetId, player));

  await executeTokenCommand(store, gm, { type: 'board-token:delete', id: boardTokenId });
  assert.equal(store.getSheetFor(sheetId, player), undefined);
  assert.equal(store.getSheetsFor(player).some((entry) => entry.id === sheetId), false);
  assert.ok(store.getSheet(sheetId), 'the sheet itself is preserved');
}));

test('removing an NPC placement hides revealed abilities and body parts again', () => withStore('unplace-reset', async (store) => {
  createAsset(store, 'art');
  const first = await executeTokenCommand(store, gm, { type: 'token:create', name: 'Bone Doll', assetId: 'art' }) as { tokenId: string; sheetId: string };
  const firstPlacement = await executeTokenCommand(store, gm, {
    type: 'token:place', tokenId: first.tokenId, layerId: visibleLayer(store).id, x: 10, y: 20, size: 64,
  }) as { boardTokenId: string };
  const abilityId = await addAbility(store, first.sheetId, 'Claw');
  const bodyPartId = await addBodyPart(store, first.sheetId, 'Bone Arm');

  await executeSheetCommand(store, gm, { type: 'sheet:nechronica:reference', sheetId: first.sheetId, kind: 'ability', id: abilityId });
  await executeSheetCommand(store, gm, { type: 'sheet:nechronica:used', sheetId: first.sheetId, collection: 'body', zone: 'head', id: bodyPartId, used: true });
  await executeSheetCommand(store, gm, { type: 'sheet:nechronica:destroyed', sheetId: first.sheetId, zone: 'head', id: bodyPartId, destroyed: true });

  const before = store.getSheet(first.sheetId);
  assert.ok(before);
  assert.equal(rawData(store, first.sheetId).abilities[0]?.hidden, false);
  assert.equal(rawData(store, first.sheetId).bodyParts.head[0]?.hidden, false);

  // A second NPC keeps its own reveal state while the first one is removed.
  const second = await executeTokenCommand(store, gm, { type: 'token:create', name: 'Other Doll', assetId: 'art' }) as { tokenId: string; sheetId: string };
  await executeTokenCommand(store, gm, {
    type: 'token:place', tokenId: second.tokenId, layerId: visibleLayer(store).id, x: 50, y: 60, size: 64,
  });
  const secondAbilityId = await addAbility(store, second.sheetId, 'Other Claw');
  await executeSheetCommand(store, gm, { type: 'sheet:nechronica:reference', sheetId: second.sheetId, kind: 'ability', id: secondAbilityId });

  await executeTokenCommand(store, gm, { type: 'board-token:delete', id: firstPlacement.boardTokenId });
  assert.equal(store.getBoardToken(firstPlacement.boardTokenId), undefined);

  const after = store.getSheet(first.sheetId);
  assert.ok(after, 'the sheet itself is preserved');
  assert.equal(after.characterName, before.characterName);
  assert.equal(after.portraitAssetId, before.portraitAssetId);
  assert.deepEqual(after.characteristics, before.characteristics);
  const data = rawData(store, first.sheetId);
  assert.equal(data.abilities[0]?.id, abilityId);
  assert.equal(data.abilities[0]?.name, 'Claw');
  assert.equal(data.abilities[0]?.effect, 'Секретный эффект: Claw');
  assert.equal(data.abilities[0]?.hidden, true);
  assert.equal(data.bodyParts.head[0]?.id, bodyPartId);
  assert.equal(data.bodyParts.head[0]?.name, 'Bone Arm');
  assert.equal(data.bodyParts.head[0]?.hidden, true);
  assert.equal(data.bodyParts.head[0]?.used, true);
  assert.equal(data.bodyParts.head[0]?.destroyed, true);

  const hiddenProjection = store.getSheetFor(first.sheetId, player);
  assert.equal(hiddenProjection, undefined, 'an unplaced token sheet is not exposed to players');

  const otherProjection = store.getSheetFor(second.sheetId, player)?.systemData as RawSheetData | undefined;
  assert.ok(otherProjection);
  assert.equal(otherProjection.abilities[0]?.name, 'Other Claw');

  // Re-placing the same library token reuses the sheet, but players see stubs.
  await executeTokenCommand(store, gm, {
    type: 'token:place', tokenId: first.tokenId, layerId: visibleLayer(store).id, x: 30, y: 40, size: 64,
  });
  const replanted = store.getSheetFor(first.sheetId, player)?.systemData as RawSheetData | undefined;
  assert.ok(replanted);
  assert.equal(replanted.abilities[0]?.id, abilityId);
  assert.equal(replanted.abilities[0]?.name, undefined);
  assert.equal(replanted.bodyParts.head[0]?.name, undefined);
}));

test('removing a player placement does not reset character data', () => withStore('player-unplace', async (store) => {
  createAsset(store, 'art');
  store.recordAssetUploader('art', player.participantId);
  await executeSheetCommand(store, player, { type: 'sheet:create', characterName: 'Ari Doll' });
  const sheet = store.getSheetsFor(player).find((entry) => entry.assignedPlayerId === player.participantId);
  assert.ok(sheet);
  await executeSheetCommand(store, player, { type: 'sheet:update', id: sheet.id, changes: { portraitAssetId: 'art' } });
  const abilityId = await addAbility(store, sheet.id, 'Open Claw');
  const placement = await executeTokenCommand(store, player, { type: 'sheet:token:place', sheetId: sheet.id, x: 1, y: 2, size: 64 }) as { boardTokenId: string };

  assert.equal(rawData(store, sheet.id).abilities[0]?.hidden, false);
  await executeTokenCommand(store, player, { type: 'board-token:delete', id: placement.boardTokenId });

  const data = rawData(store, sheet.id);
  assert.equal(data.abilities[0]?.id, abilityId);
  assert.equal(data.abilities[0]?.name, 'Open Claw');
  assert.equal(data.abilities[0]?.hidden, false);
  const projection = store.getSheetFor(sheet.id, player)?.systemData as RawSheetData | undefined;
  assert.ok(projection);
  assert.equal(projection.abilities[0]?.name, 'Open Claw');
}));

test('the NPC reveal reset survives a store restart', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-hidden-unplace-restart-'));
  let store = new RoomStore(dataDir, 'Campaign');
  try {
    store.initializeSystem('nechronica', '1.3.0');
    const { tokenId, sheetId } = await createPlacedToken(store);
    const abilityId = await addAbility(store, sheetId, 'Claw');
    await executeSheetCommand(store, gm, { type: 'sheet:nechronica:reference', sheetId, kind: 'ability', id: abilityId });
    const placement = store.findBoardTokenByTokenId(tokenId);
    assert.ok(placement);
    await executeTokenCommand(store, gm, { type: 'board-token:delete', id: placement.id });
    store.close();

    store = new RoomStore(dataDir, 'Campaign');
    const data = rawData(store, sheetId);
    assert.equal(data.abilities[0]?.id, abilityId);
    assert.equal(data.abilities[0]?.name, 'Claw');
    assert.equal(data.abilities[0]?.hidden, true);
    await executeTokenCommand(store, gm, {
      type: 'token:place', tokenId, layerId: visibleLayer(store).id, x: 50, y: 60, size: 64,
    });
    const projection = store.getSheetFor(sheetId, player)?.systemData as RawSheetData | undefined;
    assert.ok(projection);
    assert.equal(projection.abilities[0]?.name, undefined);
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('duplicated NPC placements keep reveals until the last copy is removed', () => withStore('duplicate-reset', async (store) => {
  const { boardTokenId, sheetId } = await createPlacedToken(store);
  const abilityId = await addAbility(store, sheetId, 'Claw');
  await executeSheetCommand(store, gm, { type: 'sheet:nechronica:reference', sheetId, kind: 'ability', id: abilityId });
  assert.equal(rawData(store, sheetId).abilities[0]?.hidden, false);

  const copy = await executeTokenCommand(store, gm, { type: 'board-token:duplicate', id: boardTokenId }) as { boardTokenId: string };
  assert.notEqual(copy.boardTokenId, boardTokenId);

  // One copy removed: the shared reveal must survive while the source remains.
  await executeTokenCommand(store, gm, { type: 'board-token:delete', id: copy.boardTokenId });
  assert.equal(rawData(store, sheetId).abilities[0]?.hidden, false);
  assert.ok(store.getBoardToken(boardTokenId));
  assert.ok(store.getSheet(sheetId), 'the shared sheet is preserved');

  // The last placement removed: the reveal resets, but the sheet/entity stay.
  await executeTokenCommand(store, gm, { type: 'board-token:delete', id: boardTokenId });
  assert.equal(rawData(store, sheetId).abilities[0]?.hidden, true);
  assert.ok(store.getSheet(sheetId));
}));

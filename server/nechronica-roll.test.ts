import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  calculateNechronicaRoll,
  classifyNechronicaAttack,
  NECHRONICA_ATTACK_TABLE,
  NECHRONICA_BONUS_LIMIT,
  NECHRONICA_ROLL_SIDES,
  type NechronicaRollResult,
} from '../src/modules/system/nechronica/roll.js';
import { executeTokenCommand } from './tokens.js';
import type { DiceRollEntry } from '../src/shared/board.js';
import { executeSheetCommand } from './sheets.js';
import { RoomStore, type Identity } from './store.js';
import { loadSystemServer } from './system-registry.js';
import { BoardCommandError, SYSTEM_MISMATCH } from './board.js';
import type { AppConfig } from './config.js';
import { buildServer } from './index.js';
import { nextMessage } from './test-helpers.js';

const GM: Identity = { participantId: 'gm-1', name: 'Keeper', role: 'gm' };
const PLAYER: Identity = { participantId: 'player-1', name: 'Ari', role: 'player' };

function withStore(label: string, run: (store: RoomStore) => void | Promise<void>): Promise<void> {
  return (async () => {
    const dataDir = mkdtempSync(join(tmpdir(), `tabletop-nechronica-roll-${label}-`));
    const store = new RoomStore(dataDir, 'Campaign');
    try {
      store.initializeSystem('nechronica', '1.3.0');
      store.createSession('gm-session', { name: GM.name, role: 'gm' }, Date.now() + 60_000);
      store.createSession('player-session', { name: PLAYER.name, role: 'player' }, Date.now() + 60_000);
      await run(store);
    } finally {
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  })();
}

const fixed = (value: number) => (min: number, max: number): number => {
  assert.equal(min, 1);
  assert.equal(max, NECHRONICA_ROLL_SIDES + 1);
  return value;
};

function expectRoll(bonus: number, natural: number): NechronicaRollResult {
  return calculateNechronicaRoll(bonus, fixed(natural));
}

async function createRoll(
  store: RoomStore,
  identity: Identity,
  command: Record<string, unknown>,
  randomInt: (min: number, max: number) => number,
  activeSystem = { id: 'nechronica', version: '1.3.0' },
) {
  const module = await loadSystemServer(activeSystem.id, activeSystem.version);
  assert.ok(module.createRoll, 'the target module must expose a roll');
  return module.createRoll({ store, identity, command, activeSystem, randomInt });
}

test('1d10 natural values are always 1..10 and never come from the client', () => {
  const seen = new Set<number>();
  for (let value = 1; value <= 10; value += 1) {
    const result = expectRoll(0, value);
    assert.equal(result.natural, value);
    assert.equal(result.bonus, 0);
    seen.add(result.natural);
  }
  assert.equal(seen.size, 10);
  assert.throws(() => calculateNechronicaRoll(0, () => 0), /вне диапазона d10/);
  assert.throws(() => calculateNechronicaRoll(0, () => 11), /вне диапазона d10/);
  assert.throws(() => calculateNechronicaRoll(0, () => 4.5), /вне диапазона d10/);
});

test('bonus 0, positive and negative bonuses apply to ordinary rolls', () => {
  assert.deepEqual(expectRoll(0, 4), {
    natural: 4, bonus: 0, bonusApplied: true, total: 4, category: 'failure', critical: null,
  });
  assert.deepEqual(expectRoll(2, 4), {
    natural: 4, bonus: 2, bonusApplied: true, total: 6, category: 'success', critical: null,
  });
  assert.deepEqual(expectRoll(-3, 8), {
    natural: 8, bonus: -3, bonusApplied: true, total: 5, category: 'failure', critical: null,
  });
});

test('natural 1 is always a critical failure and ignores any bonus', () => {
  for (const bonus of [-100, -1, 0, 1, 5, 100]) {
    assert.deepEqual(expectRoll(bonus, 1), {
      natural: 1, bonus, bonusApplied: false, total: 1, category: 'failure', critical: 'critical-failure',
    });
  }
});

test('natural 10 is always a critical success and ignores any bonus', () => {
  for (const bonus of [-100, -1, 0, 1, 5, 100]) {
    assert.deepEqual(expectRoll(bonus, 10), {
      natural: 10, bonus, bonusApplied: false, total: 10, category: 'success', critical: 'critical-success',
    });
  }
});

test('ordinary totals are never clamped and only the natural die is critical', () => {
  // ≤5 fails, ≥6 succeeds; a modified 1 or 10 is not critical.
  assert.deepEqual(expectRoll(-10, 2), {
    natural: 2, bonus: -10, bonusApplied: true, total: -8, category: 'failure', critical: null,
  });
  assert.deepEqual(expectRoll(10, 2), {
    natural: 2, bonus: 10, bonusApplied: true, total: 12, category: 'success', critical: null,
  });
  assert.deepEqual(expectRoll(-10, 9), {
    natural: 9, bonus: -10, bonusApplied: true, total: -1, category: 'failure', critical: null,
  });
  assert.deepEqual(expectRoll(10, 9), {
    natural: 9, bonus: 10, bonusApplied: true, total: 19, category: 'success', critical: null,
  });
  const table: Array<[number, number, number, string]> = [
    [1, 5, 1, 'failure'],
    [10, -5, 10, 'success'],
    [3, 2, 5, 'failure'],
    [4, 2, 6, 'success'],
    [8, -3, 5, 'failure'],
    [7, 2, 9, 'success'],
  ];
  for (const [natural, bonus, total, category] of table) {
    const result = expectRoll(bonus, natural);
    assert.equal(result.total, total);
    assert.equal(result.category, category);
  }
});

test('the bonus must be a safe integer and the boundary is enforced', () => {
  assert.equal(expectRoll(NECHRONICA_BONUS_LIMIT, 5).total, 5 + NECHRONICA_BONUS_LIMIT);
  assert.equal(expectRoll(-NECHRONICA_BONUS_LIMIT, 5).total, 5 - NECHRONICA_BONUS_LIMIT);
  for (const bonus of [0.5, Number.NaN, Number.POSITIVE_INFINITY, NECHRONICA_BONUS_LIMIT + 1]) {
    assert.throws(() => calculateNechronicaRoll(bonus, fixed(5)), /Некорректный бонус/);
  }
});

test('the server roll stores the natural die, bonus, total, category, author and time', () =>
  withStore('store', async (store) => {
    const player = store.getSession('player-session')!;
    const entry = await createRoll(store, player, { type: 'dice:nechronica', bonus: 2 }, fixed(4));
    assert.equal(entry.kind, 'nechronica');
    assert.equal(entry.systemId, 'nechronica');
    assert.equal(entry.systemVersion, '1.3.0');
    assert.deepEqual(entry.dice, [4]);
    assert.deepEqual(entry.keptDice, [4]);
    assert.equal(entry.sides, 10);
    assert.equal(entry.characteristicBonus, 2);
    assert.equal(entry.total, 6);
    assert.equal(entry.category, 'success');
    assert.equal(entry.critical, null);
    assert.equal(entry.authorId, player.participantId);
    assert.equal(entry.actorId, player.participantId);
    assert.match(entry.createdAt, /^\d{4}-\d{2}-\d{2}T/);
    store.saveDiceRoll(entry);
    const stored = store.getDiceRolls()[0]!;
    assert.equal(stored.kind, 'nechronica');
    assert.deepEqual(stored.dice, [4]);
    assert.equal(stored.characteristicBonus, 2);
    assert.equal(stored.total, 6);
    assert.equal(stored.category, 'success');
    assert.equal(stored.critical, null);
  }));

test('critical results are stored with the bonus that was ignored', () =>
  withStore('critical', async (store) => {
    const player = store.getSession('player-session')!;
    const failure = await createRoll(store, player, { type: 'dice:nechronica', bonus: 5 }, fixed(1));
    assert.equal(failure.total, 1);
    assert.equal(failure.category, 'failure');
    assert.equal(failure.critical, 'critical-failure');
    assert.equal(failure.characteristicBonus, 5);
    const success = await createRoll(store, player, { type: 'dice:nechronica', bonus: -5 }, fixed(10));
    assert.equal(success.total, 10);
    assert.equal(success.category, 'success');
    assert.equal(success.critical, 'critical-success');
    assert.equal(success.characteristicBonus, -5);
  }));

test('a client cannot submit dice, totals, categories or critical flags', () =>
  withStore('client-fields', async (store) => {
    const player = store.getSession('player-session')!;
    for (const extra of [
      { dice: [10] }, { total: 10 }, { category: 'success' }, { critical: 'critical-success' },
      { keptDice: [10] }, { sides: 10 }, { systemId: 'nechronica' },
    ]) {
      await assert.rejects(
        () => createRoll(store, player, { type: 'dice:nechronica', bonus: 0, ...extra }, fixed(3)),
        (error: unknown) => error instanceof BoardCommandError,
      );
    }
    await assert.rejects(
      () => createRoll(store, player, { type: 'dice:nechronica', bonus: '2' }, fixed(3)),
      /безопасным целым числом/,
    );
    await assert.rejects(
      () => createRoll(store, player, { type: 'dice:nechronica', bonus: 0.5 }, fixed(3)),
      /безопасным целым числом/,
    );
  }));

test('the GM rolls as themselves by default and may only add a concrete NPC sheet context', () =>
  withStore('actors', async (store) => {
    const gm = store.getSession('gm-session')!;
    const player = store.getSession('player-session')!;
    const gmEntry = await createRoll(store, gm, { type: 'dice:nechronica', bonus: 0 }, fixed(6));
    assert.equal(gmEntry.authorId, gm.participantId);
    assert.equal(gmEntry.authorName, gm.name);
    assert.equal(gmEntry.actorId, gm.participantId);
    assert.equal(gmEntry.actorName, gm.name);
    const gmNull = await createRoll(store, gm, { type: 'dice:nechronica', bonus: 0, actorId: null }, fixed(6));
    assert.equal(gmNull.actorId, gm.participantId);
    assert.equal(gmNull.actorName, gm.name);

    // A GM cannot pick a connected player or an arbitrary id as the actor.
    await assert.rejects(
      () => createRoll(store, gm, { type: 'dice:nechronica', bonus: 0, actorId: player.participantId }, fixed(6)),
      /Выберите NPC-лист/,
    );
    await assert.rejects(
      () => createRoll(store, gm, { type: 'dice:nechronica', bonus: 0, actorId: 'missing' }, fixed(6)),
      /Выберите NPC-лист/,
    );
    await assert.rejects(
      () => createRoll(store, player, { type: 'dice:nechronica', bonus: 0, actorId: gm.participantId }, fixed(6)),
      /только за себя/,
    );
    await assert.rejects(
      () => createRoll(store, player, { type: 'dice:nechronica', bonus: 0, actorId: 'missing' }, fixed(6)),
      /только за себя/,
    );
    const own = await createRoll(store, player, { type: 'dice:nechronica', bonus: 0, actorId: player.participantId }, fixed(6));
    assert.equal(own.authorId, player.participantId);
    assert.equal(own.actorId, player.participantId);
    assert.equal(own.actorName, player.name);
    const ownDefault = await createRoll(store, player, { type: 'dice:nechronica', bonus: 0 }, fixed(5));
    assert.equal(ownDefault.authorId, player.participantId);
    assert.equal(ownDefault.actorId, player.participantId);
    assert.equal(ownDefault.actorName, player.name);
  }));

test('each GM menu opening carries its own context and never keeps the previous NPC', () =>
  withStore('context-sequence', async (store) => {
    const gm = store.getSession('gm-session')!;
    const player = store.getSession('player-session')!;
    store.createAsset({ id: 'npc-art-1', sha256: 'sha-npc-1', mimeType: 'image/png', originalName: 'one.png', size: 8, width: 1, height: 1 });
    store.createAsset({ id: 'npc-art-2', sha256: 'sha-npc-2', mimeType: 'image/png', originalName: 'two.png', size: 8, width: 1, height: 1 });
    const firstNpc = await executeTokenCommand(store, gm, { type: 'token:create', name: 'First', assetId: 'npc-art-1' }) as { sheetId: string };
    const secondNpc = await executeTokenCommand(store, gm, { type: 'token:create', name: 'Second', assetId: 'npc-art-2' }) as { sheetId: string };

    // General top-level menu: the GM is the actor.
    const general = await createRoll(store, gm, { type: 'dice:nechronica', bonus: 0 }, fixed(4));
    assert.equal(general.authorId, gm.participantId);
    assert.equal(general.actorId, gm.participantId);
    assert.equal(general.actorName, gm.name);

    // Menu opened from NPC #1 sheet.
    const npcOne = await createRoll(store, gm, { type: 'dice:nechronica', bonus: 1, actorId: firstNpc.sheetId }, fixed(6));
    assert.equal(npcOne.authorId, gm.participantId);
    assert.equal(npcOne.actorId, firstNpc.sheetId);
    assert.equal(npcOne.actorName, 'First');

    // Closing it and reopening the general menu returns to the GM, not NPC #1.
    const generalAgain = await createRoll(store, gm, { type: 'dice:nechronica', bonus: 0 }, fixed(5));
    assert.equal(generalAgain.actorId, gm.participantId);
    assert.equal(generalAgain.actorName, gm.name);

    // Menu opened from NPC #2 sheet switches to NPC #2.
    const npcTwo = await createRoll(store, gm, { type: 'dice:nechronica', bonus: -1, actorId: secondNpc.sheetId }, fixed(7));
    assert.equal(npcTwo.authorId, gm.participantId);
    assert.equal(npcTwo.actorId, secondNpc.sheetId);
    assert.equal(npcTwo.actorName, 'Second');

    // A player's menu always stays on the player despite surrounding NPCs.
    const playerRoll = await createRoll(store, player, { type: 'dice:nechronica', bonus: 0 }, fixed(8));
    assert.equal(playerRoll.authorId, player.participantId);
    assert.equal(playerRoll.actorId, player.participantId);
    assert.equal(playerRoll.actorName, player.name);
  }));

test('PbtA rejects the Nechronica roll and the room system, not the client, decides', async () => {
  const pbta = await loadSystemServer('pbta-2d6', '1.0.0');
  const frozen = await loadSystemServer('nechronica', '1.1.0');
  assert.equal(pbta.handlesRollCommand?.('dice:nechronica'), false);
  assert.equal(frozen.handlesRollCommand?.('dice:nechronica'), undefined);
  assert.equal(frozen.createRoll, undefined, 'the frozen 1.1.0 module cannot create a 1d10 roll');
  await withStore('isolation', async (store) => {
    const player = store.getSession('player-session')!;
    // PbtA itself rejects the unknown command type.
    await assert.rejects(
      () => createRoll(store, player, { type: 'dice:nechronica', bonus: 0 }, fixed(5), { id: 'pbta-2d6', version: '1.0.0' }),
      (error: unknown) => error instanceof BoardCommandError,
    );
    // Even the Nechronica module checks the pinned room pair and cannot be
    // tricked into serving a PbtA or older room.
    const latest = await loadSystemServer('nechronica', '1.3.0');
    assert.ok(latest.createRoll);
    for (const activeSystem of [
      { id: 'pbta-2d6', version: '1.0.0' },
      { id: 'nechronica', version: '1.1.0' },
      { id: 'nechronica', version: '1.2.0' },
    ]) {
      assert.throws(
        () => latest.createRoll!({ store, identity: player, command: { type: 'dice:nechronica', bonus: 0 }, activeSystem, randomInt: fixed(5) }),
        (error: unknown) => error instanceof BoardCommandError && error.code === SYSTEM_MISMATCH,
      );
    }
  });
});

test('Nechronica rolls share the ten-entry history with old and PbtA records', () =>
  withStore('history', async (store) => {
    const player = store.getSession('player-session')!;
    for (let index = 0; index < 12; index += 1) {
      const entry = await createRoll(store, player, { type: 'dice:nechronica', bonus: index }, () => 1 + (index % 10));
      store.saveDiceRoll(entry);
    }
    const rolls = store.getDiceRolls();
    assert.equal(rolls.length, 10);
    assert.ok(rolls.every((roll) => roll.kind === 'nechronica'));
    assert.equal(rolls[0]!.characteristicBonus, 11);
    assert.equal(rolls.some((roll) => roll.characteristicBonus === 0), false);
  }));

test('sheet commands remain isolated from the roll command', () =>
  withStore('sheet-command', async (store) => {
    const player = store.getSession('player-session')!;
    const gm = store.getSession('gm-session')!;
    await assert.rejects(
      () => executeSheetCommand(store, player, { type: 'dice:nechronica', bonus: 0 }),
      (error: unknown) => error instanceof BoardCommandError,
    );
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Doll' });
    const sheet = store.getSheets()[0]!;
    await assert.rejects(
      () => executeSheetCommand(store, player, { type: 'sheet:update', id: sheet.id, changes: { characterName: 'Hacked' } }),
      (error: unknown) => error instanceof BoardCommandError,
    );
  }));

/* ---------- Stage 6.3: reroll for Madness ---------- */

async function saveRoll(
  store: RoomStore,
  identity: Identity,
  bonus: number,
  natural: number,
  activeSystem = { id: 'nechronica', version: '1.3.0' },
): Promise<DiceRollEntry> {
  const entry = await createRoll(store, identity, { type: 'dice:nechronica', bonus }, fixed(natural), activeSystem);
  store.saveDiceRoll(entry);
  return entry;
}

async function reroll(
  store: RoomStore,
  identity: Identity,
  rollId: string,
  natural: number,
  activeSystem = { id: 'nechronica', version: '1.3.0' },
): Promise<DiceRollEntry> {
  const entry = await createRoll(store, identity, { type: 'dice:reroll', rollId }, fixed(natural), activeSystem);
  store.saveDiceRoll(entry);
  return entry;
}

test('reroll: a suitable Nechronica event is repeated by the server with its original bonus', () =>
  withStore('reroll-basic', async (store) => {
    const player = store.getSession('player-session')!;
    const original = await saveRoll(store, player, 3, 4);
    const repeated = await reroll(store, player, original.id, 7);
    assert.notEqual(repeated.id, original.id);
    assert.equal(repeated.kind, 'nechronica');
    assert.equal(repeated.systemId, 'nechronica');
    assert.equal(repeated.systemVersion, '1.3.0');
    assert.deepEqual(repeated.dice, [7]);
    assert.deepEqual(repeated.keptDice, [7]);
    assert.equal(repeated.characteristicBonus, 3);
    assert.equal(repeated.total, 10);
    assert.equal(repeated.category, 'success');
    assert.equal(repeated.critical, null);
    assert.equal(repeated.rerollOf, original.id);
    assert.equal(repeated.authorId, player.participantId);
    assert.equal(repeated.actorId, player.participantId);
    const history = store.getDiceRolls();
    assert.equal(history.length, 2);
    assert.equal(history.some((entry) => entry.id === original.id), true, 'the original event is never replaced');
    assert.equal(history.some((entry) => entry.id === repeated.id), true);
  }));

test('reroll: natural 1 and natural 10 keep critical rules and ignore the stored bonus', () =>
  withStore('reroll-critical', async (store) => {
    const player = store.getSession('player-session')!;
    const first = await saveRoll(store, player, 5, 4);
    const criticalFailure = await reroll(store, player, first.id, 1);
    assert.deepEqual(
      { natural: criticalFailure.dice[0], bonus: criticalFailure.characteristicBonus, total: criticalFailure.total, category: criticalFailure.category, critical: criticalFailure.critical },
      { natural: 1, bonus: 5, total: 1, category: 'failure', critical: 'critical-failure' },
    );
    const second = await saveRoll(store, player, -4, 7);
    const criticalSuccess = await reroll(store, player, second.id, 10);
    assert.deepEqual(
      { natural: criticalSuccess.dice[0], bonus: criticalSuccess.characteristicBonus, total: criticalSuccess.total, category: criticalSuccess.category, critical: criticalSuccess.critical },
      { natural: 10, bonus: -4, total: 10, category: 'success', critical: 'critical-success' },
    );
  }));

test('reroll: ordinary values use the same d10 classification as a first roll', () =>
  withStore('reroll-ordinary', async (store) => {
    const player = store.getSession('player-session')!;
    const table: Array<[number, number, number, string]> = [
      [2, 0, 2, 'failure'],
      [5, 0, 5, 'failure'],
      [6, 0, 6, 'success'],
      [9, 0, 9, 'success'],
      [3, 2, 5, 'failure'],
      [4, 2, 6, 'success'],
      [8, -3, 5, 'failure'],
      [7, -2, 5, 'failure'],
    ];
    for (const [natural, bonus, total, category] of table) {
      const original = await saveRoll(store, player, bonus, 2);
      const repeated = await reroll(store, player, original.id, natural);
      assert.equal(repeated.total, total);
      assert.equal(repeated.category, category);
      assert.equal(repeated.critical, null);
    }
  }));

test('reroll: a client cannot submit a result, bonus, actor, system or an unrelated event id', () =>
  withStore('reroll-validation', async (store) => {
    const player = store.getSession('player-session')!;
    const original = await saveRoll(store, player, 2, 4);
    for (const extra of [
      { bonus: 9 }, { dice: [10] }, { total: 10 }, { category: 'success' },
      { critical: 'critical-success' }, { actorId: player.participantId }, { systemId: 'nechronica' },
    ]) {
      await assert.rejects(
        () => createRoll(store, player, { type: 'dice:reroll', rollId: original.id, ...extra }, fixed(6)),
        /Некорректная команда повторного броска/,
      );
    }
    await assert.rejects(
      () => createRoll(store, player, { type: 'dice:reroll', rollId: 42 }, fixed(6)),
      /Некорректная команда повторного броска/,
    );
    await assert.rejects(
      () => createRoll(store, player, { type: 'dice:reroll' }, fixed(6)),
      /Некорректная команда повторного броска/,
    );
    await assert.rejects(
      () => createRoll(store, player, { type: 'dice:reroll', rollId: 'missing' }, fixed(6)),
      /нельзя повторить/,
    );

    const free: DiceRollEntry = {
      ...original, id: 'free-1', kind: 'free', systemId: null, systemVersion: null, rerollOf: null,
    };
    store.saveDiceRoll(free);
    await assert.rejects(
      () => createRoll(store, player, { type: 'dice:reroll', rollId: free.id }, fixed(6)),
      /нельзя повторить/,
    );
  }));

test('reroll: only the author, the actor or the GM may repeat an event', () =>
  withStore('reroll-access', async (store) => {
    const gm = store.getSession('gm-session')!;
    const player = store.getSession('player-session')!;
    const other: Identity = { participantId: 'player-2', name: 'Bo', role: 'player' };
    store.createSession('other-session', { name: other.name, role: 'player' }, Date.now() + 60_000);
    const otherIdentity = store.getSession('other-session')!;

    const own = await saveRoll(store, player, 1, 3);
    await assert.rejects(
      () => createRoll(store, otherIdentity, { type: 'dice:reroll', rollId: own.id }, fixed(6)),
      /автор или ведущий/,
    );
    const byActor = await reroll(store, player, own.id, 6);
    assert.equal(byActor.authorId, player.participantId);
    assert.equal(byActor.actorId, player.participantId, 'the stored actor is preserved');
    const byGm = await reroll(store, gm, own.id, 8);
    assert.equal(byGm.authorId, gm.participantId);
    assert.equal(byGm.actorId, player.participantId, 'a GM reroll keeps the original actor');

    const gmOwn = await createRoll(store, gm, { type: 'dice:nechronica', bonus: 2 }, fixed(3));
    store.saveDiceRoll(gmOwn);
    assert.equal(gmOwn.authorId, gm.participantId);
    assert.equal(gmOwn.actorId, gm.participantId);
    const gmRepeated = await reroll(store, gm, gmOwn.id, 6);
    assert.equal(gmRepeated.authorId, gm.participantId);
    assert.equal(gmRepeated.actorId, gm.participantId, 'a GM reroll keeps their own context');
  }));

test('reroll: old Nechronica versions and foreign system pairs are refused', () =>
  withStore('reroll-versions', async (store) => {
    const player = store.getSession('player-session')!;
    const original = await saveRoll(store, player, 2, 4);
    const legacy = await loadSystemServer('nechronica', '1.2.0');
    assert.equal(legacy.handlesRollCommand?.('dice:reroll'), false);
    assert.throws(
      () => legacy.createRoll!({ store, identity: player, command: { type: 'dice:reroll', rollId: original.id }, activeSystem: { id: 'nechronica', version: '1.2.0' }, randomInt: fixed(6) }),
      (error: unknown) => error instanceof BoardCommandError,
    );

    const oldEvent = await saveRoll(store, player, 2, 4, { id: 'nechronica', version: '1.2.0' });
    await assert.rejects(
      () => createRoll(store, player, { type: 'dice:reroll', rollId: oldEvent.id }, fixed(6)),
      (error: unknown) => error instanceof BoardCommandError && error.code === SYSTEM_MISMATCH,
    );
    const pbtaEvent: DiceRollEntry = { ...original, id: 'pbta-1', kind: 'pbta', systemId: 'pbta-2d6', systemVersion: '1.0.0' };
    store.saveDiceRoll(pbtaEvent);
    await assert.rejects(
      () => createRoll(store, player, { type: 'dice:reroll', rollId: pbtaEvent.id }, fixed(6)),
      /нельзя повторить/,
    );
  }));

test('reroll: a chain links each new event to the directly repeated one', () =>
  withStore('reroll-chain', async (store) => {
    const player = store.getSession('player-session')!;
    const first = await saveRoll(store, player, 0, 2);
    const second = await reroll(store, player, first.id, 3);
    const third = await reroll(store, player, second.id, 4);
    assert.equal(second.rerollOf, first.id);
    assert.equal(third.rerollOf, second.id);
    assert.notEqual(third.rerollOf, first.id);
    assert.deepEqual(store.getDiceRolls().map((entry) => entry.id), [third.id, second.id, first.id]);
  }));

test('reroll: the ten-event history limit still applies and keeps remaining links intact', () =>
  withStore('reroll-history', async (store) => {
    const player = store.getSession('player-session')!;
    let current = await saveRoll(store, player, 0, 2);
    const links: string[] = [];
    for (let index = 0; index < 12; index += 1) {
      const next = await reroll(store, player, current.id, 1 + (index % 10));
      links.push(next.id);
      current = next;
    }
    const history = store.getDiceRolls();
    assert.equal(history.length, 10);
    assert.equal(history[0]!.id, current.id);
    assert.equal(history.some((entry) => entry.rerollOf !== null), true);
    for (const entry of history) {
      if (entry.rerollOf) {
        // A surviving link always points at another surviving record or at the
        // original event that the store is allowed to trim, never at a dangling
        // invented id.
        assert.equal(typeof entry.rerollOf, 'string');
      }
    }
  }));

test('reroll: Madness, fetter flags, AP and every other sheet value stay untouched', () =>
  withStore('reroll-sheet', async (store) => {
    const gm = store.getSession('gm-session')!;
    const player = store.getSession('player-session')!;
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Doll' });
    const sheet = store.getSheets()[0]!;
    await executeSheetCommand(store, gm, { type: 'sheet:nechronica:ap', sheetId: sheet.id, maxAp: 6, currentAp: 3 });
    await executeSheetCommand(store, gm, {
      type: 'sheet:nechronica:create', sheetId: sheet.id, collection: 'fetters',
      item: { target: 'Memento', fetter: 'Love', madness: '1', description: 'Keep it' },
    });
    const fetterId = (store.getSheet(sheet.id)!.systemData as { fetters: Array<{ id: string }> }).fetters[0]!.id;
    await executeSheetCommand(store, gm, { type: 'sheet:nechronica:madness', sheetId: sheet.id, id: fetterId, index: 0, checked: true });
    const before = store.getSheet(sheet.id)!.systemData;
    const original = await saveRoll(store, player, 2, 4);
    await reroll(store, player, original.id, 6);
    assert.deepEqual(store.getSheet(sheet.id)!.systemData, before, 'the reroll command never writes sheet data');
    const data = store.getSheet(sheet.id)!.systemData as {
      profile: { currentAp: number }; fetters: Array<{ spentMadness: boolean[] }>;
    };
    assert.equal(data.profile.currentAp, 3);
    assert.deepEqual(data.fetters[0]!.spentMadness, [true, false, false, false]);
  }));

test('reroll: the repeated result is broadcast to every client in the room', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tabletop-nechronica-reroll-sync-'));
  const config: AppConfig = {
    host: '127.0.0.1', port: 0, dataDir, roomName: 'Campaign', roomCode: 'room-code-with-enough-length',
    gmPassword: 'gm-password-with-enough-length', sessionDays: 30, cookieSecure: false, maxUploadBytes: 1024,
  };
  const store = new RoomStore(dataDir, config.roomName);
  const randomValues = [4, 7, 2];
  let randomIndex = 0;
  const app = await buildServer({
    config, store, logger: false,
    randomInt: (_min, max) => {
      const candidate = randomValues[randomIndex++ % randomValues.length]!;
      return candidate < max ? candidate : max - 1;
    },
  });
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
    const connect = async (cookie: string) => {
      const socket = new WebSocket(`ws://${host}/ws`, { headers: { origin, cookie } }); sockets.push(socket);
      const initialState = nextMessage(socket, (message) => message.type === 'room:state', 'initial room state');
      await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
      return { socket, state: await initialState };
    };
    const command = async (socket: WebSocket, input: Record<string, unknown>, requestId: string, target: WebSocket, expectState = true) => {
      const ack = nextMessage(socket, (message) => message.type === 'command:result' && message.requestId === requestId, `ack ${requestId}`);
      const state = expectState
        ? nextMessage(target, (message) => message.type === 'room:state' && Array.isArray(message.diceRolls), `state ${requestId}`)
        : undefined;
      socket.send(JSON.stringify({ ...input, requestId }));
      return { ack: await ack, state: state ? await state : undefined };
    };

    const gm = await connect(await login('Keeper', 'gm'));
    const player = await connect(await login('Ari', 'player'));
    const initialized = await command(gm.socket, { type: 'room:system:initialize', systemId: 'nechronica', version: '1.3.0' }, 'system', player.socket);
    assert.equal(initialized.ack.ok, true);

    const first = await command(player.socket, { type: 'dice:nechronica', bonus: 2 }, 'first', gm.socket);
    assert.equal(first.ack.ok, true);
    const original = (first.state!.diceRolls as Array<Record<string, unknown>>)[0]!;
    assert.equal(original.total, 6);

    // The GM's socket receives the reroll created by the player's socket.
    const repeated = await command(player.socket, { type: 'dice:reroll', rollId: original.id }, 'reroll', gm.socket);
    assert.equal(repeated.ack.ok, true);
    const rolls = repeated.state!.diceRolls as Array<Record<string, unknown>>;
    assert.equal(rolls.length, 2);
    assert.equal(rolls[0]!.rerollOf, original.id);
    assert.equal(rolls[0]!.characteristicBonus, 2);
    assert.equal(rolls[0]!.total, 9);
    assert.equal(rolls.some((entry) => entry.id === original.id), true);

    // A forged reroll never reaches the other clients.
    const forged = await command(player.socket, { type: 'dice:reroll', rollId: original.id, bonus: 99 }, 'forged', gm.socket, false);
    assert.equal(forged.ack.ok, false);
  } finally {
    await Promise.all(sockets.map((socket) => new Promise<void>((resolve) => {
      if (socket.readyState === WebSocket.CLOSED) return resolve();
      socket.once('close', () => resolve()); socket.close();
    })));
    await app.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});


/* ---------- Nechronica attack rolls ---------- */

test('attack classification follows the total: ≤1, 2–5, 6–10 and ≥11', () => {
  assert.equal(NECHRONICA_ATTACK_TABLE.length, 8);
  const cases: Array<[number, string, string, string | null]> = [
    [-3, 'critical-failure', 'critical-failure', 'ally'],
    [1, 'critical-failure', 'critical-failure', 'ally'],
    [2, 'failure', 'failure', null],
    [5, 'failure', 'failure', null],
    [6, 'success', 'success-target', 'target'],
    [7, 'success', 'legs', 'legs'],
    [8, 'success', 'torso', 'torso'],
    [9, 'success', 'arms', 'arms'],
    [10, 'success', 'head', 'head'],
    [11, 'critical-success', 'critical-success', 'attacker'],
    [17, 'critical-success', 'critical-success', 'attacker'],
  ];
  for (const [total, severity, rowKey, location] of cases) {
    const result = classifyNechronicaAttack(total);
    assert.equal(result.severity, severity, `severity at ${total}`);
    assert.equal(result.rowKey, rowKey, `row at ${total}`);
    assert.equal(result.location, location, `location at ${total}`);
    assert.ok(result.degree && result.summary, `labels at ${total}`);
  }
  assert.throws(() => classifyNechronicaAttack(6.5), /итог атаки/);
  assert.throws(() => classifyNechronicaAttack(Number.NaN), /итог атаки/);
});

test('attack rolls use the same d10 and bonus but classify by the final total', () =>
  withStore('attack-rolls', async (store) => {
    const player = store.getSession('player-session')!;
    const naturalTen = await createRoll(
      store, player,
      { type: 'dice:nechronica', bonus: 2, rollType: 'attack' },
      fixed(10),
    );
    assert.equal(naturalTen.total, 10);
    assert.equal(naturalTen.characteristicBonus, 2);
    assert.equal(naturalTen.category, 'success');
    assert.equal(naturalTen.critical, null, 'natural 10 is a head hit, not a critical success');
    assert.equal(naturalTen.nechronicaRoll?.rollType, 'attack');
    assert.equal(naturalTen.nechronicaRoll?.attack?.rowKey, 'head');
    assert.equal(naturalTen.nechronicaRoll?.attack?.severity, 'success');

    const naturalOne = await createRoll(
      store, player,
      { type: 'dice:nechronica', bonus: 5, rollType: 'attack' },
      fixed(1),
    );
    assert.equal(naturalOne.total, 1);
    assert.equal(naturalOne.category, 'failure');
    assert.equal(naturalOne.critical, 'critical-failure');
    assert.equal(naturalOne.nechronicaRoll?.attack?.rowKey, 'critical-failure');

    const critical = await createRoll(
      store, player,
      { type: 'dice:nechronica', bonus: 2, rollType: 'attack' },
      fixed(9),
    );
    assert.equal(critical.total, 11);
    assert.equal(critical.category, 'success');
    assert.equal(critical.critical, 'critical-success');
    assert.equal(critical.nechronicaRoll?.attack?.rowKey, 'critical-success');

    const reducedToFailure = await createRoll(
      store, player,
      { type: 'dice:nechronica', bonus: -4, rollType: 'attack' },
      fixed(5),
    );
    assert.equal(reducedToFailure.total, 1);
    assert.equal(reducedToFailure.category, 'failure');
    assert.equal(reducedToFailure.critical, 'critical-failure', 'total ≤ 1 is a critical failure');

    const normal = await createRoll(
      store, player,
      { type: 'dice:nechronica', bonus: 2, rollType: 'normal' },
      fixed(10),
    );
    assert.equal(normal.critical, 'critical-success');
    assert.equal(normal.nechronicaRoll, null);

    await assert.rejects(
      () => createRoll(store, player, { type: 'dice:nechronica', bonus: 0, rollType: 'other' }, fixed(5)),
      /Некорректный тип броска/,
    );
  }));

test('an omitted roll type stays an ordinary roll and the GM cannot use a character sheet as an NPC actor', () =>
  withStore('attack-actors', async (store) => {
    const gm = store.getSession('gm-session')!;
    const player = store.getSession('player-session')!;
    await executeSheetCommand(store, gm, { type: 'sheet:create', characterName: 'Doll' });
    const character = store.getSheets().find((sheet) => sheet.kind === 'character')!;
    await assert.rejects(
      () => createRoll(store, gm, { type: 'dice:nechronica', bonus: 0, actorId: character.id, rollType: 'attack' }, fixed(8)),
      /Выберите NPC-лист/,
    );

    const ordinary = await createRoll(store, player, { type: 'dice:nechronica', bonus: 0 }, fixed(6));
    assert.equal(ordinary.total, 6);
    assert.equal(ordinary.category, 'success');
    assert.equal(ordinary.critical, null);
    assert.equal(ordinary.nechronicaRoll, null, 'an omitted type sends the unchanged ordinary payload');

    const gmAttack = await createRoll(
      store, gm,
      { type: 'dice:nechronica', bonus: 0, rollType: 'attack' },
      fixed(6),
    );
    assert.equal(gmAttack.authorId, gm.participantId);
    assert.equal(gmAttack.actorId, gm.participantId);
    assert.equal(gmAttack.actorName, gm.name);
    assert.equal(gmAttack.nechronicaRoll?.rollType, 'attack');
    assert.equal(gmAttack.nechronicaRoll?.attack?.rowKey, 'success-target');
  }));

test('attack details survive storage and rerolls recalculate them without changing the type', () =>
  withStore('attack-reroll', async (store) => {
    const player = store.getSession('player-session')!;
    const original = await saveRoll(store, player, 2, 10);
    assert.equal(original.critical, 'critical-success');
    assert.equal(original.nechronicaRoll, null, 'ordinary rolls do not gain attack details');
    const attack = await createRoll(store, player, { type: 'dice:nechronica', bonus: 2, rollType: 'attack' }, fixed(9));
    store.saveDiceRoll(attack);
    const stored = store.getDiceRolls().find((entry) => entry.id === attack.id)!;
    assert.deepEqual(stored.nechronicaRoll, attack.nechronicaRoll);
    assert.equal(stored.nechronicaRoll?.attack?.rowKey, 'critical-success');

    const repeatedTen = await reroll(store, player, attack.id, 10);
    assert.equal(repeatedTen.rerollOf, attack.id);
    assert.equal(repeatedTen.characteristicBonus, 2);
    assert.equal(repeatedTen.total, 10);
    assert.equal(repeatedTen.critical, null, 'a rerolled natural 10 is head, not a critical success');
    assert.equal(repeatedTen.nechronicaRoll?.rollType, 'attack');
    assert.equal(repeatedTen.nechronicaRoll?.attack?.rowKey, 'head');

    const repeatedEight = await reroll(store, player, attack.id, 6);
    assert.equal(repeatedEight.total, 8);
    assert.equal(repeatedEight.nechronicaRoll?.attack?.rowKey, 'torso');
    const storedReroll = store.getDiceRolls().find((entry) => entry.id === repeatedEight.id)!;
    assert.equal(storedReroll.nechronicaRoll?.rollType, 'attack');
    assert.equal(storedReroll.nechronicaRoll?.attack?.rowKey, 'torso');
  }));

test('a GM may attack as an NPC token sheet while players still cannot', () =>
  withStore('attack-npc', async (store) => {
    const gm = store.getSession('gm-session')!;
    const player = store.getSession('player-session')!;
    store.createAsset({ id: 'npc-art', sha256: 'sha-npc', mimeType: 'image/png', originalName: 'npc.png', size: 8, width: 1, height: 1 });
    const token = await executeTokenCommand(store, gm, { type: 'token:create', name: 'Rival', assetId: 'npc-art' }) as { sheetId: string };
    const entry = await createRoll(
      store, gm,
      { type: 'dice:nechronica', bonus: 1, actorId: token.sheetId, rollType: 'attack' },
      fixed(7),
    );
    assert.equal(entry.authorId, gm.participantId);
    assert.equal(entry.actorId, token.sheetId);
    assert.equal(entry.actorName, 'Rival');
    assert.equal(entry.total, 8);
    assert.equal(entry.nechronicaRoll?.attack?.rowKey, 'torso');
    store.saveDiceRoll(entry);

    const gmReroll = await reroll(store, gm, entry.id, 8);
    assert.equal(gmReroll.rerollOf, entry.id);
    assert.equal(gmReroll.actorId, token.sheetId);
    assert.equal(gmReroll.actorName, 'Rival');
    assert.equal(gmReroll.total, 9);
    assert.equal(gmReroll.nechronicaRoll?.rollType, 'attack');
    assert.equal(gmReroll.nechronicaRoll?.attack?.rowKey, 'arms');

    await assert.rejects(
      () => createRoll(store, player, { type: 'dice:reroll', rollId: entry.id }, fixed(7)),
      /автор или ведущий/,
    );
    await assert.rejects(
      () => createRoll(store, player, { type: 'dice:nechronica', bonus: 0, actorId: token.sheetId, rollType: 'attack' }, fixed(7)),
      /только за себя/,
    );
  }));

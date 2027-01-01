import type {
  CharacterSheet,
  DiceRollEntry,
  InitiativeEntry,
  InitiativeParticipantKind,
  RoomInitiative,
} from '../../../src/shared/board.js';
import { BoardCommandError } from '../../board.js';
import type { RoomStore } from '../../store.js';
import type { SystemInitiativeCommandContext } from '../../system-contract.js';
import { parseNechronicaSheetData, type NechronicaSheetData } from '../../../src/modules/system/nechronica/schema.js';

const SYSTEM_ID = 'nechronica';
const SYSTEM_VERSION = '1.3.0';
const MAX_AP = 1_000_000_000;

interface NechronicaParticipant {
  id: string;
  placementId: string;
  tokenId: string | null;
  sheetId: string;
  name: string;
  assetId: string | null;
  kind: InitiativeParticipantKind;
}

interface NechronicaWorkingEntry extends NechronicaParticipant {
  round: number;
  currentAp: number;
  maxAp: number;
  destroyed: boolean;
  speed: number;
  instanceLabel: number | null;
  freshIndex: number;
}

function assertInitiativeKeys(
  command: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const allowedSet = new Set(['type', 'requestId', ...allowed]);
  if (Object.keys(command).some((key) => !allowedSet.has(key))) {
    throw new BoardCommandError(`${label} содержит недопустимые поля.`);
  }
}

function parseSheetData(sheet: CharacterSheet): NechronicaSheetData | undefined {
  try {
    return parseNechronicaSheetData(sheet.systemData);
  } catch {
    return undefined;
  }
}

function isNechronicaSheet(sheet: CharacterSheet | undefined): sheet is CharacterSheet {
  return Boolean(sheet && sheet.systemId === SYSTEM_ID && sheet.systemVersion === SYSTEM_VERSION);
}

/**
 * Every placed board token of the active scene is a participant when it has a
 * readable Nechronica 1.3.0 sheet. Decorative board objects and unlinked
 * tokens are excluded; two placements of the same token stay two participants
 * with their own deterministic placement ids.
 */
function buildParticipants(store: RoomStore): NechronicaParticipant[] {
  const participants: NechronicaParticipant[] = [];
  const seenPlacements = new Set<string>();
  for (const token of store.getBoardTokens(store.activeScene)) {
    if (seenPlacements.has(token.id)) continue;
    seenPlacements.add(token.id);
    if (!token.sheetId) continue;
    const sheet = store.getSheet(token.sheetId);
    if (!isNechronicaSheet(sheet)) continue;
    if (!parseSheetData(sheet)) continue;
    participants.push({
      id: `placement:${token.id}`,
      placementId: token.id,
      tokenId: token.tokenId,
      sheetId: sheet.id,
      name: token.name || sheet.characterName || 'Без имени',
      assetId: token.assetId ?? sheet.tokenAssetId ?? sheet.portraitAssetId ?? null,
      kind: sheet.kind === 'token' ? 'npc' : 'player',
    });
  }
  return participants;
}

function freshEntries(store: RoomStore): InitiativeEntry[] {
  return buildParticipants(store).map((participant) => {
    const sheet = store.getSheet(participant.sheetId);
    const data = sheet ? parseSheetData(sheet) : undefined;
    const currentAp = data?.profile.currentAp ?? 0;
    const maxAp = data?.profile.maxAp ?? 0;
    return {
      id: participant.id,
      placementId: participant.placementId,
      tokenId: participant.tokenId,
      sheetId: participant.sheetId,
      name: participant.name,
      assetId: participant.assetId,
      speed: currentAp,
      kind: participant.kind,
      instanceLabel: null,
      round: 1,
      currentAp,
      maxAp,
      destroyed: false,
    };
  });
}

/**
 * Moves an overspent participant to the next round. `currentAp <= 0` means
 * the participant has spent all AP (or more); full Maximum AP minus the
 * overspend is granted, and any remaining overspend carries through as many
 * whole rounds as needed until the resulting AP is positive. A zero Maximum
 * AP is left unchanged to avoid an endless carry.
 */
function transitionRound(round: number, currentAp: number, maxAp: number): { round: number; currentAp: number } {
  if (maxAp <= 0) return { round, currentAp };
  const overspend = Math.max(0, -currentAp);
  let nextRound = round + 1;
  let nextAp = maxAp - overspend;
  if (nextAp <= 0) {
    const extraRounds = Math.floor(-nextAp / maxAp) + 1;
    nextRound += extraRounds;
    nextAp += extraRounds * maxAp;
  }
  return { round: nextRound, currentAp: Math.max(1, nextAp) };
}

function toInitiativeEntry(entry: NechronicaWorkingEntry): InitiativeEntry {
  return {
    id: entry.id,
    placementId: entry.placementId,
    tokenId: entry.tokenId,
    sheetId: entry.sheetId,
    name: entry.name,
    assetId: entry.assetId,
    speed: entry.speed,
    kind: entry.kind,
    instanceLabel: entry.instanceLabel,
    round: entry.round,
    currentAp: entry.currentAp,
    maxAp: entry.maxAp,
    destroyed: entry.destroyed,
  };
}

function assignLabels(entries: readonly NechronicaWorkingEntry[]): void {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.name, (counts.get(entry.name) ?? 0) + 1);
  const ordinals = new Map<string, number>();
  for (const entry of entries) {
    if ((counts.get(entry.name) ?? 0) < 2) {
      entry.instanceLabel = null;
      continue;
    }
    const next = (ordinals.get(entry.name) ?? 0) + 1;
    ordinals.set(entry.name, next);
    entry.instanceLabel = next;
  }
}

/**
 * Reconciles the dynamic Nechronica initiative with the sheets and active
 * scene. Sheet AP/Max AP are the only source of truth; this function mirrors
 * them into the entries, carries overspend into the following round(s), writes
 * the resulting Current AP back into the sheet, and re-sorts immediately. The
 * order is round -> Current AP desc -> player before NPC -> previous order.
 */
export function reconcileNechronicaInitiative(store: RoomStore): RoomInitiative {
  const current = store.getInitiative();
  if (current.round <= 0) return current;
  const participants = buildParticipants(store);
  if (participants.length === 0) {
    return current.entries.length === 0 ? current : store.clearInitiative();
  }

  const previousById = new Map(current.entries.map((entry) => [entry.id, entry]));
  const previousRank = new Map(current.entries.map((entry, index) => [entry.id, index]));
  const baseRound = Math.max(1, current.round);
  // Duplicate placements can share one sheet. Read the sheet AP snapshot once
  // per sheet so the first placement writing a round transition back to the
  // sheet cannot make the next placement skip its own transition.
  const sheetSnapshots = new Map<string, { maxAp: number; currentAp: number }>();

  const working: NechronicaWorkingEntry[] = participants.map((participant, freshIndex) => {
    const previous = previousById.get(participant.id);
    const destroyed = previous?.destroyed === true;
    const storedRound = typeof previous?.round === 'number' && Number.isSafeInteger(previous.round) && previous.round > 0
      ? previous.round
      : baseRound;
    return {
      ...participant,
      round: storedRound,
      currentAp: 0,
      maxAp: 0,
      destroyed,
      speed: 0,
      instanceLabel: null,
      freshIndex,
    };
  });

  for (const entry of working) {
    let snapshot = sheetSnapshots.get(entry.sheetId);
    if (!snapshot) {
      const sheet = store.getSheet(entry.sheetId);
      if (!isNechronicaSheet(sheet)) continue;
      const data = parseSheetData(sheet);
      if (!data) continue;
      snapshot = { maxAp: data.profile.maxAp, currentAp: data.profile.currentAp };
      sheetSnapshots.set(entry.sheetId, snapshot);
    }
    entry.maxAp = snapshot.maxAp;
    if (entry.destroyed) {
      const sheet = store.getSheet(entry.sheetId);
      const data = sheet ? parseSheetData(sheet) : undefined;
      if (sheet && data && data.profile.currentAp !== 0) {
        data.profile.currentAp = 0;
        store.updateSheetSystemData(sheet.id, data);
      }
      entry.currentAp = 0;
      entry.speed = 0;
      continue;
    }
    entry.currentAp = snapshot.currentAp;
    if (snapshot.maxAp > 0 && snapshot.currentAp <= 0) {
      const transitioned = transitionRound(entry.round, snapshot.currentAp, snapshot.maxAp);
      entry.round = transitioned.round;
      entry.currentAp = transitioned.currentAp;
      const sheet = store.getSheet(entry.sheetId);
      const data = sheet ? parseSheetData(sheet) : undefined;
      if (sheet && data && data.profile.currentAp !== transitioned.currentAp) {
        data.profile.currentAp = transitioned.currentAp;
        store.updateSheetSystemData(sheet.id, data);
      }
    }
    entry.speed = entry.currentAp;
  }

  const active = working.filter((entry) => !entry.destroyed);
  const destroyed = working.filter((entry) => entry.destroyed);
  const activeRound = active.length > 0
    ? active.reduce((minimum, entry) => Math.min(minimum, entry.round), Number.POSITIVE_INFINITY)
    : baseRound;
  const rankOf = (entry: NechronicaWorkingEntry): number =>
    previousRank.get(entry.id) ?? (current.entries.length + entry.freshIndex);

  active.sort((left, right) => {
    if (left.round !== right.round) return left.round - right.round;
    if (left.currentAp !== right.currentAp) return right.currentAp - left.currentAp;
    if (left.kind !== right.kind) return left.kind === 'player' ? -1 : 1;
    return rankOf(left) - rankOf(right);
  });
  destroyed.sort((left, right) => rankOf(left) - rankOf(right));

  const ordered = [...active, ...destroyed];
  assignLabels(ordered);
  const entries = ordered.map(toInitiativeEntry);
  const currentEntryId = entries.find((entry) => entry.destroyed !== true)?.id ?? null;
  return store.saveInitiativeState({ round: activeRound, entries, currentEntryId });
}

function readEntrySheet(store: RoomStore, entry: InitiativeEntry): { sheet: CharacterSheet; data: NechronicaSheetData } {
  const sheet = store.getSheet(entry.sheetId);
  if (!isNechronicaSheet(sheet)) throw new BoardCommandError('Лист участника инициативы недоступен.');
  const data = parseSheetData(sheet);
  if (!data) throw new BoardCommandError('Лист участника инициативы повреждён.');
  return { sheet, data };
}

export function executeNechronicaInitiativeCommand(context: SystemInitiativeCommandContext): unknown {
  const { store, identity, command } = context;
  if (identity.role !== 'gm') {
    throw new BoardCommandError('Управлять инициативой может только ведущий.', { statusCode: 403 });
  }
  switch (command.type) {
    case 'initiative:generate': {
      assertInitiativeKeys(command, [], 'Команда генерации инициативы');
      const entries = freshEntries(store);
      if (entries.length === 0) {
        const empty = store.setInitiative([]);
        context.result = empty;
        return empty;
      }
      store.setInitiative(entries);
      const initiative = reconcileNechronicaInitiative(store);
      context.result = initiative;
      return initiative;
    }
    case 'initiative:clear': {
      assertInitiativeKeys(command, [], 'Команда очистки инициативы');
      const initiative = store.clearInitiative();
      context.result = initiative;
      return initiative;
    }
    case 'initiative:set-destroyed': {
      assertInitiativeKeys(command, ['entryId', 'destroyed'], 'Команда уничтожения участника');
      if (typeof command.entryId !== 'string' || !command.entryId || command.entryId.length > 80) {
        throw new BoardCommandError('Не указан участник инициативы.');
      }
      if (typeof command.destroyed !== 'boolean') {
        throw new BoardCommandError('Некорректное состояние уничтожения.');
      }
      const current = store.getInitiative();
      if (current.round <= 0) throw new BoardCommandError('Инициатива не сгенерирована.');
      const entry = current.entries.find((candidate) => candidate.id === command.entryId);
      if (!entry) throw new BoardCommandError('Участник инициативы не найден.');
      const destroyed = command.destroyed;
      if ((entry.destroyed === true) === destroyed) {
        context.result = current;
        return current;
      }
      const { sheet, data } = readEntrySheet(store, entry);
      let nextEntry: InitiativeEntry;
      if (destroyed) {
        data.profile.currentAp = 0;
        store.updateSheetSystemData(sheet.id, data);
        nextEntry = {
          ...entry,
          round: entry.round ?? Math.max(1, current.round),
          currentAp: 0,
          maxAp: data.profile.maxAp,
          speed: 0,
          destroyed: true,
        };
      } else {
        const activeEntries = current.entries.filter((candidate) => candidate.id !== entry.id && candidate.destroyed !== true);
        const activeRound = activeEntries.length > 0
          ? activeEntries.reduce((minimum, candidate) => Math.min(minimum, candidate.round ?? current.round), Number.POSITIVE_INFINITY)
          : Math.max(1, current.round);
        const round = Math.max(entry.round ?? activeRound, activeRound);
        data.profile.currentAp = data.profile.maxAp;
        store.updateSheetSystemData(sheet.id, data);
        nextEntry = {
          ...entry,
          round,
          currentAp: data.profile.maxAp,
          maxAp: data.profile.maxAp,
          speed: data.profile.maxAp,
          destroyed: false,
        };
      }
      store.saveInitiativeState({
        round: current.round,
        entries: current.entries.map((candidate) => (candidate.id === entry.id ? nextEntry : candidate)),
        currentEntryId: current.currentEntryId,
      });
      const initiative = reconcileNechronicaInitiative(store);
      context.result = initiative;
      return initiative;
    }
    default:
      throw new BoardCommandError('Неизвестная команда инициативы.');
  }
}

/** Persists a Nechronica roll and, when requested, pays its AP cost atomically. */
export function commitNechronicaRoll(
  store: RoomStore,
  entry: DiceRollEntry,
  payerSheetId: string | null,
  apCost: number,
): DiceRollEntry {
  if (apCost <= 0) {
    store.saveDiceRoll(entry);
    return entry;
  }
  if (!payerSheetId) {
    throw new BoardCommandError('Стоимость AP доступна только при броске от конкретного листа.');
  }
  store.db.transaction(() => {
    const sheet = store.getSheet(payerSheetId);
    if (!isNechronicaSheet(sheet)) throw new BoardCommandError('Лист для списания AP недоступен.');
    const data = parseSheetData(sheet);
    if (!data) throw new BoardCommandError('Лист для списания AP повреждён.');
    data.profile.currentAp = Math.max(-MAX_AP, data.profile.currentAp - apCost);
    store.updateSheetSystemData(sheet.id, data);
    reconcileNechronicaInitiative(store);
    store.saveDiceRoll(entry);
  })();
  return entry;
}

import {
  clampBleachWtmResources,
  parseBleachWtmV4SheetData,
  type BleachWtmV4SheetData,
} from './schema-1.3.0.js';

export type BleachOptimisticMutation = (draft: BleachWtmV4SheetData) => void;

type MutationState = 'pending' | 'confirmed';

interface TrackedMutation {
  id: number;
  mutate: BleachOptimisticMutation;
  state: MutationState;
}

interface SheetEntry {
  /** Raw authoritative payload the current base was parsed from. */
  serverRaw: unknown;
  /** Parsed authoritative sheet; optimistic drafts are always rebuilt from it. */
  server: BleachWtmV4SheetData;
  /**
   * Mutations shown on top of the server base. Pending commands stay until
   * they settle; acknowledged ones stay until a newer server frame lands.
   */
  mutations: TrackedMutation[];
  /** Number of mutations whose command has not settled yet. */
  inFlight: number;
}

/**
 * Per-sheet optimistic overlay for Bleach-WTM commands.
 *
 * Every command owns one mutation. A rejected command removes only its own
 * mutation and the visible draft is rebuilt from the latest authoritative
 * server payload plus the remaining mutations, so a failure never discards
 * changes that other in-flight commands introduced.
 *
 * The server sends `command:result` before `sheet:updated` on the same socket.
 * An acknowledged mutation is therefore already part of any later server
 * frame, which makes it safe to drop confirmed mutations when that frame
 * arrives.
 */
export class BleachOptimisticSheets {
  private readonly entries = new Map<string, SheetEntry>();
  private nextMutationId = 0;

  /**
   * Registers a not-yet-acknowledged mutation and returns its token.
   * Returns `undefined` when the authoritative payload cannot be parsed; the
   * caller then sends the command without an optimistic overlay.
   */
  begin(sheetId: string, serverRaw: unknown, mutate: BleachOptimisticMutation): number | undefined {
    const entry = this.ensureEntry(sheetId, serverRaw);
    if (!entry) return undefined;
    const id = ++this.nextMutationId;
    entry.mutations.push({ id, mutate, state: 'pending' });
    entry.inFlight += 1;
    return id;
  }

  /** Marks one mutation as acknowledged by the server. Idempotent. */
  confirm(sheetId: string, id: number): void {
    const entry = this.entries.get(sheetId);
    if (!entry) return;
    const mutation = entry.mutations.find((item) => item.id === id);
    if (!mutation || mutation.state === 'confirmed') return;
    mutation.state = 'confirmed';
    if (entry.inFlight > 0) entry.inFlight -= 1;
  }

  /**
   * Removes exactly one settled command. Safe to call twice: the second call
   * finds no matching mutation and does nothing.
   */
  reject(sheetId: string, id: number): void {
    const entry = this.entries.get(sheetId);
    if (!entry) return;
    const index = entry.mutations.findIndex((item) => item.id === id);
    if (index < 0) return;
    const [mutation] = entry.mutations.splice(index, 1);
    if (mutation.state === 'pending' && entry.inFlight > 0) entry.inFlight -= 1;
    this.prune(sheetId, entry);
  }

  /**
   * Adopts a newer authoritative payload. Acknowledged mutations are dropped
   * because any frame received after their acknowledgement already contains
   * their effect; still-pending mutations remain on top until they settle.
   */
  syncServer(sheetId: string, serverRaw: unknown): void {
    const entry = this.entries.get(sheetId);
    if (!entry || entry.serverRaw === serverRaw) return;
    let server: BleachWtmV4SheetData;
    try {
      server = parseBleachWtmV4SheetData(serverRaw);
    } catch {
      // A corrupt frame cannot rebuild the overlay; fall back to the core
      // renderer, which reports the schema error to the user.
      this.entries.delete(sheetId);
      return;
    }
    entry.serverRaw = serverRaw;
    entry.server = server;
    entry.mutations = entry.mutations.filter((mutation) => mutation.state !== 'confirmed');
    this.prune(sheetId, entry);
  }

  /** Current optimistic draft, or `undefined` when no mutation is tracked. */
  display(sheetId: string): BleachWtmV4SheetData | undefined {
    const entry = this.entries.get(sheetId);
    if (!entry) return undefined;
    const draft = structuredClone(entry.server);
    for (const mutation of entry.mutations) mutation.mutate(draft);
    return clampBleachWtmResources(draft);
  }

  has(sheetId: string): boolean {
    return this.entries.has(sheetId);
  }

  /** Number of commands whose result is still unknown. */
  pendingCount(sheetId: string): number {
    const entry = this.entries.get(sheetId);
    return entry ? entry.mutations.filter((mutation) => mutation.state === 'pending').length : 0;
  }

  clear(): void {
    this.entries.clear();
  }

  private ensureEntry(sheetId: string, serverRaw: unknown): SheetEntry | undefined {
    if (this.entries.has(sheetId)) this.syncServer(sheetId, serverRaw);
    const existing = this.entries.get(sheetId);
    if (existing) return existing;

    let server: BleachWtmV4SheetData;
    try {
      server = parseBleachWtmV4SheetData(serverRaw);
    } catch {
      return undefined;
    }
    const entry: SheetEntry = { serverRaw, server, mutations: [], inFlight: 0 };
    this.entries.set(sheetId, entry);
    return entry;
  }

  private prune(sheetId: string, entry: SheetEntry): void {
    // Confirmed mutations intentionally outlive their acknowledgement until a
    // server frame confirms the same state; dropping them earlier would make
    // the sheet flicker back to the previous value.
    if (!entry.mutations.length && entry.inFlight === 0) this.entries.delete(sheetId);
  }
}

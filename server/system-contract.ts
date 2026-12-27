import type { CharacterSheet, DiceRollEntry, SheetCharacteristicKey } from '../src/shared/board.js';
import type { Identity, RoomStore } from './store.js';

export interface ActiveSystemPair {
  id: string;
  version: string;
}

export interface SystemSheetDefaults {
  characteristics: Record<SheetCharacteristicKey, number>;
  fate: number;
  /** Opaque system-owned payload persisted separately from PbtA fields. */
  systemData?: unknown;
}

export interface SystemSheetChanges {
  /** Validated system-specific patch, merged into the core update patch. */
  characteristics?: Record<SheetCharacteristicKey, number>;
  fate?: number;
  /** Opaque system-owned payload produced by a validated system command. */
  systemData?: unknown;
}

/** Core fields a system may prepare for a newly created token sheet. */
export interface SystemTokenSheetDefaults {
  systemData?: unknown;
  portraitAssetId?: string | null;
  tokenAssetId?: string | null;
}

/** Core fields a system may change when its token image is selected. */
export interface SystemTokenImageChanges {
  systemData?: unknown;
  /** Cleared when the system uses one active image for both sheet and token. */
  tokenAssetId: string | null;
  /** Single active image to mirror into the shared portrait field. */
  portraitAssetId?: string | null;
}

export interface SystemSheetCommandContext {
  store: RoomStore;
  identity: Identity;
  command: Record<string, unknown> & { type?: string };
  /** Sheet already checked against the active room system and edit rights. */
  sheet: CharacterSheet;
  /** Optional value returned to the client as the acknowledged command result. */
  result?: unknown;
}

export interface SystemRollContext {
  store: RoomStore;
  identity: Identity;
  command: Record<string, unknown>;
  activeSystem: ActiveSystemPair;
  original?: DiceRollEntry;
  randomInt: (min: number, max: number) => number;
}

/** Room-level command handled by a system (initiative generation and rounds). */
export interface SystemInitiativeCommandContext {
  store: RoomStore;
  identity: Identity;
  command: Record<string, unknown> & { type?: string };
  /** Optional value returned to the client as the acknowledged command result. */
  result?: unknown;
}

export interface SystemInitiativeSyncContext {
  store: RoomStore;
}

/** Exact target pair plus the sheet schema version registered for that pair. */
export interface SystemRoomTarget extends ActiveSystemPair {
  schemaVersion: number;
}

export interface SystemRoomMigrationReport {
  fromVersion: string;
  toVersion: string;
  migratedSheetIds: string[];
  unchangedSheetIds: string[];
}

export interface SystemRoomMigrationContext {
  store: RoomStore;
  target: SystemRoomTarget;
}

export interface SystemRoomVerificationContext {
  store: RoomStore;
  target: SystemRoomTarget;
}

/**
 * Contract implemented by a lazily loaded server system.
 *
 * It receives an explicit room/store context for every operation. Implementations
 * must not keep a reference to a "current room" or mutable room state at module
 * scope; the same loaded code serves every room of that system.
 */
export interface SystemServerModule {
  readonly id: string;
  readonly version: string;
  /**
   * True when the system persists an advanced sheet and handles its own
   * `sheet:*` commands. The core still owns creation, assignment and common
   * fields such as name and portrait.
   */
  readonly advancedSheet: boolean;
  /** Initial persisted values for a newly created sheet. */
  sheetDefaults(): SystemSheetDefaults;
  /**
   * Adds the GM's initial token image to the system gallery and selects it for
   * the new token. Systems without a gallery keep the core portrait only.
   */
  prepareTokenSheet?(defaults: SystemSheetDefaults, assetId: string): SystemTokenSheetDefaults;
  /** Rejects a portrait that the system does not keep in its sheet gallery. */
  validatePortraitAsset?(sheet: CharacterSheet, assetId: string): void;
  /**
   * Validates a token image change against the system gallery and returns the
   * core fields to persist. Without this hook the core keeps the legacy
   * behaviour where the token image mirrors the portrait.
   */
  applyTokenImage?(sheet: CharacterSheet, assetId: string): SystemTokenImageChanges;
  /**
   * Clones `systemData` when a GM duplicates a library token. Without this hook
   * the core uses the legacy Nechronica encounter-reset clone.
   */
  duplicateSheetData?(data: unknown): unknown;
  /**
   * Migrates every sheet of this system inside the room to the exact target
   * pair. Must be additive, idempotent and must leave incompatible data intact
   * by throwing. The core calls it only for a room already pinned to `target`.
   */
  migrateRoomSheets?(context: SystemRoomMigrationContext): SystemRoomMigrationReport;
  /** Returns human-readable problems found after a staged migration. */
  verifyRoomSheets?(context: SystemRoomVerificationContext): string[];
  /** Validates system-specific sheet changes; throws BoardCommandError on bad input. */
  applySheetChanges?(sheet: CharacterSheet, changes: Record<string, unknown>): SystemSheetChanges;
  /** Handles fate/counter/ability commands. Returns false when not handled. */
  executeSheetCommand?(context: SystemSheetCommandContext): boolean;
  /**
   * Handles room-level initiative commands. The core routes `initiative:*`
   * here after resolving the pinned system version.
   */
  executeInitiativeCommand?(context: SystemInitiativeCommandContext): unknown;
  /**
   * Reconciles an already generated initiative after a core sheet or token
   * mutation. Systems without dynamic initiative leave this hook absent.
   */
  reconcileInitiative?(context: SystemInitiativeSyncContext): unknown;
  /** True for roll command types this module owns (`dice:pbta`, `dice:reroll`). */
  handlesRollCommand?(type: string): boolean;
  /** Validates, computes and attributes a system roll to the current room. */
  createRoll?(context: SystemRollContext): DiceRollEntry;
}

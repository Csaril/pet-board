import type { BoardAsset, BoardFontFamily, BoardToken, CharacterSheet, DiceRollEntry, ImageCrop, SheetCharacteristicKey } from '../shared/board.js';
import type { NechronicaCatalog } from '../shared/nechronica-catalog.js';
import type { BleachCatalog } from '../shared/bleach-catalog.js';
import type { SheetCheckRollContext, SheetRollContext } from '../shared/sheet-ui.js';

export type SystemRole = 'gm' | 'player';

export interface SystemIdentity {
  participantId: string;
  name: string;
  role: SystemRole;
}

export interface SystemRuntimeInfo {
  id: string;
  version: string;
  name: string;
  config?: Record<string, unknown>;
  capabilities: { battleMap: boolean; tokens: boolean };
}

export interface SystemParticipant {
  participantId: string;
  name: string;
  role: SystemRole;
}

/** The small read-only view a system module may use while rendering. */
export interface SystemRoomView {
  roomId?: string;
  system: SystemRuntimeInfo;
  participants: readonly SystemParticipant[];
  activeScene?: 'board' | 'battle';
  /** Sheets visible to this participant, including the linked token sheet. */
  sheets?: readonly CharacterSheet[];
  /** Room assets visible to this participant, used for gallery labels. */
  assets?: readonly BoardAsset[];
  /** Recent room dice rolls and reference cards (read-only). */
  diceRolls?: readonly DiceRollEntry[];
  /** Id of the sheet the user currently has open, when any. */
  openSheetId?: string;
  /** Tokens visible in the room, including both board scenes. */
  boardTokens?: readonly BoardToken[];
  /** Filtered Nechronica catalog; absent in rooms of other systems. */
  catalog?: NechronicaCatalog;
  /** Filtered Bleach-WTM catalog; absent in rooms of other systems. */
  bleachCatalog?: BleachCatalog;
}

export type SheetFocusCollection = 'abilities' | 'body' | 'fetters' | 'memories' | 'weapons' | 'spells';

/** One-shot request from a deep link to reveal a concrete sheet record. */
export interface SheetFocusTarget {
  collection: SheetFocusCollection;
  id: string;
}

export interface SystemSheetRenderOptions {
  editing: boolean;
  canEdit: boolean;
  canRoll: boolean;
  /** Present only on the render caused by a deep link. */
  focus?: SheetFocusTarget;
}

/**
 * Options for the separately opened sheet settings window. It deliberately
 * has no `editing` flag: settings are editable independently of the main
 * sheet's view/edit mode.
 */
export interface SystemSettingsRenderOptions {
  canEdit: boolean;
}

/**
 * A system-owned request to use the core image picker. The module supplies the
 * current asset and a callback, so the core keeps one picker and one asset ACL
 * path for every system.
 */
export interface SheetAssetPickerRequest {
  currentAssetId: string | null;
  /** Called with the chosen asset id, or null when the choice is cleared. */
  select(assetId: string | null): void;
}

/** Multi-select request used to attach several room assets to a sheet gallery. */
export interface SheetGalleryPickerRequest {
  selectedAssetIds: readonly string[];
  /** Called with the final ordered selection after the user confirms. */
  select(assetIds: string[]): void;
}

/** One image attached to a sheet gallery. */
export interface SheetGalleryImage {
  assetId: string;
  label?: string;
  crop?: ImageCrop;
}

/** Current state of a sheet gallery, re-read after every room update. */
export interface SheetGalleryView {
  images: readonly SheetGalleryImage[];
  selectedAssetId: string | null;
  canEdit: boolean;
}

/** Compact gallery dialog: one active image, add/select/remove operations. */
export interface SheetGalleryRequest {
  getView(): SheetGalleryView;
  add(): void;
  select(assetId: string): void;
  remove(assetId: string): void;
  crop?(assetId: string, crop: ImageCrop | null): void;
}

export interface SystemClientServices {
  /** Resolves true only when the server acknowledged the command. */
  command(type: string, data?: Record<string, unknown>): Promise<boolean>;
  /** Sends a command and returns the acknowledged result payload, if any. */
  commandResult(type: string, data?: Record<string, unknown>): Promise<unknown>;
  message(text: string, error?: boolean): void;
  getState(): SystemRoomView;
  getIdentity(): SystemIdentity;
  /** Prepares a roll from the sheet and opens the core roll window. */
  openRoll(sheet: CharacterSheet, key: SheetCharacteristicKey, characteristicName: string): void;
  /**
   * Opens the same core roll window for a system-defined sheet value whose
   * difficulty is already resolved (CoC skills, characteristics, sanity, luck).
   */
  openCheck(sheet: CharacterSheet, check: SheetCheckRollContext): void;
  getPendingRoll(): SheetRollContext | undefined;
  clearPendingRoll(): void;
  /** Opens the shared image picker in the "ability artwork" mode. */
  openAbilityAssetPicker(abilityId: string, assetId: string | null): void;
  /** Opens the shared image picker for an arbitrary system-owned sheet item. */
  openSheetAssetPicker(request: SheetAssetPickerRequest): void;
  /** Opens the shared multi-select picker for a sheet image gallery. */
  openSheetGalleryPicker(request: SheetGalleryPickerRequest): void;
  /** Opens the compact sheet gallery with one active image. */
  openSheetGallery(request: SheetGalleryRequest): void;
  /** Opens the existing Personal Notes panel without creating a second store. */
  openPersonalNotes(): void;
  /** Opens the shared top-bar roll tools; an actorId carries the NPC sheet context of this opening. */
  openRollTools(options?: { actorId?: string | null }): void;
  applyFont(element: HTMLElement, font: BoardFontFamily | null | undefined): void;
  assetUrl(assetId: string): string;
  /** Absolute room-local deep link to a memory inside a sheet. */
  memoryLink(sheetId: string, memoryId: string): string;
  /** Room-scoped localStorage prefix used for per-participant UI preferences. */
  storageScope(): string;
  /** Re-renders the open sheet after a local-only preference change. */
  renderSheet(): void;
}

export interface SystemClientContext {
  roomId: string;
  system: SystemRuntimeInfo;
  identity: SystemIdentity;
  elements: {
    /** Core-owned identity section lives above this container. */
    sheet: HTMLElement;
    /** Core-owned header actions slot (gallery, system-specific compact actions). */
    sheetHeaderActions: HTMLElement;
    /** Core-owned header slot between the sheet identity and window controls. */
    sheetHeaderPrimaryActions: HTMLElement;
    /** The module puts its own roll controls here; the core moves them into the roll panel. */
    rollControlsHome: HTMLElement;
    /** Content slot of the separately opened «Настройки» window. */
    sheetSettings: HTMLElement;
    /** Core-owned layer for non-modal system cards that float above the board. */
    floatingLayer: HTMLElement;
  };
  services: SystemClientServices;
}

export interface SystemClientModule {
  mount(context: SystemClientContext): void | Promise<void>;
  dispose(): void;
  /**
   * The module renders its own name/portrait header, so the core skips its
   * generic identity editor to avoid two competing controls.
   */
  readonly ownsProfile?: boolean;
  renderSheet?(sheet: CharacterSheet, options: SystemSheetRenderOptions): void;
  /**
   * System-owned content for the separate «Настройки» floating window. The
   * core supplies the container and calls this whenever the open sheet or its
   * settings window needs to be refreshed.
   */
  renderSheetSettings?(sheet: CharacterSheet, options: SystemSettingsRenderOptions): void;
  renderRollControls?(): void;
  /**
   * Binds the actor context for the menu opening that is in progress: an NPC
   * sheet id for a GM, or null when the menu is opened from a general entry
   * point or by a player. The module never keeps manual actor selection.
   */
  setRollActorContext?(actorId: string | null): void;
  /**
   * System-owned card content for one shared-history entry. Returning undefined
   * keeps the core's default rendering for that kind.
   */
  renderRollEntry?(roll: DiceRollEntry): HTMLElement | undefined;
  /**
   * Opens a system-owned item card as a standalone floating window without
   * opening the sheet. Returns false when the system does not handle it, so
   * the core can fall back to the normal deep-link behavior.
   */
  openSheetCard?(sheetId: string, collection: SheetFocusCollection, id: string): boolean;
  /** Closes system-owned floating UI that must not survive an explicitly closed sheet. */
  closeTransientUi?(): void;
  /**
   * Opens the system-owned token image picker for a linked sheet. Returns false
   * when the system has no gallery for that sheet.
   */
  openTokenImagePicker?(sheetId: string, onSelected?: (assetId: string) => void): boolean;
  /**
   * Opens a system-owned management surface that is not tied to a sheet,
   * such as the Nechronica catalog from the GM sheet list.
   */
  openCatalog?(): void;
}

/** Dynamic imports expose a factory so every room/tab gets a fresh instance. */
export interface SystemClientFactory {
  createClientModule(): SystemClientModule;
}

export type SystemClientLoader = (id: string, version: string) => Promise<SystemClientFactory>;

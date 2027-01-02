import type { NechronicaCatalog } from './nechronica-catalog.js';
import type { BleachCatalog } from './bleach-catalog.js';

export type LayerAudience = 'gm-only' | 'all-players';
export type BoardBackground = 'black' | 'gray';
export type BoardFontFamily = 'default' | 'caveat' | 'amatic';
export type BoardScene = 'board' | 'battle';

export const BLEACH_TOKEN_STATUSES = [
  'entangled', 'stunned', 'dazed', 'waiting', 'poisoned', 'burning', 'defeated',
] as const;
export type BleachTokenStatus = (typeof BLEACH_TOKEN_STATUSES)[number];

export const BLEACH_TOKEN_STATUS_LABELS: Record<BleachTokenStatus, string> = {
  entangled: 'Опутан',
  stunned: 'Ошеломлён',
  dazed: 'Оглушён',
  waiting: 'Ожидает',
  poisoned: 'Отравлен',
  burning: 'Подожжён',
  defeated: 'Повержен',
};

export interface BoardLayer {
  id: string;
  name: string;
  /** Order inside the root list or inside the containing folder. */
  orderIndex: number;
  visible: boolean;
  locked: boolean;
  audience: LayerAudience;
  scene: BoardScene;
  /** Null means the root level; folders cannot be nested. */
  folderId: string | null;
}

export interface BoardLayerFolder {
  id: string;
  name: string;
  /** Order among root-level layers and folders. */
  orderIndex: number;
  visible: boolean;
  scene: BoardScene;
}

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BoardImage {
  id: string;
  assetId: string;
  layerId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  orderIndex: number;
  flipX: boolean;
  flipY: boolean;
  crop: CropRect | null;
  allowPlayerMove: boolean;
  freeStretch: boolean;
}

/**
 * A Nechronica token is a small, standalone entity with its own sheet. The
 * library entry stores only the presentation fields; the sheet holds the
 * editable Nechronica content.
 */
export interface NechronicaToken {
  id: string;
  name: string;
  assetId: string;
  sheetId: string;
  folderId: string | null;
  visibleToPlayers: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TokenFolder {
  id: string;
  name: string;
  orderIndex: number;
  createdAt: string;
}

/**
 * A placed token on the board. It never copies the token or sheet content: it
 * only points at a GM token (`tokenId`) or at a player's assigned sheet
 * (`sheetId`). `name`, `assetId` and `ownerId` are resolved on the server for
 * the requesting identity.
 */
export interface BoardToken {
  id: string;
  tokenId: string | null;
  sheetId: string | null;
  layerId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  orderIndex: number;
  name: string;
  assetId: string | null;
  ownerId: string | null;
  statuses: BleachTokenStatus[];
  /** Null for player-owned sheet placements. */
  visibleToPlayers: boolean | null;
}

export type CharacterSheetKind = 'character' | 'token';

export interface ImageCrop {
  x: number;
  y: number;
  zoom: number;
}

export interface SoundboardTrack {
  id: string;
  name: string;
  fileId: string;
  mimeType: 'audio/mpeg';
  size: number;
  createdAt: string;
}

export interface BoardAsset {
  id: string;
  sha256: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  originalName: string;
  size: number;
  width: number;
  height: number;
  createdAt: string;
}

export type BoardAssetUsageKind = 'board-object' | 'note-attachment' | 'note-marker' | 'sheet-portrait' | 'sheet-token' | 'sheet-ability' | 'sheet-system' | 'dice-reference' | 'token' | 'catalog-preset';

export interface BoardAssetUsage {
  kind: BoardAssetUsageKind;
  count: number;
}

export type NoteAccess = 'gm-only' | 'all-players' | 'selected-players';
export type NoteType = 'board' | 'personal';
export type StickerBackground = 'butter' | 'rose' | 'sky' | 'sage';
export type StickerTextColor = 'black' | 'white';

export interface BoardSticker {
  id: string;
  creatorId: string;
  layerId: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  bgColor: StickerBackground;
  textColor: StickerTextColor;
  fontSize: number;
  fontFamily: BoardFontFamily;
  orderIndex: number;
}

export interface NoteMarker {
  id: string;
  noteId: string;
  layerId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  orderIndex: number;
  type: 'text' | 'image';
  text: string;
  fontFamily: BoardFontFamily;
  assetId?: string;
  assetWidth?: number;
  assetHeight?: number;
}

/** Fixed geometry tools available to the GM drawing mode. */
export const BOARD_SHAPE_TYPES = ['line', 'square', 'rectangle', 'circle', 'ellipse', 'triangle'] as const;
export type BoardShapeType = (typeof BOARD_SHAPE_TYPES)[number];

/** Small fixed contour palette; shapes never use fills or free colour input. */
export const BOARD_SHAPE_COLORS = ['red', 'blue', 'yellow', 'green', 'white', 'black'] as const;
export type BoardShapeColor = (typeof BOARD_SHAPE_COLORS)[number];

/** Stroke widths are world units, so zoom scales them with the board. */
export const BOARD_SHAPE_STROKE_WIDTHS = [2, 4, 8] as const;
export type BoardShapeStrokeWidth = (typeof BOARD_SHAPE_STROKE_WIDTHS)[number];

/**
 * A lightweight contour drawn on the board. Closed shapes use the bounding
 * box `x/y/width/height`; a line additionally keeps absolute world endpoints.
 * Shapes are ordinary room objects: they live on a layer, are serialized with
 * the scene and use the same room permissions as every other board object.
 */
export interface BoardShape {
  id: string;
  type: BoardShapeType;
  layerId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Absolute world endpoints `[x1, y1, x2, y2]` for lines, otherwise null. */
  points: [number, number, number, number] | null;
  color: BoardShapeColor;
  strokeWidth: number;
  creatorId: string;
  orderIndex: number;
}

export interface RoomParticipant {
  participantId: string;
  name: string;
  role: 'gm' | 'player';
}

export interface NoteRecord {
  id: string;
  noteType: NoteType;
  ownerId: string | null;
  ownerName: string | null;
  title: string;
  body: string;
  access: NoteAccess;
  selectedParticipantIds: string[];
  assetIds: string[];
  createdAt: string;
  updatedAt: string;
  images: Array<Pick<BoardAsset, 'id' | 'originalName' | 'width' | 'height'>>;
  markerType: 'text' | 'image';
  markerText: string;
  markerAssetId?: string;
  fontFamily: BoardFontFamily;
}

export interface NoteListItem {
  id: string;
  title: string;
  access: NoteAccess;
  updatedAt: string;
  markerId?: string;
}

/** Metadata only: personal note bodies and images are fetched through the owner/GM-protected endpoint. */
export interface PersonalNoteListItem {
  id: string;
  title: string;
  ownerId: string;
  ownerName: string;
  updatedAt: string;
}

export type SheetCharacteristicKey = 'might' | 'insight' | 'glory' | 'will';
export type PbtACharacteristicKey = SheetCharacteristicKey | 'magic';
export type SheetCharacteristics = Record<SheetCharacteristicKey, number> & Partial<Record<'magic', number>>;

export interface CharacterSheetCounter {
  id: string;
  name: string;
  value: number;
  orderIndex: number;
}

export interface CharacterSheetAbility {
  id: string;
  name: string;
  description: string;
  assetId: string | null;
  counterEnabled: boolean;
  counterName: string;
  counterValue: number;
  checkboxEnabled: boolean;
  checkboxLabel: string;
  checked: boolean;
  fontFamily: BoardFontFamily;
  orderIndex: number;
}

export interface CharacterSheet {
  id: string;
  /** `token` sheets belong to a Nechronica token and stay out of the normal catalog. */
  kind: CharacterSheetKind;
  creatorId: string;
  creatorName: string;
  assignedPlayerId: string | null;
  assignedPlayerName: string | null;
  systemId: string;
  systemVersion: string;
  schemaVersion: number;
  characterName: string;
  portraitAssetId: string | null;
  /**
   * Image shown by every board placement of this sheet or of a linked token.
   * Null means the placement falls back to the portrait.
   */
  tokenAssetId: string | null;
  characteristics: SheetCharacteristics;
  fate: number;
  fontFamily: BoardFontFamily;
  counters: CharacterSheetCounter[];
  abilities: CharacterSheetAbility[];
  /**
   * Opaque, system-owned sheet payload. The core never interprets it; each
   * system validates and normalizes its own shape. PbtA sheets keep it null and
   * continue to use the typed core fields above.
   */
  systemData: unknown | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Fixed system ownership of a room. `fixed = false` means the room has not
 * chosen a system yet and a one-time initialization is still possible.
 * `fixed = true` with `id = null` is the deliberate "no game system" mode.
 */
export interface RoomCapabilities {
  /** True only when the fixed system module declares the battle-map capability. */
  battleMap: boolean;
  /** True when the fixed system uses the shared GM/player token subsystem. */
  tokens: boolean;
}

export interface RoomSystemState {
  fixed: boolean;
  id: string | null;
  version: string | null;
  name: string | null;
  config: Record<string, unknown>;
  capabilities: RoomCapabilities;
}

export interface BoardSnapshot {
  activeScene: BoardScene;
  background: BoardBackground;
  layers: BoardLayer[];
  folders: BoardLayerFolder[];
  objects: BoardImage[];
  boardTokens: BoardToken[];
  stickers: BoardSticker[];
  noteMarkers: NoteMarker[];
  shapes: BoardShape[];
  /** The GM receives the battle scene even while it is not active, for local preview. */
  battle?: BoardSceneSnapshot;
  /** Token library filtered by server-side visibility for each viewer. */
  tokens?: NechronicaToken[];
  /** Folders filtered to the token entries visible to each viewer. */
  tokenFolders?: TokenFolder[];
  personalNotes?: PersonalNoteListItem[];
  assets?: BoardAsset[];
  availableAssets?: BoardAsset[];
  sheets: CharacterSheet[];
  system: RoomSystemState;
  diceRolls: DiceRollEntry[];
  /** Room-wide initiative order, already filtered for the requesting identity. */
  initiative: RoomInitiative;
  /**
   * Room-level Nechronica catalog, already filtered for the requesting identity.
   * Players never receive NPC or hidden presets. Other systems leave it absent.
   */
  catalog?: NechronicaCatalog;
  /**
   * Room-level Bleach-WTM catalog, already filtered for the requesting identity.
   * The NPC scope is removed on the server before serialization.
   */
  bleachCatalog?: BleachCatalog;
  /** Soundboard tracks available in Bleach-WTM rooms. */
  soundboard?: SoundboardTrack[];
}

export interface BoardSceneSnapshot {
  background: BoardBackground;
  layers: BoardLayer[];
  folders: BoardLayerFolder[];
  objects: BoardImage[];
  boardTokens: BoardToken[];
  stickers: BoardSticker[];
  noteMarkers: NoteMarker[];
  shapes: BoardShape[];
}

export type InitiativeParticipantKind = 'player' | 'npc';

/**
 * One board placement in the shared initiative order. The Speed and appearance
 * are frozen when the GM generates the list, so later sheet edits never
 * reorder it. `placementId` points at the concrete `board_tokens` row.
 */
export interface InitiativeEntry {
  id: string;
  placementId: string;
  /** Library token entity id, or null for a directly placed player sheet. */
  tokenId: string | null;
  sheetId: string;
  name: string;
  assetId: string | null;
  speed: number;
  kind: InitiativeParticipantKind;
  /** Ordinal shown only when several entries share the same snapshot name. */
  instanceLabel: number | null;
  /**
   * CoC-7th breakdown. Older systems and stored entries leave these absent.
   * `speed` is the resulting effective initiative value: for CoC-7th it is
   * `dexterity + (firearmReady ? 50 : 0)`.
   */
  dexterity?: number;
  /** Max of the three CoC-7th combat skills; missing values count as zero. */
  topSkill?: number;
  /** CoC-7th «Огнестрел на изготовке»: only the initiative bonus, not real DEX. */
  firearmReady?: boolean;
  /**
   * Nechronica dynamic AP initiative. All fields are optional so Bleach and
   * CoC entries remain byte-compatible. The sheet profile stays the single
   * source of truth for AP; these mirror it for ordering and display.
   */
  round?: number;
  currentAp?: number;
  maxAp?: number;
  destroyed?: boolean;
}

export interface RoomInitiative {
  /** 0 means the initiative has not been generated (or was cleared). */
  round: number;
  entries: InitiativeEntry[];
  /** Entry whose turn is active; null when nobody is tracked. */
  currentEntryId: string | null;
  generatedAt: string | null;
  updatedAt: string | null;
}

export type SheetReferenceType = 'ability' | 'body' | 'fetter' | 'memory' | 'weapon' | 'spell';

/**
 * Immutable snapshot of a sheet item sent to the shared history. It is stored
 * with the event so later edits to the sheet never rewrite old cards.
 */
export interface SheetReferenceSnapshot {
  type: SheetReferenceType;
  /** Asset frozen into the event snapshot; later sheet edits never rewrite it. */
  imageAssetId: string | null;
  name: string;
  source: string | null;
  timing: string | null;
  cost: string | null;
  range: string | null;
  target: string | null;
  fetter: string | null;
  madness: string | null;
  madnessSpent: number | null;
  description: string;
  /**
   * Stable deep-link coordinates for memory cards. Older snapshots and other
   * reference kinds leave these fields undefined.
   */
  sheetId?: string | null;
  itemId?: string | null;
  number?: number | null;
}

export interface BleachRollComponent {
  id: string;
  label: string;
  value: number;
  kind: 'attribute' | 'skill';
}

export interface BleachRollDie {
  natural: number;
  bonus: number;
  final: number;
  outcome: 'critical-failure' | 'failure' | 'success' | 'critical-success';
}

export type NechronicaRollType = 'normal' | 'attack';

export type NechronicaAttackSeverity = 'critical-failure' | 'failure' | 'success' | 'critical-success';

export type NechronicaAttackRowKey =
  | 'critical-failure'
  | 'failure'
  | 'success-target'
  | 'legs'
  | 'torso'
  | 'arms'
  | 'head'
  | 'critical-success';

export type NechronicaAttackLocation = 'ally' | 'target' | 'legs' | 'torso' | 'arms' | 'head' | 'attacker';

export interface NechronicaAttackResult {
  severity: NechronicaAttackSeverity;
  rowKey: NechronicaAttackRowKey;
  degree: string;
  location: NechronicaAttackLocation | null;
  locationLabel: string;
  /** Compact history line: degree and, when fixed, the hit location/chooser. */
  summary: string;
}

export interface NechronicaRollDetails {
  rollType: NechronicaRollType;
  /** Present only for attack rolls. */
  attack?: NechronicaAttackResult | null;
}

export interface BleachRollDetails {
  mode: 'components' | 'custom';
  label: string;
  characterName: string;
  isNpc: boolean;
  /** Set when a GM supplied the Reiryoku pool manually instead of using a sheet value. */
  manualReiryoku?: boolean;
  components: BleachRollComponent[];
  baseDiceCount: number;
  diceModifier: number;
  diceCount: number;
  reiryokuLevel: number;
  reiryokuUsed: number;
  reiryokuRemaining: number;
  successes: number;
  criticalFailures: number;
  criticalSuccesses: number;
  dice: BleachRollDie[];
  /** Saved roll preset that produced this entry; absent for manual rolls. */
  presetName?: string;
  /**
   * Full snapshots of every ability selected in the preset, in preset order.
   * Older entries may omit this and only carry the main `reference` snapshot.
   */
  abilityReferences?: SheetReferenceSnapshot[];
  /** Direct links of the main ability, frozen for the history card. */
  linkedAbilities?: Array<{ id: string; name: string }>;
}

export interface BleachAttackSnapshot {
  /** Participant who submitted the attack. */
  userId: string;
  userName: string;
  characterName: string;
  sheetId: string;
  tokenId: string | null;
  isNpc: boolean;
  label: string;
  components: BleachRollComponent[];
  baseDiceCount: number;
  diceModifier: number;
  diceCount: number;
  reiryokuLevel: number;
  reiryokuUsed: number;
  reiryokuRemaining: number;
  successes: number;
  criticalFailures: number;
  criticalSuccesses: number;
  dice: BleachRollDie[];
  /** Attacker's Strength, its situational modifier and the weapon modifier. */
  strength: number;
  strengthModifier: number;
  weaponDamageModifier: number;
  /** Temporary weapon damage modifier entered for this attack only. */
  attackDamageModifier: number;
  /** Hado replaces the ordinary weapon formula for this attack only. */
  hadoEnabled?: boolean;
  hadoDamage?: number;
  /** Temporary Heilig Pfeil bonus for one Heilig Bogen attack. */
  heiligPfeil?: number;
  /** Quincy techniques applied to this attack; each id appears at most once. */
  quincyTechniqueIds?: string[];
  /** Additive dice bonus from Quincy techniques (never stacks above +2). */
  quincyDiceBonus?: number;
  /** When true, the Block reaction is rejected for this attack only. */
  unblockable?: boolean;
  /** When true, Dodge reaction is unavailable and rejected on the server. */
  undodgeable?: boolean;
  /** True for 0-dice fixed-damage attacks from the general calculator. */
  fixedDamage?: boolean;
  /** Display-only range bonus for this attack. */
  rangeBonus?: number;
  /** Strength + Strength modifier + weapon modifier + temporary attack modifier. */
  weaponDamage: number;
}

export type BleachReactionKind = 'block' | 'dodge' | 'accept';
export type BleachReactionStatus = 'active' | 'cancelled';

export interface BleachReactionSnapshot {
  attackId: string;
  kind: BleachReactionKind;
  status: BleachReactionStatus;
  /** Participant who declared the reaction. */
  userId: string;
  userName: string;
  characterName: string;
  sheetId: string;
  tokenId: string | null;
  isNpc: boolean;
  diceModifier: number;
  baseDiceCount: number;
  diceCount: number;
  dice: BleachRollDie[];
  successes: number;
  criticalFailures: number;
  criticalSuccesses: number;
  /** Reiryoku available at reaction time; reactions themselves never spend it. */
  reiryokuLevel: number;
  reiryokuUsed: number;
  reiryokuRemaining: number;
  /** Defender stats frozen at reaction time. */
  agility: number | null;
  hoho: number | null;
  block: number | null;
  strength: number | null;
  strengthModifier: number | null;
  weaponDamageModifier: number | null;
  weaponDamage: number | null;
  /** Derived Speed at reaction time, shown in the dodge comparison. */
  speed: number | null;
  attackSuccesses: number;
  attackWeaponDamage: number;
  /** Damage before finalizeIncomingDamage effects such as Hierro. */
  rawIncomingDamage?: number;
  /** Final damage after every registered incoming-damage effect. */
  incomingDamage: number;
  /** Revancha charges gained by this reaction; zero for non-Revancha defenders. */
  revanchaGained?: number;
  /** Damage removed by Hierro. */
  hierroReduced?: number;
  createdAt: string;
  cancelledAt: string | null;
  cancelledByUserId: string | null;
  cancelledByName: string | null;
}

/** CoC-7th d100 success grades, from best to worst. */
export type CocDegree = 'extreme-success' | 'hard-success' | 'success' | 'failure' | 'critical-failure';

/** Which sheet value an automatic CoC-7th check was opened from. */
export type CocCheckKind = 'characteristic' | 'skill' | 'custom-skill' | 'sanity' | 'luck';

/** Frozen identity of the sheet value used by an automatic check. */
export interface CocCheckDetails {
  kind: CocCheckKind;
  /** Skill key, characteristic key, custom-skill id, or `sanity` / `luck`. */
  key: string;
  /** Human-readable name shown in the shared roll history. */
  name: string;
}

/** One rolled damage group; every die value is kept for the history card. */
export interface CocDamageDieGroup {
  count: number;
  sides: number;
  values: number[];
}

/** Rolled contribution of the character's damage bonus. */
export interface CocDamageBonusRoll {
  mode: 'full' | 'half' | 'none';
  /** Display label of the applied bonus, e.g. `+1d6`, `−2`, `0`. */
  label: string;
  groups: CocDamageDieGroup[];
  flat: number;
  total: number;
}

/** Complete server-side damage result attached to one attack roll. */
export interface CocDamageRollDetails {
  /** Base formula exactly as stored on the weapon (or `1d3` for unarmed). */
  formula: string;
  groups: CocDamageDieGroup[];
  flat: number;
  /** Sum of the base dice only, without the flat term or the damage bonus. */
  diceTotal: number;
  bonus: CocDamageBonusRoll;
  total: number;
}

/** Frozen attack context stored with a CoC-7th weapon roll. */
export interface CocAttackDetails {
  /** Weapon id, or null for the built-in unarmed attack. */
  weaponId: string | null;
  weaponName: string;
  weaponKind: 'melee' | 'ranged' | 'unarmed';
  skill: CocCheckDetails;
  /** Damage formula as stored on the weapon. */
  damageFormula: string;
  damage: CocDamageRollDetails;
  /** Damage bonus mode that was actually applied. */
  dbMode: 'full' | 'half' | 'none';
}

/** Frozen details of one server-applied sanity damage roll. */
export interface CocSanityDamageDetails {
  sheetId: string;
  characterName: string;
  mode: 'fixed' | 'dice';
  /** Fixed damage before the bonus; null in dice mode. */
  fixed: number | null;
  /** Alias kept next to `fixed` for convenient history rendering. */
  value: number | null;
  /** Die sides in dice mode; null in fixed mode. */
  sides: number | null;
  /** Number of dice in dice mode; null in fixed mode. */
  count: number | null;
  bonus: number;
  formula: string;
  groups: CocDamageDieGroup[];
  /** Sum of the rolled dice only (fixed mode stores 0). */
  diceTotal: number;
  /** Total damage before the current-sanity floor is applied. */
  total: number;
  /** Actual amount subtracted from current sanity. */
  applied: number;
  sanityBefore: number;
  sanityAfter: number;
  /** Derived maximum at the time of damage; never changed by damage. */
  sanityMax: number | null;
}

export type CocMadnessEffectKey =
  | 'amnesia'
  | 'psychosomatic'
  | 'frenzy'
  | 'paranoia'
  | 'significant-person'
  | 'fainting'
  | 'panic-flight'
  | 'hysterics'
  | 'phobia'
  | 'mania';

export type CocMadnessPsychosomaticManifestation = 'blindness' | 'deafness' | 'limb-paralysis';

export interface CocMadnessPsychosomaticDetails {
  manifestation: CocMadnessPsychosomaticManifestation;
  /** Concrete limb for `limb-paralysis`; null for blindness/deafness. */
  limb: string | null;
}

export interface CocMadnessPhobiaDetails {
  /** Entry number in the 1–100 table (also the rolled d100 value). */
  number: number;
  name: string;
  description: string;
  method: 'manual' | 'roll';
}

export interface CocMadnessManiaDetails {
  /** Entry number in the 1–100 table (also the rolled d100 value). */
  number: number;
  name: string;
  description: string;
  method: 'manual' | 'roll';
}

/**
 * Frozen details of one «Текущее безумие» result. The main d10 and duration d10
 * are rolled together on the server; clarification fields are filled later in
 * the same history entry.
 */
export interface CocMadnessDetails {
  sheetId: string;
  characterName: string;
  /** Main d10: 1–10. */
  roll: number;
  effectKey: CocMadnessEffectKey;
  effectName: string;
  description: string;
  /** Automatic duration d10: 1–10. */
  durationRoll: number;
  durationRounds: number;
  psychosomatic?: CocMadnessPsychosomaticDetails | null;
  significantPerson?: string | null;
  phobia?: CocMadnessPhobiaDetails | null;
  /** Present only for a d100-selected mania (manual or rolled on the server). */
  mania?: CocMadnessManiaDetails | null;
  /** Idempotency marker for the clarification command. */
  resolutionRequestId?: string | null;
}

export type CocMadnessSummaryEffectKey =
  | 'amnesia'
  | 'robbed'
  | 'beaten'
  | 'riot'
  | 'ideals'
  | 'significant-people'
  | 'incarceration'
  | 'panic-flight'
  | 'phobia'
  | 'mania';

export type CocMadnessSummaryPlacement = 'hospital' | 'police';

/** Frozen «проверка Удачи» attached to a result 2 summary card. */
export interface CocMadnessSummaryLuckDetails {
  check: CocCheckDetails;
  /** Luck value on the sheet when the check was made. */
  target: number;
  rolls: number[];
  selected: number;
  degree: CocDegree;
  success: boolean;
}

/**
 * Snapshot of the current-health halving for result 3. `before`, `after` and
 * `loss` are the values captured for the effect; `applied` flips only after
 * the explicit confirmation command writes the new current health.
 */
export interface CocMadnessSummaryHealthDetails {
  before: number | null;
  after: number | null;
  loss: number | null;
  applied: boolean;
}

/**
 * Frozen details of one «Сводка безумия» result. This is deliberately a
 * separate field from `CocMadnessDetails` so the two tables never mix.
 */
export interface CocMadnessSummaryDetails {
  sheetId: string;
  characterName: string;
  /** Main d10: 1–10. */
  roll: number;
  effectKey: CocMadnessSummaryEffectKey;
  effectName: string;
  description: string;
  /** Automatic d10 hours; present only for results 2, 3, 6, 9 and 10. */
  durationRoll: number | null;
  durationHours: number | null;
  /** Result 6 says «1d10 часов или более», so its duration is a minimum. */
  isMinimumDuration: boolean;
  /** Result 2: whether the sheet currently has biography-linked valuables. */
  hasValuableProperty: boolean;
  luck: CocMadnessSummaryLuckDetails | null;
  health: CocMadnessSummaryHealthDetails | null;
  /** Result 5: chosen sheet ideal or a manual Keeper-entered trait. */
  ideal: string | null;
  /** Result 6: chosen significant person. */
  significantPerson: string | null;
  /** Result 7: hospital or police station. */
  placement: CocMadnessSummaryPlacement | null;
  /** Result 8: place where the investigator came to their senses. */
  flightLocation: string | null;
  /** Results 9 and 10 reuse the existing phobia/mania table entry shape. */
  phobia: CocMadnessPhobiaDetails | null;
  mania: CocMadnessManiaDetails | null;
  /** Idempotency marker for the clarification/confirmation command. */
  resolutionRequestId: string | null;
}

/** Frozen details of one CoC-7th d100 check, stored with its history entry. */
export interface CocRollDetails {
  /**
   * Difficulty used for the check. Manual rolls accept 1–100; automatic sheet
   * checks keep the exact stored value, so a legitimate 0 stays 0.
   */
  difficulty: number;
  /** Bonus (+) or penalty (−), from −2 to +2. */
  modifier: -2 | -1 | 0 | 1 | 2;
  /** Every independent d100 result in roll order. */
  rolls: number[];
  /** The single result kept after choosing the best or worst die. */
  selected: number;
  /** Final grade decided by the selected result and the difficulty. */
  degree: CocDegree;
  /** Present for checks started from a sheet value; absent on manual rolls. */
  check?: CocCheckDetails | null;
  /** Present only for a weapon or unarmed attack. */
  attack?: CocAttackDetails | null;
  /** Present only for a server-applied sanity damage roll. */
  sanityDamage?: CocSanityDamageDetails | null;
  /** Present only for a «Текущее безумие» roll. */
  madness?: CocMadnessDetails | null;
  /** Present only for a separate «Сводка безумия» roll. */
  madnessSummary?: CocMadnessSummaryDetails | null;
}

export type DiceRollEntry = {
  id: string;
  authorId: string;
  authorName: string;
  actorId: string;
  actorName: string;
  createdAt: string;
  kind: 'pbta' | 'free' | 'ability-use' | 'sheet-reference' | 'nechronica' | 'bleach' | 'coc';
  /** System ownership recorded by the server. Free core rolls keep both values null. */
  systemId: string | null;
  systemVersion: string | null;
  dice: number[];
  keptDice: number[];
  discardedDie: number | null;
  characteristicName: string | null;
  characterId: string | null;
  characterOwnerId: string | null;
  characteristicBonus: number | null;
  situationalModifier: -1 | 0 | 1;
  disadvantage: boolean;
  sides: number | null;
  total: number;
  category: 'failure' | 'success' | 'triumph' | null;
  critical: 'critical-failure' | 'critical-success' | null;
  rerollOf: string | null;
  /** Snapshot of an ability application; null for dice rolls. */
  abilityId: string | null;
  abilitySheetId: string | null;
  abilityCharacterName: string | null;
  abilityName: string | null;
  abilityAssetId: string | null;
  abilitySummary: string | null;
  abilityDescription: string | null;
  abilityFontFamily: BoardFontFamily | null;
  /** Sheet reference card snapshot; null for dice rolls and PbtA ability applications. */
  reference?: SheetReferenceSnapshot | null;
  /** Bleach-WTM d10 + Reiryoku roll details; absent/null for other roll kinds. */
  bleachRoll?: BleachRollDetails | null;
  /** CoC-7th d100 check details; absent/null for other roll kinds. */
  cocRoll?: CocRollDetails | null;
  /** Nechronica roll type and attack interpretation; absent/null for other roll kinds. */
  nechronicaRoll?: NechronicaRollDetails | null;
  /** Command request identifier used for idempotent attack/reaction submission. */
  requestId?: string | null;
  /** Frozen attack snapshot for Bleach-WTM 1.2.0 attack rolls. */
  bleachAttack?: BleachAttackSnapshot | null;
  /** Frozen defensive reaction snapshot. */
  bleachReaction?: BleachReactionSnapshot | null;
};

export interface BoardStateMessage extends BoardSnapshot {
  type: 'room:state';
  roomName: string;
  identity: { participantId: string; name: string; role: 'gm' | 'player' };
  /** GM-only local preview flag. The server snapshot is already projected for a player viewer. */
  pov?: boolean;
  participants?: RoomParticipant[];
  maxUploadBytes?: number;
  diceRolls: DiceRollEntry[];
}

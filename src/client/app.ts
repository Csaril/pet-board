import Konva from 'konva';
import type { BoardAsset, BoardAssetUsage, BoardBackground, BleachTokenStatus, BoardFontFamily, BoardImage, BoardLayer, BoardScene, BoardSceneSnapshot, BoardShapeColor, BoardShapeType, BoardSnapshot, BoardStateMessage, BoardSticker, BoardToken, CharacterSheet, CropRect, DiceRollEntry, ImageCrop, NechronicaToken, NoteListItem, NoteRecord, PersonalNoteListItem, RoomInitiative, RoomParticipant, SheetCharacteristicKey } from '../shared/board.js';
import { BOARD_SHAPE_COLORS, BOARD_SHAPE_STROKE_WIDTHS } from '../shared/board.js';
import { cameraForBounds, isValidCamera, screenToWorld, zoomKeepingScreenPoint } from '../shared/camera.js';
import { BOARD_FONT_OPTIONS, canvasFontFamily, cssFontFamily, isBoardFontFamily } from '../shared/fonts.js';
import { clampRect, cropToDisplayRect, displayRectToCrop, lockTransformScales, transformedSize, type Rect } from '../shared/image-geometry.js';
import { isImagePickable, isLayerPickable } from '../shared/layer-selection.js';
import { menuIsWithin, overflowGroupCount, placePopover } from '../shared/menu.js';
import { isRoomId } from '../shared/room.js';
import { buildSheetRollContext, canChangeSheetStructure, clampFloatingPosition, DEFAULT_SHEET_PANEL_MODE, readSheetPanelPreference, readSheetRollPanelPreference, toggleSheetMode, writeSheetPanelPreference, writeSheetRollPanelPreference, type SheetCheckRollContext, type SheetPanelMode, type SheetPanelPreference, type SheetRollContext } from '../shared/sheet-ui.js';
import { parseSheetFocusHash, sheetFocusHash, sheetMemoryHash, sheetMemoryUrl, type SheetFocusLink } from '../shared/sheet-links.js';
import { SystemHost } from '../modules/client-host.js';
import { loadSystemClient } from '../modules/client-registry.js';
import { findLatestSystemMetadata, findSystemMetadata, systemMetadataOptions } from '../modules/manifest.js';
import type { SheetAssetPickerRequest, SheetFocusTarget, SheetGalleryPickerRequest, SheetGalleryRequest, SystemIdentity, SystemRoomView, SystemRuntimeInfo } from '../modules/client-contract.js';
import { applyImageCropStyle, makeSheetPortrait, renderBleachRollCard, sheetAssetCrop, sheetInitial, sheetSection } from './sheet-dom.js';
import { groupItemsByVisibleLayer } from './render-collections.js';
import { createFrameBatcher } from './frame-batcher.js';
import { BoardRevision, mergeBoardSnapshot, applySheetUpdate, applyInitiativeUpdate } from './room-sync.js';
import { rejectAllPending } from './pending-commands.js';
import { shouldHideGmOnlyElement } from '../shared/role-ui.js';
import { attachAudioUnlock, getSoundVolume, playSoundUrl, setSoundVolume } from './sound.js';
import { classifyNechronicaAttack, NECHRONICA_ATTACK_TABLE } from '../shared/nechronica-attack.js';
import type { NechronicaAttackResult } from '../shared/board.js';

const select = <T extends HTMLElement>(selector: string): T => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing UI element: ${selector}`);
  return element;
};

function russianCountWord(count: number, one: string, few: string, many: string): string {
  const category = new Intl.PluralRules('ru').select(Math.abs(Math.trunc(count)));
  return category === 'one' ? one : category === 'few' ? few : many;
}

const loginShell = select<HTMLElement>('#login-shell');
const workspace = select<HTMLElement>('#workspace');
const form = select<HTMLFormElement>('#join-form');
const roleSelect = select<HTMLSelectElement>('#role');
const gmField = select<HTMLElement>('#gm-field');
const gmPassword = select<HTMLInputElement>('#gmPassword');
const loginMessage = select<HTMLElement>('#login-message');
const connectionStatus = select<HTMLElement>('#connection');
const roomName = select<HTMLElement>('#room-name');
const identityLabel = select<HTMLElement>('#identity');
const canvasContainer = select<HTMLDivElement>('#board-canvas');
const canvasWrap = select<HTMLElement>('.canvas-wrap');
const boardBackgroundSelect = select<HTMLSelectElement>('#board-background');
const canvasMessage = select<HTMLElement>('#canvas-message');
const layersList = select<HTMLUListElement>('#layers-list');
const layerFolderCreate = select<HTMLButtonElement>('#layer-folder-create');
const libraryPanel = select<HTMLElement>('#library-panel');
const assetsList = select<HTMLUListElement>('#assets-list');
const uploadInput = select<HTMLInputElement>('#image-upload');
const uploadDropZone = select<HTMLElement>('#upload-drop-zone');
const uploadMessage = select<HTMLElement>('#upload-message');
const objectTools = select<HTMLElement>('#object-tools');
const stickerTools = select<HTMLElement>('#sticker-tools');
const markerTools = select<HTMLElement>('#marker-tools');
const notesPanel = select<HTMLElement>('#notes-panel');
const notesList = select<HTMLUListElement>('#notes-list');
const notesModes = select<HTMLElement>('#notes-modes');
const notesBoardSection = select<HTMLElement>('#notes-board-section');
const notesPersonalSection = select<HTMLElement>('#notes-personal-section');
const notesPersonalGroups = select<HTMLElement>('#notes-personal-groups');
const notesPersonalHint = select<HTMLElement>('#notes-personal-hint');
const notesModeBoard = select<HTMLButtonElement>('#notes-mode-board');
const notesModePlayers = select<HTMLButtonElement>('#notes-mode-players');
const noteDialog = select<HTMLDialogElement>('#note-dialog');
const assetPickerDialog = select<HTMLDialogElement>('#asset-picker-dialog');
const sheetGalleryDialog = select<HTMLDialogElement>('#sheet-gallery-dialog');
const imageLightboxDialog = select<HTMLDialogElement>('#image-lightbox-dialog');
const imageLightboxImage = select<HTMLImageElement>('#image-lightbox-image');
const imageLightboxClose = select<HTMLButtonElement>('#image-lightbox-close');
const assetDeleteDialog = select<HTMLDialogElement>('#asset-delete-dialog');
const leaveDialog = select<HTMLDialogElement>('#leave-dialog');
const stickerCreateDialog = select<HTMLDialogElement>('#sticker-create-dialog');
const noteImageDropZone = select<HTMLElement>('#note-image-drop-zone');
const noteImageUploadStatus = select<HTMLUListElement>('#note-image-upload-status');
const notePlacementHint = select<HTMLElement>('#note-place-hint');
const diceToolsPanel = select<HTMLElement>('#dice-tools-panel');
const sheetsRollTools = select<HTMLButtonElement>('#sheets-roll-tools');
const tokensRollTools = select<HTMLButtonElement>('#tokens-roll-tools');
const nechronicaAttackTooltip = select<HTMLElement>('#nechronica-attack-tooltip');
const diceHistoryPanel = select<HTMLElement>('#dice-history-panel');
const drawingPanel = select<HTMLElement>('#drawing-panel');
const drawingToggle = select<HTMLButtonElement>('#drawing-toggle');
const shapeTools = select<HTMLElement>('#shape-tools');
const initiativePanel = select<HTMLElement>('#initiative-panel');
const initiativeToggle = select<HTMLButtonElement>('#initiative-toggle');
const initiativeRound = select<HTMLElement>('#initiative-round');
const initiativeList = select<HTMLOListElement>('#initiative-list');
const initiativeDestroyed = select<HTMLElement>('#initiative-destroyed');
const initiativeDestroyedList = select<HTMLOListElement>('#initiative-destroyed-list');
const initiativeEmpty = select<HTMLElement>('#initiative-empty');
const initiativeGmActions = select<HTMLElement>('#initiative-gm-actions');
const initiativeMessage = select<HTMLElement>('#initiative-message');
const initiativeGenerate = select<HTMLButtonElement>('#initiative-generate');
const initiativeClear = select<HTMLButtonElement>('#initiative-clear');
const initiativeEndRound = select<HTMLButtonElement>('#initiative-end-round');
const initiativeNextTurn = select<HTMLButtonElement>('#initiative-next-turn');
const diceHistory = select<HTMLUListElement>('#dice-history');
const diceNewCount = select<HTMLElement>('#dice-new-count');
const layersPanel = select<HTMLElement>('#layers-panel');
const layersExpandButton = select<HTMLButtonElement>('#layers-expand');
const systemSelect = select<HTMLSelectElement>('#room-system');
const systemSave = select<HTMLButtonElement>('#room-system-save');
const systemReadonly = select<HTMLElement>('#room-system-readonly');
const systemName = select<HTMLElement>('#room-system-name');
const systemVersion = select<HTMLElement>('#room-system-version');
const systemRollControlsHome = select<HTMLElement>('#system-roll-controls-home');
const battleMapGroup = select<HTMLElement>('[data-topbar-group="battle"]');
const battlePreviewToggle = select<HTMLButtonElement>('#battle-preview-toggle');
const battleActivate = select<HTMLButtonElement>('#battle-activate');
const battleDeactivate = select<HTMLButtonElement>('#battle-deactivate');
const battlePreviewBanner = select<HTMLElement>('#battle-preview-banner');
const playerPovToggle = select<HTMLButtonElement>('#player-pov-toggle');
const playerPovBanner = select<HTMLElement>('#player-pov-banner');
const playerPovGrab = select<HTMLElement>('#player-pov-grab');
const playerPovExit = select<HTMLButtonElement>('#player-pov-exit');
const sheetsPanel = select<HTMLElement>('#sheets-panel');
const sheetsList = select<HTMLUListElement>('#sheets-list');
const tokensPanel = select<HTMLElement>('#tokens-panel');
const tokensList = select<HTMLUListElement>('#tokens-list');
const tokenDialog = select<HTMLDialogElement>('#token-dialog');
const tokenTools = select<HTMLElement>('#token-tools');
const sheetTokenPlace = select<HTMLButtonElement>('#sheet-token-place');
const sheetPanel = select<HTMLElement>('#sheet-panel');
const floatingPanelLayer = select<HTMLElement>('#floating-panel-layer');
const sheetCollapse = select<HTMLButtonElement>('#sheet-collapse');
const sheetContent = select<HTMLElement>('#sheet-content');
const sheetEmptyState = select<HTMLElement>('#sheet-empty-state');
const sheetHeaderActions = select<HTMLElement>('#sheet-header-actions');
const sheetHeaderPrimaryActions = select<HTMLElement>('#sheet-header-primary-actions');
const sheetNameHeading = select<HTMLElement>('#sheet-name-heading');
const sheetOwnerLabel = select<HTMLElement>('#sheet-owner');
const sheetSystemLabel = select<HTMLElement>('#sheet-system');
const sheetPortrait = select<HTMLImageElement>('#sheet-portrait');
const sheetPortraitFallback = select<HTMLElement>('#sheet-portrait-fallback');
const sheetEditToggle = select<HTMLButtonElement>('#sheet-edit-toggle');
const sheetSettingsToggle = select<HTMLButtonElement>('#sheet-settings');
const sheetSettingsPanel = select<HTMLElement>('#sheet-settings-panel');
const sheetSettingsContent = select<HTMLElement>('#sheet-settings-content');
const sheetSettingsClose = select<HTMLButtonElement>('#sheet-settings-close');
const sheetMessage = select<HTMLElement>('#sheet-message');
const sheetRollPanel = select<HTMLElement>('#sheet-roll-panel');
const sheetRollName = select<HTMLElement>('#sheet-roll-name');
const sheetRollControls = select<HTMLElement>('#sheet-roll-controls');
const selectedLayer = select<HTMLSelectElement>('#object-layer');
const stretchControl = select<HTMLInputElement>('#free-stretch');
const allowPlayerMoveControl = select<HTMLInputElement>('#allow-player-move');

// Keep every movable panel outside the board's overflow clipping and in the
// same stacking context so the shared z-index manager can order them reliably.
floatingPanelLayer.append(
  diceToolsPanel,
  diceHistoryPanel,
  initiativePanel,
  drawingPanel,
  sheetPanel,
  sheetRollPanel,
  sheetSettingsPanel,
);

/**
 * Side navigation panels are mutually exclusive. Independent game panels keep
 * their own visibility and are never closed by this helper.
 */
const sidePanelEntries: ReadonlyArray<{ panel: HTMLElement; toggleId: string }> = [
  { panel: libraryPanel, toggleId: '#library-toggle' },
  { panel: sheetsPanel, toggleId: '#sheets-toggle' },
  { panel: tokensPanel, toggleId: '#tokens-toggle' },
  { panel: notesPanel, toggleId: '#notes-toggle' },
];

function setSidePanelOpen(panel: HTMLElement, open: boolean): void {
  if (open) {
    for (const entry of sidePanelEntries) {
      if (entry.panel === panel || entry.panel.hidden) continue;
      entry.panel.hidden = true;
      document.querySelector<HTMLButtonElement>(entry.toggleId)?.setAttribute('aria-expanded', 'false');
    }
  }
  panel.hidden = !open;
  const current = sidePanelEntries.find((entry) => entry.panel === panel);
  if (current) document.querySelector<HTMLButtonElement>(current.toggleId)?.setAttribute('aria-expanded', String(open));
}

function toggleSidePanel(panel: HTMLElement): void {
  setSidePanelOpen(panel, Boolean(panel.hidden));
}
const topbar = select<HTMLElement>('.topbar');
const topbarBrand = select<HTMLElement>('.topbar-brand');
const topbarGroups = select<HTMLElement>('#topbar-groups');
const topbarTail = select<HTMLElement>('.topbar-tail');
const topbarToolsToggle = select<HTMLButtonElement>('#topbar-tools-toggle');
const topbarToolsMenu = select<HTMLElement>('#topbar-tools-menu');
const topbarToolsStatic = select<HTMLElement>('#topbar-tools-static');
const topbarSettingsToggle = select<HTMLButtonElement>('#topbar-settings-toggle');
const pbtaHackControl = select<HTMLElement>('#pbta-hack-control');
const pbtaHackSelect = select<HTMLSelectElement>('#pbta-hack-select');
const systemCatalogOpen = select<HTMLButtonElement>('#system-catalog-open');
const soundboardPanel = select<HTMLElement>('#soundboard-panel');
const soundboardToggle = select<HTMLButtonElement>('#soundboard-toggle');
const soundboardList = select<HTMLUListElement>('#soundboard-list');
const soundboardAddOpen = select<HTMLButtonElement>('#soundboard-add-open');
const soundboardUploadDialog = select<HTMLDialogElement>('#soundboard-upload-dialog');
const soundboardUploadForm = select<HTMLFormElement>('#soundboard-upload-form');
const soundboardNameInput = select<HTMLInputElement>('#soundboard-name-input');
const soundboardFileInput = select<HTMLInputElement>('#soundboard-file-input');
const soundboardDialogMessage = select<HTMLElement>('#soundboard-dialog-message');
const soundboardMessage = select<HTMLElement>('#soundboard-message');
const bleachHandToastStack = select<HTMLElement>('#bleach-hand-toast-stack');
const soundboardFileName = select<HTMLElement>('#soundboard-file-name');
const handRaiseWrap = select<HTMLElement>('#hand-raise-wrap');
const handRaiseToggle = select<HTMLButtonElement>('#hand-raise-toggle');
const handRaiseMenu = select<HTMLElement>('#hand-raise-menu');

function closeHandRaiseMenu(): void {
  handRaiseMenu.hidden = true;
  handRaiseToggle.setAttribute('aria-expanded', 'false');
}

function showSoundboardMessage(text: string, isError = false): void {
  soundboardMessage.textContent = text;
  soundboardMessage.className = `message${isError ? ' error' : ''}`;
}

function showSoundboardDialogMessage(text: string, isError = false): void {
  soundboardDialogMessage.textContent = text;
  soundboardDialogMessage.className = `message${isError ? ' error' : ''}`;
}

function resetSoundboardUploadForm(): void {
  soundboardUploadForm.reset();
  soundboardFileInput.value = '';
  soundboardFileName.textContent = 'Файл не выбран';
  showSoundboardDialogMessage('');
}

function showBleachHandToast(payload: {
  characterName: string;
  assetId: string | null;
  urgent: boolean;
}): void {
  playSoundUrl('/sounds/raise-hand.mp3');
  const toast = document.createElement('div');
  toast.className = `bleach-hand-toast${payload.urgent ? ' is-urgent' : ''}`;
  toast.setAttribute('role', 'status');

  const art = makeSheetPortrait(payload.assetId, payload.characterName, 'bleach-hand-toast-art', assetUrl);
  const copy = document.createElement('div');
  copy.className = 'bleach-hand-toast-copy';
  if (payload.urgent) {
    const badge = document.createElement('span');
    badge.className = 'bleach-hand-toast-urgent';
    badge.textContent = 'ЭКСТРЕННО';
    copy.append(badge);
  }
  const text = document.createElement('strong');
  text.className = 'bleach-hand-toast-text';
  text.textContent = `${payload.characterName || 'Персонаж'} хочет сделать заявку!`;
  copy.append(text);

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'icon-button bleach-hand-toast-close';
  close.textContent = '×';
  close.title = 'Закрыть';
  close.setAttribute('aria-label', 'Закрыть уведомление');
  let timerId = 0;
  const dismiss = (): void => {
    window.clearTimeout(timerId);
    toast.remove();
  };
  close.addEventListener('click', dismiss);
  timerId = window.setTimeout(dismiss, 3000);

  toast.append(art, copy, close);
  bleachHandToastStack.append(toast);
}

function renderSoundboard(): void {
  const available = Boolean(roomState);
  soundboardToggle.hidden = !available;
  if (!available) {
    soundboardPanel.hidden = true;
    soundboardToggle.setAttribute('aria-expanded', 'false');
    if (soundboardUploadDialog.open) soundboardUploadDialog.close();
    return;
  }
  const isGm = identity?.role === 'gm';
  soundboardAddOpen.hidden = !isGm;
  if (!isGm && soundboardUploadDialog.open) soundboardUploadDialog.close();
  soundboardList.replaceChildren();
  const tracks = roomState?.soundboard ?? [];
  if (!tracks.length) {
    const empty = document.createElement('li');
    empty.className = 'panel-note';
    empty.textContent = isGm
      ? 'Звуков пока нет. Нажмите «Добавить», чтобы загрузить MP3.'
      : 'Ведущий пока не добавил звуки.';
    soundboardList.append(empty);
    return;
  }
  for (const track of tracks) {
    const item = document.createElement('li');
    item.className = 'soundboard-item';
    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'secondary soundboard-play-btn';
    playBtn.innerHTML = '';
    const icon = document.createElement('span');
    icon.textContent = '▶';
    icon.setAttribute('aria-hidden', 'true');
    const title = document.createElement('span');
    title.className = 'soundboard-track-name';
    title.textContent = track.name;
    title.title = track.name;
    playBtn.append(icon, title);
    playBtn.addEventListener('click', () => {
      showSoundboardMessage('');
      void sendCommand('soundboard:play', { trackId: track.id }).catch((error) => {
        showSoundboardMessage(error instanceof Error ? error.message : 'Не удалось запустить звук.', true);
      });
    });
    item.append(playBtn);
    if (isGm) {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'secondary danger-text soundboard-del-btn';
      delBtn.textContent = '×';
      delBtn.title = 'Удалить звук';
      delBtn.setAttribute('aria-label', `Удалить ${track.name}`);
      delBtn.addEventListener('click', () => {
        void (async () => {
          const response = await fetch(apiUrl(`/api/soundboard/${encodeURIComponent(track.id)}`), {
            method: 'DELETE',
          });
          if (!response.ok) {
            const payload = await response.json().catch(() => ({})) as { error?: string };
            showSoundboardMessage(payload.error || 'Не удалось удалить звук.', true);
            return;
          }
          showSoundboardMessage('');
          void refreshBoard();
        })();
      });
      item.append(delBtn);
    }
    soundboardList.append(item);
  }
}

const soundVolumeRange = select<HTMLInputElement>('#sound-volume-range');
const soundVolumeValue = select<HTMLElement>('#sound-volume-value');

function syncSoundVolumeUi(percent: number): void {
  soundVolumeRange.value = String(percent);
  soundVolumeValue.textContent = percent <= 0 ? 'Выкл (0%)' : `${percent}%`;
  soundVolumeValue.classList.toggle('is-muted', percent <= 0);
}
attachAudioUnlock();
syncSoundVolumeUi(getSoundVolume());
soundVolumeRange.addEventListener('input', () => {
  const next = setSoundVolume(Number.parseInt(soundVolumeRange.value, 10));
  syncSoundVolumeUi(next);
});
const themeLightButton = select<HTMLButtonElement>('#theme-light');
const themeDarkButton = select<HTMLButtonElement>('#theme-dark');
const topbarCreate = select<HTMLElement>('.topbar-create');
const createToggle = select<HTMLButtonElement>('#create-toggle');
const topbarGroupElements = Array.from(topbarGroups.querySelectorAll<HTMLElement>(':scope > .topbar-group'));
const topbarToolsStaticItems = Array.from(topbarToolsStatic.querySelectorAll<HTMLElement>(':scope > .menu-item'));
const MAX_WORLD_COORDINATE = 10_000_000;
const MAX_ZOOM = 4;
const MIN_ZOOM = 0.00001;

function roomIdFromLocation(): string | undefined {
  const match = /^\/room\/([^/]+)\/?$/.exec(location.pathname);
  const id = match?.[1];
  return id && isRoomId(id) ? id : undefined;
}

let currentRoomId: string | undefined = roomIdFromLocation();

function roomStorageScope(): string {
  return currentRoomId ?? 'default';
}

/** Every room-scoped API call carries the room explicitly; the cookie alone is not proof. */
function apiUrl(path: string): string {
  if (!currentRoomId) return path;
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}roomId=${encodeURIComponent(currentRoomId)}`;
}

function assetUrl(assetId: string): string {
  return apiUrl(`/api/assets/${encodeURIComponent(assetId)}`);
}

type AppIdentity = BoardStateMessage['identity'];
interface RoomMessage extends BoardStateMessage {
  participants: RoomParticipant[];
}
interface PendingCommand {
  resolve: (result: unknown) => void;
  reject: (reason: Error) => void;
  timeout: number;
  /** Command type, used to distinguish atomic sheet edits from other errors. */
  type: string;
}

/** Error details that change how a failed command is recovered. */
interface CommandError extends Error {
  /** The server answered `ok: false`, so the command was not applied. */
  definitive?: boolean;
  /** The connection already failed; do not show a second transient message. */
  silent?: boolean;
}

function commandError(message: string, options: { definitive?: boolean; silent?: boolean } = {}): CommandError {
  const error = new Error(message) as CommandError;
  error.definitive = options.definitive === true;
  error.silent = options.silent === true;
  return error;
}

/**
 * Sheet commands are atomic validate-then-save operations. A definite server
 * rejection therefore needs no full board reload; only an unknown result does.
 */
function isAtomicSheetCommand(type: string): boolean {
  return type.startsWith('sheet:bleach:') || type.startsWith('sheet:nechronica:');
}
interface RenderedObject {
  group: Konva.Group;
  image: Konva.Image;
  border: Konva.Rect;
  cropShades: Konva.Rect[];
}
interface RenderedSticker { group: Konva.Group; background: Konva.Rect; text: Konva.Text }
interface RenderedMarker { group: Konva.Group }
interface RenderedToken { group: Konva.Group }
interface RenderedShape { group: Konva.Group }
interface ShapeGeometry {
  x: number; y: number; width: number; height: number;
  points: [number, number, number, number] | null;
}
interface ShapeDrawing {
  tool: BoardShapeType;
  layerId: string;
  color: BoardShapeColor;
  strokeWidth: number;
  start: { x: number; y: number };
  current: { x: number; y: number };
  geometry: ShapeGeometry;
  group: Konva.Group;
  node: Konva.Shape;
}

const SHAPE_COLOR_VALUES: Record<BoardShapeColor, string> = {
  red: '#e53935', blue: '#1e88e5', yellow: '#fdd835', green: '#43a047', white: '#ffffff', black: '#000000',
};
const SHAPE_LABELS: Record<BoardShapeType, string> = {
  line: 'Линия', square: 'Квадрат', rectangle: 'Прямоугольник', circle: 'Круг', ellipse: 'Овал', triangle: 'Треугольник',
};

let identity: AppIdentity | undefined;
let roomState: RoomMessage | undefined;
let activeLayerDragPayload: string | undefined;
let playerPov = false;
let socket: WebSocket | undefined;
let reconnectTimer: number | undefined;
let reconnectDelay = 500;
let leaving = false;
let stage: Konva.Stage | undefined;
let boardLayer: Konva.Layer | undefined;
let interactionLayer: Konva.Layer | undefined;
let transformer: Konva.Transformer | undefined;
let cropTransformer: Konva.Transformer | undefined;
let markerTransformer: Konva.Transformer | undefined;
let tokenTransformer: Konva.Transformer | undefined;
let shapeTransformer: Konva.Transformer | undefined;
let markerResizeMode = false;
let markerResizeOriginal: { id: string; width: number; height: number } | undefined;
let resizeObserver: ResizeObserver | undefined;
let selectedObjectId: string | undefined;
let selectedStickerId: string | undefined;
let selectedMarkerId: string | undefined;
let selectedTokenId: string | undefined;
let selectedShapeId: string | undefined;
let drawingTool: BoardShapeType | undefined;
let drawingColor: BoardShapeColor = 'red';
let drawingStrokeWidth: number = BOARD_SHAPE_STROKE_WIDTHS[1];
let shapeDrawing: ShapeDrawing | undefined;
let activeLayerId: string | undefined;
let notePlacementId: string | undefined;
let openNoteId: string | undefined;
let editingNoteId: string | undefined;
let noteDialogMode: 'view' | 'edit' = 'view';
let noteEditorKind: 'board' | 'personal' = 'board';
let notesPanelMode: 'board' | 'players' = 'board';
let noteRequestSequence = 0;
let noteEditorGeneration = 0;
let editingAssetIds: string[] = [];
let selectedMarkerAssetId: string | undefined;
let pendingAssetDeleteId: string | undefined;
type AssetPickerMode = 'attachments' | 'marker' | 'sheet-portrait' | 'ability' | 'sheet-item' | 'sheet-gallery' | 'token-image';
let assetPickerMode: AssetPickerMode = 'attachments';
let selectedSheetPortraitAssetId: string | undefined;
let selectedAbilityAssetId: string | undefined;
let selectedSheetItemAssetId: string | undefined;
let selectedSheetGalleryAssetIds: string[] = [];
let sheetGalleryPickerRequest: SheetGalleryPickerRequest | undefined;
let sheetGalleryRequest: SheetGalleryRequest | undefined;
let selectedTokenAssetId: string | undefined;
let tokenDialogMode: 'create' | 'edit' = 'create';
let editingTokenId: string | undefined;
let activeTokenFolderId: string | undefined;
let placingToken = false;
let sheetAssetPickerRequest: SheetAssetPickerRequest | undefined;
let openSheetId: string | undefined;
let sheetPanelCompact = false;
type SheetPresentationMode = 'standard' | 'token-mini' | 'token-overview' | 'player-token-overview' | 'coc-player';
let sheetPresentationMode: SheetPresentationMode = 'standard';
/** True while a CoC-7th player keeps their assigned-sheet sidebar open. */
let cocPlayerSidebarOpen = false;
let openSheetOverride: CharacterSheet | undefined;
let sheetDialogMode: SheetPanelMode = DEFAULT_SHEET_PANEL_MODE;
let sheetGeneration = 0;
let sheetRequestSequence = 0;
let editingAbilityId: string | undefined;
let openOwnSheetAfterCreate = false;
let pendingSheetRestoreId: string | undefined;
let pendingFocusLink: SheetFocusLink | undefined = parseSheetFocusHash(location.hash);
let pendingSheetFocus: (SheetFocusTarget & { sheetId: string }) | undefined;
let pendingRollContext: SheetRollContext | undefined;
let noteDropDepth = 0;
let knownDiceRollIds: Set<string> | undefined;
let unseenDiceRolls = 0;
let uiPreferencesParticipantId: string | undefined;
// Floating panels live in one layer but use two z-index bands: an open sheet
// stays below the independent game panels (dice, history, initiative, drawing,
// roll window), which must remain reachable above the sheet.
let sheetPanelZ = 10;
let gamePanelZ = 1000;
let initiativeBusy = false;
let initiativeDraggedId: string | undefined;
let initiativeMessageTimer: number | undefined;
let pendingNoteUploads = 0;
let cropMode = false;
let viewingBattle = false;
let lastBoardScene: BoardScene | undefined;
let camera = { x: 0, y: 0, scale: 1 };
let hasRestoredCamera = false;
let panGesture: { x: number; y: number; cameraX: number; cameraY: number } | undefined;
let messageTimer: number | undefined;
let openMenuTrigger: HTMLButtonElement | undefined;
let topbarLayoutFrame: number | undefined;
let boardFontsLoaded = false;
const imageCache = new Map<string, HTMLImageElement>();
/**
 * Konva throws while painting a cached <img> that ended in the broken state.
 * Until bytes arrive (and for assets that failed) the board receives a
 * drawable transparent 1x1 image, so one bad asset can never stop the rest of
 * the scene from being painted. The real element replaces it on the next
 * successfully batched redraw.
 */
const blankBoardImage = new Image();
blankBoardImage.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
function drawableBoardImage(image: HTMLImageElement): HTMLImageElement {
  return image.complete && image.naturalWidth > 0 ? image : blankBoardImage;
}
/**
 * Image decoding and network completion are independent of a room state frame.
 * A burst of assets used to rebuild the whole Konva scene once per loaded
 * image. One shared animation-frame batch now rebuilds it at most once per
 * frame, while a late load still schedules the next frame.
 */
let imageLoadGeneration = 0;
const imageLoadRedraw = createFrameBatcher(() => {
  if (roomState && stage && boardLayer) drawObjects();
});
/**
 * Cheap change detectors for the largest library lists. `room:state` arrives
 * after every board mutation, but a token drag does not change the sheet,
 * asset or token-library content. The signatures only cover fields the
 * renderers actually read, so unrelated full-state frames skip DOM rebuilds.
 */
let lastSheetsCatalogSignature: string | undefined;
let lastAssetsSignature: string | undefined;
let lastTokensLibrarySignature: string | undefined;
const renderedObjects = new Map<string, RenderedObject>();
const renderedStickers = new Map<string, RenderedSticker>();
const renderedMarkers = new Map<string, RenderedMarker>();
const renderedTokens = new Map<string, RenderedToken>();
const renderedShapes = new Map<string, RenderedShape>();
const pendingCommands = new Map<string, PendingCommand>();
/** Revision of authoritative WebSocket frames, used to reject stale HTTP snapshots. */
const boardRevision = new BoardRevision();

/** Systems whose sheet owns a room-asset gallery with per-image crops. */
function sheetUsesGallery(sheet: { systemId?: string } | undefined): boolean {
  return sheet?.systemId === 'bleach-wtm' || sheet?.systemId === 'nechronica' || sheet?.systemId === 'pbta-2d6';
}

/** Crop-only portion of sheet data, used to refresh lists after a crop edit. */
function sheetGalleryCropSignature(sheet: CharacterSheet | undefined): string {
  if (!sheet) return '';
  const images = (sheet.systemData as { images?: unknown } | null)?.images;
  if (!Array.isArray(images)) return '';
  return images.map((entry) => {
    if (!entry || typeof entry !== 'object') return '';
    const image = entry as { assetId?: unknown; crop?: { x?: unknown; y?: unknown; zoom?: unknown } };
    if (!image.crop) return `${String(image.assetId ?? '')}:`;
    return `${String(image.assetId ?? '')}:${String(image.crop.x ?? '')},${String(image.crop.y ?? '')},${String(image.crop.zoom ?? '')}`;
  }).join(';');
}

function showConnection(label: string, state: 'online' | 'reconnecting' | 'offline') {
  connectionStatus.className = `status ${state}`;
  connectionStatus.querySelector('span')!.textContent = label;
}

function showCanvasMessage(message: string, error = false) {
  window.clearTimeout(messageTimer);
  canvasMessage.textContent = message;
  canvasMessage.classList.toggle('error', error);
  canvasMessage.classList.add('visible');
  messageTimer = window.setTimeout(() => canvasMessage.classList.remove('visible'), 3600);
}

function applyGmOnlyVisibility(role: AppIdentity['role']): void {
  for (const element of document.querySelectorAll<HTMLElement>('.gm-only')) {
    element.hidden = shouldHideGmOnlyElement(role, {
      manual: element.dataset.manualVisibility === 'true',
      hidden: Boolean(element.hidden),
    });
  }
  // Player-only actions (personal notes) are hidden from the GM, who has the
  // read-only "Заметки игроков" section instead.
  for (const element of document.querySelectorAll<HTMLElement>('[data-player-only="true"]')) element.hidden = role !== 'player';
  refreshCreateToggle();
  scheduleTopbarLayout();
}

function applyBoardBackground(background: BoardBackground | undefined): void {
  const selected: BoardBackground = background === 'black' ? 'black' : 'gray';
  canvasWrap.dataset.boardBackground = selected;
  if (boardBackgroundSelect.value !== selected) boardBackgroundSelect.value = selected;
}

/** Scene currently rendered locally. The GM may preview the battle scene without changing the room. */
function currentScene(): BoardScene {
  if (!roomState) return 'board';
  if (viewingBattle && identity?.role === 'gm' && roomState.system.capabilities.battleMap && roomState.battle) return 'battle';
  return roomState.activeScene;
}

function sceneView(): BoardSceneSnapshot | undefined {
  if (!roomState) return undefined;
  if (currentScene() === 'battle' && roomState.battle) return roomState.battle;
  return {
    background: roomState.background,
    layers: roomState.layers,
    folders: roomState.folders ?? [],
    objects: roomState.objects,
    boardTokens: roomState.boardTokens,
    stickers: roomState.stickers,
    noteMarkers: roomState.noteMarkers,
    shapes: roomState.shapes,
  };
}

function applyBoardFont(element: HTMLElement, font: BoardFontFamily | null | undefined): void {
  element.classList.toggle('font-caveat', font === 'caveat');
  element.classList.toggle('font-amatic', font === 'amatic');
  element.style.fontFamily = cssFontFamily(font);
}

type ThemePreference = 'light' | 'dark';

function readThemePreference(participantId: string): ThemePreference {
  if (!participantId) return 'light';
  try {
    return localStorage.getItem(uiStorageKey(participantId, 'theme')) === 'dark' ? 'dark' : 'light';
  } catch { return 'light'; }
}

function applyThemePreference(theme: ThemePreference): void {
  document.documentElement.dataset.theme = theme;
  themeLightButton.setAttribute('aria-pressed', String(theme === 'light'));
  themeDarkButton.setAttribute('aria-pressed', String(theme === 'dark'));
}

function setThemePreference(theme: ThemePreference): void {
  applyThemePreference(theme);
  if (!identity?.participantId) return;
  try { localStorage.setItem(uiStorageKey(identity.participantId, 'theme'), theme); } catch { /* Local UI preferences are optional. */ }
}

function setupTheme(participantId: string): void {
  applyThemePreference(readThemePreference(participantId));
}

/**
 * System palettes are room-level themes: they are scoped to the active system,
 * not to a sheet panel, so the top bar, menus and dialogs match too.
 * PbtA and rooms without a fixed system keep the default application palette.
 */
function applySystemTheme(): void {
  const system = roomState?.system;
  const nechronica = Boolean(system?.fixed && system.id === 'nechronica' && system.version);
  const bleachWtm = Boolean(system?.fixed && system.id === 'bleach-wtm' && system.version);
  const coc7th = Boolean(system?.fixed && system.id === 'coc-7th' && system.version);
  document.documentElement.classList.toggle('nechronica-theme', nechronica);
  document.documentElement.classList.toggle('bleach-wtm-theme', bleachWtm);
  document.documentElement.classList.toggle('coc-7th-theme', coc7th);
}

async function loadBoardFonts(): Promise<void> {
  try {
    await Promise.allSettled([
      document.fonts.load('16px Caveat'),
      document.fonts.load('16px "Amatic SC"'),
      document.fonts.load('700 16px "Amatic SC"'),
    ]);
    await document.fonts.ready;
  } catch { /* The standard font remains available if loading fails. */ }
  boardFontsLoaded = true;
  if (roomState) drawObjects();
  // HTML parts of the sheet are already in the DOM; re-render so they pick up
  // the newly loaded face instead of waiting for a page reload.
  if (openSheetId) renderSheetPanel();
}

function positionMenu(trigger: HTMLButtonElement, menu: HTMLElement): void {
  const anchor = trigger.getBoundingClientRect();
  const wasHidden = menu.hidden;
  const previousVisibility = menu.style.visibility;
  menu.hidden = false;
  menu.style.visibility = 'hidden';
  const size = { width: menu.offsetWidth, height: menu.offsetHeight };
  menu.hidden = wasHidden;
  menu.style.visibility = previousVisibility;
  const placement = placePopover(anchor, size, { width: window.innerWidth, height: window.innerHeight }, {
    align: trigger === topbarToolsToggle || trigger === topbarSettingsToggle ? 'right' : 'auto',
  });
  menu.style.left = `${placement.left}px`;
  menu.style.top = `${placement.top}px`;
  menu.dataset.side = placement.side;
}

function closeMenus(keep?: HTMLElement): void {
  for (const trigger of document.querySelectorAll<HTMLButtonElement>('[data-menu-trigger]')) {
    const menuId = trigger.getAttribute('aria-controls');
    if (!menuId) continue;
    const menu = document.getElementById(menuId);
    if (!menu) continue;
    // Keep the new menu and its ancestor chain open: a nested dropdown is
    // moved into "Инструменты" on narrow screens and must not hide its own parent.
    if (keep && menuIsWithin(menu, keep)) continue;
    trigger.setAttribute('aria-expanded', 'false');
    menu.hidden = true;
  }
  closeHandRaiseMenu();
  if (!keep) openMenuTrigger = undefined;
}

function toggleMenu(trigger: HTMLButtonElement): void {
  const menuId = trigger.getAttribute('aria-controls');
  const menu = menuId ? document.getElementById(menuId) : undefined;
  if (!menu) return;
  if (openMenuTrigger === trigger && !menu.hidden) { closeMenus(); return; }
  closeMenus(menu);
  menu.hidden = false;
  trigger.setAttribute('aria-expanded', 'true');
  openMenuTrigger = trigger;
  positionMenu(trigger, menu);
}

function setupMenus(): void {
  for (const trigger of document.querySelectorAll<HTMLButtonElement>('[data-menu-trigger]')) {
    trigger.addEventListener('click', () => toggleMenu(trigger));
    const menuId = trigger.getAttribute('aria-controls');
    const menu = menuId ? document.getElementById(menuId) : undefined;
    menu?.addEventListener('click', (event) => {
      const target = event.target as Element | null;
      // A nested dropdown trigger keeps its parent menu open while it opens its own.
      if (target?.closest('.menu-item') && !target.closest('[data-menu-trigger]')) closeMenus();
    });
  }
  document.addEventListener('pointerdown', (event) => {
    if (!(event.target instanceof Node)) return;
    if (!handRaiseMenu.hidden && !handRaiseWrap.contains(event.target)) closeHandRaiseMenu();
    if (openMenuTrigger && !openMenuTrigger.contains(event.target) && !document.getElementById(openMenuTrigger.getAttribute('aria-controls') || '')?.contains(event.target)) closeMenus();
  });
  window.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeMenus(); });
  window.addEventListener('resize', () => { if (openMenuTrigger) positionMenu(openMenuTrigger, document.getElementById(openMenuTrigger.getAttribute('aria-controls') || '') as HTMLElement); });
}

function refreshTopbarOverflow(): void {
  closeMenus();
  refreshCreateToggle();
  // "Создать" always stays in the centre, behind the overflow groups.
  for (const group of topbarGroupElements) topbarGroups.insertBefore(group, topbarCreate);
  const hasStaticItems = topbarToolsStaticItems.some((item) => !item.hidden);
  topbarToolsStatic.hidden = !hasStaticItems;
  // Reserve the trigger width while measuring, because it lives in the right zone.
  topbarToolsToggle.hidden = false;
  topbarToolsToggle.setAttribute('aria-expanded', 'false');

  const barStyle = getComputedStyle(topbar);
  const horizontalPadding = (Number.parseFloat(barStyle.paddingLeft) || 0) + (Number.parseFloat(barStyle.paddingRight) || 0);
  const barGap = Number.parseFloat(barStyle.columnGap) || 0;
  // Both 1fr side tracks have equal width, so the wider side decides how much room the centre gets.
  const sideWidth = Math.max(topbarBrand.getBoundingClientRect().width, topbarTail.getBoundingClientRect().width);
  const centerAvailable = Math.max(0, topbar.clientWidth - horizontalPadding - 2 * sideWidth - 2 * barGap);

  const groupGap = Number.parseFloat(getComputedStyle(topbarGroups).columnGap) || 0;
  const createWidth = createToggle.hidden ? 0 : createToggle.getBoundingClientRect().width;
  const createGap = createToggle.hidden ? 0 : groupGap;
  const groups = topbarGroupElements.filter((group) => !group.hidden && group.offsetWidth > 0);
  const widths = groups.map((group) => group.getBoundingClientRect().width);
  const availableForGroups = Math.max(0, centerAvailable - createWidth - createGap);
  const count = overflowGroupCount(widths, availableForGroups, groupGap);
  for (const group of groups.slice(groups.length - count)) topbarToolsMenu.append(group);

  if (count === 0 && !hasStaticItems) topbarToolsToggle.hidden = true;
}

function scheduleTopbarLayout(): void {
  if (topbarLayoutFrame !== undefined) cancelAnimationFrame(topbarLayoutFrame);
  topbarLayoutFrame = requestAnimationFrame(() => { topbarLayoutFrame = undefined; refreshTopbarOverflow(); });
}

function refreshCreateToggle(): void {
  const note = select<HTMLButtonElement>('#note-create');
  const personalNote = select<HTMLButtonElement>('#personal-note-create');
  const sticker = select<HTMLButtonElement>('#sticker-create');
  const token = select<HTMLButtonElement>('#token-create');
  createToggle.hidden = note.hidden && personalNote.hidden && sticker.hidden && token.hidden;
}

function login(nextIdentity: AppIdentity, nextRoomId?: string) {
  if (nextRoomId) currentRoomId = nextRoomId;
  playerPov = false;
  // A new session must never inherit a module mounted for the previous room.
  systemActivationKey = undefined;
  systemActivation = undefined;
  systemHost.deactivate();
  if (currentRoomId && location.pathname !== `/room/${currentRoomId}`) {
    history.replaceState(null, '', `/room/${encodeURIComponent(currentRoomId)}${location.hash}`);
  }
  identity = nextIdentity;
  setupTheme(nextIdentity.participantId);
  loginShell.hidden = true;
  workspace.hidden = false;
  applyGmOnlyVisibility(nextIdentity.role);
  syncPlayerPovUi();
  if (!stage) setupStage();
  void loadBoardFonts();
  scheduleTopbarLayout();
  connect();
}

function connect() {
  window.clearTimeout(reconnectTimer);
  showConnection('Подключение…', 'reconnecting');
  const wsUrl = new URL('/ws', `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}`);
  if (currentRoomId) wsUrl.searchParams.set('roomId', currentRoomId);
  const connection = new WebSocket(wsUrl);
  socket = connection;
  connection.addEventListener('open', () => {
    reconnectDelay = 500;
    showConnection('В сети', 'online');
  });
  connection.addEventListener('message', (event) => {
    let message: { type?: string; requestId?: string; ok?: boolean; error?: string; identity?: AppIdentity } & Record<string, unknown>;
    try { message = JSON.parse(event.data) as typeof message; }
    catch { showCanvasMessage('Сервер прислал некорректное сообщение.', true); return; }
    if (message.type === 'command:result') {
      const pending = message.requestId ? pendingCommands.get(message.requestId) : undefined;
      if (pending && message.requestId) {
        window.clearTimeout(pending.timeout);
        pendingCommands.delete(message.requestId);
        if (message.ok) pending.resolve(message.result);
        else {
          // `ok: false` is a definite answer: the server rejected the command
          // before applying it. Only commands that can leave partial state or
          // have an unknown outcome need a full resync.
          pending.reject(commandError(message.error || 'Не удалось применить изменение.', { definitive: true }));
          if (!isAtomicSheetCommand(pending.type)) void refreshBoard();
        }
      }
      if (!message.ok && !pending) showCanvasMessage(message.error || 'Не удалось применить изменение.', true);
      return;
    }
    if (message.type === 'room:closed') {
      leaving = true;
      window.clearTimeout(reconnectTimer);
      const reason = typeof message.reason === 'string' ? message.reason : '';
      closeWorkspace(roomClosedMessage(reason));
      return;
    }
    if ((message.type === 'hand:raised' || message.type === 'bleach:hand-raised') && typeof message.characterName === 'string') {
      showBleachHandToast({
        characterName: message.characterName,
        assetId: typeof message.assetId === 'string' ? message.assetId : null,
        urgent: message.urgent === true,
      });
      return;
    }
    if (message.type === 'session:ended') {
      leaving = true;
      window.clearTimeout(reconnectTimer);
      closeWorkspace('Сессия завершена. Подключитесь снова.');
      return;
    }
    if (message.type === 'soundboard:played' && typeof message.trackId === 'string') {
      playSoundUrl(apiUrl(`/api/soundboard/${encodeURIComponent(message.trackId)}`));
      return;
    }
    if (message.type === 'sheet:updated' && message.sheet && typeof message.sheet === 'object') {
      if (!roomState || !roomState.sheets) return;
      const updated = message.sheet as CharacterSheet;
      // Any later HTTP snapshot is older than this frame and must be dropped.
      boardRevision.bump();
      const outcome = applySheetUpdate(roomState, updated);
      if (message.initiative && typeof message.initiative === 'object') {
        applyInitiativeUpdate(roomState, message.initiative as RoomInitiative);
        renderInitiativePanel();
      }
      // A player's token overview is a sheet snapshot of its own; refresh it so
      // the open NPC panel reflects the update without a full room reload.
      if (openSheetOverride?.id === updated.id) openSheetOverride = updated;
      renderSheetsCatalog();
      const gallerySheet = sheetUsesGallery(updated);
      if (outcome.linkedTokenChanged || gallerySheet) {
        renderTokensLibrary();
        drawObjects();
      }
      if (tokenDialog.open) {
        const linkedSheet = tokenDialogGallerySheet();
        if (linkedSheet && (outcome.linkedTokenChanged || linkedSheet.id === updated.id)) {
          selectedTokenAssetId = linkedSheet.portraitAssetId ?? linkedSheet.tokenAssetId ?? undefined;
          updateTokenDialogPreview();
        }
        syncTokenDialogFirearmReady();
      }
      if (cocPlayerSidebarOpen && isCocPlayer()) syncCocPlayerSheetPanel();
      else if (openSheetId === updated.id) renderSheetPanel();
      if (sheetGalleryDialog.open) renderSheetGallery();
      return;
    }
    if (message.type !== 'room:state' || !message.identity) return;
    boardRevision.bump();
    roomState = message as unknown as RoomMessage;
    identity = message.identity;
    playerPov = identity.role === 'gm' && message.pov === true;
    roomName.textContent = typeof message.roomName === 'string' ? message.roomName : 'Игровая комната';
    identityLabel.textContent = `${identity.name} · ${identity.role === 'gm' ? 'Ведущий' : 'Игрок'}`;
    applyGmOnlyVisibility(identity.role);
    syncPlayerPovUi();
    updateBoard(message as unknown as RoomMessage);
  });
  connection.addEventListener('close', (event) => {
    // A closed socket can never deliver these results. Settle every pending
    // promise now; otherwise they would hang until the eight-second timeout
    // and keep optimistic draft values alive across a reconnect.
    rejectAllPending(
      pendingCommands,
      commandError('Соединение с сервером потеряно.', { silent: true }),
      (handle) => window.clearTimeout(handle),
    );
    if (leaving) return;
    if (event.code === 1008) {
      showConnection('Сессия недействительна', 'offline');
      return;
    }
    showConnection('Переподключение…', 'reconnecting');
    reconnectTimer = window.setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 8000);
  });
  connection.addEventListener('error', () => connection.close());
}

function sendCommand(type: string, data: Record<string, unknown> = {}): Promise<void> {
  return sendCommandWithResult(type, data).then(() => undefined);
}

function sendCommandWithResult<T = unknown>(type: string, data: Record<string, unknown> = {}): Promise<T> {
  if (!socket || socket.readyState !== WebSocket.OPEN) return Promise.reject(commandError('Нет соединения с сервером.'));
  const requestId = crypto.randomUUID();
  return new Promise<T>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      pendingCommands.delete(requestId);
      // The server may have applied the command and only the reply was lost.
      // Re-read authoritative state through a guarded HTTP snapshot.
      reject(commandError('Сервер не ответил на команду.'));
      void refreshBoard();
    }, 8000);
    pendingCommands.set(requestId, { resolve: resolve as (result: unknown) => void, reject, timeout, type });
    socket!.send(JSON.stringify({ type, requestId, ...withCommandScene(type, data) }));
  });
}

/**
 * Board commands default to the room's active scene on the server. While the GM
 * previews the battle scene locally, the target scene must be sent explicitly.
 */
function withCommandScene(type: string, data: Record<string, unknown>): Record<string, unknown> {
  if (!roomState) return data;
  const sceneAware = type.startsWith('layer:') || type.startsWith('object:') || type.startsWith('note-marker:')
    || type.startsWith('sticker:') || type.startsWith('token:') || type.startsWith('board-token:')
    || type === 'sheet:token:place' || type.startsWith('shape:') || type === 'room:background:set';
  if (!sceneAware) return data;
  const scene = currentScene();
  if (scene === roomState.activeScene) return data;
  return { ...data, scene };
}

function isSilentCommandError(error: unknown): boolean {
  return error instanceof Error && (error as CommandError).silent === true;
}

async function runCommand(type: string, data: Record<string, unknown> = {}): Promise<boolean> {
  try { await sendCommand(type, data); return true; }
  catch (error) {
    if (!isSilentCommandError(error)) showCanvasMessage(error instanceof Error ? error.message : 'Ошибка сервера.', true);
    return false;
  }
}

async function runCommandWithResult<T = unknown>(type: string, data: Record<string, unknown> = {}): Promise<T | undefined> {
  try { return await sendCommandWithResult<T>(type, data); }
  catch (error) {
    if (!isSilentCommandError(error)) showCanvasMessage(error instanceof Error ? error.message : 'Ошибка сервера.', true);
    return undefined;
  }
}

/** Compact runtime view of the room system; implementations never read globals. */
function runtimeSystemInfo(system: RoomMessage['system']): SystemRuntimeInfo | undefined {
  if (!system.fixed || !system.id || !system.version) return undefined;
  const metadata = findSystemMetadata(system.id, system.version);
  // Keep the pinned pair even when this build does not know it: the lazy
  // loader must produce the explicit unsupported-version error, not a silent
  // "no system" state.
  return {
    id: system.id,
    version: system.version,
    name: metadata?.name ?? system.name ?? system.id,
    config: system.config,
    capabilities: {
      battleMap: metadata?.capabilities.battleMap === true,
      tokens: metadata?.capabilities.tokens === true,
    },
  };
}

function currentSystemIdentity(): SystemIdentity | undefined {
  if (!identity) return undefined;
  return { participantId: identity.participantId, name: identity.name, role: identity.role };
}

function currentSystemRoomView(): SystemRoomView {
  return {
    roomId: currentRoomId,
    system: roomState
      ? runtimeSystemInfo(roomState.system) ?? { id: '', version: '', name: '', config: {}, capabilities: { battleMap: false, tokens: false } }
      : { id: '', version: '', name: '', config: {}, capabilities: { battleMap: false, tokens: false } },
    participants: (roomState?.participants ?? []).map((participant) => ({
      participantId: participant.participantId,
      name: participant.name,
      role: participant.role,
    })),
    activeScene: roomState?.activeScene,
    sheets: roomState?.sheets,
    assets: roomState?.assets ?? roomState?.availableAssets,
    diceRolls: roomState?.diceRolls,
    openSheetId,
    boardTokens: (() => {
      const tokens = [...(roomState?.boardTokens ?? []), ...(roomState?.battle?.boardTokens ?? [])];
      const seen = new Set<string>();
      return tokens.filter((token) => {
        if (seen.has(token.id)) return false;
        seen.add(token.id);
        return true;
      });
    })(),
    catalog: roomState?.catalog,
    bleachCatalog: roomState?.bleachCatalog,
  };
}

let systemLoadError: string | undefined;

/**
 * The host caches loaded code by `id@version` and owns the mounted instance.
 * Every room gets a fresh module instance; a stale import never mounts.
 */
const systemHost = new SystemHost({
  load: loadSystemClient,
  createContext(system) {
    const fallbackIdentity: SystemIdentity = { participantId: '', name: '', role: 'player' };
    return {
      roomId: currentRoomId ?? 'default',
      system,
      identity: currentSystemIdentity() ?? fallbackIdentity,
      elements: {
        sheet: sheetContent,
        sheetHeaderActions,
        sheetHeaderPrimaryActions,
        rollControlsHome: systemRollControlsHome,
        sheetSettings: sheetSettingsContent,
        floatingLayer: floatingPanelLayer,
      },
      services: {
        command: (type, data) => runCommand(type, data),
        commandResult: (type, data) => runCommandWithResult(type, data),
        message: (text, error) => showCanvasMessage(text, error),
        getState: currentSystemRoomView,
        getIdentity: () => currentSystemIdentity() ?? fallbackIdentity,
        openRoll: (sheet, key, characteristicName) => prepareSheetRoll(sheet, key, characteristicName),
        openCheck: (sheet, check) => prepareSheetCheckRoll(sheet, check),
        getPendingRoll: () => pendingRollContext,
        clearPendingRoll: () => { pendingRollContext = undefined; },
        openAbilityAssetPicker: (abilityId, assetId) => {
          editingAbilityId = abilityId;
          selectedAbilityAssetId = assetId ?? undefined;
          openAssetPicker('ability');
        },
        openSheetAssetPicker: (request) => {
          sheetAssetPickerRequest = request;
          selectedSheetItemAssetId = request.currentAssetId ?? undefined;
          openAssetPicker('sheet-item');
        },
        openSheetGalleryPicker: (request) => {
          sheetGalleryPickerRequest = request;
          selectedSheetGalleryAssetIds = [...request.selectedAssetIds];
          openAssetPicker('sheet-gallery');
        },
        openSheetGallery: (request) => openSheetGallery(request),
        openPersonalNotes: () => openPersonalNotesPanel(),
        openRollTools: (options) => openSystemRollTools(options?.actorId),
        applyFont: (element, font) => applyBoardFont(element, font),
        assetUrl,
        memoryLink: (sheetId, memoryId) => sheetMemoryUrl(location.href, sheetId, memoryId),
        storageScope: roomStorageScope,
        renderSheet: () => renderSheetPanel(),
      },
    };
  },
  onError(error) {
    systemLoadError = error.message;
    showCanvasMessage(error.message, true);
  },
});

let systemActivationKey: string | undefined;
let systemActivation: Promise<void> | undefined;

/**
 * Synchronises the mounted module with the current room. Repeated room-state
 * frames reuse the same activation; a different room/pair starts a new
 * generation, so the previous module is disposed before the new one mounts.
 */
function syncSystemModule(): Promise<void> {
  const roomId = currentRoomId ?? 'default';
  const system = roomState ? runtimeSystemInfo(roomState.system) : undefined;
  if (!system) {
    systemActivationKey = undefined;
    systemActivation = undefined;
    systemLoadError = undefined;
    systemHost.deactivate();
    return Promise.resolve();
  }
  const key = `${roomId}::${system.id}@${system.version}`;
  if (systemActivationKey === key && systemActivation) return systemActivation;
  systemActivationKey = key;
  systemLoadError = undefined;
  const activation = systemHost.activate(roomId, system).then((result) => {
    if (systemActivationKey !== key) return;
    if (result.status === 'error') {
      // Keep the key so an unsupported pinned version is not retried on every
      // room frame; the error is shown once and requires a controlled migration.
      showCanvasMessage(result.error.message, true);
      return;
    }
    renderDicePanel();
    updateSheetsCatalogButton();
    if (openSheetId) renderSheetPanel();
  });
  systemActivation = activation;
  return activation;
}

async function refreshBoard() {
  // An HTTP snapshot can be older than a WebSocket frame that arrives while
  // the request is in flight. Capture the revision and drop the snapshot when
  // a newer authoritative frame has landed in the meantime.
  const revisionToken = boardRevision.snapshot();
  try {
    const response = await fetch(apiUrl('/api/board'), { cache: 'no-store' });
    if (!response.ok) return;
    const snapshot = await response.json() as BoardSnapshot;
    if (!roomState || !identity) return;
    const merged = mergeBoardSnapshot(roomState, snapshot as Partial<RoomMessage>, revisionToken, boardRevision);
    if (!merged) return;
    updateBoard(merged);
  } catch { /* Reconnect status covers temporary network failure. */ }
}

function cameraStorageKey(scene: BoardScene = currentScene()) { return `tabletop-camera:${roomStorageScope()}:${location.host}:${scene}`; }
function saveCamera(scene: BoardScene = currentScene()) {
  if (!stage || !roomState) return;
  camera = { x: stage.x(), y: stage.y(), scale: stage.scaleX() };
  try { localStorage.setItem(cameraStorageKey(scene), JSON.stringify({ version: 2, camera })); } catch { /* Storage can be disabled or full. */ }
}
function restoreCamera(scene: BoardScene = currentScene()) {
  camera = { x: 0, y: 0, scale: 1 };
  hasRestoredCamera = false;
  try {
    // Rooms created before the multi-room layout keep reading their legacy keys.
    const legacy = roomStorageScope() === 'default'
      ? localStorage.getItem(scene === 'board' ? `tabletop-camera:${location.host}` : `tabletop-camera:${location.host}:${scene}`)
      : null;
    const stored = JSON.parse(localStorage.getItem(cameraStorageKey(scene)) || legacy || 'null') as { version?: number; camera?: unknown } | null;
    if (stored?.version === 2 && isValidCamera(stored.camera, MAX_WORLD_COORDINATE * MAX_ZOOM, MIN_ZOOM, MAX_ZOOM)) {
      camera = stored.camera;
      hasRestoredCamera = true;
    }
  } catch { /* Use a centered initial camera when storage is invalid or unavailable. */ }
}

/** Restore the saved camera of a scene and keep pan/zoom local to this participant. */
function applySceneCamera(scene: BoardScene): void {
  if (!stage) return;
  restoreCamera(scene);
  if (!hasRestoredCamera) camera = { x: stage.width() / 2, y: stage.height() / 2, scale: 1 };
  stage.position({ x: camera.x, y: camera.y });
  stage.scale({ x: camera.scale, y: camera.scale });
  boardLayer?.batchDraw();
  interactionLayer?.batchDraw();
}

/** Save the previous scene camera and switch to the camera of the scene being rendered. */
function applySceneView(): void {
  if (!stage || !roomState) return;
  const scene = currentScene();
  if (scene === lastBoardScene) return;
  if (lastBoardScene) saveCamera(lastBoardScene);
  lastBoardScene = scene;
  applySceneCamera(scene);
}

function setupStage() {
  restoreCamera();
  const width = Math.max(1, canvasWrap.clientWidth);
  const height = Math.max(1, canvasWrap.clientHeight);
  if (!hasRestoredCamera) camera = { x: width / 2, y: height / 2, scale: 1 };
  stage = new Konva.Stage({ container: canvasContainer, width, height, x: camera.x, y: camera.y, scaleX: camera.scale, scaleY: camera.scale });
  boardLayer = new Konva.Layer({ listening: true });
  interactionLayer = new Konva.Layer({ listening: true });
  transformer = new Konva.Transformer({
    rotateEnabled: false,
    flipEnabled: false,
    keepRatio: true,
    ignoreStroke: true,
    borderStroke: '#426c59',
    anchorStroke: '#426c59',
    anchorFill: '#fff',
    anchorSize: 8,
    padding: 1,
    enabledAnchors: ['top-left', 'top-right', 'bottom-left', 'bottom-right'],
  });
  cropTransformer = new Konva.Transformer({
    rotateEnabled: false, flipEnabled: false, keepRatio: false, enabledAnchors: ['top-left', 'top-center', 'top-right', 'middle-left', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right'],
    ignoreStroke: true, borderStroke: '#426c59', anchorStroke: '#426c59', anchorFill: '#fff', anchorSize: 8, padding: 1,
    boundBoxFunc: (_oldBox, newBox) => {
      const item = sceneView()?.objects.find((object) => object.id === selectedObjectId);
      const rendered = selectedObjectId ? renderedObjects.get(selectedObjectId) : undefined;
      if (!cropMode || !item || !rendered) return newBox;
      const inverse = rendered.group.getAbsoluteTransform().copy().invert();
      const first = inverse.point({ x: newBox.x, y: newBox.y });
      const second = inverse.point({ x: newBox.x + newBox.width, y: newBox.y + newBox.height });
      const minSize = Math.min(8, item.width, item.height);
      const bounded = clampRect({ x: Math.min(first.x, second.x), y: Math.min(first.y, second.y), width: Math.abs(second.x - first.x), height: Math.abs(second.y - first.y) }, item.width, item.height, minSize);
      const topLeft = rendered.group.getAbsoluteTransform().point({ x: bounded.x, y: bounded.y });
      const bottomRight = rendered.group.getAbsoluteTransform().point({ x: bounded.x + bounded.width, y: bounded.y + bounded.height });
      return { ...newBox, x: topLeft.x, y: topLeft.y, width: bottomRight.x - topLeft.x, height: bottomRight.y - topLeft.y };
    },
  });
  markerTransformer = new Konva.Transformer({
    rotateEnabled: false,
    flipEnabled: false,
    keepRatio: false,
    ignoreStroke: true,
    borderStroke: '#426c59',
    anchorStroke: '#426c59',
    anchorFill: '#fff',
    anchorSize: 8,
    padding: 2,
    enabledAnchors: ['top-left', 'top-center', 'top-right', 'middle-left', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right'],
    boundBoxFunc: (oldBox, newBox) => {
      const marker = sceneView()?.noteMarkers.find((entry) => entry.id === selectedMarkerId);
      if (!markerResizeMode || !marker) return oldBox;
      const scale = stage?.scaleX() || 1;
      const minimumWidth = (marker.type === 'image' ? 24 : 64) * scale;
      const minimumHeight = (marker.type === 'image' ? 24 : 34) * scale;
      const maximum = 4000 * scale;
      if (newBox.width < minimumWidth || newBox.height < minimumHeight || newBox.width > maximum || newBox.height > maximum) return oldBox;
      return newBox;
    },
  });
  tokenTransformer = new Konva.Transformer({
    rotateEnabled: false,
    flipEnabled: false,
    keepRatio: true,
    ignoreStroke: true,
    borderStroke: '#000',
    anchorStroke: '#000',
    anchorFill: '#fff',
    anchorSize: 8,
    padding: 2,
    enabledAnchors: ['top-left', 'top-right', 'bottom-left', 'bottom-right'],
    boundBoxFunc: (oldBox, newBox) => {
      const scale = stage?.scaleX() || 1;
      if (newBox.width < 24 * scale || newBox.height < 24 * scale || newBox.width > 2000 * scale || newBox.height > 2000 * scale) return oldBox;
      return newBox;
    },
  });
  shapeTransformer = new Konva.Transformer({
    rotateEnabled: false,
    flipEnabled: false,
    keepRatio: false,
    ignoreStroke: true,
    borderStroke: '#426c59',
    anchorStroke: '#426c59',
    anchorFill: '#fff',
    anchorSize: 8,
    padding: 2,
    enabledAnchors: ['top-left', 'top-center', 'top-right', 'middle-left', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right'],
    boundBoxFunc: (oldBox, newBox) => {
      const scale = stage?.scaleX() || 1;
      const shape = sceneView()?.shapes.find((entry) => entry.id === selectedShapeId);
      if (shape?.type === 'line') {
        return Math.hypot(newBox.width, newBox.height) < 6 * scale ? oldBox : newBox;
      }
      const minimum = 6 * scale;
      if (Math.abs(newBox.width) < minimum || Math.abs(newBox.height) < minimum) return oldBox;
      return newBox;
    },
  });
  interactionLayer.add(transformer);
  interactionLayer.add(cropTransformer);
  interactionLayer.add(markerTransformer);
  interactionLayer.add(tokenTransformer);
  interactionLayer.add(shapeTransformer);
  stage.add(boardLayer, interactionLayer);
  stage.on('mousedown touchstart', (event) => {
    if (drawingTool) {
      if (identity?.role !== 'gm' || !roomState) return;
      const pointer = stage!.getPointerPosition();
      if (!pointer) return;
      beginShapeDrawing(pointer);
      event.evt?.preventDefault?.();
      return;
    }
    if (event.target !== stage || cropMode) return;
    const pointer = stage!.getPointerPosition();
    if (!pointer) return;
    panGesture = { x: pointer.x, y: pointer.y, cameraX: stage!.x(), cameraY: stage!.y() };
  });
  stage.on('mousemove touchmove', (event) => {
    if (shapeDrawing) {
      const pointer = stage!.getPointerPosition();
      if (pointer) updateShapeDrawing(pointer, Boolean((event.evt as MouseEvent | undefined)?.shiftKey));
      return;
    }
    if (!panGesture) return;
    const pointer = stage!.getPointerPosition();
    if (!pointer) return;
    stage!.position({ x: panGesture.cameraX + pointer.x - panGesture.x, y: panGesture.cameraY + pointer.y - panGesture.y });
    boardLayer!.batchDraw();
  });
  stage.on('mouseup touchend', (event) => {
    if (shapeDrawing) { finishShapeDrawing(Boolean((event.evt as MouseEvent | undefined)?.shiftKey)); return; }
    panGesture = undefined;
    saveCamera();
  });
  stage.on('click tap', (event) => {
    if (event.target !== stage || drawingTool) return;
    if (notePlacementId) {
      const pointer = stage!.getPointerPosition();
      const layer = activeLayerId && sceneView()?.layers.find((entry) => entry.id === activeLayerId);
      if (!pointer || !layer || layer.locked || identity?.role !== 'gm') { showCanvasMessage('Выберите открытый слой для метки.', true); return; }
      const world = screenToWorld(pointer, { x: stage!.x(), y: stage!.y(), scale: stage!.scaleX() });
      const noteId = notePlacementId;
      notePlacementId = undefined;
      notePlacementHint.hidden = true;
      const existingMarker = sceneView()?.noteMarkers.find((marker) => marker.noteId === noteId);
      if (existingMarker) void runCommand('note-marker:update', { id: existingMarker.id, changes: { layerId: layer.id, x: Math.round(world.x), y: Math.round(world.y) } }).then(refreshNotesListIfVisible);
      else void runCommand('note-marker:create', { noteId, layerId: layer.id, x: Math.round(world.x), y: Math.round(world.y) }).then(refreshNotesListIfVisible);
      canvasContainer.style.cursor = '';
      return;
    }
    if (selectedObjectId || selectedStickerId || selectedMarkerId || selectedTokenId) setSelectedObject(undefined);
  });
  stage.on('wheel', (event) => {
    event.evt.preventDefault();
    const oldScale = stage!.scaleX();
    const pointer = stage!.getPointerPosition();
    if (!pointer) return;
    const factor = 1.06;
    const nextScale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, oldScale * (event.evt.deltaY > 0 ? 1 / factor : factor)));
    const next = zoomKeepingScreenPoint({ x: stage!.x(), y: stage!.y(), scale: oldScale }, pointer, nextScale);
    stage!.scale({ x: next.scale, y: next.scale });
    stage!.position({ x: next.x, y: next.y });
    saveCamera();
    boardLayer!.batchDraw();
    interactionLayer!.batchDraw();
  });
  resizeObserver = new ResizeObserver(() => {
    if (!stage) return;
    const oldWidth = stage.width(); const oldHeight = stage.height();
    stage.size({ width: Math.max(1, canvasWrap.clientWidth), height: Math.max(1, canvasWrap.clientHeight) });
    stage.position({ x: stage.x() + (stage.width() - oldWidth) / 2, y: stage.y() + (stage.height() - oldHeight) / 2 });
    saveCamera();
    interactionLayer?.batchDraw();
  });
  resizeObserver.observe(canvasWrap);
  select<HTMLButtonElement>('#zoom-reset').addEventListener('click', () => {
    const center = { x: stage!.width() / 2, y: stage!.height() / 2 };
    const next = zoomKeepingScreenPoint({ x: stage!.x(), y: stage!.y(), scale: stage!.scaleX() }, center, 1);
    stage!.scale({ x: next.scale, y: next.scale });
    stage!.position({ x: next.x, y: next.y });
    saveCamera();
    boardLayer!.batchDraw();
    interactionLayer!.batchDraw();
  });
  select<HTMLButtonElement>('#fit-board').addEventListener('click', fitAllObjects);
}

window.addEventListener('mouseup', (event) => { if (shapeDrawing) finishShapeDrawing(event.shiftKey); });
window.addEventListener('touchend', () => { if (shapeDrawing) finishShapeDrawing(); });
window.addEventListener('keyup', (event) => {
  if (event.key === 'Shift' && shapeDrawing) refreshShapeDrawingPreview(false);
});

window.addEventListener('keydown', (event) => {
  // Shift is sampled from pointer events too; this keeps the preview in sync
  // when the modifier is pressed or released without moving the mouse.
  if (event.key === 'Shift' && shapeDrawing) refreshShapeDrawingPreview(true);
  if (event.key === 'Escape' && notePlacementId) {
    notePlacementId = undefined; notePlacementHint.hidden = true; canvasContainer.style.cursor = '';
  }
  if (event.key === 'Escape' && markerResizeMode) cancelMarkerResize();
  if (event.key === 'Escape' && (shapeDrawing || drawingTool)) {
    cancelShapeDrawing();
    if (drawingTool) setDrawingTool(undefined);
  }
  if (event.key === 'Delete' && selectedShapeId) {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.closest('input, textarea, select, [contenteditable="true"]')) {
      event.preventDefault();
      deleteSelectedShape();
    }
  }
});

function fitAllObjects() {
  const view = sceneView();
  if (!stage || !roomState || !view) return;
  const visibleIds = new Set(view.layers.filter((layer) => layerIsEffectivelyVisible(view, layer)).map((layer) => layer.id));
  const objects = view.objects.filter((item) => visibleIds.has(item.layerId));
  const boundsRects: Rect[] = objects.map((item) => {
    const rect = cropToDisplayRect(item.crop, item.width, item.height, item.flipX, item.flipY);
    return { x: item.x + rect.x, y: item.y + rect.y, width: rect.width, height: rect.height };
  });
  for (const sticker of view.stickers.filter((item) => visibleIds.has(item.layerId))) boundsRects.push({ x: sticker.x, y: sticker.y, width: sticker.width, height: sticker.height });
  for (const marker of view.noteMarkers.filter((item) => visibleIds.has(item.layerId))) boundsRects.push({ x: marker.x, y: marker.y, width: marker.width, height: marker.height });
  for (const shape of view.shapes.filter((item) => visibleIds.has(item.layerId))) boundsRects.push({ x: shape.x, y: shape.y, width: shape.width, height: shape.height });
  const bounds = boundsRects.length ? {
    minX: Math.min(...boundsRects.map((rect) => rect.x)), minY: Math.min(...boundsRects.map((rect) => rect.y)),
    maxX: Math.max(...boundsRects.map((rect) => rect.x + rect.width)), maxY: Math.max(...boundsRects.map((rect) => rect.y + rect.height)),
  } : undefined;
  const next = cameraForBounds(bounds, stage.width(), stage.height(), 64, MAX_ZOOM);
  stage.position({ x: next.x, y: next.y });
  stage.scale({ x: next.scale, y: next.scale });
  saveCamera();
  boardLayer!.batchDraw();
  interactionLayer!.batchDraw();
}

function cachedImage(assetId: string): HTMLImageElement {
  const cached = imageCache.get(assetId);
  if (cached) return cached;
  const loadGeneration = imageLoadGeneration;
  const image = new Image();
  image.crossOrigin = 'use-credentials';
  image.onload = () => {
    image.onload = null;
    image.onerror = null;
    if (loadGeneration === imageLoadGeneration && roomState && stage && boardLayer) imageLoadRedraw.request();
  };
  image.onerror = () => {
    image.onload = null;
    image.onerror = null;
    if (imageCache.get(assetId) === image) imageCache.delete(assetId);
    if (loadGeneration === imageLoadGeneration && roomState) showCanvasMessage('Не удалось загрузить изображение. Проверьте доступ к ресурсу.', true);
  };
  imageCache.set(assetId, image);
  image.src = assetUrl(assetId);
  return image;
}

function findAsset(assetId: string): BoardAsset | undefined {
  return roomState?.assets?.find((asset) => asset.id === assetId)
    ?? roomState?.availableAssets?.find((asset) => asset.id === assetId);
}

/** Cover-crop in source pixels so a token fills its circle without stretching. */
function tokenCoverCrop(asset: BoardAsset | undefined, width: number, height: number, crop?: ImageCrop): CropRect | undefined {
  if (!asset || asset.width <= 0 || asset.height <= 0) return undefined;
  const baseScale = Math.max(width / asset.width, height / asset.height);
  const zoom = crop ? Math.max(1, Math.min(4, crop.zoom)) : 1;
  const scale = baseScale * zoom;
  const cropWidth = width / scale;
  const cropHeight = height / scale;
  const cx = (crop ? Math.max(0, Math.min(1, crop.x)) : 0.5) * asset.width;
  const cy = (crop ? Math.max(0, Math.min(1, crop.y)) : 0.5) * asset.height;
  return {
    x: Math.max(0, Math.min(asset.width - cropWidth, cx - cropWidth / 2)),
    y: Math.max(0, Math.min(asset.height - cropHeight, cy - cropHeight / 2)),
    width: cropWidth,
    height: cropHeight,
  };
}

function layerIsEffectivelyVisible(view: BoardSceneSnapshot, layer: BoardLayer): boolean {
  if (!layer.visible) return false;
  if (!layer.folderId) return true;
  return (view.folders ?? []).find((folder) => folder.id === layer.folderId)?.visible !== false;
}

function canMove(item: BoardImage, layer: BoardLayer): boolean {
  if (layer.locked) return false;
  const view = sceneView();
  if (view && !layerIsEffectivelyVisible(view, layer)) return false;
  if (playerPov) return false;
  return identity?.role === 'gm' || (identity?.role === 'player' && item.allowPlayerMove && layer.audience === 'all-players' && layer.visible);
}

function updateImageNode(node: Konva.Image, item: BoardImage, image: HTMLImageElement) {
  node.setAttrs({
    x: item.flipX ? item.width : 0,
    y: item.flipY ? item.height : 0,
    width: item.width,
    height: item.height,
    scaleX: item.flipX ? -1 : 1,
    scaleY: item.flipY ? -1 : 1,
    image,
  });
}

function cropBox(node: Konva.Rect, width: number, height: number): Rect {
  return clampRect({ x: node.x(), y: node.y(), width: node.width() * Math.abs(node.scaleX()), height: node.height() * Math.abs(node.scaleY()) }, width, height);
}

function updateCropShades(rendered: RenderedObject, width: number, height: number) {
  const box = cropBox(rendered.border, width, height);
  const [top, bottom, left, right] = rendered.cropShades;
  top!.setAttrs({ x: 0, y: 0, width, height: box.y });
  bottom!.setAttrs({ x: 0, y: box.y + box.height, width, height: Math.max(0, height - box.y - box.height) });
  left!.setAttrs({ x: 0, y: box.y, width: box.x, height: box.height });
  right!.setAttrs({ x: box.x + box.width, y: box.y, width: Math.max(0, width - box.x - box.width), height: box.height });
}

function drawObjects() {
  const view = sceneView();
  if (!boardLayer || !roomState || !view) return;
  if (!boardFontsLoaded) void loadBoardFonts();
  boardLayer.destroyChildren();
  transformer?.nodes([]);
  cropTransformer?.nodes([]);
  markerTransformer?.nodes([]);
  tokenTransformer?.nodes([]);
  shapeTransformer?.nodes([]);
  renderedObjects.clear();
  renderedStickers.clear(); renderedMarkers.clear(); renderedTokens.clear(); renderedShapes.clear();
  // view.layers is already flattened in global bottom-to-top paint order,
  // including folder contents. Do not sort it again by local orderIndex:
  // that would place folder children below unrelated root layers.
  const visibleLayers = view.layers.filter((layer) => layerIsEffectivelyVisible(view, layer));
  const visibleLayerIds = new Set(visibleLayers.map((layer) => layer.id));
  const objectsByLayer = groupItemsByVisibleLayer(visibleLayerIds, view.objects);
  const tokensByLayer = groupItemsByVisibleLayer(visibleLayerIds, view.boardTokens || []);
  const stickersByLayer = groupItemsByVisibleLayer(visibleLayerIds, view.stickers || []);
  const markersByLayer = groupItemsByVisibleLayer(visibleLayerIds, view.noteMarkers || []);
  const shapesByLayer = groupItemsByVisibleLayer(visibleLayerIds, view.shapes || []);
  for (const layer of visibleLayers) {
    const objects = objectsByLayer.get(layer.id) ?? [];
    for (const item of objects) {
      const editingCrop = cropMode && selectedObjectId === item.id;
      const pickable = !playerPov && isImagePickable(identity?.role, layer.id, activeLayerId, item.allowPlayerMove);
      const htmlImage = cachedImage(item.assetId);
      const group = new Konva.Group({
        x: item.x, y: item.y, width: item.width, height: item.height,
        listening: pickable,
        draggable: pickable && canMove(item, layer) && !(cropMode && selectedObjectId === item.id),
        name: `board-object ${item.id}`,
        ...(!editingCrop ? { clipFunc: (context: Konva.Context) => {
          const rect = cropToDisplayRect(item.crop, item.width, item.height, item.flipX, item.flipY);
          context.rect(rect.x, rect.y, rect.width, rect.height);
        } } : {}),
      });
      const boardImage = drawableBoardImage(htmlImage);
      const imageNode = new Konva.Image({ image: boardImage, listening: pickable });
      updateImageNode(imageNode, item, boardImage);
      const cropRect = cropToDisplayRect(item.crop, item.width, item.height, item.flipX, item.flipY);
      const cropShades = [0, 1, 2, 3].map(() => new Konva.Rect({ fill: '#1119', listening: false, perfectDrawEnabled: false }));
      const border = new Konva.Rect({ ...cropRect, stroke: editingCrop ? '#426c59' : layer.locked ? '#bd7b20' : '#1684d4', strokeWidth: 2, dash: [5, 3], listening: editingCrop, strokeEnabled: false, fill: editingCrop ? '#ffffff01' : undefined, draggable: editingCrop && identity?.role === 'gm' && !layer.locked });
      group.add(imageNode, ...cropShades, border);
      const rendered: RenderedObject = { group, image: imageNode, border, cropShades };
      if (editingCrop) {
        border.on('click tap', (event) => { event.cancelBubble = true; });
        updateCropShades(rendered, item.width, item.height);
        border.dragBoundFunc((position) => {
          const transform = group.getAbsoluteTransform().copy().invert();
          const local = transform.point(position);
          const bounded = clampRect({ x: local.x, y: local.y, width: border.width(), height: border.height() }, item.width, item.height);
          return group.getAbsoluteTransform().point({ x: bounded.x, y: bounded.y });
        });
        border.on('dragmove transform', () => { updateCropShades(rendered, item.width, item.height); boardLayer?.batchDraw(); });
        border.on('dragend', () => { updateCropShades(rendered, item.width, item.height); });
        border.on('transformend', () => {
          const bounded = cropBox(border, item.width, item.height);
          border.setAttrs({ ...bounded, scaleX: 1, scaleY: 1 });
          updateCropShades(rendered, item.width, item.height);
          cropTransformer?.forceUpdate();
          boardLayer?.batchDraw();
        });
      }
      group.on('click tap', (event) => { event.cancelBubble = true; setSelectedObject(item.id); });
      group.on('dragend', () => { void runCommand('object:update', { id: item.id, changes: { x: clampWorld(group.x()), y: clampWorld(group.y()) } }); });
      group.on('transform', () => {
        if (identity?.role !== 'gm' || layer.locked || item.freeStretch) return;
        const asset = roomState?.assets?.find((entry) => entry.id === item.assetId);
        const aspect = asset ? asset.width / asset.height : item.width / item.height;
        const scales = lockTransformScales(item.width, item.height, group.scaleX(), group.scaleY(), aspect);
        group.scale({ x: scales.scaleX, y: scales.scaleY });
      });
      group.on('transformend', () => {
        if (identity?.role !== 'gm' || layer.locked) return;
        const asset = roomState?.assets?.find((entry) => entry.id === item.assetId);
        const aspect = asset ? asset.width / asset.height : item.width / item.height;
        const size = transformedSize(group.width(), group.height(), group.scaleX(), group.scaleY(), item.freeStretch, aspect);
        const width = Math.max(1, Math.round(size.width));
        const height = Math.max(1, Math.round(size.height));
        const x = clampWorld(group.x()); const y = clampWorld(group.y());
        group.scale({ x: 1, y: 1 });
        item.width = width; item.height = height; item.x = x; item.y = y;
        drawObjects();
        void runCommand('object:update', { id: item.id, changes: { x, y, width, height } });
      });
      boardLayer.add(group);
      renderedObjects.set(item.id, rendered);
    }
    for (const token of tokensByLayer.get(layer.id) ?? []) {
      const pickable = !playerPov && (identity?.role === 'gm'
        ? isLayerPickable(identity.role, layer.id, activeLayerId)
        : layer.audience === 'all-players' && layer.visible);
      const draggable = pickable && !layer.locked && (identity?.role === 'gm'
        || (token.ownerId !== null && token.ownerId === identity?.participantId && layer.audience === 'all-players' && layer.visible));
      const group = new Konva.Group({ x: token.x, y: token.y, width: token.width, height: token.height, listening: pickable, draggable, name: `board-token ${token.id}` });
      const radius = Math.min(token.width, token.height) / 2;
      const circle = new Konva.Group({
        clipFunc: (context: Konva.Context) => {
          context.beginPath();
          context.arc(token.width / 2, token.height / 2, radius, 0, Math.PI * 2, false);
          context.closePath();
        },
      });
      const asset = token.assetId ? findAsset(token.assetId) : undefined;
      const defeated = token.statuses.includes('defeated');
      if (token.assetId) {
        const linkedSheet = token.sheetId ? roomState?.sheets?.find((entry) => entry.id === token.sheetId) : undefined;
        const customCrop = sheetUsesGallery(linkedSheet) ? sheetAssetCrop(linkedSheet, token.assetId) : undefined;
        const crop = tokenCoverCrop(asset, token.width, token.height, customCrop);
        const bitmap = cachedImage(token.assetId);
        const image = new Konva.Image({
          image: drawableBoardImage(bitmap), x: 0, y: 0, width: token.width, height: token.height,
          ...(crop ? { crop } : {}), listening: false,
        });
        circle.add(image);
        if (defeated) {
          // The filter works on a cached copy, so the uploaded asset itself is
          // never changed. While the bitmap is still loading, drawObjects()
          // runs again on load and applies the filter to the ready image.
          image.opacity(0.55);
          if (bitmap.complete && bitmap.naturalWidth > 0) {
            image.filters([Konva.Filters.Grayscale]);
            image.cache();
          }
        }
      } else {
        circle.add(new Konva.Circle({
          x: token.width / 2, y: token.height / 2, radius,
          fill: defeated ? '#8f9491' : '#d8d3c4',
          opacity: defeated ? 0.6 : 1,
          listening: false,
        }));
        circle.add(new Konva.Text({
          x: 0, y: token.height / 2 - 10, width: token.width, height: 20, text: (token.name || '?').slice(0, 1).toUpperCase(),
          fontSize: Math.max(12, Math.round(radius)), align: 'center', verticalAlign: 'middle',
          fill: defeated ? '#5d625f' : '#3c443f', opacity: defeated ? 0.6 : 1, listening: false,
        }));
      }
      if (defeated) {
        // The cross lives inside the circular clip, so it scales and moves
        // with the token and never spills past its image. A dark underlay
        // keeps the white cross readable on light and dark artwork alike.
        const crossRadius = radius * 0.82;
        const dx = crossRadius * Math.SQRT1_2;
        const dy = crossRadius * Math.SQRT1_2;
        const cx = token.width / 2;
        const cy = token.height / 2;
        const strokeWidth = Math.max(3, radius * 0.18);
        const diagonals = [
          [cx - dx, cy - dy, cx + dx, cy + dy],
          [cx + dx, cy - dy, cx - dx, cy + dy],
        ];
        for (const points of diagonals) {
          circle.add(new Konva.Line({
            points, stroke: 'rgba(0, 0, 0, .72)', strokeWidth: strokeWidth + 3,
            lineCap: 'round', listening: false,
          }));
          circle.add(new Konva.Line({
            points, stroke: '#ffffff', strokeWidth,
            lineCap: 'round', listening: false,
          }));
        }
      }
      group.add(circle);
      // The image and outline do not listen, so the token needs an explicit
      // circular hit area. Without it the group has no hit region and tokens
      // can neither be selected nor dragged. A transparent fill stays
      // invisible on the scene canvas but still fills the hit canvas.
      group.add(new Konva.Circle({
        x: token.width / 2, y: token.height / 2, radius,
        stroke: '#000', strokeWidth: 1, fill: 'rgba(0,0,0,0)',
        listening: pickable, hitStrokeWidth: 0,
      }));
      if (token.id === selectedTokenId) {
        group.add(new Konva.Circle({
          x: token.width / 2, y: token.height / 2, radius: radius + 3,
          stroke: '#426c59', strokeWidth: 2, listening: false,
        }));
      }
      const statusVisuals: Record<BleachTokenStatus, { symbol: string; fill: string; title: string; text: string }> = {
        entangled: { symbol: '⛓', fill: '#B65A42', title: 'Опутан', text: '#FFFFFF' },
        stunned: { symbol: '✦', fill: '#C69A2D', title: 'Ошеломлён', text: '#1A1712' },
        dazed: { symbol: '★', fill: '#7A63A8', title: 'Оглушён', text: '#FFFFFF' },
        waiting: { symbol: '◆', fill: '#4E86A8', title: 'Ожидает', text: '#FFFFFF' },
        poisoned: { symbol: '☣', fill: '#4F8A5B', title: 'Отравлен', text: '#FFFFFF' },
        burning: { symbol: '✹', fill: '#C25E2E', title: 'Подожжён', text: '#FFFFFF' },
        defeated: { symbol: '✕', fill: '#4A4A4A', title: 'Повержен', text: '#FFFFFF' },
      };
      const badgeSize = Math.max(10, Math.min(18, radius * 0.62, (token.width - 2) / Math.max(1, Math.min(token.statuses.length, 3))));
      const badgeGap = 2;
      const badgeColumns = Math.max(1, Math.floor((token.width + badgeGap) / (badgeSize + badgeGap)));
      token.statuses.forEach((status, index) => {
        const visual = statusVisuals[status];
        const row = Math.floor(index / badgeColumns);
        const column = index % badgeColumns;
        const rowCount = Math.min(badgeColumns, token.statuses.length - row * badgeColumns);
        const badgeX = (token.width - rowCount * badgeSize - (rowCount - 1) * badgeGap) / 2 + column * (badgeSize + badgeGap);
        const badgeY = -(row + 1) * (badgeSize + badgeGap);
        const badge = new Konva.Group({
          x: badgeX,
          y: badgeY,
          listening: false,
        });
        badge.add(new Konva.Circle({
          x: badgeSize / 2,
          y: badgeSize / 2,
          radius: badgeSize / 2,
          fill: visual.fill,
          stroke: '#FFFFFF',
          strokeWidth: 1,
          listening: false,
        }));
        badge.add(new Konva.Text({
          x: 0,
          y: 0,
          width: badgeSize,
          height: badgeSize,
          text: visual.symbol,
          align: 'center',
          verticalAlign: 'middle',
          fill: visual.text,
          fontSize: Math.max(7, badgeSize * 0.68),
          fontStyle: 'bold',
          listening: false,
        }));
        badge.setAttr('title', visual.title);
        group.add(badge);
      });
      // A click opens the sheet, but the click that ends a drag must not.
      let dragged = false;
      group.on('dragstart', () => { dragged = true; });
      group.on('click tap', (event) => {
        event.cancelBubble = true;
        if (dragged) { dragged = false; return; }
        // Any visible token opens its mini-sheet on click; the same handler
        // also selects it for movement. Selection itself is shared so every
        // participant can manage statuses.
        setSelectedToken(token.id);
        openTokenSheet(token);
      });
      group.on('dragend', async () => {
        const ok = await runCommand('board-token:update', { id: token.id, changes: { x: clampWorld(group.x()), y: clampWorld(group.y()) } });
        if (!ok) drawObjects();
        window.setTimeout(() => { dragged = false; }, 0);
      });
      group.on('transform', () => {
        const scale = Math.max(Math.abs(group.scaleX()), Math.abs(group.scaleY()));
        group.scale({ x: scale, y: scale });
      });
      group.on('transformend', () => {
        if (identity?.role !== 'gm') return;
        const scale = Math.max(Math.abs(group.scaleX()), Math.abs(group.scaleY()));
        const size = Math.max(24, Math.min(2000, Math.round(token.width * scale)));
        const x = clampWorld(group.x()); const y = clampWorld(group.y());
        group.scale({ x: 1, y: 1 });
        token.width = size; token.height = size; token.x = x; token.y = y;
        drawObjects();
        void runCommand('board-token:update', { id: token.id, changes: { x, y, width: size, height: size } });
      });
      boardLayer.add(group);
      renderedTokens.set(token.id, { group });
    }
    for (const sticker of stickersByLayer.get(layer.id) ?? []) {
      const colors: Record<BoardSticker['bgColor'], string> = { butter: '#fff1b8', rose: '#ffd6df', sky: '#d7efff', sage: '#d9efdc' };
      const textColors: Record<BoardSticker['textColor'], string> = { black: '#000000', white: '#FFFFFF' };
      const pickable = !playerPov && isLayerPickable(identity?.role, layer.id, activeLayerId);
      const group = new Konva.Group({ x: sticker.x, y: sticker.y, width: sticker.width, height: sticker.height, listening: pickable, draggable: pickable && !layer.locked && (identity?.role === 'gm' || sticker.creatorId === identity?.participantId), name: `board-sticker ${sticker.id}` });
      const background = new Konva.Rect({ width: sticker.width, height: sticker.height, fill: colors[sticker.bgColor], cornerRadius: 8, stroke: '#0002', strokeWidth: 1 });
      const text = new Konva.Text({ x: 10, y: 8, width: sticker.width - 20, height: sticker.height - 16, text: sticker.text, fontFamily: canvasFontFamily(sticker.fontFamily), fontSize: sticker.fontSize, fill: textColors[sticker.textColor], wrap: 'word', ellipsis: true, verticalAlign: 'middle', align: 'center', listening: false });
      group.add(background, text);
      group.on('click tap', (event) => { event.cancelBubble = true; setSelectedSticker(sticker.id); });
      group.on('dragend', () => void runCommand('sticker:update', { id: sticker.id, changes: { x: clampWorld(group.x()), y: clampWorld(group.y()) } }));
      group.on('transformend', () => { const changes = { x: clampWorld(group.x()), y: clampWorld(group.y()), width: Math.max(100, Math.round(group.width() * group.scaleX())), height: Math.max(64, Math.round(group.height() * group.scaleY())) }; group.scale({ x: 1, y: 1 }); void runCommand('sticker:update', { id: sticker.id, changes }); });
      boardLayer.add(group); renderedStickers.set(sticker.id, { group, background, text });
    }
    for (const marker of markersByLayer.get(layer.id) ?? []) {
      const markerWidth = marker.width;
      const markerHeight = marker.height;
      const pickable = !playerPov && isLayerPickable(identity?.role, layer.id, activeLayerId);
      const group = new Konva.Group({ x: marker.x, y: marker.y, width: markerWidth, height: markerHeight, listening: pickable, draggable: pickable && identity?.role === 'gm' && !layer.locked && !markerResizeMode, name: `note-marker ${marker.id}` });
      if (marker.type === 'image' && marker.assetId) {
        const image = cachedImage(marker.assetId);
        group.add(new Konva.Rect({ width: markerWidth, height: markerHeight, fill: '#fff', cornerRadius: 5, stroke: '#426c59', strokeWidth: 2 }));
        group.add(new Konva.Image({ x: 2, y: 2, width: Math.max(1, markerWidth - 4), height: Math.max(1, markerHeight - 4), image: drawableBoardImage(image), listening: false }));
      } else {
        group.add(new Konva.Rect({ width: markerWidth, height: markerHeight, fill: '#fffdf4', stroke: '#52645a', strokeWidth: 1.5, cornerRadius: 5, shadowColor: '#17231a', shadowBlur: 4, shadowOpacity: .15, shadowOffsetY: 2 }));
        group.add(new Konva.Text({ x: 8, y: 0, width: Math.max(1, markerWidth - 16), height: markerHeight, text: marker.text.slice(0, 60), fontSize: 13, fontFamily: canvasFontFamily(marker.fontFamily), fill: '#202722', wrap: 'word', ellipsis: true, verticalAlign: 'middle', align: 'center', listening: false }));
      }
      group.on('click tap', (event) => {
        event.cancelBubble = true;
        setSelectedMarker(marker.id);
        if (!markerResizeMode) void openNote(marker.noteId);
      });
      group.on('dragend', () => void runCommand('note-marker:update', { id: marker.id, changes: { x: clampWorld(group.x()), y: clampWorld(group.y()) } }));
      group.on('transform', () => {
        if (!markerResizeMode || marker.type !== 'image') return;
        const ratio = (marker.assetWidth || markerWidth) / (marker.assetHeight || markerHeight);
        const scales = lockTransformScales(group.width(), group.height(), group.scaleX(), group.scaleY(), ratio);
        group.scale({ x: scales.scaleX, y: scales.scaleY });
      });
      group.on('transformend', () => {
        if (!markerResizeMode || identity?.role !== 'gm' || layer.locked) { drawObjects(); return; }
        let width = Math.round(group.width() * Math.abs(group.scaleX()));
        let height = Math.round(group.height() * Math.abs(group.scaleY()));
        if (marker.type === 'image') {
          const ratio = (marker.assetWidth || width) / (marker.assetHeight || height);
          width = Math.max(24, width);
          height = Math.max(24, Math.round(width / ratio));
        } else {
          width = Math.max(64, width);
          height = Math.max(34, height);
        }
        group.scale({ x: 1, y: 1 });
        marker.width = width; marker.height = height;
        markerResizeOriginal = undefined;
        drawObjects();
        void runCommand('note-marker:update', { id: marker.id, changes: { width, height } });
      });
      boardLayer.add(group); renderedMarkers.set(marker.id, { group });
    }
    for (const shape of shapesByLayer.get(layer.id) ?? []) {
      const pickable = !playerPov && identity?.role === 'gm' && isLayerPickable(identity?.role, layer.id, activeLayerId);
      const group = new Konva.Group({
        x: shape.x, y: shape.y, width: shape.width, height: shape.height,
        listening: pickable,
        draggable: pickable && !layer.locked && !drawingTool,
        name: `board-shape ${shape.id}`,
      });
      const geometry: ShapeGeometry = {
        x: shape.x, y: shape.y, width: shape.width, height: shape.height, points: shape.points,
      };
      group.add(createShapeNode(shape.type, geometry, shape.color, shape.strokeWidth, pickable));
      group.on('click tap', (event) => { event.cancelBubble = true; setSelectedShape(shape.id); });
      group.on('dragend', () => {
        if (identity?.role !== 'gm' || layer.locked) return;
        void runCommand('shape:update', { id: shape.id, changes: { x: clampWorld(group.x()), y: clampWorld(group.y()) } });
      });
      group.on('transformend', () => {
        if (identity?.role !== 'gm' || layer.locked) return;
        const scaleX = group.scaleX();
        const scaleY = group.scaleY();
        const x = clampWorld(group.x());
        const y = clampWorld(group.y());
        group.scale({ x: 1, y: 1 });
        if (shape.type === 'line') {
          const points = shape.points ?? [shape.x, shape.y, shape.x + shape.width, shape.y + shape.height];
          const next: [number, number, number, number] = [
            x + (points[0] - shape.x) * scaleX,
            y + (points[1] - shape.y) * scaleY,
            x + (points[2] - shape.x) * scaleX,
            y + (points[3] - shape.y) * scaleY,
          ];
          shape.points = next;
          shape.x = Math.min(next[0], next[2]);
          shape.y = Math.min(next[1], next[3]);
          shape.width = Math.abs(next[2] - next[0]);
          shape.height = Math.abs(next[3] - next[1]);
          drawObjects();
          void runCommand('shape:update', { id: shape.id, changes: { points: next.map((value) => Math.round(value * 100) / 100) } });
          return;
        }
        let width = Math.max(6, Math.round(shape.width * Math.abs(scaleX)));
        let height = Math.max(6, Math.round(shape.height * Math.abs(scaleY)));
        if (shape.type === 'square' || shape.type === 'circle') {
          const size = Math.max(width, height);
          width = size; height = size;
        }
        shape.x = x; shape.y = y; shape.width = width; shape.height = height;
        drawObjects();
        void runCommand('shape:update', { id: shape.id, changes: { x, y, width, height } });
      });
      boardLayer.add(group);
      renderedShapes.set(shape.id, { group });
    }
  }
  updateSelectionControls();
  boardLayer.batchDraw();
}

function clampWorld(value: number) { return Math.max(-MAX_WORLD_COORDINATE, Math.min(MAX_WORLD_COORDINATE, value)); }

function shapeGeometry(tool: BoardShapeType, start: { x: number; y: number }, current: { x: number; y: number }, constrainLine = false): ShapeGeometry {
  if (tool === 'line') {
    const end = constrainLine
      ? (Math.abs(current.x - start.x) >= Math.abs(current.y - start.y)
        ? { x: current.x, y: start.y }
        : { x: start.x, y: current.y })
      : current;
    return {
      x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
      width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y),
      points: [start.x, start.y, end.x, end.y],
    };
  }
  let dx = current.x - start.x;
  let dy = current.y - start.y;
  if (tool === 'square' || tool === 'circle') {
    const size = Math.max(Math.abs(dx), Math.abs(dy));
    dx = (dx < 0 ? -1 : 1) * size;
    dy = (dy < 0 ? -1 : 1) * size;
  }
  return {
    x: Math.min(start.x, start.x + dx), y: Math.min(start.y, start.y + dy),
    width: Math.abs(dx), height: Math.abs(dy), points: null,
  };
}

function relativeLinePoints(geometry: ShapeGeometry): number[] {
  const points = geometry.points ?? [geometry.x, geometry.y, geometry.x, geometry.y];
  return [points[0] - geometry.x, points[1] - geometry.y, points[2] - geometry.x, points[3] - geometry.y];
}

function createShapeNode(tool: BoardShapeType, geometry: ShapeGeometry, color: BoardShapeColor, strokeWidth: number, listening: boolean): Konva.Shape {
  const common = {
    stroke: SHAPE_COLOR_VALUES[color], strokeWidth, listening,
    hitStrokeWidth: Math.max(12, strokeWidth), perfectDrawEnabled: false,
  };
  if (tool === 'line') {
    return new Konva.Line({ ...common, points: relativeLinePoints(geometry), lineCap: 'round', lineJoin: 'round' });
  }
  if (tool === 'triangle') {
    return new Konva.Line({
      ...common, closed: true, lineJoin: 'round',
      points: [geometry.width / 2, 0, 0, geometry.height, geometry.width, geometry.height],
    });
  }
  if (tool === 'circle' || tool === 'ellipse') {
    return new Konva.Ellipse({
      ...common, x: geometry.width / 2, y: geometry.height / 2,
      radiusX: geometry.width / 2, radiusY: geometry.height / 2,
    });
  }
  return new Konva.Rect({ ...common, x: 0, y: 0, width: geometry.width, height: geometry.height });
}

function applyShapeNodeGeometry(node: Konva.Shape, tool: BoardShapeType, geometry: ShapeGeometry): void {
  if (tool === 'line') { (node as Konva.Line).points(relativeLinePoints(geometry)); return; }
  if (tool === 'triangle') {
    (node as Konva.Line).points([geometry.width / 2, 0, 0, geometry.height, geometry.width, geometry.height]);
    return;
  }
  if (tool === 'circle' || tool === 'ellipse') {
    node.setAttrs({ x: geometry.width / 2, y: geometry.height / 2, radiusX: geometry.width / 2, radiusY: geometry.height / 2 });
    return;
  }
  node.setAttrs({ width: geometry.width, height: geometry.height });
}

function drawingAllowed(): boolean {
  return Boolean(identity?.role === 'gm' && roomState?.system.fixed && roomState.system.id === 'bleach-wtm' && roomState.system.version);
}

function setDrawingTool(tool: BoardShapeType | undefined): void {
  if (tool && !drawingAllowed()) return;
  if (tool) {
    const layer = activeLayerId ? sceneView()?.layers.find((entry) => entry.id === activeLayerId) : undefined;
    if (!layer || layer.locked) {
      showCanvasMessage('Выберите незаблокированный слой для рисования.', true);
      return;
    }
  }
  drawingTool = tool;
  cancelShapeDrawing();
  selectedObjectId = undefined; selectedStickerId = undefined; selectedMarkerId = undefined;
  selectedTokenId = undefined; selectedShapeId = undefined;
  cropMode = false; markerResizeMode = false; markerResizeOriginal = undefined;
  transformer?.nodes([]); cropTransformer?.nodes([]); markerTransformer?.nodes([]);
  tokenTransformer?.nodes([]); shapeTransformer?.nodes([]);
  if (boardLayer) boardLayer.listening(!tool);
  canvasContainer.style.cursor = tool ? 'crosshair' : '';
  updateDrawingControls();
  drawObjects();
}

function updateDrawingControls(): void {
  for (const button of drawingPanel.querySelectorAll<HTMLButtonElement>('[data-drawing-tool]')) {
    const active = button.dataset.drawingTool === drawingTool;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  select<HTMLButtonElement>('#drawing-select').classList.toggle('active', !drawingTool);
  for (const button of drawingPanel.querySelectorAll<HTMLButtonElement>('[data-shape-color]')) {
    button.classList.toggle('active', button.dataset.shapeColor === drawingColor);
    button.setAttribute('aria-pressed', String(button.dataset.shapeColor === drawingColor));
  }
  for (const button of drawingPanel.querySelectorAll<HTMLButtonElement>('[data-shape-width]')) {
    const active = Number(button.dataset.shapeWidth) === drawingStrokeWidth;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  const layer = activeLayerId ? sceneView()?.layers.find((entry) => entry.id === activeLayerId) : undefined;
  select<HTMLElement>('#drawing-layer-hint').textContent = layer
    ? layer.locked ? 'Активный слой заблокирован.' : `Слой: ${layer.name}`
    : 'Выберите слой доски.';
}

function updateDrawingAvailability(): void {
  const allowed = drawingAllowed();
  drawingToggle.hidden = !allowed;
  if (!allowed) {
    if (drawingTool) setDrawingTool(undefined);
    drawingPanel.hidden = true;
    drawingToggle.setAttribute('aria-expanded', 'false');
  }
  if (allowed) updateDrawingControls();
}

function beginShapeDrawing(pointer: { x: number; y: number }): void {
  if (!drawingTool || identity?.role !== 'gm' || !stage) return;
  const layer = activeLayerId ? sceneView()?.layers.find((entry) => entry.id === activeLayerId) : undefined;
  if (!layer || layer.locked) {
    showCanvasMessage('Выберите незаблокированный слой для рисования.', true);
    return;
  }
  cancelShapeDrawing();
  const world = screenToWorld(pointer, { x: stage.x(), y: stage.y(), scale: stage.scaleX() });
  const start = { x: clampWorld(world.x), y: clampWorld(world.y) };
  const geometry: ShapeGeometry = {
    x: start.x, y: start.y, width: 0, height: 0, points: [start.x, start.y, start.x, start.y],
  };
  const group = new Konva.Group({ x: start.x, y: start.y, listening: false });
  const node = createShapeNode(drawingTool, geometry, drawingColor, drawingStrokeWidth, false);
  group.add(node);
  interactionLayer?.add(group);
  shapeDrawing = {
    tool: drawingTool, layerId: layer.id, color: drawingColor,
    strokeWidth: drawingStrokeWidth, start, current: start, geometry, group, node,
  };
  interactionLayer?.batchDraw();
}

function refreshShapeDrawingPreview(constrainLine: boolean): void {
  if (!shapeDrawing) return;
  const geometry = shapeGeometry(shapeDrawing.tool, shapeDrawing.start, shapeDrawing.current, constrainLine);
  shapeDrawing.geometry = geometry;
  shapeDrawing.group.position({ x: geometry.x, y: geometry.y });
  applyShapeNodeGeometry(shapeDrawing.node, shapeDrawing.tool, geometry);
  interactionLayer?.batchDraw();
}

function updateShapeDrawing(pointer: { x: number; y: number }, constrainLine = false): void {
  if (!shapeDrawing || !stage) return;
  const world = screenToWorld(pointer, { x: stage.x(), y: stage.y(), scale: stage.scaleX() });
  shapeDrawing.current = { x: clampWorld(world.x), y: clampWorld(world.y) };
  refreshShapeDrawingPreview(constrainLine);
}

function cancelShapeDrawing(): void {
  if (!shapeDrawing) return;
  shapeDrawing.group.destroy();
  shapeDrawing = undefined;
  interactionLayer?.batchDraw();
}

function finishShapeDrawing(constrainLine = false): void {
  const state = shapeDrawing;
  if (!state) return;
  cancelShapeDrawing();
  const { tool, layerId, color, strokeWidth } = state;
  const geometry = shapeGeometry(tool, state.start, state.current, constrainLine);
  if (tool === 'line') {
    const points = geometry.points;
    if (!points || Math.hypot(points[2] - points[0], points[3] - points[1]) < 6) {
      showCanvasMessage('Линия слишком короткая.', true);
      return;
    }
    void runCommand('shape:create', {
      shapeType: tool, layerId, color, strokeWidth,
      points: points.map((value) => Math.round(value * 100) / 100),
    });
    return;
  }
  if (geometry.width < 6 || geometry.height < 6) {
    showCanvasMessage('Фигура слишком маленькая.', true);
    return;
  }
  void runCommand('shape:create', {
    shapeType: tool, layerId, color, strokeWidth,
    x: Math.round(geometry.x), y: Math.round(geometry.y),
    width: Math.max(6, Math.round(geometry.width)), height: Math.max(6, Math.round(geometry.height)),
  });
}

function setSelectedShape(id: string | undefined) {
  if (id) {
    const shape = sceneView()?.shapes.find((entry) => entry.id === id);
    const layer = shape && sceneView()?.layers.find((entry) => entry.id === shape.layerId);
    if (!shape || !layer || identity?.role !== 'gm' || !isLayerPickable(identity.role, layer.id, activeLayerId)) id = undefined;
  }
  selectedObjectId = undefined; selectedStickerId = undefined; selectedMarkerId = undefined;
  selectedTokenId = undefined; selectedShapeId = id;
  cropMode = false; markerResizeMode = false; markerResizeOriginal = undefined;
  updateSelectionControls();
  drawObjects();
}

function deleteSelectedShape(): void {
  const shape = sceneView()?.shapes.find((entry) => entry.id === selectedShapeId);
  const layer = shape && sceneView()?.layers.find((entry) => entry.id === shape.layerId);
  if (!shape || !layer || identity?.role !== 'gm' || layer.locked || !isLayerPickable(identity.role, layer.id, activeLayerId)) return;
  selectedShapeId = undefined;
  drawObjects();
  void runCommand('shape:delete', { id: shape.id });
}

/** Drop a selection that the current role may no longer pick. */
function clearSelectionOutsideActiveLayer(): void {
  const view = sceneView();
  if (view) {
    if (selectedObjectId) {
      const object = view.objects.find((entry) => entry.id === selectedObjectId);
      const layer = object && view.layers.find((entry) => entry.id === object.layerId);
      if (!object || !layer || !layerIsEffectivelyVisible(view, layer)) selectedObjectId = undefined;
    }
    if (selectedTokenId) {
      const token = view.boardTokens?.find((entry) => entry.id === selectedTokenId);
      const layer = token && view.layers.find((entry) => entry.id === token.layerId);
      if (!token || !layer || !layerIsEffectivelyVisible(view, layer)) selectedTokenId = undefined;
    }
  }
  const object = sceneView()?.objects.find((entry) => entry.id === selectedObjectId);
  const objectLayer = object && sceneView()?.layers.find((entry) => entry.id === object.layerId);
  if (object && objectLayer && !isImagePickable(identity?.role, objectLayer.id, activeLayerId, object.allowPlayerMove)) selectedObjectId = undefined;
  const token = sceneView()?.boardTokens?.find((entry) => entry.id === selectedTokenId);
  const tokenLayer = token && sceneView()?.layers.find((entry) => entry.id === token.layerId);
  if (token && tokenLayer && identity?.role === 'gm' && !isLayerPickable('gm', tokenLayer.id, activeLayerId)) selectedTokenId = undefined;
  const shape = sceneView()?.shapes?.find((entry) => entry.id === selectedShapeId);
  const shapeLayer = shape && sceneView()?.layers.find((entry) => entry.id === shape.layerId);
  if (shape && shapeLayer && identity?.role === 'gm' && !isLayerPickable('gm', shapeLayer.id, activeLayerId)) selectedShapeId = undefined;
  if (identity?.role !== 'gm') {
    if (!selectedObjectId && !selectedStickerId && !selectedMarkerId && !selectedTokenId) {
      cropMode = false;
      markerResizeMode = false;
      markerResizeOriginal = undefined;
    }
    return;
  }
  const sticker = sceneView()?.stickers?.find((entry) => entry.id === selectedStickerId);
  if (sticker && !isLayerPickable(identity.role, sticker.layerId, activeLayerId)) selectedStickerId = undefined;
  const marker = sceneView()?.noteMarkers?.find((entry) => entry.id === selectedMarkerId);
  if (marker && !isLayerPickable(identity.role, marker.layerId, activeLayerId)) selectedMarkerId = undefined;
  if (!selectedObjectId && !selectedStickerId && !selectedMarkerId && !selectedTokenId) {
    cropMode = false;
    markerResizeMode = false;
    markerResizeOriginal = undefined;
  }
}

function setSelectedObject(id: string | undefined) {
  if (id) {
    const item = sceneView()?.objects.find((object) => object.id === id);
    const layer = item && sceneView()?.layers.find((entry) => entry.id === item.layerId);
    if (!item || !layer || !isImagePickable(identity?.role, layer.id, activeLayerId, item.allowPlayerMove)) id = undefined;
  }
  const changed = id !== selectedObjectId;
  selectedObjectId = id; selectedStickerId = undefined; selectedMarkerId = undefined; selectedTokenId = undefined; selectedShapeId = undefined;
  markerResizeMode = false; markerResizeOriginal = undefined;
  updateSelectionControls();
  if (cropMode && changed) cropMode = false;
  drawObjects();
}

function setSelectedSticker(id: string | undefined) {
  if (id) {
    const sticker = sceneView()?.stickers?.find((entry) => entry.id === id);
    const layer = sticker && sceneView()?.layers.find((entry) => entry.id === sticker.layerId);
    if (!layer || !isLayerPickable(identity?.role, layer.id, activeLayerId)) id = undefined;
  }
  selectedObjectId = undefined; selectedMarkerId = undefined; selectedTokenId = undefined; selectedShapeId = undefined; selectedStickerId = id; cropMode = false; markerResizeMode = false; markerResizeOriginal = undefined; updateSelectionControls(); drawObjects();
}
function setSelectedMarker(id: string | undefined) {
  if (id) {
    const marker = sceneView()?.noteMarkers?.find((entry) => entry.id === id);
    const layer = marker && sceneView()?.layers.find((entry) => entry.id === marker.layerId);
    if (!layer || !isLayerPickable(identity?.role, layer.id, activeLayerId)) id = undefined;
  }
  const changed = id !== selectedMarkerId;
  selectedObjectId = undefined; selectedStickerId = undefined; selectedTokenId = undefined; selectedShapeId = undefined; selectedMarkerId = id; cropMode = false;
  if (changed) { markerResizeMode = false; markerResizeOriginal = undefined; }
  updateSelectionControls(); drawObjects();
}

function setSelectedToken(id: string | undefined) {
  if (id) {
    const token = sceneView()?.boardTokens?.find((entry) => entry.id === id);
    const layer = token && sceneView()?.layers.find((entry) => entry.id === token.layerId);
    if (!token || !layer || (identity?.role === 'gm' && !isLayerPickable('gm', layer.id, activeLayerId))) id = undefined;
  }
  selectedObjectId = undefined; selectedStickerId = undefined; selectedMarkerId = undefined; selectedShapeId = undefined; selectedTokenId = id;
  cropMode = false; markerResizeMode = false; markerResizeOriginal = undefined;
  drawObjects();
}

function setMarkerResizeMode(active: boolean): void {
  const marker = sceneView()?.noteMarkers.find((entry) => entry.id === selectedMarkerId);
  const layer = marker && sceneView()?.layers.find((entry) => entry.id === marker.layerId);
  if (active && (!marker || !layer || layer.locked || identity?.role !== 'gm')) return;
  markerResizeMode = active;
  markerResizeOriginal = active && marker ? { id: marker.id, width: marker.width, height: marker.height } : undefined;
  updateSelectionControls();
  boardLayer?.batchDraw();
}

function cancelMarkerResize(): void {
  const marker = sceneView()?.noteMarkers.find((entry) => entry.id === selectedMarkerId);
  if (marker && markerResizeOriginal?.id === marker.id) {
    marker.width = markerResizeOriginal.width;
    marker.height = markerResizeOriginal.height;
  }
  markerResizeMode = false;
  markerResizeOriginal = undefined;
  drawObjects();
}

function updateSelectionControls() {
  if (playerPov) {
    objectTools.hidden = true;
    stickerTools.hidden = true;
    markerTools.hidden = true;
    tokenTools.hidden = true;
    shapeTools.hidden = true;
  }
  tokenStatusMenu.hidden = true;
  tokenStatusToggle.setAttribute('aria-expanded', 'false');
  const sticker = sceneView()?.stickers?.find((entry) => entry.id === selectedStickerId);
  const stickerLayer = sticker && sceneView()?.layers.find((entry) => entry.id === sticker.layerId);
  const stickerRendered = sticker && renderedStickers.get(sticker.id);
  const marker = sceneView()?.noteMarkers?.find((entry) => entry.id === selectedMarkerId);
  const markerLayer = marker && sceneView()?.layers.find((entry) => entry.id === marker.layerId);
  const markerRendered = marker && renderedMarkers.get(marker.id);
  const token = sceneView()?.boardTokens?.find((entry) => entry.id === selectedTokenId);
  const tokenLayer = token && sceneView()?.layers.find((entry) => entry.id === token.layerId);
  const tokenRendered = token && renderedTokens.get(token.id);
  const shape = sceneView()?.shapes?.find((entry) => entry.id === selectedShapeId);
  const shapeLayer = shape && sceneView()?.layers.find((entry) => entry.id === shape.layerId);
  const shapeRendered = shape && renderedShapes.get(shape.id);
  const canEditToken = !!token && !!tokenLayer && !tokenLayer.locked
    && (identity?.role === 'gm'
      ? isLayerPickable('gm', tokenLayer.id, activeLayerId)
      : token.ownerId !== null && token.ownerId === identity?.participantId && tokenLayer.audience === 'all-players' && tokenLayer.visible);
  const canEditSticker = !!sticker && !!stickerLayer && !stickerLayer.locked && isLayerPickable(identity?.role, stickerLayer.id, activeLayerId) && (identity?.role === 'gm' || sticker.creatorId === identity?.participantId);
  objectTools.hidden = true;
  tokenTools.hidden = true;
  tokenTransformer?.nodes([]);
  shapeTools.hidden = true;
  shapeTransformer?.nodes([]);
  stickerTools.hidden = !sticker || !stickerRendered || !canEditSticker;
  const canResizeMarker = !!marker && !!markerRendered && !!markerLayer && !markerLayer.locked && isLayerPickable(identity?.role, markerLayer.id, activeLayerId) && identity?.role === 'gm';
  markerTools.hidden = !canResizeMarker;
  if (markerResizeMode && !canResizeMarker) { markerResizeMode = false; markerResizeOriginal = undefined; }
  select<HTMLElement>('#lock-indicator').hidden = !(sticker && stickerLayer?.locked || marker && markerLayer?.locked || token && tokenLayer?.locked || shape && shapeLayer?.locked);
  const markerResizeButton = select<HTMLButtonElement>('#marker-resize');
  markerResizeButton.disabled = !canResizeMarker;
  markerResizeButton.classList.toggle('active', markerResizeMode);
  markerResizeButton.setAttribute('aria-pressed', String(markerResizeMode));
  if (shape && shapeRendered) {
    transformer?.nodes([]); cropTransformer?.nodes([]); markerTransformer?.nodes([]); tokenTransformer?.nodes([]);
    const editable = identity?.role === 'gm' && !!shapeLayer && !shapeLayer.locked && isLayerPickable(identity.role, shapeLayer.id, activeLayerId);
    shapeTransformer?.nodes(editable ? [shapeRendered.group] : []);
    if (shapeTransformer) {
      shapeTransformer.keepRatio(shape.type === 'square' || shape.type === 'circle');
      shapeTransformer.enabledAnchors(shape.type === 'square' || shape.type === 'circle'
        ? ['top-left', 'top-right', 'bottom-left', 'bottom-right']
        : ['top-left', 'top-center', 'top-right', 'middle-left', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right']);
    }
    shapeTools.hidden = !editable;
    select<HTMLElement>('#shape-selection-name').textContent = SHAPE_LABELS[shape.type];
    return;
  }
  if (token && tokenRendered) {
    transformer?.nodes([]); cropTransformer?.nodes([]); markerTransformer?.nodes([]);
    tokenTransformer?.nodes(identity?.role === 'gm' && canEditToken ? [tokenRendered.group] : []);
    const statusAvailable = roomState?.system.fixed === true
      && roomState.system.id === 'bleach-wtm'
      && roomState.system.version === '1.3.0';
    tokenTools.hidden = !statusAvailable && !canEditToken;
    select<HTMLElement>('#token-selection-name').textContent = token.name || 'Токен';
    tokenStatusToggle.hidden = !statusAvailable;
    const tokenSheet = token.sheetId ? roomState?.sheets.find((sheet) => sheet.id === token.sheetId) : undefined;
    select<HTMLButtonElement>('#token-change-image').hidden = !canEditToken
      || !tokenSheet
      || !sheetUsesGallery(tokenSheet)
      || !systemHost.instance?.openTokenImagePicker;
    select<HTMLButtonElement>('#token-remove').hidden = identity?.role !== 'gm'
      && (token.ownerId === null || token.ownerId !== identity?.participantId);
    select<HTMLButtonElement>('#token-duplicate').hidden = !canEditToken;
    return;
  }
  if (sticker && stickerRendered) {
    markerTransformer?.nodes([]);
    transformer?.nodes(canEditSticker ? [stickerRendered.group] : []); cropTransformer?.nodes([]);
    select<HTMLSelectElement>('#sticker-bg').value = sticker.bgColor; select<HTMLSelectElement>('#sticker-text-color').value = sticker.textColor;
    select<HTMLSelectElement>('#sticker-font-size').value = String(sticker.fontSize);
    select<HTMLSelectElement>('#sticker-font-family').value = sticker.fontFamily || 'default';
    return;
  }
  if (marker && markerRendered) {
    transformer?.nodes([]); cropTransformer?.nodes([]);
    if (markerTransformer) {
      markerTransformer.keepRatio(marker.type === 'image');
      markerTransformer.enabledAnchors(marker.type === 'image'
        ? ['top-left', 'top-right', 'bottom-left', 'bottom-right']
        : ['top-left', 'top-center', 'top-right', 'middle-left', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right']);
      markerTransformer.nodes(markerResizeMode && canResizeMarker ? [markerRendered.group] : []);
    }
    return;
  }
  markerTransformer?.nodes([]);
  const item = sceneView()?.objects.find((object) => object.id === selectedObjectId);
  const layer = item && sceneView()?.layers.find((entry) => entry.id === item.layerId);
  const rendered = item && renderedObjects.get(item.id);
  objectTools.hidden = !item || !layer || !rendered || identity?.role !== 'gm' || !isLayerPickable(identity?.role, layer.id, activeLayerId);
  if (!item || !layer || !rendered) {
    select<HTMLElement>('#lock-indicator').hidden = true;
    transformer?.nodes([]);
    cropTransformer?.nodes([]);
    return;
  }
  select<HTMLElement>('#selection-name').textContent = roomState?.assets?.find((asset) => asset.id === item.assetId)?.originalName || 'Изображение';
  rendered.border.strokeEnabled(true);
  select<HTMLElement>('#lock-indicator').hidden = !layer.locked;
  if (identity?.role === 'gm' && !layer.locked && !item.freeStretch && !cropMode) {
    const asset = roomState?.assets?.find((entry) => entry.id === item.assetId);
    if (asset) {
      const naturalHeight = Math.max(1, Math.round(item.width / (asset.width / asset.height)));
      if (Math.abs(naturalHeight - item.height) > 1) {
        item.height = naturalHeight;
        drawObjects();
        void runCommand('object:update', { id: item.id, changes: { height: naturalHeight } });
        return;
      }
    }
  }
  selectedLayer.replaceChildren(...(sceneView()?.layers || []).map((entry) => {
    const option = document.createElement('option'); option.value = entry.id; option.textContent = entry.name; option.disabled = entry.locked && entry.id !== item.layerId; return option;
  }));
  selectedLayer.value = item.layerId;
  allowPlayerMoveControl.checked = item.allowPlayerMove;
  stretchControl.checked = item.freeStretch;
  const isGm = identity?.role === 'gm';
  const editable = isGm && !layer.locked && isLayerPickable(identity?.role, layer.id, activeLayerId);
  transformer?.nodes(editable && !cropMode ? [rendered.group] : []);
  cropTransformer?.nodes(editable && cropMode ? [rendered.border] : []);
  if (transformer) {
    transformer.keepRatio(!item.freeStretch);
    transformer.enabledAnchors(item.freeStretch
      ? ['top-left', 'top-center', 'top-right', 'middle-left', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right']
      : ['top-left', 'top-right', 'bottom-left', 'bottom-right']);
  }
  select<HTMLButtonElement>('#crop-toggle').classList.toggle('active', cropMode);
  select<HTMLButtonElement>('#crop-toggle').textContent = cropMode ? 'Редактирование обрезки' : 'Обрезать';
  select<HTMLButtonElement>('#crop-reset').hidden = !item.crop || cropMode;
  select<HTMLButtonElement>('#crop-cancel').hidden = !cropMode;
  select<HTMLButtonElement>('#crop-confirm').hidden = !cropMode;
  for (const element of objectTools.querySelectorAll<HTMLElement>('.gm-only')) element.hidden = !isGm;
  for (const button of objectTools.querySelectorAll<HTMLButtonElement>('button')) {
    if (cropMode) { button.disabled = button.id !== 'crop-confirm' && button.id !== 'crop-cancel'; continue; }
    if (button.id === 'crop-toggle') { button.disabled = !editable; continue; }
    if (button.id === 'crop-cancel') continue;
    if (button.id === 'crop-reset') button.disabled = !editable || !item.crop;
    else button.disabled = identity?.role === 'gm' ? !editable : button.id !== 'crop-toggle';
  }
  allowPlayerMoveControl.disabled = !editable || cropMode;
  stretchControl.disabled = !editable || cropMode;
  selectedLayer.disabled = !editable || cropMode;
}

function confirmCrop() {
  if (!roomState || !selectedObjectId || identity?.role !== 'gm') return;
  const item = sceneView()?.objects.find((object) => object.id === selectedObjectId);
  const layer = item && sceneView()?.layers.find((entry) => entry.id === item.layerId);
  const rendered = renderedObjects.get(selectedObjectId);
  if (!item || !layer || layer.locked || !rendered) return;
  const box = cropBox(rendered.border, item.width, item.height);
  if (box.width < 8 || box.height < 8) { showCanvasMessage('Область обрезки слишком мала.', true); return; }
  const next: CropRect = displayRectToCrop(box, item.width, item.height, item.flipX, item.flipY);
  cropMode = false;
  item.crop = next;
  cropTransformer?.nodes([]);
  drawObjects();
  void runCommand('object:update', { id: item.id, changes: { crop: next } });
}

interface PanelPreference { version: 1; open: boolean; collapsed: boolean; x: number | null; y: number | null }

function uiStorageKey(participantId: string, panel: 'dice-tools' | 'dice-history' | 'initiative' | 'layers' | 'theme'): string {
  return `tabletop:ui:v1:${roomStorageScope()}:${participantId}:${panel}`;
}

function readPanelPreference(participantId: string, panel: 'dice-tools' | 'dice-history' | 'initiative'): PanelPreference | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(uiStorageKey(participantId, panel)) || 'null') as Partial<PanelPreference> | null;
    if (!value || value.version !== 1 || typeof value.open !== 'boolean') return undefined;
    if (value.collapsed !== undefined && typeof value.collapsed !== 'boolean') return undefined;
    if ((value.x !== null && (typeof value.x !== 'number' || !Number.isFinite(value.x))) ||
        (value.y !== null && (typeof value.y !== 'number' || !Number.isFinite(value.y)))) return undefined;
    return { version: 1, open: value.open, collapsed: value.collapsed === true, x: value.x ?? null, y: value.y ?? null };
  } catch { return undefined; }
}

function measureFloatingPanel(panel: HTMLElement): DOMRect {
  const wasHidden = panel.hidden;
  const oldVisibility = panel.style.visibility;
  panel.hidden = false;
  panel.style.visibility = 'hidden';
  const rect = panel.getBoundingClientRect();
  panel.hidden = wasHidden;
  panel.style.visibility = oldVisibility;
  return rect;
}

function clampFloatingPanel(panel: HTMLElement): void {
  const rect = measureFloatingPanel(panel);
  const width = rect.width || Math.min(350, Math.max(0, window.innerWidth - 24));
  const height = rect.height || Math.min(420, Math.max(0, window.innerHeight - 24));
  const currentX = Number.parseFloat(panel.style.left);
  const currentY = Number.parseFloat(panel.style.top);
  const x = Number.isFinite(currentX) ? currentX : 16;
  const y = Number.isFinite(currentY) ? currentY : Math.max(16, window.innerHeight - height - 16);
  const position = clampFloatingPosition(x, y, width, height, window.innerWidth, window.innerHeight);
  panel.style.left = `${position.x}px`;
  panel.style.top = `${position.y}px`;
  panel.style.right = 'auto';
  panel.style.bottom = 'auto';
}

function saveFloatingPanel(panel: HTMLElement, participantId: string, key: 'dice-tools' | 'dice-history' | 'initiative'): void {
  const rect = panel.getBoundingClientRect();
  const storedX = Number.parseFloat(panel.style.left);
  const storedY = Number.parseFloat(panel.style.top);
  const preference: PanelPreference = {
    version: 1, open: !panel.hidden,
    collapsed: panel.classList.contains('is-collapsed'),
    x: panel.hidden && Number.isFinite(storedX) ? storedX : rect.left,
    y: panel.hidden && Number.isFinite(storedY) ? storedY : rect.top,
  };
  try { localStorage.setItem(uiStorageKey(participantId, key), JSON.stringify(preference)); } catch { /* Local UI preferences are optional. */ }
}

function floatingPanelToggleId(key: 'dice-tools' | 'dice-history' | 'initiative'): string {
  if (key === 'dice-tools') return '#dice-tools-toggle';
  if (key === 'dice-history') return '#dice-history-toggle';
  return '#initiative-toggle';
}

/**
 * Game panels are the independent play surfaces. They always sit above an open
 * sheet, regardless of which one was raised last.
 */
function isGameFloatingPanel(panel: HTMLElement): boolean {
  return panel === diceToolsPanel
    || panel === diceHistoryPanel
    || panel === initiativePanel
    || panel === drawingPanel
    || panel === sheetRollPanel;
}

/**
 * The shared layer manager assigns each activated panel the next z-index in its
 * own band. Both bands live inside the same floating layer, and side navigation
 * panels stay below that layer in CSS.
 */
function raiseFloatingPanel(panel: HTMLElement): void {
  panel.style.zIndex = String(isGameFloatingPanel(panel) ? ++gamePanelZ : ++sheetPanelZ);
  // Compact token sheets are sidebars rather than regular floating windows.
  // Keep all open dice panels above them whenever one of those sheets is raised.
  if (panel === sheetPanel && sheetPanelCompact) raiseVisibleDicePanels();
}

/**
 * The compact character sheet is a fixed sidebar that deliberately does not
 * participate in pointer drag raising. Opening it would otherwise cover the
 * already visible dice panels, so every visible panel gets a fresh layer right
 * after the sheet. Regular modal dialogs live in the top layer and stay above.
 */
function raiseVisibleDicePanels(): void {
  for (const panel of [diceToolsPanel, diceHistoryPanel, initiativePanel]) {
    if (panel.hidden) continue;
    raiseFloatingPanel(panel);
  }
}

function setFloatingPanelCollapsed(
  panel: HTMLElement,
  key: 'dice-tools' | 'dice-history' | 'initiative',
  collapsed: boolean,
  persist = true,
): void {
  panel.classList.toggle('is-collapsed', collapsed);
  // Re-expanding must come back above a compact sheet, so the panel raises
  // itself exactly like opening it does.
  if (!collapsed && !panel.hidden) raiseFloatingPanel(panel);
  const button = select<HTMLButtonElement>(`#${key}-collapse`);
  button.textContent = collapsed ? '▸' : '–';
  button.title = collapsed ? 'Развернуть панель' : 'Свернуть панель';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-expanded', String(!collapsed));
  if (!persist) return;
  // Keep the compact strip on screen; the stored left/top position is kept.
  clampFloatingPanel(panel);
  if (identity?.participantId) saveFloatingPanel(panel, identity.participantId, key);
}

function setFloatingPanelOpen(panel: HTMLElement, key: 'dice-tools' | 'dice-history' | 'initiative', open: boolean, persist = true): void {
  panel.hidden = !open;
  select<HTMLButtonElement>(floatingPanelToggleId(key)).setAttribute('aria-expanded', String(open));
  if (open) {
    raiseFloatingPanel(panel);
    clampFloatingPanel(panel);
  }
  if (persist && identity?.participantId) saveFloatingPanel(panel, identity.participantId, key);
  if (key === 'dice-history' && open) { unseenDiceRolls = 0; updateDiceBadge(); }
}

function resetFloatingPanelPosition(panel: HTMLElement, key: 'dice-tools' | 'dice-history' | 'initiative', side: 'left' | 'right'): void {
  const rect = measureFloatingPanel(panel);
  const width = rect.width || Math.min(350, Math.max(0, window.innerWidth - 24));
  const height = rect.height || Math.min(420, Math.max(0, window.innerHeight - 24));
  panel.style.left = `${side === 'left' ? 16 : window.innerWidth - width - 16}px`;
  panel.style.top = `${window.innerHeight - height - 16}px`;
  panel.style.right = 'auto'; panel.style.bottom = 'auto';
  clampFloatingPanel(panel);
  if (identity?.participantId) saveFloatingPanel(panel, identity.participantId, key);
}

function restoreFloatingPanel(panel: HTMLElement, key: 'dice-tools' | 'dice-history' | 'initiative', side: 'left' | 'right', participantId: string, defaultTop?: number): void {
  const preference = readPanelPreference(participantId, key);
  setFloatingPanelCollapsed(panel, key, preference?.collapsed ?? false, false);
  const oldVisibility = panel.style.visibility;
  panel.hidden = false;
  panel.style.visibility = 'hidden';
  const rect = panel.getBoundingClientRect();
  const width = rect.width || Math.min(350, Math.max(0, window.innerWidth - 24));
  const height = rect.height || Math.min(420, Math.max(0, window.innerHeight - 24));
  const x = preference?.x ?? (side === 'left' ? 16 : window.innerWidth - width - 16);
  const y = preference?.y ?? (defaultTop ?? (window.innerHeight - height - 16));
  panel.style.left = `${x}px`;
  panel.style.top = `${y}px`;
  panel.style.right = 'auto';
  panel.style.bottom = 'auto';
  panel.style.visibility = oldVisibility;
  panel.hidden = !preference?.open;
  select<HTMLButtonElement>(floatingPanelToggleId(key)).setAttribute('aria-expanded', String(!panel.hidden));
  if (!panel.hidden) raiseFloatingPanel(panel);
  clampFloatingPanel(panel);
}

/**
 * The compact token sheet has a fixed sidebar position, so it must not
 * overwrite the stored position of the regular catalog panel. A compact close
 * still persists `open: false`, keeping the previous coordinates intact.
 */
function saveSheetPanelPreference(preservePosition = false): void {
  if (!identity) return;
  if (sheetPanelCompact && !preservePosition) return;
  const rect = sheetPanel.getBoundingClientRect();
  const storedX = Number.parseFloat(sheetPanel.style.left);
  const storedY = Number.parseFloat(sheetPanel.style.top);
  const previous = preservePosition
    ? readSheetPanelPreference(localStorage, roomStorageScope(), identity.participantId)
    : undefined;
  const preference: SheetPanelPreference = {
    version: 1,
    open: !sheetPanel.hidden,
    collapsed: sheetPanel.classList.contains('is-collapsed'),
    x: previous ? previous.x : (Number.isFinite(storedX) ? storedX : rect.left),
    y: previous ? previous.y : (Number.isFinite(storedY) ? storedY : rect.top),
    sheetId: openSheetId ?? null,
  };
  writeSheetPanelPreference(localStorage, roomStorageScope(), identity.participantId, preference);
}

function setSheetCollapsed(collapsed: boolean, persist = true): void {
  const cocPlayer = sheetPanel.classList.contains('is-coc-player-sheet');
  sheetPanel.classList.toggle('is-collapsed', collapsed);
  // On the left-hand CoC rail the arrows point towards the edge and back.
  sheetCollapse.textContent = cocPlayer ? (collapsed ? '›' : '‹') : collapsed ? '▸' : '–';
  sheetCollapse.title = collapsed ? 'Развернуть лист' : 'Свернуть лист';
  sheetCollapse.setAttribute('aria-label', sheetCollapse.title);
  sheetCollapse.setAttribute('aria-expanded', String(!collapsed));
  if (collapsed) closeSheetRollPanel();
  // The compact sidebar keeps its fixed viewport geometry; only the regular
  // floating panel is clamped to its stored position.
  if (!sheetPanelCompact) clampFloatingPanel(sheetPanel);
  if (persist) saveSheetPanelPreference();
}

function restoreSheetPanelPreference(participantId: string): void {
  const preference = readSheetPanelPreference(localStorage, roomStorageScope(), participantId);
  const oldVisibility = sheetPanel.style.visibility;
  sheetPanel.hidden = false;
  sheetPanel.style.visibility = 'hidden';
  const rect = sheetPanel.getBoundingClientRect();
  const width = rect.width || Math.min(470, Math.max(0, window.innerWidth - 24));
  const height = rect.height || Math.min(700, Math.max(0, window.innerHeight - 24));
  const x = preference?.x ?? Math.max(16, window.innerWidth - width - 20);
  const y = preference?.y ?? Math.min(84, Math.max(16, window.innerHeight - height - 16));
  sheetPanel.style.left = `${x}px`;
  sheetPanel.style.top = `${y}px`;
  sheetPanel.style.right = 'auto';
  sheetPanel.style.bottom = 'auto';
  sheetPanel.style.visibility = oldVisibility;
  sheetPanel.hidden = true;
  setSheetCollapsed(preference?.collapsed ?? false, false);
  pendingSheetRestoreId = preference?.open && preference.sheetId ? preference.sheetId : undefined;
}

function defaultSheetRollPosition(): { x: number; y: number; width: number; height: number } {
  const anchor = sheetPanel.hidden ? undefined : sheetPanel.getBoundingClientRect();
  const rect = measureFloatingPanel(sheetRollPanel);
  const width = rect.width || Math.min(330, Math.max(0, window.innerWidth - 24));
  const height = rect.height || Math.min(420, Math.max(0, window.innerHeight - 24));
  let x = anchor ? anchor.right + 10 : window.innerWidth - width - 20;
  if (anchor && x + width > window.innerWidth - 8) x = anchor.left - width - 10;
  const y = anchor ? anchor.top + 12 : Math.max(16, (window.innerHeight - height) / 2);
  return { ...clampFloatingPosition(x, y, width, height, window.innerWidth, window.innerHeight), width, height };
}

function saveSheetRollPanelPreference(): void {
  if (!identity) return;
  const rect = sheetRollPanel.getBoundingClientRect();
  const storedX = Number.parseFloat(sheetRollPanel.style.left);
  const storedY = Number.parseFloat(sheetRollPanel.style.top);
  writeSheetRollPanelPreference(localStorage, roomStorageScope(), identity.participantId,
    Number.isFinite(storedX) ? storedX : rect.left,
    Number.isFinite(storedY) ? storedY : rect.top);
}

function positionSheetRollPanel(useStoredPosition = true): void {
  const stored = useStoredPosition && identity
    ? readSheetRollPanelPreference(localStorage, roomStorageScope(), identity.participantId)
    : undefined;
  const fallback = defaultSheetRollPosition();
  const position = stored
    ? clampFloatingPosition(stored.x, stored.y, fallback.width, fallback.height, window.innerWidth, window.innerHeight)
    : fallback;
  sheetRollPanel.style.left = `${position.x}px`;
  sheetRollPanel.style.top = `${position.y}px`;
  sheetRollPanel.style.right = 'auto';
  sheetRollPanel.style.bottom = 'auto';
}

function resetSheetRollPanelPosition(): void {
  if (identity) writeSheetRollPanelPreference(localStorage, roomStorageScope(), identity.participantId, null, null);
  positionSheetRollPanel(false);
  raiseSheetRollPanel();
}

function raiseSheetRollPanel(): void {
  if (sheetRollPanel.hidden) return;
  // Raising the roll dialog also brings its owner sheet forward. In compact
  // mode that sheet is a mini panel, so restore the shared panel order before
  // placing the roll dialog on top. The roll window belongs to the game band,
  // so it always ranks above the sheet band.
  if (sheetPanelCompact && !sheetPanel.hidden) {
    raiseFloatingPanel(sheetPanel);
  }
  raiseFloatingPanel(sheetRollPanel);
}

function openSheetRollPanel(characteristicName: string): void {
  sheetRollName.textContent = characteristicName;
  const sheet = openSheetId ? (roomState?.sheets || []).find((entry) => entry.id === openSheetId) : undefined;
  sheetRollPanel.classList.toggle('nechronica-theme', sheet?.systemId === 'nechronica');
  // A system check carries its own difficulty, so let the mounted module
  // refresh its controls (name, locked difficulty, submit payload) before the
  // controls are moved into the shared window.
  if (pendingRollContext?.check) systemHost.renderRollControls();
  const controls = systemRollControlsHome.firstElementChild ?? sheetRollControls.firstElementChild;
  if (controls && controls.parentElement !== sheetRollControls) sheetRollControls.append(controls);
  sheetRollPanel.hidden = false;
  positionSheetRollPanel();
  raiseSheetRollPanel();
}

function closeSheetRollPanel(): void {
  if (!sheetRollPanel.hidden) sheetRollPanel.hidden = true;
  sheetRollPanel.classList.remove('nechronica-theme');
  const controls = sheetRollControls.firstElementChild;
  if (controls && controls.parentElement !== systemRollControlsHome) systemRollControlsHome.append(controls);
  const hadCheck = Boolean(pendingRollContext?.check);
  pendingRollContext = undefined;
  // Leaving a sheet check restores the module's manual d100 controls.
  if (hadCheck) systemHost.renderRollControls();
}

function isNechronicaRollToolsAvailable(): boolean {
  return roomState?.system.fixed === true
    && roomState.system.id === 'nechronica'
    && roomState.system.version === '1.3.0';
}

function updateRollToolsShortcuts(): void {
  const available = isNechronicaRollToolsAvailable();
  sheetsRollTools.hidden = !available;
  tokensRollTools.hidden = !(available && identity?.role === 'gm');
}

function openSystemRollTools(actorId?: string | null): void {
  if (!isNechronicaRollToolsAvailable()) return;
  closeSheetRollPanel();
  systemRollControlsHome.hidden = false;
  // The context belongs to this opening only. General entry points pass no
  // actor, so a previous NPC opening can never leak into the next roll menu.
  systemHost.setRollActorContext(typeof actorId === 'string' && actorId ? actorId : null);
  systemHost.renderRollControls();
  setFloatingPanelOpen(diceToolsPanel, 'dice-tools', true);
}

function makeRollToolsButton(actorId?: string | null, label = 'Броски'): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'sheet-catalog-action nechronica-roll-tools-trigger';
  button.textContent = label;
  button.title = 'Открыть меню бросков Nechronica';
  button.setAttribute('aria-label', button.title);
  button.addEventListener('click', () => openSystemRollTools(actorId));
  return button;
}

let activeAttackTrigger: HTMLElement | undefined;

function hideAttackTooltip(): void {
  if (!nechronicaAttackTooltip.hidden) nechronicaAttackTooltip.hidden = true;
  if (activeAttackTrigger) activeAttackTrigger.removeAttribute('aria-expanded');
  activeAttackTrigger = undefined;
}

function fillAttackTooltip(total: number, attack: NechronicaAttackResult): void {
  const head = document.createElement('div');
  head.className = 'nechronica-attack-tooltip-head';
  const title = document.createElement('strong');
  title.textContent = 'Атака d10';
  const outcome = document.createElement('span');
  outcome.textContent = `Итог ${total} · ${attack.degree}`;
  head.append(title, outcome);
  const rows = document.createElement('div');
  rows.className = 'nechronica-attack-tooltip-rows';
  for (const row of NECHRONICA_ATTACK_TABLE) {
    const item = document.createElement('div');
    item.className = 'nechronica-attack-tooltip-row';
    item.classList.toggle('is-current', row.key === attack.rowKey);
    if (row.key === attack.rowKey) item.setAttribute('aria-current', 'true');
    const range = document.createElement('span');
    range.className = 'nechronica-attack-tooltip-range';
    range.textContent = row.range;
    const copy = document.createElement('span');
    copy.className = 'nechronica-attack-tooltip-copy';
    const degree = document.createElement('strong');
    degree.textContent = row.degree;
    const detail = document.createElement('span');
    detail.textContent = row.detail;
    copy.append(degree, detail);
    item.append(range, copy);
    rows.append(item);
  }
  nechronicaAttackTooltip.replaceChildren(head, rows);
}

function positionAttackTooltip(trigger: HTMLElement): void {
  const anchor = trigger.getBoundingClientRect();
  const box = nechronicaAttackTooltip.getBoundingClientRect();
  const gap = 8;
  const margin = 10;
  const width = box.width || Math.min(340, Math.max(0, window.innerWidth - margin * 2));
  const height = box.height || 180;
  const left = Math.min(Math.max(anchor.left, margin), Math.max(margin, window.innerWidth - width - margin));
  let top = anchor.bottom + gap;
  let side: 'top' | 'bottom' = 'bottom';
  if (top + height > window.innerHeight - margin) {
    const above = anchor.top - gap - height;
    if (above >= margin) { top = above; side = 'top'; }
    else top = Math.max(margin, window.innerHeight - height - margin);
  }
  nechronicaAttackTooltip.dataset.side = side;
  nechronicaAttackTooltip.style.left = `${left}px`;
  nechronicaAttackTooltip.style.top = `${top}px`;
}

function showAttackTooltip(trigger: HTMLElement, total: number, attack: NechronicaAttackResult): void {
  if (activeAttackTrigger && activeAttackTrigger !== trigger) activeAttackTrigger.removeAttribute('aria-expanded');
  activeAttackTrigger = trigger;
  fillAttackTooltip(total, attack);
  nechronicaAttackTooltip.hidden = false;
  positionAttackTooltip(trigger);
  trigger.setAttribute('aria-expanded', 'true');
}

function attachAttackTooltip(trigger: HTMLElement, total: number, attack: NechronicaAttackResult): void {
  trigger.setAttribute('aria-describedby', 'nechronica-attack-tooltip');
  trigger.setAttribute('aria-expanded', 'false');
  const show = () => showAttackTooltip(trigger, total, attack);
  trigger.addEventListener('pointerenter', show);
  trigger.addEventListener('pointerleave', (event) => {
    if (event.pointerType === 'touch') return;
    if (document.activeElement !== trigger) hideAttackTooltip();
  });
  trigger.addEventListener('focus', show);
  trigger.addEventListener('blur', () => { if (activeAttackTrigger === trigger) hideAttackTooltip(); });
  trigger.addEventListener('click', (event) => {
    event.stopPropagation();
    show();
  });
  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hideAttackTooltip();
    else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      show();
    }
  });
}

function saveLayerPanelPreference(collapsed: boolean): void {
  if (!identity || identity.role !== 'gm') return;
  try { localStorage.setItem(uiStorageKey(identity.participantId, 'layers'), JSON.stringify({ version: 1, collapsed })); } catch { /* Local UI preferences are optional. */ }
}

function setLayersCollapsed(collapsed: boolean, persist = true): void {
  layersPanel.classList.toggle('is-collapsed', collapsed);
  layersPanel.inert = collapsed;
  layersExpandButton.hidden = !collapsed;
  select<HTMLButtonElement>('#layers-collapse').setAttribute('aria-expanded', String(!collapsed));
  if (persist) saveLayerPanelPreference(collapsed);
}

function setupParticipantUi(participantId: string): void {
  if (!participantId || uiPreferencesParticipantId === participantId) return;
  uiPreferencesParticipantId = participantId;
  setupTheme(participantId);
  knownDiceRollIds = undefined;
  unseenDiceRolls = 0;
  restoreFloatingPanel(diceToolsPanel, 'dice-tools', 'left', participantId);
  restoreFloatingPanel(diceHistoryPanel, 'dice-history', 'right', participantId);
  restoreFloatingPanel(initiativePanel, 'initiative', 'right', participantId, 84);
  restoreSheetPanelPreference(participantId);
  updateDiceBadge();
  if (identity?.role === 'gm') {
    let collapsed = false;
    try {
      const stored = JSON.parse(localStorage.getItem(uiStorageKey(participantId, 'layers')) || 'null') as { version?: unknown; collapsed?: unknown } | null;
      if (stored?.version === 1 && typeof stored.collapsed === 'boolean') collapsed = stored.collapsed;
    } catch { /* Invalid preferences fall back to the expanded panel. */ }
    setLayersCollapsed(collapsed, false);
  }
}

function makeFloatingPanelDraggable(panel: HTMLElement, key: 'dice-tools' | 'dice-history' | 'initiative' | 'sheet' | 'sheet-roll' | 'sheet-settings' | 'drawing' | 'soundboard'): void {
  const bringToFront = () => {
    // The compact token sheet is a fixed sidebar, not a floating window.
    if (panel.classList.contains('is-compact-sheet')) return;
    raiseFloatingPanel(panel);
    if (key === 'sheet' || key === 'sheet-roll') raiseSheetRollPanel();
  };
  panel.addEventListener('pointerdown', bringToFront);
  if (!panel.querySelector('[data-panel-resize-handle]')) {
    const resizeHandle = document.createElement('div');
    resizeHandle.className = 'floating-panel-resize-handle';
    resizeHandle.dataset.panelResizeHandle = 'true';
    resizeHandle.title = 'Изменить высоту окна';
    resizeHandle.setAttribute('aria-hidden', 'true');
    resizeHandle.addEventListener('pointerdown', (event) => {
      if (panel.classList.contains('is-compact-sheet') || panel.classList.contains('is-collapsed')) return;
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      bringToFront();
      const initial = panel.getBoundingClientRect();
      const startY = event.clientY;
      const minHeight = 180;
      const maxHeight = Math.max(220, window.innerHeight - initial.top - 12);
      resizeHandle.setPointerCapture(event.pointerId);
      const move = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== event.pointerId) return;
        const nextHeight = Math.max(minHeight, Math.min(maxHeight, Math.round(initial.height + moveEvent.clientY - startY)));
        panel.style.height = `${nextHeight}px`;
        panel.style.maxHeight = `${nextHeight}px`;
      };
      const finish = (finishEvent: PointerEvent) => {
        if (finishEvent.pointerId !== event.pointerId) return;
        resizeHandle.removeEventListener('pointermove', move);
        resizeHandle.removeEventListener('pointerup', finish);
        resizeHandle.removeEventListener('pointercancel', finish);
        if (resizeHandle.hasPointerCapture(event.pointerId)) resizeHandle.releasePointerCapture(event.pointerId);
      };
      resizeHandle.addEventListener('pointermove', move);
      resizeHandle.addEventListener('pointerup', finish);
      resizeHandle.addEventListener('pointercancel', finish);
    });
    panel.append(resizeHandle);
  }
  const handle = panel.querySelector<HTMLElement>('[data-panel-drag-handle]');
  if (!handle) return;
  handle.addEventListener('pointerdown', (event) => {
    if (panel.classList.contains('is-compact-sheet')) return;
    if (event.button !== 0 || (event.target instanceof Element && event.target.closest('button, input, select, textarea, a, [role="button"]'))) return;
    event.preventDefault();
    event.stopPropagation();
    bringToFront();
    clampFloatingPanel(panel);
    const initial = panel.getBoundingClientRect();
    const pointerX = event.clientX;
    const pointerY = event.clientY;
    handle.setPointerCapture(event.pointerId);
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== event.pointerId) return;
      panel.style.left = `${initial.left + moveEvent.clientX - pointerX}px`;
      panel.style.top = `${initial.top + moveEvent.clientY - pointerY}px`;
      clampFloatingPanel(panel);
    };
    const finish = (finishEvent: PointerEvent) => {
      if (finishEvent.pointerId !== event.pointerId) return;
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', finish);
      handle.removeEventListener('pointercancel', finish);
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
      if (key === 'sheet') saveSheetPanelPreference();
      else if (key === 'sheet-roll') saveSheetRollPanelPreference();
      else if (key === 'sheet-settings') { /* The settings window keeps its position for this open session only. */ }
      else if (identity?.participantId && key !== 'drawing' && key !== 'soundboard') saveFloatingPanel(panel, identity.participantId, key);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
  });
}

function updateBoard(state: RoomMessage) {
  if (identity) setupParticipantUi(identity.participantId);
  const previousIds = knownDiceRollIds;
  const nextIds = new Set((state.diceRolls || []).map((roll) => roll.id));
  if (previousIds) {
    const added = [...nextIds].filter((id) => !previousIds.has(id)).length;
    if (added && diceHistoryPanel.hidden) { unseenDiceRolls += added; updateDiceBadge(); }
  }
  knownDiceRollIds = nextIds;
  roomState = state;
  if (typeof state.pov === 'boolean' && identity?.role === 'gm') playerPov = state.pov;
  if (identity?.role === 'player' && sheetPanelCompact && sheetPanel.classList.contains('is-token-sheet')
    && openSheetId && !state.sheets.some((sheet) => sheet.id === openSheetId)) {
    openSheetId = undefined;
    sheetPresentationMode = 'standard';
    sheetPanel.hidden = true;
    sheetPanel.classList.remove('is-token-sheet');
  }
  if (identity?.role === 'player' && openSheetOverride?.kind === 'token'
    && !state.tokens?.some((token) => token.sheetId === openSheetOverride?.id)) {
    openSheetOverride = undefined;
    openSheetId = undefined;
    sheetPresentationMode = 'standard';
    sheetPanel.hidden = true;
    systemRollControlsHome.hidden = false;
    sheetPanel.classList.remove('is-token-viewer', 'is-token-viewer-player');
  }
  applySystemTheme();
  void syncSystemModule();
  // The battle map is a system capability; never keep a local preview without it.
  if (!state.system.capabilities.battleMap) viewingBattle = false;
  // If another GM session activated the battle map, the local preview is no longer needed.
  if (state.activeScene === 'battle') viewingBattle = false;
  const view = sceneView();
  applyBoardBackground(view?.background);
  applySceneView();
  if (pendingFocusLink) {
    const link = pendingFocusLink;
    pendingFocusLink = undefined;
    openSheetFocusLink(link.sheetId, link.collection, link.itemId);
  } else if (pendingSheetRestoreId) {
    const restoreId = pendingSheetRestoreId;
    pendingSheetRestoreId = undefined;
    // CoC players open their sheet only through the dedicated sidebar button,
    // so a stale floating-panel preference must never recreate it as a window.
    if (!isCocPlayer()) {
      const sheet = state.sheets.find((entry) => entry.id === restoreId);
      if (sheet) openSheet(sheet, sheet.kind === 'token');
    }
  }
  if (identity) {
    if (!view?.layers.some((layer) => layer.id === activeLayerId)) {
      const preferred = localStorage.getItem(activeLayerStorageKey());
      activeLayerId = view?.layers.some((layer) => layer.id === preferred) ? preferred! : view?.layers.at(-1)?.id;
    }
  }
  if (!view?.objects.some((item) => item.id === selectedObjectId)) selectedObjectId = undefined;
  if (!view?.stickers.some((item) => item.id === selectedStickerId)) selectedStickerId = undefined;
  if (!view?.noteMarkers.some((item) => item.id === selectedMarkerId)) selectedMarkerId = undefined;
  if (!view?.boardTokens.some((item) => item.id === selectedTokenId)) selectedTokenId = undefined;
  if (!view?.shapes.some((item) => item.id === selectedShapeId)) selectedShapeId = undefined;
  // A layer change (local switch or a server update) must not leave the GM editing an off-layer item.
  clearSelectionOutsideActiveLayer();
  select<HTMLButtonElement>('#sticker-create').hidden = false;
  refreshCreateToggle();
  updateTokenUi();
  renderSoundboard();
  updateSheetsCatalogButton();
  updateCocPlayerSheetControls();
  updateDrawingAvailability();
  scheduleTopbarLayout();
  updateBattleControls();
  syncPbtAHackControl();
  syncPlayerPovUi();
  renderLayers();
  renderAssets();
  renderDicePanel();
  renderInitiativePanel();
  renderSheetsCatalog();
  renderTokensLibrary();
  if (cocPlayerSidebarOpen && isCocPlayer()) syncCocPlayerSheetPanel();
  else if (openSheetId) renderSheetPanel();
  if (sheetGalleryDialog.open) renderSheetGallery();
  if (tokenDialog.open) {
    const linkedSheet = tokenDialogGallerySheet();
    if (linkedSheet) {
      selectedTokenAssetId = linkedSheet.portraitAssetId ?? linkedSheet.tokenAssetId ?? undefined;
      updateTokenDialogPreview();
    }
    syncTokenDialogFirearmReady();
  }
  if (openOwnSheetAfterCreate && identity) {
    const active = state.system;
    const ownSheet = state.sheets
      .filter((sheet) => sheet.kind !== 'token')
      .filter((sheet) => identity!.role === 'gm' ? !sheet.assignedPlayerId : sheet.assignedPlayerId === identity!.participantId)
      .filter((sheet) => active.id && active.version && sheet.systemId === active.id && sheet.systemVersion === active.version)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
    if (ownSheet) {
      openOwnSheetAfterCreate = false;
      openSheet(ownSheet);
    }
  }
  if (!notesPanel.hidden) renderNotesPanel();
  drawObjects();
}

function isNechronicaInitiativeSystem(): boolean {
  return roomState?.system.fixed === true
    && roomState.system.id === 'nechronica'
    && roomState.system.version === '1.3.0';
}

function initiativeAvailable(): boolean {
  return Boolean(identity
    && roomState?.system.fixed
    && (roomState.system.id === 'bleach-wtm' || roomState.system.id === 'coc-7th'
      || isNechronicaInitiativeSystem())
    && roomState.system.version);
}

function showInitiativeMessage(message: string, error = false): void {
  initiativeMessage.textContent = message;
  initiativeMessage.classList.toggle('error', error);
  if (initiativeMessageTimer !== undefined) window.clearTimeout(initiativeMessageTimer);
  initiativeMessageTimer = message
    ? window.setTimeout(() => {
      initiativeMessage.textContent = '';
      initiativeMessage.classList.remove('error');
      initiativeMessageTimer = undefined;
    }, 4500)
    : undefined;
}

async function runInitiativeCommand(type: string, data: Record<string, unknown> = {}): Promise<void> {
  if (!initiativeAvailable() || initiativeBusy) return;
  initiativeBusy = true;
  renderInitiativePanel();
  try {
    const result = await sendCommandWithResult(type, data);
    if (type === 'initiative:generate') {
      const count = result && typeof result === 'object' && Array.isArray((result as { entries?: unknown }).entries)
        ? (result as { entries: unknown[] }).entries.length : 0;
      showInitiativeMessage(`Инициатива сгенерирована · участников: ${count}.`);
    } else if (type === 'initiative:clear') {
      showInitiativeMessage('Инициатива очищена.');
    } else if (type === 'initiative:end-round') {
      const outcome = result as { round?: number; applied?: boolean; restored?: number } | undefined;
      const coc = roomState?.system.id === 'coc-7th';
      showInitiativeMessage(outcome?.applied === false
        ? 'Этот раунд уже был завершён.'
        : coc
          ? `Раунд ${outcome?.round ?? ''} завершён.`
          : `Раунд ${outcome?.round ?? ''}. Реяцу восстановлена: ${outcome?.restored ?? 0}.`);
    } else if (type === 'initiative:next-turn') {
      const outcome = result as { round?: number; applied?: boolean; wrapped?: boolean; currentName?: string | null } | undefined;
      if (outcome?.applied === false) {
        showInitiativeMessage('Ход уже был передан.');
      } else {
        const active = outcome?.currentName ? `Ход перешёл: ${outcome.currentName}.` : 'Ход передан.';
        showInitiativeMessage(outcome?.wrapped ? `${active} Начат раунд ${outcome.round ?? ''}.` : active);
      }
    } else if (type === 'initiative:set-current') {
      showInitiativeMessage('Текущий ход изменён.');
    } else if (type === 'initiative:set-destroyed') {
      showInitiativeMessage(data.destroyed === true ? 'Участник отмечен уничтоженным.' : 'Участник восстановлен.');
    }
  } catch (error) {
    showInitiativeMessage(error instanceof Error ? error.message : 'Ошибка сервера.', true);
  } finally {
    initiativeBusy = false;
    renderInitiativePanel();
  }
}

function moveInitiativeEntry(order: readonly string[], from: number, to: number): void {
  if (from === to || from < 0 || from >= order.length || to < 0 || to >= order.length) return;
  const next = [...order];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  void runInitiativeCommand('initiative:reorder', { order: next });
}

async function adjustInitiativeAp(sheetId: string, delta: -1 | 1): Promise<void> {
  if (!isNechronicaInitiativeSystem() || initiativeBusy) return;
  initiativeBusy = true;
  renderInitiativePanel();
  try {
    // A delta keeps concurrent sheet edits and rapid clicks additive instead
    // of overwriting a fresher AP value with a stale absolute snapshot.
    await sendCommandWithResult('sheet:nechronica:ap', { sheetId, currentApDelta: delta });
  } catch (error) {
    showInitiativeMessage(error instanceof Error ? error.message : 'Ошибка сервера.', true);
  } finally {
    initiativeBusy = false;
    renderInitiativePanel();
  }
}

function canEditInitiativeEntryAp(entry: RoomInitiative['entries'][number]): boolean {
  if (identity?.role === 'gm') return true;
  if (!identity) return false;
  const sheet = roomState?.sheets?.find((candidate) => candidate.id === entry.sheetId);
  return Boolean(sheet && sheet.assignedPlayerId === identity.participantId);
}

function renderNechronicaInitiativeEntry(
  entry: RoomInitiative['entries'][number],
  entryRound: number,
  isCurrent: boolean,
  gm: boolean,
): HTMLLIElement {
  const destroyed = entry.destroyed === true;
  const row = document.createElement('li');
  row.className = `initiative-entry nechronica-initiative-entry is-${entry.kind}`;
  row.dataset.entryId = entry.id;
  row.dataset.round = String(entryRound);
  if (destroyed) row.classList.add('is-destroyed');
  if (isCurrent) {
    row.classList.add('is-current');
    row.setAttribute('aria-current', 'step');
  }

  const portrait = makeSheetPortrait(entry.assetId, entry.name, 'initiative-portrait nechronica-initiative-portrait', assetUrl);

  const copy = document.createElement('div');
  copy.className = 'nechronica-initiative-copy';
  const nameRow = document.createElement('div');
  nameRow.className = 'nechronica-initiative-name-row';
  const name = document.createElement('strong');
  name.className = 'initiative-name nechronica-initiative-name';
  name.textContent = entry.instanceLabel === null ? entry.name : `${entry.name} · ${entry.instanceLabel}`;
  nameRow.append(name);
  if (isCurrent && !destroyed) {
    const currentBadge = document.createElement('span');
    currentBadge.className = 'initiative-current-badge nechronica-initiative-current-badge';
    currentBadge.textContent = 'Ход';
    nameRow.append(currentBadge);
  }
  copy.append(nameRow);

  const meta = document.createElement('div');
  meta.className = 'nechronica-initiative-meta';
  const kind = document.createElement('span');
  kind.className = `nechronica-initiative-kind is-${entry.kind}`;
  kind.textContent = entry.kind === 'player' ? 'Игрок' : 'NPC';
  const roundBadge = document.createElement('span');
  roundBadge.className = 'nechronica-initiative-round-badge';
  roundBadge.textContent = `Раунд ${entryRound}`;
  meta.append(kind, roundBadge);
  if (gm && !destroyed) {
    const destroyLabel = document.createElement('label');
    destroyLabel.className = 'nechronica-initiative-destroy';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = false;
    checkbox.disabled = initiativeBusy;
    checkbox.setAttribute('aria-label', `Уничтожить ${entry.name}`);
    checkbox.addEventListener('change', () => {
      if (!checkbox.checked) return;
      void runInitiativeCommand('initiative:set-destroyed', { entryId: entry.id, destroyed: true });
    });
    const text = document.createElement('span');
    text.textContent = 'Уничтожен';
    destroyLabel.append(checkbox, text);
    meta.append(destroyLabel);
  } else if (gm && destroyed) {
    const restoreLabel = document.createElement('label');
    restoreLabel.className = 'nechronica-initiative-restore';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = true;
    checkbox.disabled = initiativeBusy;
    checkbox.setAttribute('aria-label', `Восстановить ${entry.name}`);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) return;
      void runInitiativeCommand('initiative:set-destroyed', { entryId: entry.id, destroyed: false });
    });
    const text = document.createElement('span');
    text.textContent = 'Восстановить';
    restoreLabel.append(checkbox, text);
    meta.append(restoreLabel);
  }
  copy.append(meta);

  const side = document.createElement('div');
  side.className = 'nechronica-initiative-side';
  const ap = document.createElement('div');
  ap.className = 'nechronica-initiative-ap';
  const current = document.createElement('strong');
  current.className = 'nechronica-initiative-ap-current';
  current.textContent = String(entry.currentAp ?? 0);
  const max = document.createElement('span');
  max.className = 'nechronica-initiative-ap-max';
  max.textContent = `/ ${entry.maxAp ?? 0}`;
  ap.title = `Current AP ${entry.currentAp ?? 0} / Maximum AP ${entry.maxAp ?? 0}`;
  ap.append(current, max);
  side.append(ap);

  if (!destroyed && canEditInitiativeEntryAp(entry)) {
    const controls = document.createElement('div');
    controls.className = 'nechronica-initiative-ap-controls';
    const minus = document.createElement('button');
    minus.type = 'button';
    minus.className = 'nechronica-initiative-ap-btn';
    minus.textContent = '−';
    minus.title = `Уменьшить Current AP: ${entry.name}`;
    minus.setAttribute('aria-label', `Уменьшить Current AP: ${entry.name}`);
    minus.disabled = initiativeBusy;
    minus.addEventListener('click', () => { void adjustInitiativeAp(entry.sheetId, -1); });
    const plus = document.createElement('button');
    plus.type = 'button';
    plus.className = 'nechronica-initiative-ap-btn';
    plus.textContent = '+';
    plus.title = `Увеличить Current AP: ${entry.name}`;
    plus.setAttribute('aria-label', `Увеличить Current AP: ${entry.name}`);
    plus.disabled = initiativeBusy;
    plus.addEventListener('click', () => { void adjustInitiativeAp(entry.sheetId, 1); });
    controls.append(minus, plus);
    side.append(controls);
  }

  row.append(portrait, copy, side);
  return row;
}

function renderNechronicaInitiativeList(
  entries: RoomInitiative['entries'],
  round: number,
  currentEntryId: string | null,
  gm: boolean,
): void {
  const activeEntries = entries.filter((entry) => entry.destroyed !== true);
  const destroyedEntries = entries.filter((entry) => entry.destroyed === true);
  initiativeEmpty.hidden = activeEntries.length > 0;
  initiativeEmpty.textContent = round > 0
    ? (destroyedEntries.length > 0 ? 'Нет активных участников.' : 'В инициативе нет участников.')
    : 'Инициатива ещё не сгенерирована.';

  initiativeList.replaceChildren();
  let lastRound: number | undefined;
  for (const entry of activeEntries) {
    const entryRound = typeof entry.round === 'number' && entry.round > 0 ? entry.round : Math.max(1, round);
    if (entryRound !== lastRound) {
      const header = document.createElement('li');
      header.className = 'nechronica-initiative-round-header';
      header.dataset.round = String(entryRound);
      if (entryRound === round) header.classList.add('is-active-round');
      const title = document.createElement('span');
      title.className = 'nechronica-initiative-round-title';
      title.textContent = entryRound === round ? `Раунд ${entryRound} · текущий` : `Раунд ${entryRound}`;
      header.append(title);
      initiativeList.append(header);
      lastRound = entryRound;
    }
    const row = renderNechronicaInitiativeEntry(entry, entryRound, entry.id === currentEntryId, gm);
    if (entryRound === round) row.classList.add('is-active-round');
    initiativeList.append(row);
  }

  initiativeDestroyed.hidden = destroyedEntries.length === 0;
  initiativeDestroyedList.replaceChildren();
  for (const entry of destroyedEntries) {
    const entryRound = typeof entry.round === 'number' && entry.round > 0 ? entry.round : Math.max(1, round);
    initiativeDestroyedList.append(renderNechronicaInitiativeEntry(entry, entryRound, false, gm));
  }
}

function renderInitiativePanel(): void {
  const initiative = roomState?.initiative;
  const entries = initiative?.entries ?? [];
  const round = initiative?.round ?? 0;
  const currentEntryId = initiative?.currentEntryId ?? null;
  const gm = identity?.role === 'gm';
  const coc = roomState?.system.id === 'coc-7th';
  const nechronica = isNechronicaInitiativeSystem();
  const available = initiativeAvailable();
  initiativeToggle.hidden = !available;
  if (!available) {
    if (!initiativePanel.hidden) setFloatingPanelOpen(initiativePanel, 'initiative', false);
    return;
  }

  initiativePanel.classList.toggle('initiative-nechronica', nechronica);
  initiativeRound.textContent = round > 0 ? String(round) : 'Не начат';
  initiativeRound.classList.toggle('is-empty', round <= 0);
  initiativeGmActions.hidden = !gm;
  initiativeDestroyed.hidden = true;
  initiativeDestroyedList.replaceChildren();
  if (nechronica) {
    // AP rounds advance automatically and there is no manual turn pointer.
    initiativeNextTurn.hidden = true;
    initiativeEndRound.hidden = true;
    renderNechronicaInitiativeList(entries, round, currentEntryId, gm);
    initiativeGenerate.disabled = initiativeBusy;
    initiativeClear.disabled = initiativeBusy || entries.length === 0;
    initiativeEndRound.disabled = true;
    initiativeNextTurn.disabled = true;
    return;
  }

  initiativeEmpty.hidden = entries.length > 0;
  initiativeEmpty.textContent = round > 0
    ? 'В инициативе нет участников.'
    : 'Инициатива ещё не сгенерирована.';
  initiativeNextTurn.hidden = !coc;
  initiativeEndRound.hidden = false;
  const isCocEntry = (entry: RoomInitiative['entries'][number]): boolean => coc && typeof entry.dexterity === 'number';

  const order = entries.map((entry) => entry.id);
  initiativeList.replaceChildren();
  entries.forEach((entry, index) => {
    const row = document.createElement('li');
    row.className = 'initiative-entry';
    row.dataset.entryId = entry.id;
    const isCurrent = entry.id === currentEntryId;
    row.classList.toggle('is-player', entry.kind === 'player');
    row.classList.toggle('is-npc', entry.kind === 'npc');
    row.classList.toggle('is-current', isCurrent);
    if (isCurrent) row.setAttribute('aria-current', 'step');

    const position = document.createElement('span');
    position.className = 'initiative-position';
    position.textContent = String(index + 1);

    const portrait = makeSheetPortrait(entry.assetId, entry.name, 'initiative-portrait', assetUrl);

    const copy = document.createElement('div');
    copy.className = 'initiative-copy';
    const name = document.createElement('strong');
    name.className = 'initiative-name';
    name.textContent = entry.instanceLabel === null ? entry.name : `${entry.name} · ${entry.instanceLabel}`;
    const kind = document.createElement('span');
    kind.className = 'initiative-kind';
    kind.textContent = entry.kind === 'player' ? 'Игрок' : 'NPC';
    copy.append(name, kind);
    if (isCocEntry(entry)) {
      const dex = entry.dexterity ?? 0;
      const topSkill = entry.topSkill ?? 0;
      const breakdown = document.createElement('span');
      breakdown.className = `initiative-breakdown${entry.firearmReady === true ? ' has-bonus' : ''}`;
      breakdown.textContent = entry.firearmReady === true
        ? `Ловкость ${dex} + 50 = ${entry.speed} · Лучший навык ${topSkill}`
        : `Ловкость ${dex} = ${entry.speed} · Лучший навык ${topSkill}`;
      copy.append(breakdown);
    }
    if (isCurrent) {
      const currentBadge = document.createElement('span');
      currentBadge.className = 'initiative-current-badge';
      currentBadge.textContent = 'Текущий ход';
      copy.append(currentBadge);
    }

    const speed = document.createElement('span');
    speed.className = 'initiative-speed';
    speed.textContent = String(entry.speed);
    speed.title = isCocEntry(entry)
      ? `Эффективная Ловкость${entry.firearmReady === true ? ': Ловкость + 50' : ''}`
      : 'Скорость на момент генерации';

    row.append(position, portrait, copy, speed);

    if (gm) {
      row.draggable = true;
      row.addEventListener('dragstart', (event) => {
        initiativeDraggedId = entry.id;
        row.classList.add('is-dragging');
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', entry.id);
        }
      });
      row.addEventListener('dragend', () => {
        initiativeDraggedId = undefined;
        row.classList.remove('is-dragging');
        initiativeList.querySelectorAll('.is-drop-target').forEach((element) => element.classList.remove('is-drop-target'));
      });
      row.addEventListener('dragover', (event) => {
        if (!initiativeDraggedId || initiativeDraggedId === entry.id) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        row.classList.add('is-drop-target');
      });
      row.addEventListener('dragleave', () => row.classList.remove('is-drop-target'));
      row.addEventListener('drop', (event) => {
        event.preventDefault();
        row.classList.remove('is-drop-target');
        const sourceId = initiativeDraggedId;
        initiativeDraggedId = undefined;
        if (!sourceId || sourceId === entry.id) return;
        moveInitiativeEntry(order, order.indexOf(sourceId), order.indexOf(entry.id));
      });

      const move = document.createElement('div');
      move.className = 'initiative-move';
      const up = document.createElement('button');
      up.type = 'button';
      up.className = 'icon-button';
      up.textContent = '↑';
      up.title = 'Выше';
      up.setAttribute('aria-label', `Переместить ${entry.name} выше`);
      up.disabled = initiativeBusy || index === 0;
      up.addEventListener('click', () => moveInitiativeEntry(order, index, index - 1));
      const down = document.createElement('button');
      down.type = 'button';
      down.className = 'icon-button';
      down.textContent = '↓';
      down.title = 'Ниже';
      down.setAttribute('aria-label', `Переместить ${entry.name} ниже`);
      down.disabled = initiativeBusy || index === entries.length - 1;
      down.addEventListener('click', () => moveInitiativeEntry(order, index, index + 1));
      move.append(up, down);
      row.append(move);

      if (coc) {
        row.classList.add('is-turn-selectable');
        row.tabIndex = 0;
        row.title = isCurrent ? 'Текущий ход' : 'Назначить текущий ход';
        const selectTurn = (): void => {
          if (entry.id !== currentEntryId) void runInitiativeCommand('initiative:set-current', { entryId: entry.id });
        };
        row.addEventListener('click', (event) => {
          if ((event.target as Element | null)?.closest('button')) return;
          selectTurn();
        });
        row.addEventListener('keydown', (event) => {
          if (event.target !== row || (event.key !== 'Enter' && event.key !== ' ')) return;
          event.preventDefault();
          selectTurn();
        });
      }
    }

    initiativeList.append(row);
  });

  initiativeGenerate.disabled = initiativeBusy;
  initiativeClear.disabled = initiativeBusy || entries.length === 0;
  initiativeEndRound.disabled = initiativeBusy || entries.length === 0 || round <= 0;
  initiativeNextTurn.disabled = initiativeBusy || entries.length === 0 || round <= 0;
}

function updateDiceBadge() {
  diceNewCount.hidden = unseenDiceRolls === 0;
  diceNewCount.textContent = unseenDiceRolls > 9 ? '9+' : String(unseenDiceRolls);
}

function syncPlayerPovUi(): void {
  const active = identity?.role === 'gm' && playerPov;
  playerPovToggle.hidden = identity?.role !== 'gm';
  playerPovToggle.setAttribute('aria-pressed', String(active));
  playerPovToggle.textContent = active ? '◉ Режим игрока включён' : '◉ От лица игрока';
  playerPovBanner.hidden = !active;
  if (!active) {
    playerPovBanner.style.left = '';
    playerPovBanner.style.bottom = '';
    playerPovBanner.style.top = '';
    playerPovBanner.style.transform = '';
  }
  if (active) {
    selectedObjectId = undefined;
    selectedStickerId = undefined;
    selectedMarkerId = undefined;
    selectedTokenId = undefined;
    selectedShapeId = undefined;
    cropMode = false;
    markerResizeMode = false;
  }
  drawObjects();
  scheduleTopbarLayout();
}

function syncPbtAHackControl(): void {
  const pbta = roomState?.system.fixed && roomState.system.id === 'pbta-2d6';
  pbtaHackControl.hidden = !pbta || identity?.role !== 'gm';
  if (!pbta) return;
  const hack = roomState?.system.config?.hack;
  pbtaHackSelect.value = hack === 'potteriana' ? 'potteriana' : 'cosmoopera';
}

pbtaHackSelect.addEventListener('change', () => {
  if (identity?.role !== 'gm' || roomState?.system.id !== 'pbta-2d6') return;
  const config = { ...(roomState.system.config ?? {}), hack: pbtaHackSelect.value };
  void runCommand('room:system:config:set', { config });
});

function updateBattleControls(): void {
  const enabled = Boolean(identity && roomState && identity.role === 'gm' && roomState.system.capabilities.battleMap);
  battleMapGroup.hidden = !enabled;
  if (!enabled) {
    viewingBattle = false;
    battlePreviewBanner.hidden = true;
    canvasWrap.dataset.battlePreview = 'false';
    return;
  }
  const active = roomState!.activeScene;
  battlePreviewToggle.hidden = active === 'battle';
  battlePreviewToggle.textContent = viewingBattle ? 'Выйти из редактирования' : 'Редактировать боевую карту';
  battlePreviewToggle.setAttribute('aria-pressed', String(viewingBattle));
  battleActivate.hidden = active === 'battle';
  battleDeactivate.hidden = active !== 'battle';
  battlePreviewBanner.hidden = !(viewingBattle && active === 'board');
  canvasWrap.dataset.battlePreview = String(viewingBattle && active === 'board');
}

/** Local GM preview: switches the canvas without changing the room's active scene. */
function setViewingBattle(next: boolean): void {
  if (identity?.role !== 'gm' || !roomState || !roomState.system.capabilities.battleMap || next === viewingBattle) return;
  viewingBattle = next;
  const view = sceneView();
  applyBoardBackground(view?.background);
  applySceneView();
  if (!view?.layers.some((layer) => layer.id === activeLayerId)) activeLayerId = view?.layers.at(-1)?.id;
  selectedObjectId = undefined;
  selectedStickerId = undefined;
  selectedMarkerId = undefined;
  selectedShapeId = undefined;
  cropMode = false;
  markerResizeMode = false;
  markerResizeOriginal = undefined;
  if (drawingTool) setDrawingTool(undefined);
  updateBattleControls();
  renderLayers();
  drawObjects();
}

function renderSystemOptions(): void {
  if (systemSelect.dataset.ready === 'true') return;
  const options: HTMLOptionElement[] = [];
  const none = document.createElement('option'); none.value = 'none'; none.textContent = 'Без системы'; options.push(none);
  for (const metadata of systemMetadataOptions()) {
    const option = document.createElement('option');
    option.value = metadata.id;
    option.textContent = metadata.name;
    options.push(option);
  }
  systemSelect.replaceChildren(...options);
  systemSelect.dataset.ready = 'true';
}

function renderDicePanel() {
  if (!roomState || !identity) return;
  renderSystemOptions();
  const system = roomState.system;
  systemSelect.hidden = system.fixed;
  systemReadonly.hidden = !system.fixed;
  if (system.fixed) {
    systemName.textContent = system.name ?? 'Без системы';
    systemVersion.textContent = system.version ? `версия ${system.version}` : 'Системные механики отключены';
    systemSave.hidden = true;
  } else {
    if (document.activeElement !== systemSelect) systemSelect.value = 'none';
    systemSave.hidden = identity.role !== 'gm';
    systemSave.textContent = 'Закрепить систему';
  }
  const activeSystem = runtimeSystemInfo(system);
  const hostActive = Boolean(activeSystem && systemHost.isActive(currentRoomId ?? 'default', activeSystem));
  if (!hostActive && !sheetRollPanel.hidden) closeSheetRollPanel();
  systemHost.renderRollControls();
  updateRollToolsShortcuts();
  hideAttackTooltip();
  diceHistory.replaceChildren();
  if (!roomState.diceRolls.length) {
    const empty = document.createElement('li'); empty.className = 'dice-history-empty'; empty.textContent = 'Пока нет событий.'; diceHistory.append(empty); return;
  }
  for (const roll of roomState.diceRolls) diceHistory.append(renderDiceEntry(roll));
}

function rollBelongsToFixedSystem(roll: DiceRollEntry): boolean {
  const system = roomState?.system;
  return Boolean(system?.fixed && system.id && system.version && roll.systemId === system.id && roll.systemVersion === system.version);
}

/** System events without complete, matching attribution are legacy history. */
function isHistoricalRoll(roll: DiceRollEntry): boolean {
  return roll.kind !== 'free' && !rollBelongsToFixedSystem(roll);
}

function appendHistoricalBadge(container: HTMLElement): void {
  const badge = document.createElement('span');
  badge.className = 'dice-entry-historical';
  badge.textContent = 'Историческая запись';
  container.append(badge);
}

function openImageLightbox(src: string, alt: string): void {
  imageLightboxImage.src = src;
  imageLightboxImage.alt = alt || 'Увеличенное изображение';
  if (!imageLightboxDialog.open) imageLightboxDialog.showModal();
}

/** History thumbnails stay inline; clicking one opens a modal zoom instead. */
function attachImageZoom(image: HTMLImageElement): void {
  image.classList.add('is-zoomable');
  image.tabIndex = 0;
  image.setAttribute('role', 'button');
  image.setAttribute('aria-label', `${image.alt || 'Изображение'} — открыть увеличенный просмотр`);
  image.title = 'Увеличить изображение';
  const open = (event: Event): void => {
    event.preventDefault();
    event.stopPropagation();
    openImageLightbox(image.currentSrc || image.src, image.alt);
  };
  image.addEventListener('click', open);
  image.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') open(event);
  });
}

function renderAbilityEntry(roll: DiceRollEntry): HTMLLIElement {
  const item = document.createElement('li'); item.className = 'dice-entry dice-entry-ability';
  const title = document.createElement('div'); title.className = 'dice-entry-top';
  const heading = document.createElement('span');
  const actor = roll.actorName && roll.actorName !== roll.authorName ? `${roll.authorName} за ${roll.actorName}` : roll.authorName;
  heading.textContent = `${actor} · ${roll.abilityCharacterName || 'Персонаж'}`;
  const time = document.createElement('time'); time.className = 'dice-entry-time'; time.dateTime = roll.createdAt;
  time.textContent = new Date(roll.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  title.append(heading);
  if (isHistoricalRoll(roll)) appendHistoricalBadge(title);
  title.append(time);

  const abilityRow = document.createElement('div'); abilityRow.className = 'dice-entry-ability-row';
  const image = makeSheetPortrait(roll.abilityAssetId, roll.abilityName || 'Способность', 'dice-ability-image', assetUrl);
  if (image instanceof HTMLImageElement) attachImageZoom(image);
  const abilityCopy = document.createElement('div'); abilityCopy.className = 'dice-entry-ability-copy';
  const abilityName = document.createElement('strong'); abilityName.className = 'dice-entry-ability-name';
  abilityName.textContent = roll.abilityName || 'Без названия';
  applyBoardFont(abilityName, roll.abilityFontFamily);
  const marker = document.createElement('span'); marker.className = 'dice-entry-applied'; marker.textContent = 'Применено';
  abilityCopy.append(abilityName, marker);
  abilityRow.append(image, abilityCopy);

  const summary = document.createElement('div'); summary.className = 'dice-entry-detail dice-entry-ability-summary';
  summary.textContent = roll.abilitySummary || 'Без описания';
  applyBoardFont(summary, roll.abilityFontFamily);
  item.append(title, abilityRow, summary);

  if (roll.abilityDescription) {
    const description = document.createElement('div');
    description.className = 'dice-entry-ability-description';
    description.textContent = roll.abilityDescription;
    description.hidden = true;
    applyBoardFont(description, roll.abilityFontFamily);
    const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'secondary dice-entry-details'; toggle.textContent = 'Подробнее';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.addEventListener('click', () => {
      description.hidden = !description.hidden;
      toggle.textContent = description.hidden ? 'Подробнее' : 'Свернуть';
      toggle.setAttribute('aria-expanded', String(!description.hidden));
    });
    item.append(toggle, description);
  }
  return item;
}

function renderSheetReferenceEntry(roll: DiceRollEntry): HTMLLIElement {
  const reference = roll.reference;
  const item = document.createElement('li');
  item.className = `dice-entry dice-entry-reference dice-entry-reference-${reference?.type ?? 'unknown'}`;
  const title = document.createElement('div'); title.className = 'dice-entry-top';
  const kindLabel = reference?.type === 'ability' ? 'Способность'
    : reference?.type === 'body' ? 'Часть тела'
      : reference?.type === 'memory' ? 'Воспоминание'
        : reference?.type === 'weapon' ? 'Оружие'
          : reference?.type === 'spell' ? 'Заклинание'
            : 'Уза';
  const actor = roll.actorName && roll.actorName !== roll.authorName ? `${roll.authorName} за ${roll.actorName}` : roll.authorName;
  const heading = document.createElement('span'); heading.textContent = `${actor} · ${kindLabel}`;
  const time = document.createElement('time'); time.className = 'dice-entry-time'; time.dateTime = roll.createdAt;
  time.textContent = new Date(roll.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  title.append(heading);
  if (isHistoricalRoll(roll)) appendHistoricalBadge(title);
  title.append(time);
  item.append(title);

  const card = document.createElement('div'); card.className = 'dice-entry-reference-card';
  // The image id is frozen in the snapshot: editing the sheet later never
  // rewrites an old card, and the asset usage check keeps it alive.
  const head = document.createElement('div'); head.className = 'dice-entry-reference-head';
  if (reference?.imageAssetId) {
    const image = document.createElement('img');
    image.className = 'dice-reference-image';
    image.src = assetUrl(reference.imageAssetId);
    image.alt = reference.name ? `Изображение: ${reference.name}` : 'Изображение';
    image.loading = 'lazy';
    attachImageZoom(image);
    head.append(image);
  }
  const memorySheetId = reference?.type === 'memory' ? reference.sheetId ?? roll.characterId : null;
  const memoryId = reference?.type === 'memory' ? reference.itemId : null;
  const abilitySheetId = reference?.type === 'ability' && reference.sheetId && reference.itemId ? reference.sheetId : null;
  const abilityItemId = reference?.type === 'ability' && reference.sheetId && reference.itemId ? reference.itemId : null;
  const focusCollection: 'weapons' | 'spells' | null = reference?.type === 'weapon'
    ? 'weapons'
    : reference?.type === 'spell' ? 'spells' : null;
  const focusSheetId = focusCollection ? reference?.sheetId ?? roll.characterId : null;
  const focusItemId = focusCollection ? reference?.itemId ?? null : null;
  // A published NPC ability is a standalone card. Its deep link must not open
  // the rest of the GM-owned NPC sheet for a player.
  const referencedSheet = abilitySheetId ? roomState?.sheets.find((entry) => entry.id === abilitySheetId) : undefined;
  const hiddenNpcAbility = Boolean(
    referencedSheet
    && referencedSheet.systemId === 'bleach-wtm'
    && referencedSheet.kind === 'token'
    && identity?.role !== 'gm',
  );
  const hasDeepLink = Boolean(
    !hiddenNpcAbility && ((memorySheetId && memoryId) || (abilitySheetId && abilityItemId) || (focusSheetId && focusItemId)),
  );
  const name = document.createElement(hasDeepLink ? 'a' : 'strong');
  name.className = 'dice-entry-reference-name';
  name.textContent = reference?.name || 'Без названия';
  if (name instanceof HTMLAnchorElement && memorySheetId && memoryId) {
    name.href = `#${sheetMemoryHash(memorySheetId, memoryId)}`;
    name.addEventListener('click', (event) => {
      event.preventDefault();
      openMemoryReference(roll);
    });
  } else if (name instanceof HTMLAnchorElement && abilitySheetId && abilityItemId) {
    name.href = `#${sheetFocusHash(abilitySheetId, 'abilities', abilityItemId)}`;
    name.addEventListener('click', (event) => {
      event.preventDefault();
      openAbilityReference(roll);
    });
  } else if (name instanceof HTMLAnchorElement && focusCollection && focusSheetId && focusItemId) {
    name.href = `#${sheetFocusHash(focusSheetId, focusCollection, focusItemId)}`;
    name.addEventListener('click', (event) => {
      event.preventDefault();
      openSheetCardLink(focusSheetId, focusCollection, focusItemId);
    });
  }
  head.append(name);
  card.append(head);

  const metaParts: string[] = [];
  if (reference?.source) metaParts.push(`Источник: ${reference.source}`);
  if (reference?.timing) metaParts.push(`Тайминг: ${reference.timing}`);
  if (reference?.cost) metaParts.push(`Цена: ${reference.cost}`);
  if (reference?.range) metaParts.push(`Дистанция: ${reference.range}`);
  if (reference?.target) metaParts.push(`Цель: ${reference.target}`);
  if (reference?.fetter) metaParts.push(`Уза: ${reference.fetter}`);
  if (reference?.madness) metaParts.push(`Безумие: ${reference.madness}`);
  if (reference?.madnessSpent !== null && reference?.madnessSpent !== undefined) metaParts.push(`Очки безумия: ${reference.madnessSpent}/4`);
  if (reference?.number !== null && reference?.number !== undefined) metaParts.push(`Фрагмент № ${reference.number}`);
  if (metaParts.length) {
    const meta = document.createElement('div'); meta.className = 'dice-entry-reference-meta';
    for (const part of metaParts) { const span = document.createElement('span'); span.textContent = part; meta.append(span); }
    card.append(meta);
  }

  if (reference?.type === 'memory') {
    // A memory card is a link, not a copy of the sheet content: the body is
    // only shown after the normal sheet access check when the card is opened.
    const actions = document.createElement('div');
    actions.className = 'dice-entry-reference-actions';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'secondary';
    open.textContent = 'Открыть воспоминание';
    open.addEventListener('click', () => openMemoryReference(roll));
    actions.append(open);
    card.append(actions);
  } else {
    const descriptionText = reference?.description || '';
    const description = document.createElement('div');
    description.className = 'dice-entry-reference-description nechronica-longtext';
    description.textContent = descriptionText || 'Без описания';
    if (descriptionText.length > 140 || descriptionText.includes('\n')) {
      const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'secondary dice-entry-details'; toggle.textContent = 'Развернуть';
      toggle.setAttribute('aria-expanded', 'false');
      toggle.addEventListener('click', () => {
        const expanded = description.classList.toggle('is-expanded');
        toggle.textContent = expanded ? 'Свернуть' : 'Развернуть';
        toggle.setAttribute('aria-expanded', String(expanded));
      });
      card.append(toggle);
    }
    card.append(description);
    if (abilitySheetId && abilityItemId && !hiddenNpcAbility) {
      const actions = document.createElement('div');
      actions.className = 'dice-entry-reference-actions';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'secondary';
      open.textContent = 'Открыть способность';
      open.addEventListener('click', () => openAbilityReference(roll));
      actions.append(open);
      card.append(actions);
    } else if (focusCollection && focusSheetId && focusItemId) {
      const actions = document.createElement('div');
      actions.className = 'dice-entry-reference-actions';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'secondary';
      open.textContent = 'Карточка';
      const cardLabel = focusCollection === 'weapons' ? 'Открыть карточку оружия' : 'Открыть карточку магии';
      open.title = cardLabel;
      open.setAttribute('aria-label', cardLabel);
      open.addEventListener('click', () => openSheetCardLink(focusSheetId, focusCollection, focusItemId));
      actions.append(open);
      card.append(actions);
    }
  }
  item.append(card);
  return item;
}

function renderNechronicaEntry(roll: DiceRollEntry): HTMLLIElement {
  const item = document.createElement('li');
  const attack = roll.nechronicaRoll?.rollType === 'attack'
    ? roll.nechronicaRoll.attack ?? classifyNechronicaAttack(roll.total)
    : undefined;
  const critical = roll.critical === 'critical-failure' ? 'critical-failure'
    : roll.critical === 'critical-success' ? 'critical-success'
      : roll.category === 'failure' ? 'failure' : 'success';
  item.className = `dice-entry dice-entry-nechronica is-${critical}${attack ? ' is-attack' : ''}`;

  const title = document.createElement('div'); title.className = 'dice-entry-top';
  const actor = roll.actorName && roll.actorName !== roll.authorName ? `${roll.authorName} за ${roll.actorName}` : roll.authorName;
  const heading = document.createElement('span'); heading.textContent = `${actor} · Nechronica${attack ? ' · Атака' : ''}`;
  const time = document.createElement('time'); time.className = 'dice-entry-time'; time.dateTime = roll.createdAt;
  time.textContent = new Date(roll.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  title.append(heading);
  if (isHistoricalRoll(roll)) appendHistoricalBadge(title);
  if (roll.rerollOf) {
    const badge = document.createElement('span');
    badge.className = 'dice-entry-reroll-badge';
    badge.textContent = 'Переброс';
    badge.title = 'Повторный бросок за Безумие';
    title.append(badge);
  }
  title.append(time);

  const natural = roll.dice[0] ?? roll.total;
  const bonus = roll.characteristicBonus ?? 0;
  const bonusApplied = attack ? natural !== 1 && natural !== 10 : roll.critical === null;
  const detail = document.createElement('div'); detail.className = 'dice-entry-detail';
  detail.textContent = bonusApplied && bonus !== 0
    ? `d10: ${natural} ${bonus > 0 ? '+' : '−'} ${Math.abs(bonus)} = ${roll.total}`
    : `d10: ${natural}`;
  const result = document.createElement('div');
  result.className = 'dice-entry-detail dice-entry-result';
  if (attack) {
    result.classList.add('nechronica-attack-result');
    result.textContent = `Итог ${roll.total} · ${attack.summary}`;
    result.tabIndex = 0;
    result.setAttribute('role', 'button');
    result.setAttribute('aria-label', `Атака, итог ${roll.total}: ${attack.summary}. Подробная таблица интерпретации.`);
    attachAttackTooltip(result, roll.total, attack);
  } else {
    result.textContent = roll.critical === 'critical-failure' ? 'Критический провал'
      : roll.critical === 'critical-success' ? 'Критический успех'
        : roll.category === 'success' ? 'Успех' : 'Провал';
  }
  item.append(title, detail, result);
  if (!bonusApplied && bonus !== 0) {
    const note = document.createElement('div'); note.className = 'dice-entry-detail dice-entry-nechronica-note';
    note.textContent = `Натуральный результат: ${natural} · Бонус ${bonus > 0 ? '+' : '−'}${Math.abs(bonus)} не применяется`;
    item.append(note);
  }
  const canReroll = !isHistoricalRoll(roll)
    && (roll.authorId === identity?.participantId || roll.actorId === identity?.participantId || identity?.role === 'gm');
  if (canReroll) {
    const reroll = document.createElement('button');
    reroll.type = 'button';
    reroll.className = 'secondary dice-entry-reroll';
    reroll.textContent = 'Перебросить за Безумие';
    reroll.addEventListener('click', () => void runCommand('dice:reroll', { rollId: roll.id }));
    item.append(reroll);
  }
  return item;
}

function abilityReferenceLink(
  roll: DiceRollEntry,
  reference: NonNullable<DiceRollEntry['reference']>,
): { sheetId: string; abilityId: string } | null {
  const sheetId = reference.sheetId ?? roll.characterId;
  const abilityId = reference.itemId;
  if (!sheetId || !abilityId) return null;
  // A published NPC ability is a standalone card. Its deep link must not open
  // the rest of the GM-owned NPC sheet for a player.
  const referencedSheet = roomState?.sheets.find((entry) => entry.id === sheetId);
  const hiddenNpcAbility = Boolean(
    referencedSheet
    && referencedSheet.systemId === 'bleach-wtm'
    && referencedSheet.kind === 'token'
    && identity?.role !== 'gm',
  );
  return hiddenNpcAbility ? null : { sheetId, abilityId };
}

function renderBleachAbilityContext(
  roll: DiceRollEntry,
  reference: NonNullable<DiceRollEntry['reference']>,
): HTMLElement {
  const card = document.createElement('div');
  card.className = 'dice-entry-reference-card is-inline-ability';
  const head = document.createElement('div');
  head.className = 'dice-entry-reference-head';
  if (reference.imageAssetId) {
    const image = document.createElement('img');
    image.className = 'dice-reference-image';
    image.src = assetUrl(reference.imageAssetId);
    image.alt = reference.name ? `Изображение: ${reference.name}` : 'Изображение';
    image.loading = 'lazy';
    attachImageZoom(image);
    head.append(image);
  }
  const link = abilityReferenceLink(roll, reference);
  const name = document.createElement(link ? 'a' : 'strong');
  name.className = 'dice-entry-reference-name';
  name.textContent = reference.name || 'Способность';
  if (name instanceof HTMLAnchorElement && link) {
    name.href = `#${sheetFocusHash(link.sheetId, 'abilities', link.abilityId)}`;
    name.addEventListener('click', (event) => {
      event.preventDefault();
      openAbilityReference(roll, reference);
    });
  }
  head.append(name);
  card.append(head);
  if (reference.description?.trim()) {
    const description = document.createElement('div');
    description.className = 'dice-entry-reference-description';
    description.textContent = reference.description;
    card.append(description);
  }
  return card;
}

function renderBleachEntry(roll: DiceRollEntry): HTMLLIElement {
  const item = document.createElement('li');
  item.className = 'dice-entry dice-entry-bleach';
  const title = document.createElement('div');
  title.className = 'dice-entry-top';
  const actor = roll.actorName && roll.actorName !== roll.authorName ? `${roll.authorName} за ${roll.actorName}` : roll.authorName;
  const charLabel = roll.bleachRoll?.characterName ? ` · ${roll.bleachRoll.characterName}${roll.bleachRoll.isNpc ? ' (NPC)' : ''}` : '';
  const heading = document.createElement('span');
  heading.textContent = `${actor}${charLabel}`;
  const time = document.createElement('time');
  time.className = 'dice-entry-time';
  time.dateTime = roll.createdAt;
  time.textContent = new Date(roll.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  title.append(heading);
  if (isHistoricalRoll(roll)) appendHistoricalBadge(title);
  title.append(time);
  item.append(title);

  const systemCard = systemHost.instance?.renderRollEntry?.(roll);
  if (systemCard) {
    item.append(systemCard);
  } else if (roll.bleachRoll) {
    item.append(renderBleachRollCard(roll.bleachRoll));
  } else {
    const detail = document.createElement('div');
    detail.className = 'dice-entry-detail';
    detail.textContent = `${roll.characteristicName || 'Bleach-WTM'} · Успехов: ${roll.total}`;
    item.append(detail);
  }
  // New preset rolls carry every selected ability snapshot; older entries fall
  // back to the single main reference. Descriptions stay inside this one entry.
  const abilityReferences = roll.bleachRoll?.abilityReferences?.length
    ? roll.bleachRoll.abilityReferences
    : roll.reference?.type === 'ability' ? [roll.reference] : [];
  for (const reference of abilityReferences) {
    if (reference.type === 'ability') item.append(renderBleachAbilityContext(roll, reference));
  }
  return item;
}

function renderCocEntry(roll: DiceRollEntry): HTMLLIElement {
  const details = roll.cocRoll;
  const sanityCheck = details?.check?.kind === 'sanity';
  const sanityDamage = Boolean(details?.sanityDamage);
  const madness = Boolean(details?.madness);
  const madnessSummary = Boolean(details?.madnessSummary);
  const item = document.createElement('li');
  item.className = [
    'dice-entry',
    'dice-entry-coc',
    details && !sanityDamage && !madness && !madnessSummary ? `is-${details.degree}` : '',
    sanityCheck ? 'is-sanity-check' : '',
    sanityDamage ? 'is-sanity-damage' : '',
    madness ? 'is-madness' : '',
    madnessSummary ? 'is-madness-summary' : '',
  ].filter(Boolean).join(' ');
  const title = document.createElement('div'); title.className = 'dice-entry-top';
  const actor = roll.actorName && roll.actorName !== roll.authorName ? `${roll.authorName} за ${roll.actorName}` : roll.authorName;
  const rollLabel = madness
    ? 'Текущее безумие'
    : madnessSummary ? 'Сводка безумия'
      : sanityDamage ? 'Урон по разуму' : sanityCheck ? 'Проверка рассудка' : 'Проверка d100';
  const heading = document.createElement('span'); heading.textContent = `${actor} · ${rollLabel}`;
  const time = document.createElement('time'); time.className = 'dice-entry-time'; time.dateTime = roll.createdAt;
  time.textContent = new Date(roll.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  title.append(heading);
  if (isHistoricalRoll(roll)) appendHistoricalBadge(title);
  title.append(time);
  item.append(title);

  // The CoC module owns the card styling; the core keeps the shared heading and
  // history entry. A missing module or legacy record falls back to plain text.
  const systemCard = systemHost.instance?.renderRollEntry?.(roll);
  if (systemCard) item.append(systemCard);
  else if (details) {
    const detail = document.createElement('div');
    detail.className = 'dice-entry-detail';
    detail.textContent = details.madness
      ? `d10 ${details.madness.roll} · ${details.madness.effectName} · ${details.madness.durationRounds} раундов`
      : details.madnessSummary
        ? `d10 ${details.madnessSummary.roll} · ${details.madnessSummary.effectName}${details.madnessSummary.durationHours !== null ? ` · ${details.madnessSummary.durationHours} ч.` : ''}`
        : `Сложность ${details.difficulty} · Выбрано ${details.selected} · ${details.degree}`;
    item.append(detail);
  }
  return item;
}

function renderDiceEntry(roll: DiceRollEntry): HTMLLIElement {
  if (roll.kind === 'sheet-reference') return renderSheetReferenceEntry(roll);
  if (roll.kind === 'ability-use') return renderAbilityEntry(roll);
  if (roll.kind === 'nechronica') return renderNechronicaEntry(roll);
  if (roll.kind === 'bleach') return renderBleachEntry(roll);
  if (roll.kind === 'coc') return renderCocEntry(roll);
  const item = document.createElement('li'); item.className = 'dice-entry';
  const title = document.createElement('div'); title.className = 'dice-entry-top';
  const label = roll.kind === 'free' ? `${roll.actorName} · свободный бросок` : roll.authorId === roll.actorId ? `${roll.actorName} · PbtA` : `${roll.authorName} за ${roll.actorName} · PbtA`;
  const heading = document.createElement('span'); heading.textContent = label;
  const time = document.createElement('time'); time.className = 'dice-entry-time'; time.dateTime = roll.createdAt; time.textContent = new Date(roll.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  title.append(heading);
  if (isHistoricalRoll(roll)) appendHistoricalBadge(title);
  title.append(time);
  const detail = document.createElement('div'); detail.className = 'dice-entry-detail';
  if (roll.kind === 'free') detail.textContent = `${roll.dice.length}d${roll.sides}: ${roll.dice.join(' + ')} = ${roll.total}`;
  else {
    const modifier = roll.situationalModifier > 0 ? ' + Превосходство 1' : roll.situationalModifier < 0 ? ' − Угнетение 1' : '';
    const discarded = roll.discardedDie === null ? '' : ` · отброшен ${roll.discardedDie}`;
    const category = roll.category === 'failure' ? 'Неудача' : roll.category === 'success' ? 'Обычный успех' : 'Триумфальный успех';
    const critical = roll.critical === 'critical-failure' ? ' · Критический провал' : roll.critical === 'critical-success' ? ' · Критический успех' : '';
    const reroll = roll.rerollOf ? ' · Сила Судьбы' : '';
    const characteristic = roll.characteristicName ? `${roll.characteristicName}: ` : '';
    detail.textContent = `${roll.disadvantage ? '3d6' : '2d6'} [${roll.dice.join(', ')}]${discarded} + ${characteristic}бонус ${roll.characteristicBonus}${modifier} = ${roll.total} · ${category}${critical}${reroll}`;
    if (roll.critical) detail.classList.add('dice-entry-critical');
  }
  item.append(title, detail);
  if (roll.kind === 'pbta' && !isHistoricalRoll(roll) && (roll.authorId === identity?.participantId || identity?.role === 'gm')) {
    const reroll = document.createElement('button'); reroll.type = 'button'; reroll.className = 'secondary'; reroll.textContent = 'Повторить · Сила Судьбы';
    reroll.addEventListener('click', () => void runCommand('dice:reroll', { rollId: roll.id })); item.append(reroll);
  }
  return item;
}

function accessibleAssets() {
  return roomState?.assets ?? roomState?.availableAssets ?? [];
}

function canEditSheet(sheet: CharacterSheet): boolean {
  return identity?.role === 'gm' || sheet.assignedPlayerId === identity?.participantId;
}

function canPrepareSheetRoll(sheet: CharacterSheet): boolean {
  if (!identity) return false;
  if (!sheet.assignedPlayerId) return false;
  return identity.role === 'gm' ? true : sheet.assignedPlayerId === identity.participantId;
}

function sheetAssignedLabel(sheet: CharacterSheet): string {
  return sheet.assignedPlayerId ? `Игрок: ${sheet.assignedPlayerName || 'неизвестен'}` : 'Не назначен';
}

function appendSheetSection(title: string, sheets: CharacterSheet[], emptyText: string, options: { create?: boolean; assign?: boolean } = {}) {
  const heading = document.createElement('li');
  heading.className = 'sheet-catalog-heading-row';
  const label = document.createElement('h3');
  label.textContent = `${title} · ${sheets.length}`;
  heading.append(label);
  const headingActions = document.createElement('div');
  headingActions.className = 'sheet-catalog-heading-actions';
  if (options.create) headingActions.append(makeCreateSheetButton());
  if (isNechronicaRollToolsAvailable()) headingActions.append(makeRollToolsButton());
  if (headingActions.childElementCount) heading.append(headingActions);
  sheetsList.append(heading);
  if (!sheets.length) {
    const empty = document.createElement('li');
    empty.className = 'sheet-catalog-empty-row';
    empty.textContent = emptyText;
    sheetsList.append(empty);
    return;
  }
  for (const sheet of sheets) sheetsList.append(renderSheetCatalogCard(sheet, options.assign === true));
}

function makeCreateSheetButton(): HTMLButtonElement {
  const create = document.createElement('button');
  create.type = 'button';
  create.className = 'sheet-catalog-action';
  create.textContent = '＋ Создать';
  create.disabled = !(roomState?.system.fixed && roomState.system.id);
  create.title = create.disabled ? 'Сначала закрепите игровую систему.' : 'Создать лист персонажа';
  create.addEventListener('click', createOwnSheet);
  return create;
}

function renderSheetCatalogCard(sheet: CharacterSheet, assign: boolean): HTMLLIElement {
  const item = document.createElement('li');
  item.className = 'sheet-catalog-item';
  const gallerySheet = sheetUsesGallery(sheet);
  const portraitCrop = gallerySheet ? sheetAssetCrop(sheet, sheet.portraitAssetId) : undefined;
  const portrait = makeSheetPortrait(sheet.portraitAssetId, sheet.characterName || 'Без имени', 'sheet-catalog-portrait', assetUrl, portraitCrop);
  const portraitNode = gallerySheet
    ? (() => { const frame = document.createElement('span'); frame.className = 'sheet-catalog-portrait-frame'; frame.append(portrait); return frame; })()
    : portrait;
  const copy = document.createElement('div');
  copy.className = 'sheet-catalog-copy';
  const owner = document.createElement('span');
  owner.className = `sheet-catalog-owner${sheet.assignedPlayerId ? '' : ' unassigned'}`;
  owner.textContent = sheetAssignedLabel(sheet);
  const character = document.createElement('strong');
  character.className = 'sheet-catalog-character';
  character.textContent = sheet.characterName || 'Без имени';
  applyBoardFont(character, sheet.fontFamily);
  copy.append(owner, character);
  item.append(portraitNode, copy);
  const actions = document.createElement('div');
  actions.className = 'sheet-catalog-actions';
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'sheet-catalog-action';
  open.textContent = 'Открыть';
  open.addEventListener('click', () => openSheet(sheet));
  actions.append(open);
  if (isNechronicaRollToolsAvailable()
    && (identity?.role === 'gm' || sheet.assignedPlayerId === identity?.participantId)) {
    // A player's own character sheet is a concrete AP-paying context; for the
    // GM a character sheet stays a generic roll because the GM is not its
    // assigned player and cannot pay its AP.
    const ownPlayerSheet = identity?.role === 'player'
      && sheet.kind === 'character'
      && sheet.assignedPlayerId === identity.participantId;
    // Character sheets are not NPC context, so the menu opens for the GM
    // (or the player rolls as themselves); no assigned player is preselected.
    actions.append(makeRollToolsButton(ownPlayerSheet ? sheet.id : undefined));
  }
  if (!sheet.assignedPlayerId && identity?.role === 'gm') {
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'sheet-catalog-action danger-text';
    remove.textContent = 'Удалить';
    remove.title = 'Удалить подготовленный лист персонажа';
    remove.addEventListener('click', () => {
      const name = sheet.characterName || 'Без имени';
      if (!window.confirm(`Удалить лист персонажа «${name}»? Содержимое листа будет удалено без возможности восстановления из приложения.`)) return;
      void runCommand('sheet:delete', { id: sheet.id });
    });
    actions.append(remove);
  }
  item.append(actions);
  if (assign && identity?.role === 'gm') {
    const players = (roomState?.participants || []).filter((participant) => participant.role === 'player');
    const row = document.createElement('div');
    row.className = 'sheet-catalog-assign';
    const select = document.createElement('select');
    select.setAttribute('aria-label', `Назначить игрока для ${sheet.characterName || 'персонажа'}`);
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Назначить игроку…';
    select.append(placeholder);
    for (const player of players) {
      const option = document.createElement('option');
      option.value = player.participantId;
      option.textContent = player.name;
      select.append(option);
    }
    if (sheet.assignedPlayerId && !players.some((player) => player.participantId === sheet.assignedPlayerId)) {
      const option = document.createElement('option');
      option.value = sheet.assignedPlayerId;
      option.textContent = `${sheet.assignedPlayerName || 'Игрок'} (не в сети)`;
      select.append(option);
    }
    if (sheet.assignedPlayerId) select.value = sheet.assignedPlayerId;
    const assignButton = document.createElement('button');
    assignButton.type = 'button';
    assignButton.className = 'sheet-catalog-action';
    assignButton.textContent = sheet.assignedPlayerId ? 'Переназначить' : 'Назначить';
    assignButton.addEventListener('click', () => {
      const playerId = select.value;
      if (!playerId) { showCanvasMessage('Выберите игрока для назначения.', true); return; }
      const playerName = select.selectedOptions[0]?.textContent || 'выбранного игрока';
      if (!window.confirm(`Назначить лист «${sheet.characterName || 'Без имени'}» игроку ${playerName}?`)) return;
      void runCommand('sheet:assign', { id: sheet.id, playerId });
    });
    row.append(select, assignButton);
    if (sheet.assignedPlayerId) {
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'sheet-catalog-action danger-text';
      clear.textContent = 'Снять';
      clear.addEventListener('click', () => {
        if (!window.confirm(`Снять назначение с листа «${sheet.characterName || 'Без имени'}»?`)) return;
        void runCommand('sheet:assign', { id: sheet.id, playerId: null });
      });
      row.append(clear);
    }
    item.append(row);
  }
  return item;
}

/**
 * Fields that change the rendered sheet catalog. HP, characteristics and the
 * system payload are deliberately absent: opening the card reads the current
 * sheet from `roomState` by id, so those edits do not require a new card.
 */
function sheetsCatalogStateSignature(): string {
  const participants = (roomState?.participants || [])
    .map((participant) => [participant.participantId, participant.role, participant.name].join('\u0001'))
    .join('\u0002');
  const sheets = (roomState?.sheets || [])
    .filter((sheet) => sheet.kind !== 'token')
    .map((sheet) => [
      sheet.id,
      sheet.characterName,
      sheet.portraitAssetId ?? '',
      sheetUsesGallery(sheet) ? sheetGalleryCropSignature(sheet) : '',
      sheet.fontFamily,
      sheet.assignedPlayerId ?? '',
      sheet.assignedPlayerName ?? '',
    ].join('\u0001'))
    .join('\u0002');
  const system = roomState?.system;
  return [
    currentRoomId ?? '',
    identity?.role ?? '',
    identity?.participantId ?? '',
    system?.fixed ? '1' : '0',
    system?.id ?? '',
    system?.version ?? '',
    participants,
    sheets,
  ].join('\u0003');
}

function renderSheetsCatalog() {
  updateRollToolsShortcuts();
  if (!roomState || !identity) {
    lastSheetsCatalogSignature = undefined;
    sheetsList.replaceChildren();
    return;
  }
  const signature = sheetsCatalogStateSignature();
  if (signature === lastSheetsCatalogSignature) return;
  lastSheetsCatalogSignature = signature;
  sheetsList.replaceChildren();
  const currentIdentity = identity;
  const sheets = [...(roomState.sheets || [])].filter((sheet) => sheet.kind !== 'token');
  if (currentIdentity.role === 'gm') {
    const assigned = sheets.filter((sheet) => sheet.assignedPlayerId).sort((left, right) => (left.assignedPlayerName || '').localeCompare(right.assignedPlayerName || '', 'ru'));
    const unassigned = sheets.filter((sheet) => !sheet.assignedPlayerId).sort((left, right) => left.characterName.localeCompare(right.characterName, 'ru'));
    appendSheetSection('Назначенные персонажи', assigned, 'Пока нет назначенных персонажей.', { assign: true });
    appendSheetSection('Подготовленные персонажи', unassigned, 'Неназначенных персонажей нет.', { assign: true, create: true });
    return;
  }
  const own = sheets.filter((sheet) => sheet.assignedPlayerId === currentIdentity.participantId);
  const others = sheets.filter((sheet) => sheet.assignedPlayerId && sheet.assignedPlayerId !== currentIdentity.participantId);
  appendSheetSection('Мои персонажи', own, 'У вас пока нет персонажей. Создайте первого.', { create: true });
  appendSheetSection('Другие персонажи', others, 'Других назначенных персонажей пока нет.');
}

function tokenSystemEnabled(): boolean {
  return roomState?.system.fixed === true && roomState.system.capabilities.tokens;
}

/**
 * The sheet list opens the same system-owned catalog without selecting a
 * sheet. Availability follows the mounted module, so unsupported versions and
 * other systems never show the entry point.
 */
function updateSheetsCatalogButton(): void {
  const button = select<HTMLButtonElement>('#sheets-catalog');
  const hasSystemCatalog = roomState?.system.fixed === true
    && (roomState.system.id === 'nechronica' || roomState.system.id === 'bleach-wtm')
    && Boolean(systemHost.instance?.openCatalog);
  const available = identity?.role === 'gm' && hasSystemCatalog;
  button.hidden = !available;
  systemCatalogOpen.hidden = !(identity?.role === 'gm' && hasSystemCatalog);
}

function updateTokenUi(): void {
  updateRollToolsShortcuts();
  const enabled = tokenSystemEnabled();
  const isGm = identity?.role === 'gm';
  const group = document.querySelector<HTMLElement>('[data-topbar-group="tokens"]');
  if (group) group.hidden = !enabled;
  select<HTMLButtonElement>('#token-create').hidden = !enabled || !isGm;
  select<HTMLButtonElement>('#token-create-from-panel').hidden = !isGm;
  select<HTMLButtonElement>('#token-folder-create').hidden = !isGm;
  if (!enabled) {
    tokensPanel.hidden = true;
    select<HTMLButtonElement>('#tokens-toggle').setAttribute('aria-expanded', 'false');
    if (tokenDialog.open) tokenDialog.close();
  }
  refreshCreateToggle();
}

function updateTokenDialogPreview(): void {
  const image = select<HTMLImageElement>('#token-image-preview');
  const fallback = select<HTMLElement>('#token-image-fallback');
  const gallerySheet = tokenDialogGallerySheet();
  if (selectedTokenAssetId) {
    image.src = assetUrl(selectedTokenAssetId);
    applyImageCropStyle(image, gallerySheet ? sheetAssetCrop(gallerySheet, selectedTokenAssetId) : undefined);
    image.hidden = false;
    fallback.hidden = true;
  } else {
    applyImageCropStyle(image, undefined);
    image.removeAttribute('src');
    image.hidden = true;
    fallback.hidden = false;
  }
}

function tokenDialogSheet(): CharacterSheet | undefined {
  if (tokenDialogMode !== 'edit' || !editingTokenId) return undefined;
  const token = roomState?.tokens?.find((entry) => entry.id === editingTokenId);
  if (!token) return undefined;
  return roomState?.sheets.find((entry) => entry.id === token.sheetId);
}

function tokenDialogGallerySheet(): CharacterSheet | undefined {
  const sheet = tokenDialogSheet();
  return sheetUsesGallery(sheet) ? sheet : undefined;
}

function tokenDialogCocSheet(): CharacterSheet | undefined {
  const sheet = tokenDialogSheet();
  return sheet?.systemId === 'coc-7th' && sheet.kind === 'token' ? sheet : undefined;
}

function tokenDialogFirearmReady(sheet: CharacterSheet): boolean {
  const data = sheet.systemData;
  return Boolean(data && typeof data === 'object' && (data as { firearmReady?: unknown }).firearmReady === true);
}

function syncTokenDialogFirearmReady(): void {
  const row = select<HTMLElement>('#token-firearm-ready-row');
  const checkbox = select<HTMLInputElement>('#token-firearm-ready');
  const sheet = tokenDialogCocSheet();
  row.hidden = sheet === undefined;
  checkbox.disabled = sheet === undefined;
  if (!sheet) {
    checkbox.checked = false;
    return;
  }
  checkbox.checked = tokenDialogFirearmReady(sheet);
}

function openTokenDialog(mode: 'create' | 'edit', token?: NechronicaToken): void {
  if (identity?.role !== 'gm' || !tokenSystemEnabled()) return;
  tokenDialogMode = mode;
  editingTokenId = mode === 'edit' ? token?.id : undefined;
  const linkedSheet = mode === 'edit' && token
    ? roomState?.sheets.find((sheet) => sheet.id === token.sheetId)
    : undefined;
  const galleryDriven = sheetUsesGallery(linkedSheet);
  selectedTokenAssetId = galleryDriven
    ? linkedSheet?.portraitAssetId ?? linkedSheet?.tokenAssetId ?? undefined
    : mode === 'edit' ? token?.assetId : undefined;
  select<HTMLElement>('#token-dialog-heading').textContent = mode === 'edit' ? 'Изменить токен' : 'Новый токен';
  select<HTMLButtonElement>('#token-dialog-save').textContent = mode === 'edit' ? 'Сохранить' : 'Создать';
  select<HTMLButtonElement>('#token-image-pick').textContent = galleryDriven ? 'Выбрать из галереи листа' : 'Выбрать изображение';
  select<HTMLInputElement>('#token-name').value = token?.name ?? '';
  select<HTMLElement>('#token-dialog-message').textContent = '';
  syncTokenDialogFirearmReady();
  updateTokenDialogPreview();
  if (!tokenDialog.open) tokenDialog.showModal();
  select<HTMLInputElement>('#token-name').focus();
}

async function saveTokenDialog(): Promise<void> {
  const name = select<HTMLInputElement>('#token-name').value.trim();
  const message = select<HTMLElement>('#token-dialog-message');
  const gallerySheet = tokenDialogGallerySheet();
  const cocSheet = tokenDialogCocSheet();
  const firearmReady = select<HTMLInputElement>('#token-firearm-ready').checked;
  if (!name) { message.textContent = 'Введите название токена.'; return; }
  if (!selectedTokenAssetId) { message.textContent = 'Выберите изображение токена.'; return; }
  if (tokenDialogMode === 'edit' && editingTokenId) {
    const changes = gallerySheet ? { name } : { name, assetId: selectedTokenAssetId };
    const ok = await runCommand('token:update', { id: editingTokenId, changes });
    if (!ok) return;
    if (cocSheet && firearmReady !== tokenDialogFirearmReady(cocSheet)) {
      const saved = await runCommand('sheet:coc:field', {
        sheetId: cocSheet.id,
        field: 'firearmReady',
        value: firearmReady,
      });
      if (!saved) return;
    }
    tokenDialog.close();
    showCanvasMessage('Токен обновлён.');
    return;
  }
  const result = await runCommandWithResult<{ tokenId?: string; sheetId?: string }>('token:create', { name, assetId: selectedTokenAssetId });
  if (!result?.tokenId) return;
  tokenDialog.close();
  if (result.sheetId) pendingSheetRestoreId = result.sheetId;
  showCanvasMessage('Токен создан.');
}

function visibleCenterWorld(size: number): { x: number; y: number } {
  if (!stage) return { x: -size / 2, y: -size / 2 };
  const inverse = stage.getAbsoluteTransform().copy().invert();
  const center = inverse.point({ x: stage.width() / 2, y: stage.height() / 2 });
  return { x: clampWorld(center.x - size / 2), y: clampWorld(center.y - size / 2) };
}

function boardTokensInScene(scene: BoardScene): BoardToken[] {
  if (!roomState) return [];
  if (scene === roomState.activeScene) return roomState.boardTokens;
  return scene === 'battle' ? roomState.battle?.boardTokens ?? [] : [];
}

/** The same token entity may have one independent placement on each scene. */
function currentSceneTokens(): BoardToken[] {
  return boardTokensInScene(currentScene());
}

function placementOnOtherScene(predicate: (placement: BoardToken) => boolean): BoardToken | undefined {
  const current = currentScene();
  return boardTokensInScene(current === 'battle' ? 'board' : 'battle').find(predicate);
}

function focusPlacedToken(tokenId: string): void {
  const placement = currentSceneTokens().find((entry) => entry.tokenId === tokenId);
  if (!placement) {
    showCanvasMessage('Токен размещён в другой сцене. Переключитесь на неё.');
    return;
  }
  setSelectedToken(placement.id);
  showCanvasMessage('Токен уже размещён на этой сцене.');
}

async function placeTokenOnBoard(token: NechronicaToken): Promise<void> {
  if (placingToken) return;
  if (currentSceneTokens().some((entry) => entry.tokenId === token.id)) { focusPlacedToken(token.id); return; }
  const layerId = activeLayerId && sceneView()?.layers.some((layer) => layer.id === activeLayerId && !layer.locked)
    ? activeLayerId
    : sceneView()?.layers.filter((layer) => !layer.locked).at(-1)?.id;
  if (!layerId) { showCanvasMessage('Выберите открытый слой для токена.', true); return; }
  placingToken = true;
  try {
    const position = visibleCenterWorld(64);
    const result = await runCommandWithResult<{ boardTokenId?: string }>('token:place', { tokenId: token.id, layerId, x: position.x, y: position.y, size: 64 });
    if (!result?.boardTokenId) {
      if (currentSceneTokens().some((entry) => entry.tokenId === token.id)) focusPlacedToken(token.id);
      return;
    }
    selectedTokenId = result.boardTokenId;
    showCanvasMessage('Токен добавлен на доску.');
  } finally {
    placingToken = false;
  }
}

/**
 * The token library depends on the visible token/folder metadata and on which
 * tokens are placed in each scene for the "this scene"/"other scene" badge.
 * Moving a placement inside the same scene keeps these sets unchanged.
 */
function tokensLibraryStateSignature(): string {
  const tokens = roomState?.tokens || [];
  const folders = roomState?.tokenFolders || [];
  const sheetsById = new Map((roomState?.sheets || []).map((sheet) => [sheet.id, sheet]));
  const current = currentScene();
  const placedIds = (list: BoardToken[]) => [...new Set(list.map((entry) => entry.tokenId ?? ''))].sort().join('\u0002');
  return [
    currentRoomId ?? '',
    identity?.role ?? '',
    roomState?.system.id ?? '',
    roomState?.system.version ?? '',
    tokenSystemEnabled() ? '1' : '0',
    activeTokenFolderId ?? '',
    tokens.map((token) => [
      token.id,
      token.name,
      token.assetId,
      token.sheetId,
      token.folderId ?? '',
      token.visibleToPlayers ? '1' : '0',
      sheetUsesGallery(sheetsById.get(token.sheetId)) ? sheetGalleryCropSignature(sheetsById.get(token.sheetId)) : '',
    ].join('\u0001')).join('\u0002'),
    folders.map((folder) => [folder.id, folder.name, folder.orderIndex].join('\u0001')).join('\u0002'),
    placedIds(currentSceneTokens()),
    placedIds(boardTokensInScene(current === 'battle' ? 'board' : 'battle')),
  ].join('\u0003');
}

function renderTokensLibrary(): void {
  updateRollToolsShortcuts();
  if (!roomState || !identity || !tokenSystemEnabled()) {
    lastTokensLibrarySignature = undefined;
    tokensList.replaceChildren();
    return;
  }
  const tokens = roomState.tokens || [];
  const folders = roomState.tokenFolders || [];
  if (activeTokenFolderId && !folders.some((folder) => folder.id === activeTokenFolderId)) {
    activeTokenFolderId = undefined;
  }
  const signature = tokensLibraryStateSignature();
  if (signature === lastTokensLibrarySignature) return;
  lastTokensLibrarySignature = signature;
  tokensList.replaceChildren();
  const isGm = identity.role === 'gm';
  if (!tokens.length && !folders.length && !isGm) {
    const empty = document.createElement('li');
    empty.className = 'sheet-catalog-empty-row';
    empty.textContent = 'Пока нет доступных токенов.';
    tokensList.append(empty);
    return;
  }
  const appendToken = (token: NechronicaToken) => {
    const placement = currentSceneTokens().find((entry) => entry.tokenId === token.id);
    const placed = Boolean(placement);
    const placedElsewhere = !placed && Boolean(placementOnOtherScene((entry) => entry.tokenId === token.id));
    const item = document.createElement('li');
    item.className = 'token-library-item';
    const identityBlock = document.createElement('div');
    identityBlock.className = 'token-library-identity';
    const thumb = document.createElement('img');
    thumb.className = 'token-library-thumb';
    thumb.loading = 'lazy';
    thumb.decoding = 'async';
    thumb.src = assetUrl(token.assetId);
    thumb.alt = '';
    const linkedSheet = token.sheetId ? roomState?.sheets?.find((entry) => entry.id === token.sheetId) : undefined;
    const gallerySheet = sheetUsesGallery(linkedSheet);
    let thumbNode: HTMLElement = thumb;
    if (gallerySheet && linkedSheet) {
      applyImageCropStyle(thumb, sheetAssetCrop(linkedSheet, token.assetId));
      const frame = document.createElement('span');
      frame.className = 'token-library-thumb-frame';
      frame.append(thumb);
      thumbNode = frame;
    }
    const copy = document.createElement('div');
    copy.className = 'token-library-copy';
    const name = document.createElement('strong');
    name.textContent = token.name || 'Без имени';
    copy.append(name);
    if (placed || placedElsewhere) {
      const badge = document.createElement('span');
      badge.className = 'panel-note';
      badge.textContent = placed ? 'На этой сцене' : 'На другой сцене';
      copy.append(badge);
    }
    identityBlock.append(thumbNode, copy);
    const actions = document.createElement('div');
    actions.className = 'token-library-actions';
    const open = document.createElement('button');
    open.type = 'button'; open.className = 'sheet-catalog-action'; open.textContent = 'Лист';
    open.addEventListener('click', () => {
      void openSheetById(token.sheetId, false, 'overview');
    });
    actions.append(open);

    if (isGm) {
      const visibility = document.createElement('button');
      visibility.type = 'button';
      visibility.className = 'sheet-catalog-action';
      visibility.textContent = token.visibleToPlayers ? 'Скрыть' : 'Показать';
      visibility.title = token.visibleToPlayers ? 'Скрыть токен от игроков' : 'Показать токен игрокам';
      visibility.setAttribute('aria-pressed', String(token.visibleToPlayers));
      visibility.addEventListener('click', () => {
        void runCommand('token:visibility:set', { tokenId: token.id, visibleToPlayers: !token.visibleToPlayers });
      });

      const place = document.createElement('button');
      place.type = 'button'; place.className = 'sheet-catalog-action'; place.textContent = placed ? 'Показать' : 'На доску';
      place.addEventListener('click', () => { if (placed) focusPlacedToken(token.id); else void placeTokenOnBoard(token); });
      const edit = document.createElement('button');
      edit.type = 'button'; edit.className = 'sheet-catalog-action'; edit.textContent = 'Изменить';
      edit.addEventListener('click', () => openTokenDialog('edit', token));
      const duplicate = document.createElement('button');
      duplicate.type = 'button'; duplicate.className = 'sheet-catalog-action'; duplicate.textContent = 'Дублировать';
      duplicate.addEventListener('click', () => {
        void (async () => {
          const result = await runCommandWithResult<{ tokenId?: string; sheetId?: string }>('token:duplicate', { id: token.id });
          if (!result?.tokenId) return;
          if (result.sheetId) pendingSheetRestoreId = result.sheetId;
          showCanvasMessage('Копия токена создана.');
        })();
      });
      const remove = document.createElement('button');
      remove.type = 'button'; remove.className = 'sheet-catalog-action danger-text'; remove.textContent = 'Удалить';
      remove.addEventListener('click', () => {
        if (!window.confirm(`Удалить токен «${token.name || 'Без имени'}»? Лист и размещение на доске будут удалены.`)) return;
        void runCommand('token:delete', { id: token.id });
      });
      actions.append(visibility, place, edit, duplicate, remove);

      const folderLabel = document.createElement('label');
      folderLabel.className = 'token-library-folder-select';
      folderLabel.textContent = 'Папка';
      const folderSelect = document.createElement('select');
      folderSelect.setAttribute('aria-label', `Папка токена ${token.name || 'Без имени'}`);
      const unfiled = document.createElement('option');
      unfiled.value = '';
      unfiled.textContent = 'Без папки';
      folderSelect.append(unfiled);
      for (const folder of folders) {
        const option = document.createElement('option');
        option.value = folder.id;
        option.textContent = folder.name;
        folderSelect.append(option);
      }
      folderSelect.value = token.folderId ?? '';
      folderSelect.addEventListener('change', () => {
        void runCommand('token:folder:assign', { tokenId: token.id, folderId: folderSelect.value || null });
      });
      folderLabel.append(folderSelect);
      item.append(identityBlock, actions, folderLabel);
    } else {
      item.append(identityBlock, actions);
    }
    tokensList.append(item);
  };

  if (activeTokenFolderId) {
    const folder = folders.find((entry) => entry.id === activeTokenFolderId);
    if (!folder) {
      activeTokenFolderId = undefined;
      renderTokensLibrary();
      return;
    }
    const heading = document.createElement('li');
    heading.className = 'token-library-folder-heading token-library-folder-current';
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'sheet-catalog-action';
    back.textContent = '← Назад';
    back.addEventListener('click', () => {
      activeTokenFolderId = undefined;
      renderTokensLibrary();
    });
    const title = document.createElement('strong');
    title.textContent = folder.name;
    heading.append(back, title);
    const folderTokens = tokens.filter((token) => token.folderId === folder.id);
    if (isGm && isNechronicaRollToolsAvailable()) {
      // A folder, even with one token, is not tied to that NPC sheet:
      // opening rolls here keeps the GM as the author.
      heading.append(makeRollToolsButton());
    }
    tokensList.append(heading);
    if (!folderTokens.length) {
      const empty = document.createElement('li');
      empty.className = 'sheet-catalog-empty-row';
      empty.textContent = 'В этой папке пока нет токенов.';
      tokensList.append(empty);
    } else {
      for (const token of folderTokens) appendToken(token);
    }
    return;
  }

  const unfiledTokens = tokens.filter((token) => token.folderId === null);
  if (unfiledTokens.length) {
    const heading = document.createElement('li');
    heading.className = 'token-library-folder-heading';
    const title = document.createElement('strong');
    title.textContent = 'Несортированные токены';
    heading.append(title);
    tokensList.append(heading);
    for (const token of unfiledTokens) appendToken(token);
  }

  if (folders.length) {
    const heading = document.createElement('li');
    heading.className = 'token-library-folder-heading';
    const title = document.createElement('strong');
    title.textContent = 'Папки';
    heading.append(title);
    tokensList.append(heading);

    for (const folder of folders) {
      const row = document.createElement('li');
      row.className = 'token-library-folder-nav-item';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'token-library-folder-open';
      open.textContent = `▸ ${folder.name}`;
      open.addEventListener('click', () => {
        activeTokenFolderId = folder.id;
        renderTokensLibrary();
      });
      row.append(open);
      if (isGm) {
        const controls = document.createElement('div');
        controls.className = 'token-library-folder-controls';
        const rename = document.createElement('button');
        rename.type = 'button'; rename.className = 'icon-button'; rename.textContent = '✎';
        rename.title = `Переименовать папку «${folder.name}»`;
        rename.setAttribute('aria-label', rename.title);
        rename.addEventListener('click', () => {
          const name = window.prompt('Название папки', folder.name);
          if (name === null) return;
          void runCommand('token:folder:rename', { id: folder.id, name });
        });
        const remove = document.createElement('button');
        remove.type = 'button'; remove.className = 'icon-button'; remove.textContent = '×';
        remove.title = `Удалить папку «${folder.name}»`;
        remove.setAttribute('aria-label', remove.title);
        remove.addEventListener('click', () => {
          if (!window.confirm(`Удалить папку «${folder.name}»? Токены останутся без папки.`)) return;
          void runCommand('token:folder:delete', { id: folder.id });
        });
        if (isNechronicaRollToolsAvailable()) {
          controls.prepend(makeRollToolsButton());
        }
        controls.append(rename, remove);
        row.append(controls);
      }
      tokensList.append(row);
    }
  }
  if (isGm && !unfiledTokens.length && !folders.length) {
    const empty = document.createElement('li');
    empty.className = 'sheet-catalog-empty-row';
    empty.textContent = 'Токенов пока нет.';
    tokensList.append(empty);
  }
}

async function openSheetById(sheetId: string | undefined, compact = false, preview: 'overview' | 'mini' | undefined = undefined): Promise<void> {
  const requestSequence = ++sheetRequestSequence;
  const sheet = sheetId ? roomState?.sheets.find((entry) => entry.id === sheetId) : undefined;
  if (!sheetId) { showCanvasMessage('Лист токена недоступен.', true); return; }
  if (identity?.role === 'player' && (preview || !sheet)) {
    try {
      const endpoint = apiUrl(`/api/sheets/${encodeURIComponent(sheetId)}${preview === 'overview' ? '?view=overview' : ''}`);
      const response = await fetch(endpoint, { cache: 'no-store' });
      if (requestSequence !== sheetRequestSequence) return;
      if (!response.ok) {
        showCanvasMessage('Лист токена недоступен.', true);
        return;
      }
      const result = await response.json() as { sheet: CharacterSheet };
      if (requestSequence !== sheetRequestSequence) return;
      openSheet(result.sheet, compact, preview === 'overview' ? 'player-token-overview' : preview === 'mini' ? 'token-mini' : 'standard');
      return;
    } catch (error) {
      if (requestSequence === sheetRequestSequence) {
        showCanvasMessage(error instanceof Error ? error.message : 'Не удалось открыть лист токена.', true);
      }
      return;
    }
  }
  if (!sheet) { showCanvasMessage('Лист токена недоступен.', true); return; }
  openSheet(sheet, compact, preview === 'overview' ? 'token-overview' : preview === 'mini' ? 'token-mini' : 'standard');
}

function openTokenSheet(token: BoardToken): void {
  if (token.tokenId) {
    const libraryToken = roomState?.tokens?.find((entry) => entry.id === token.tokenId);
    void openSheetById(libraryToken?.sheetId ?? token.sheetId ?? undefined, true, 'mini');
    return;
  }
  void openSheetById(token.sheetId ?? undefined, true, 'mini');
}

async function placeOwnSheetToken(): Promise<void> {
  if (placingToken) return;
  const sheet = openSheetId ? roomState?.sheets.find((entry) => entry.id === openSheetId) : undefined;
  if (!sheet || !identity) return;
  if (sheet.assignedPlayerId !== identity.participantId) { showCanvasMessage('Размещать можно только свой лист.', true); return; }
  if (!sheet.portraitAssetId) { showCanvasMessage('Для создания токена сначала добавьте портрет персонажа.', true); return; }
  const existing = currentSceneTokens().find((entry) => entry.sheetId === sheet.id);
  if (existing) {
    setSelectedToken(existing.id);
    showCanvasMessage('Токен вашего листа уже размещён на этой сцене.');
    return;
  }
  placingToken = true;
  try {
    const position = visibleCenterWorld(64);
    const result = await runCommandWithResult<{ boardTokenId?: string }>('sheet:token:place', { sheetId: sheet.id, x: position.x, y: position.y, size: 64 });
    if (!result?.boardTokenId) {
      const placed = currentSceneTokens().find((entry) => entry.sheetId === sheet.id);
      if (placed) setSelectedToken(placed.id);
      return;
    }
    selectedTokenId = result.boardTokenId;
    showCanvasMessage('Токен добавлен на доску.');
  } finally {
    placingToken = false;
  }
}

function createOwnSheet() {
  const system = roomState?.system;
  if (!identity || !system?.fixed || !system.id) return;
  const name = window.prompt('Имя персонажа', identity.name);
  if (name === null) return;
  openOwnSheetAfterCreate = true;
  void runCommand('sheet:create', { characterName: name.trim() });
}

function openSheetFocusLink(
  sheetId: string,
  collection: 'memories' | 'abilities' | 'weapons' | 'spells',
  itemId: string,
): void {
  const sheet = roomState?.sheets.find((entry) => entry.id === sheetId);
  if (!sheet) {
    showCanvasMessage('Лист персонажа недоступен или у вас нет прав на просмотр.', true);
    return;
  }
  if (sheet.systemId === 'bleach-wtm' && sheet.kind === 'token' && identity?.role !== 'gm') {
    showCanvasMessage('Доступна только опубликованная карточка способности.', true);
    return;
  }
  pendingSheetFocus = { sheetId, collection, id: itemId };
  const url = new URL(location.href);
  url.hash = sheetFocusHash(sheetId, collection, itemId);
  history.replaceState(null, '', url);
  openSheet(sheet, sheet.kind === 'token');
}

/**
 * A system may own a standalone card for a weapon or spell. In that case the
 * card must open without touching the sheet: a hash navigation would trigger
 * the shared deep-link listener and open the whole character sheet.
 */
function openSheetCardLink(
  sheetId: string,
  collection: 'memories' | 'abilities' | 'weapons' | 'spells',
  itemId: string,
): void {
  if ((collection === 'weapons' || collection === 'spells')
    && systemHost.instance?.openSheetCard?.(sheetId, collection, itemId)) {
    return;
  }
  openSheetFocusLink(sheetId, collection, itemId);
}

function openMemoryReference(roll: DiceRollEntry): void {
  const sheetId = roll.reference?.sheetId ?? roll.characterId;
  const memoryId = roll.reference?.itemId;
  if (!sheetId || !memoryId) {
    showCanvasMessage('Ссылка на воспоминание недоступна.', true);
    return;
  }
  openSheetFocusLink(sheetId, 'memories', memoryId);
}

function openAbilityReference(
  roll: DiceRollEntry,
  reference: DiceRollEntry['reference'] = roll.reference,
): void {
  const sheetId = reference?.sheetId ?? roll.characterId;
  const abilityId = reference?.itemId;
  if (!sheetId || !abilityId) {
    showCanvasMessage('Ссылка на способность недоступна.', true);
    return;
  }
  openSheetFocusLink(sheetId, 'abilities', abilityId);
}

function positionCompactSheetPanel(): void {
  sheetPanel.style.left = '0';
  sheetPanel.style.top = '0';
  sheetPanel.style.right = 'auto';
  sheetPanel.style.bottom = '0';
  sheetPanel.style.height = '';
  sheetPanel.style.maxHeight = '';
}

function positionCocPlayerSheetPanel(): void {
  // Fixed full-height left workspace: the sheet covers the room top bar, never
  // pans with the board and always starts at the browser's top edge.
  sheetPanel.style.left = '0';
  sheetPanel.style.top = '0';
  sheetPanel.style.right = 'auto';
  sheetPanel.style.bottom = '0';
  sheetPanel.style.height = '';
  sheetPanel.style.maxHeight = '';
}

function positionSidebarSheetPanel(): void {
  if (sheetPresentationMode === 'coc-player') positionCocPlayerSheetPanel();
  else positionCompactSheetPanel();
}

/**
 * The settings window is a regular draggable floating panel. It opens next to
 * the player sidebar so it never replaces or resizes the sheet itself.
 */
function currentSheetForSettings(): CharacterSheet | undefined {
  if (!openSheetId) return undefined;
  if (openSheetOverride?.id === openSheetId) return openSheetOverride;
  return (roomState?.sheets || []).find((entry) => entry.id === openSheetId);
}

function refreshSheetSettings(sheet: CharacterSheet): void {
  if (sheetSettingsPanel.hidden) return;
  systemHost.renderSettings(sheet, { canEdit: canEditSheet(sheet) });
}

function positionSheetSettingsPanel(): void {
  const rect = measureFloatingPanel(sheetSettingsPanel);
  const width = rect.width || Math.min(360, Math.max(0, window.innerWidth - 24));
  const height = rect.height || Math.min(260, Math.max(0, window.innerHeight - 24));
  const anchor = sheetPanel.hidden ? undefined : sheetPanel.getBoundingClientRect();
  let x = anchor ? anchor.right + 14 : 16;
  if (x + width > window.innerWidth - 12) x = Math.max(12, window.innerWidth - width - 12);
  const y = anchor ? anchor.top + 12 : 80;
  const position = clampFloatingPosition(x, y, width, height, window.innerWidth, window.innerHeight);
  sheetSettingsPanel.style.left = `${position.x}px`;
  sheetSettingsPanel.style.top = `${position.y}px`;
  sheetSettingsPanel.style.right = 'auto';
  sheetSettingsPanel.style.bottom = 'auto';
}

function supportsSheetSettings(sheet: CharacterSheet): boolean {
  return sheet.systemId === 'coc-7th' || sheet.systemId === 'nechronica';
}

function openSheetSettingsPanel(): void {
  const sheet = currentSheetForSettings();
  if (!sheet || !supportsSheetSettings(sheet)) return;
  systemHost.renderSettings(sheet, { canEdit: canEditSheet(sheet) });
  if (sheetSettingsPanel.hidden) {
    sheetSettingsPanel.hidden = false;
    positionSheetSettingsPanel();
  }
  raiseFloatingPanel(sheetSettingsPanel);
  sheetSettingsToggle.setAttribute('aria-expanded', 'true');
}

function closeSheetSettingsPanel(): void {
  if (sheetSettingsPanel.hidden) return;
  sheetSettingsPanel.hidden = true;
  sheetSettingsToggle.setAttribute('aria-expanded', 'false');
}

/** Players in a CoC-7th room get one fixed sheet sidebar instead of the catalog. */
function isCocPlayer(): boolean {
  return identity?.role === 'player'
    && roomState?.system.fixed === true
    && roomState.system.id === 'coc-7th';
}

/** The only character sheet a CoC player may see is their own assignment. */
function cocPlayerAssignedSheet(): CharacterSheet | undefined {
  if (!identity || !roomState || !isCocPlayer()) return undefined;
  const participantId = identity.participantId;
  return (roomState.sheets || []).find((sheet) =>
    sheet.kind === 'character' && sheet.assignedPlayerId === participantId);
}

function updateCocSheetToggleState(): void {
  select<HTMLButtonElement>('#coc-sheet-toggle')
    .setAttribute('aria-expanded', String(cocPlayerSidebarOpen && !sheetPanel.hidden));
}

/**
 * Keeps the top bar in sync with the active room. The regular catalog entry is
 * replaced by the single «Лист» button only for CoC-7th players; the GM keeps
 * the familiar list, create, assign and edit flow unchanged.
 */
function updateCocPlayerSheetControls(): void {
  const cocPlayer = isCocPlayer();
  const sheetsToggle = select<HTMLButtonElement>('#sheets-toggle');
  const cocToggle = select<HTMLButtonElement>('#coc-sheet-toggle');
  sheetsToggle.hidden = cocPlayer;
  cocToggle.hidden = !cocPlayer;
  if (cocPlayer) {
    sheetsPanel.hidden = true;
    sheetsToggle.setAttribute('aria-expanded', 'false');
  } else if (cocPlayerSidebarOpen) {
    // The room moved away from CoC-7th; never leave a player-specific sidebar
    // attached to another system.
    closeSheetPanel();
  }
  updateCocSheetToggleState();
}

/**
 * Empty state for a CoC player without an assignment. It reuses the same
 * static sidebar and system renderer shell, so assigning a sheet later only
 * swaps the content — no room reload or re-login is required.
 */
function renderCocPlayerEmptyPanel(): void {
  cocPlayerSidebarOpen = true;
  openSheetId = undefined;
  openSheetOverride = undefined;
  sheetPresentationMode = 'coc-player';
  sheetPanelCompact = true;
  sheetDialogMode = DEFAULT_SHEET_PANEL_MODE;
  sheetGeneration += 1;
  editingAbilityId = undefined;
  systemRollControlsHome.hidden = false;
  closeSheetRollPanel();
  systemHost.closeTransientUi();
  sheetPanel.hidden = false;
  sheetPanel.classList.add('is-compact-sheet', 'is-coc-player-sheet', 'is-coc-empty');
  sheetPanel.classList.remove('is-token-sheet', 'is-token-viewer', 'is-token-viewer-player', 'nechronica-theme', 'bleach-theme', 'is-collapsed');
  sheetCollapse.hidden = true;
  sheetNameHeading.textContent = 'Лист персонажа';
  sheetNameHeading.title = '';
  sheetNameHeading.classList.remove('is-editable');
  sheetNameHeading.removeAttribute('role');
  sheetNameHeading.removeAttribute('tabindex');
  applyBoardFont(sheetNameHeading, undefined);
  sheetOwnerLabel.textContent = 'Персонаж не назначен';
  sheetOwnerLabel.title = sheetOwnerLabel.textContent;
  sheetSystemLabel.textContent = 'Call of Cthulhu · 7-я редакция';
  sheetSystemLabel.title = sheetSystemLabel.textContent;
  delete sheetPortrait.dataset.assetId;
  sheetPortrait.hidden = true;
  sheetPortrait.removeAttribute('src');
  sheetPortraitFallback.hidden = false;
  sheetPortraitFallback.textContent = '?';
  sheetEditToggle.hidden = true;
  sheetEditToggle.setAttribute('aria-pressed', 'false');
  sheetSettingsToggle.hidden = true;
  sheetSettingsToggle.setAttribute('aria-expanded', 'false');
  closeSheetSettingsPanel();
  sheetTokenPlace.hidden = true;
  sheetHeaderActions.replaceChildren();
  sheetHeaderPrimaryActions.replaceChildren();
  sheetContent.replaceChildren();
  sheetContent.hidden = true;
  sheetEmptyState.hidden = false;
  sheetMessage.textContent = '';
  positionCocPlayerSheetPanel();
  raiseFloatingPanel(sheetPanel);
  updateCocSheetToggleState();
}

/** Reflects assignment changes without re-opening the room or losing state. */
function syncCocPlayerSheetPanel(): void {
  if (!cocPlayerSidebarOpen || !isCocPlayer()) return;
  const assigned = cocPlayerAssignedSheet();
  if (!assigned) {
    renderCocPlayerEmptyPanel();
    return;
  }
  const sameSheet = !sheetPanel.hidden
    && openSheetId === assigned.id
    && sheetPresentationMode === 'coc-player'
    && sheetPanel.classList.contains('is-coc-player-sheet');
  if (sameSheet) renderSheetPanel();
  else openSheet(assigned, true, 'coc-player');
  updateCocSheetToggleState();
}

function openCocPlayerSheet(): void {
  if (!isCocPlayer()) return;
  cocPlayerSidebarOpen = true;
  syncCocPlayerSheetPanel();
  updateCocSheetToggleState();
}

/**
 * The compact sidebar overwrites the inline geometry with viewport edges.
 * When the user returns to a regular sheet, the saved floating position is
 * restored so a token sheet never moves the ordinary panel.
 */
function restoreFloatingSheetGeometry(): void {
  if (!identity) return;
  const preference = readSheetPanelPreference(localStorage, roomStorageScope(), identity.participantId);
  if (preference?.x == null || preference?.y == null) return;
  sheetPanel.style.left = `${preference.x}px`;
  sheetPanel.style.top = `${preference.y}px`;
  sheetPanel.style.right = 'auto';
  sheetPanel.style.bottom = 'auto';
}

function isReadOnlyTokenOverview(mode: SheetPresentationMode, sheet: CharacterSheet): boolean {
  const isOverview = mode === 'token-overview' || mode === 'player-token-overview';
  const gmManagedOverview = identity?.role === 'gm'
    && (sheet.systemId === 'bleach-wtm' || sheet.systemId === 'nechronica');
  return isOverview && !gmManagedOverview;
}

function openSheet(sheet: CharacterSheet, compact = false, presentation: SheetPresentationMode = 'standard') {
  closeSheetRollPanel();
  if (!pendingSheetFocus || pendingSheetFocus.sheetId !== sheet.id) {
    if (location.hash) history.replaceState(null, '', `${location.pathname}${location.search}`);
  }
  const wasHidden = sheetPanel.hidden;
  const wasCompact = sheetPanelCompact;
  const modeChanged = compact !== sheetPanelCompact;
  const cocPlayer = presentation === 'coc-player';
  if (cocPlayer) cocPlayerSidebarOpen = true;
  sheetPanelCompact = compact;
  sheetPresentationMode = presentation;
  openSheetOverride = sheet.kind === 'token' && presentation === 'player-token-overview' ? sheet : undefined;
  sheetPanel.classList.toggle('is-token-viewer', isReadOnlyTokenOverview(presentation, sheet));
  sheetPanel.classList.toggle('is-token-viewer-player', presentation === 'player-token-overview');
  sheetPanel.classList.toggle('is-compact-sheet', compact);
  sheetPanel.classList.toggle('is-coc-player-sheet', cocPlayer);
  sheetPanel.classList.toggle('is-token-sheet', compact && sheet.kind === 'token');
  sheetPanel.classList.remove('is-coc-empty');
  sheetCollapse.hidden = !cocPlayer && compact;
  sheetSettingsToggle.hidden = !supportsSheetSettings(sheet);
  if (!supportsSheetSettings(sheet)) closeSheetSettingsPanel();
  sheetEmptyState.hidden = true;
  sheetContent.hidden = false;
  // The fixed sidebar is always expanded when it opens.
  if (compact && sheetPanel.classList.contains('is-collapsed')) setSheetCollapsed(false, false);
  openSheetId = sheet.id;
  sheetDialogMode = DEFAULT_SHEET_PANEL_MODE;
  sheetGeneration += 1;
  editingAbilityId = undefined;
  sheetMessage.textContent = '';
  sheetPanel.hidden = false;
  raiseFloatingPanel(sheetPanel);
  renderSheetPanel();
  // Switching tokens in the already open panel must not re-position or
  // re-measure it: only a real open/mode change touches the geometry.
  if (compact) positionSidebarSheetPanel();
  else {
    if (wasCompact) restoreFloatingSheetGeometry();
    if (wasHidden || modeChanged) clampFloatingPanel(sheetPanel);
  }
  if (!compact) saveSheetPanelPreference();
  updateCocSheetToggleState();
}

function closeSheetPanel() {
  closeSheetRollPanel();
  closeSheetSettingsPanel();
  systemHost.closeTransientUi();
  const wasCompact = sheetPanelCompact;
  cocPlayerSidebarOpen = false;
  sheetGeneration += 1;
  openSheetId = undefined;
  openSheetOverride = undefined;
  sheetPresentationMode = 'standard';
  editingAbilityId = undefined;
  sheetPanel.hidden = true;
  sheetPanelCompact = false;
  systemRollControlsHome.hidden = false;
  sheetCollapse.hidden = false;
  sheetSettingsToggle.hidden = true;
  sheetSettingsToggle.setAttribute('aria-expanded', 'false');
  sheetEmptyState.hidden = true;
  sheetContent.hidden = false;
  sheetPanel.classList.remove('nechronica-theme', 'is-compact-sheet', 'is-coc-player-sheet', 'is-coc-empty', 'is-token-sheet', 'is-token-viewer', 'is-token-viewer-player');
  saveSheetPanelPreference(wasCompact);
  updateCocSheetToggleState();
}

function canRenameSheetInHeader(sheet: CharacterSheet): boolean {
  // Bleach-WTM sheets have no profile name field in the body, so the header is
  // the single rename entry point. View mode and read-only overviews stay out.
  if (sheet.systemId !== 'bleach-wtm' || sheetDialogMode !== 'edit') return false;
  if (isReadOnlyTokenOverview(sheetPresentationMode, sheet)) return false;
  return canEditSheet(sheet);
}

function beginSheetHeaderRename(sheet: CharacterSheet): void {
  if (sheetNameHeading.querySelector('.sheet-name-input')) return;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'sheet-name-input';
  input.maxLength = 80;
  input.placeholder = 'Без имени';
  input.value = sheet.characterName;
  input.setAttribute('aria-label', 'Имя персонажа');
  let settled = false;
  const restore = (nextName: string) => {
    sheetNameHeading.textContent = nextName || 'Без имени';
    applyBoardFont(sheetNameHeading, sheet.fontFamily);
  };
  const finish = (commit: boolean) => {
    if (settled) return;
    settled = true;
    const next = input.value.trim();
    if (commit && next !== sheet.characterName) {
      // Show the new name immediately; the room state confirms it everywhere.
      restore(next);
      void runCommand('sheet:update', { id: sheet.id, changes: { characterName: next } }).then((ok) => {
        if (ok || !sheetNameHeading.isConnected) return;
        restore(sheet.characterName);
      });
    } else {
      restore(sheet.characterName);
    }
  };
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      finish(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      finish(false);
    }
  });
  input.addEventListener('blur', () => finish(true));
  sheetNameHeading.replaceChildren(input);
  input.focus();
  input.select();
}

function startSheetHeaderRename(): void {
  const sheet = currentSheetForSettings();
  if (!sheet || sheetPanel.hidden || !canRenameSheetInHeader(sheet)) return;
  beginSheetHeaderRename(sheet);
}

function canOpenSheetRoll(sheet: CharacterSheet): boolean {
  if (!identity || !roomState || !canPrepareSheetRoll(sheet)) return false;
  const active = roomState.system;
  if (!active.fixed || !active.id || !active.version
    || sheet.systemId !== active.id || sheet.systemVersion !== active.version) {
    showCanvasMessage('В комнате не закреплена доступная игровая система.', true);
    return false;
  }
  const assignedPlayerId = sheet.assignedPlayerId;
  if (!assignedPlayerId) {
    showCanvasMessage('Лист не назначен игроку — бросок недоступен.', true);
    return false;
  }
  if (identity.role === 'gm' && !roomState.participants.some((participant) => participant.participantId === assignedPlayerId && participant.role === 'player')) {
    showCanvasMessage('Назначенный игрок не подключён, бросок от его имени недоступен.', true);
    return false;
  }
  return true;
}

function prepareSheetRoll(sheet: CharacterSheet, key: SheetCharacteristicKey, characteristicName: string) {
  if (!canOpenSheetRoll(sheet)) return;
  pendingRollContext = buildSheetRollContext(sheet, key, characteristicName);
  openSheetRollPanel(characteristicName);
}

/**
 * Opens the same core roll window for a system-defined value. The difficulty
 * travels with the check so the module can lock the field; the server still
 * re-resolves it from `systemData` when the roll is submitted.
 */
function prepareSheetCheckRoll(sheet: CharacterSheet, check: SheetCheckRollContext) {
  if (!canOpenSheetRoll(sheet)) return;
  if (!Number.isSafeInteger(check.difficulty) || check.difficulty < 0 || check.difficulty > 9999) {
    showCanvasMessage('У проверки нет корректного значения — бросок недоступен.', true);
    return;
  }
  pendingRollContext = {
    characteristicName: check.name,
    characteristicBonus: check.difficulty,
    characterId: sheet.id,
    characterOwnerId: sheet.assignedPlayerId ?? '',
    check: { ...check },
  };
  openSheetRollPanel(check.name);
}

function renderSheetPanel() {
  const sheet = openSheetId
    ? openSheetOverride?.id === openSheetId
      ? openSheetOverride
      : (roomState?.sheets || []).find((entry) => entry.id === openSheetId)
    : undefined;
  if (cocPlayerSidebarOpen && sheetPresentationMode === 'coc-player') {
    const assigned = cocPlayerAssignedSheet();
    if (!assigned) {
      renderCocPlayerEmptyPanel();
      return;
    }
    if (!sheet) {
      openSheet(assigned, true, 'coc-player');
      return;
    }
  }
  if (!sheet || !identity || !roomState) {
    const wasCompact = sheetPanelCompact;
    cocPlayerSidebarOpen = false;
    openSheetId = undefined;
    openSheetOverride = undefined;
    sheetPresentationMode = 'standard';
    systemRollControlsHome.hidden = false;
    sheetPanel.hidden = true;
    sheetPanelCompact = false;
    sheetCollapse.hidden = false;
    sheetSettingsToggle.hidden = true;
    closeSheetSettingsPanel();
    sheetEmptyState.hidden = true;
    sheetContent.hidden = false;
    sheetPanel.classList.remove('nechronica-theme', 'bleach-theme', 'is-compact-sheet', 'is-coc-player-sheet', 'is-coc-empty', 'is-token-sheet', 'is-token-viewer', 'is-token-viewer-player');
    sheetHeaderActions.replaceChildren();
    sheetHeaderPrimaryActions.replaceChildren();
    closeSheetRollPanel();
    systemHost.closeTransientUi();
    saveSheetPanelPreference(wasCompact);
    updateCocSheetToggleState();
    return;
  }
  const cocPlayer = sheetPresentationMode === 'coc-player';
  sheetPanel.classList.toggle('is-coc-player-sheet', cocPlayer);
  sheetPanel.classList.remove('is-coc-empty');
  // The CoC player rail is collapsible; compact token sheets keep the shared
  // compact header without the collapse control.
  sheetCollapse.hidden = !cocPlayer && sheetPanelCompact;
  sheetSettingsToggle.hidden = !supportsSheetSettings(sheet);
  if (cocPlayer) {
    const collapsed = sheetPanel.classList.contains('is-collapsed');
    sheetCollapse.textContent = collapsed ? '›' : '‹';
    sheetCollapse.title = collapsed ? 'Развернуть лист' : 'Свернуть лист';
    sheetCollapse.setAttribute('aria-label', sheetCollapse.title);
  }
  if (!supportsSheetSettings(sheet)) closeSheetSettingsPanel();
  sheetEmptyState.hidden = true;
  sheetContent.hidden = false;
  sheetPanel.classList.toggle('nechronica-theme', sheet.systemId === 'nechronica');
  sheetPanel.classList.toggle('bleach-theme', sheet.systemId === 'bleach-wtm');
  sheetPanel.classList.toggle('is-token-sheet', sheetPanelCompact && sheet.kind === 'token');
  const focus = pendingSheetFocus?.sheetId === sheet.id ? pendingSheetFocus : undefined;
  const readOnlyTokenOverview = isReadOnlyTokenOverview(sheetPresentationMode, sheet);
  const canEdit = !readOnlyTokenOverview && canEditSheet(sheet);
  // Only a player may raise a hand, and only from their own assigned character
  // sheet: NPC/token sheets and GM-managed views never expose the control.
  const canRaiseHand = identity.role === 'player'
    && sheet.kind === 'character'
    && sheet.assignedPlayerId === identity.participantId
    && sheet.systemId !== 'coc-7th';
  handRaiseWrap.hidden = !canRaiseHand;
  if (handRaiseWrap.hidden) closeHandRaiseMenu();
  systemRollControlsHome.hidden = sheet.systemId === 'nechronica' && readOnlyTokenOverview && identity.role !== 'gm';
  if (!canEdit) sheetDialogMode = DEFAULT_SHEET_PANEL_MODE;
  const renameInHeader = canRenameSheetInHeader(sheet);
  if (!renameInHeader || !sheetNameHeading.querySelector('.sheet-name-input')) {
    sheetNameHeading.textContent = sheet.characterName || 'Без имени';
    applyBoardFont(sheetNameHeading, sheet.fontFamily);
  }
  sheetNameHeading.classList.toggle('is-editable', renameInHeader);
  if (renameInHeader) {
    sheetNameHeading.setAttribute('role', 'button');
    sheetNameHeading.tabIndex = 0;
    sheetNameHeading.title = 'Нажмите, чтобы изменить имя';
  } else {
    sheetNameHeading.removeAttribute('role');
    sheetNameHeading.removeAttribute('tabindex');
    sheetNameHeading.title = sheet.characterName || '';
  }
  sheetOwnerLabel.textContent = sheet.assignedPlayerName
    ? `Игрок: ${sheet.assignedPlayerName}`
    : sheet.kind === 'token' && (sheetPanelCompact || sheet.systemId === 'bleach-wtm') ? 'NPC-токен' : 'Не назначен';
  sheetOwnerLabel.title = sheetOwnerLabel.textContent;
  const systemModule = findSystemMetadata(sheet.systemId, sheet.systemVersion);
  const systemName = systemModule?.name ?? sheet.systemId;
  // The compact sidebar only keeps the essentials: name and version.
  sheetSystemLabel.textContent = sheetPanelCompact
    ? `${systemName} · версия ${sheet.systemVersion}`
    : `${systemName} · версия ${sheet.systemVersion} · схема ${sheet.schemaVersion}${sheet.creatorName !== sheet.assignedPlayerName ? ` · создатель: ${sheet.creatorName}` : ''}`;
  sheetSystemLabel.title = sheetSystemLabel.textContent;
  if (sheet.portraitAssetId) {
    if (sheetPortrait.dataset.assetId !== sheet.portraitAssetId) {
      sheetPortrait.dataset.assetId = sheet.portraitAssetId;
      sheetPortrait.src = assetUrl(sheet.portraitAssetId);
    }
    applyImageCropStyle(
      sheetPortrait,
      sheetUsesGallery(sheet) ? sheetAssetCrop(sheet, sheet.portraitAssetId) : undefined,
    );
    sheetPortrait.alt = `Портрет ${sheet.characterName || sheet.assignedPlayerName || sheet.creatorName}`;
    sheetPortrait.hidden = false;
    sheetPortraitFallback.hidden = true;
  } else {
    delete sheetPortrait.dataset.assetId;
    applyImageCropStyle(sheetPortrait, undefined);
    sheetPortrait.hidden = true;
    sheetPortrait.removeAttribute('src');
    sheetPortraitFallback.hidden = false;
    sheetPortraitFallback.textContent = sheetInitial(sheet.characterName || sheet.assignedPlayerName || sheet.creatorName);
  }
  sheetEditToggle.hidden = !canEdit;
  if (cocPlayer) {
    // The CoC header is icon-only; the state stays visible through the pressed
    // style and the tooltip.
    const editing = sheetDialogMode === 'edit';
    sheetEditToggle.textContent = '✎';
    sheetEditToggle.title = editing ? 'Вернуться в режим просмотра' : 'Редактировать лист';
    sheetEditToggle.setAttribute('aria-label', sheetEditToggle.title);
    sheetEditToggle.classList.toggle('is-active', editing);
  } else {
    sheetEditToggle.textContent = sheetDialogMode === 'edit' ? 'Просмотр' : sheetPanelCompact ? 'Ред.' : 'Редактировать';
    sheetEditToggle.title = sheetDialogMode === 'edit' ? 'Вернуться в режим просмотра' : 'Редактировать лист';
    sheetEditToggle.classList.remove('is-active');
  }
  sheetEditToggle.setAttribute('aria-pressed', String(sheetDialogMode === 'edit'));
  const ownCharacterSheet = identity?.role === 'player'
    && tokenSystemEnabled()
    && sheet.kind === 'character'
    && sheet.assignedPlayerId === identity.participantId;
  const ownTokenPlacement = ownCharacterSheet ? currentSceneTokens().find((entry) => entry.sheetId === sheet.id) : undefined;
  const ownTokenElsewhere = ownCharacterSheet && !ownTokenPlacement
    ? Boolean(placementOnOtherScene((entry) => entry.sheetId === sheet.id))
    : false;
  sheetTokenPlace.hidden = !ownCharacterSheet;
  sheetTokenPlace.textContent = ownTokenPlacement ? 'Показать токен' : 'Создать токен';
  sheetTokenPlace.title = !sheet.portraitAssetId
    ? 'Для создания токена сначала добавьте портрет персонажа'
    : ownTokenPlacement ? 'Токен уже на этой сцене — перейти к нему'
      : ownTokenElsewhere ? 'На другой сцене уже есть размещение — создать независимое размещение здесь'
        : 'Создать токен из портрета и добавить на доску';
  const editing = canChangeSheetStructure(sheetDialogMode, canEdit);
  const activeSystem = roomState.system;
  const moduleRendersSheet = systemHost.ownsProfile
    && Boolean(systemHost.instance)
    && Boolean(activeSystem.id && activeSystem.version)
    && sheet.systemId === activeSystem.id
    && sheet.systemVersion === activeSystem.version;
  if (moduleRendersSheet) {
    // System modules own replacement of their sheet DOM. Clearing the shared
    // container here would detach the scrollable tab body before the module
    // can read or keep its scroll position; only drop core placeholders.
    for (const child of [...sheetContent.children]) {
      if (child.classList.contains('sheet-placeholder-section')
        || child.classList.contains('sheet-identity-section')) child.remove();
    }
  } else {
    sheetContent.replaceChildren();
  }
  sheetHeaderActions.replaceChildren();
  sheetHeaderPrimaryActions.replaceChildren();

  if (editing && !systemHost.ownsProfile) {
    const identitySection = sheetSection('Персонаж', 'sheet-identity-section');
    const fields = document.createElement('div'); fields.className = 'sheet-fields';
    const nameLabel = document.createElement('label'); nameLabel.textContent = 'Имя персонажа';
    const nameInput = document.createElement('input'); nameInput.maxLength = 80; nameInput.value = sheet.characterName; nameInput.placeholder = 'Без имени';
    nameInput.addEventListener('change', () => void runCommand('sheet:update', { id: sheet.id, changes: { characterName: nameInput.value } }));
    nameLabel.append(nameInput);
    const portraitRow = document.createElement('div'); portraitRow.className = 'sheet-portrait-actions';
    const pickPortrait = document.createElement('button'); pickPortrait.type = 'button'; pickPortrait.className = 'secondary'; pickPortrait.textContent = 'Выбрать портрет';
    pickPortrait.addEventListener('click', () => openAssetPicker('sheet-portrait'));
    portraitRow.append(pickPortrait);
    if (sheet.portraitAssetId) {
      const clearPortrait = document.createElement('button'); clearPortrait.type = 'button'; clearPortrait.className = 'secondary danger-text'; clearPortrait.textContent = 'Убрать портрет';
      clearPortrait.addEventListener('click', () => void runCommand('sheet:update', { id: sheet.id, changes: { portraitAssetId: null } }));
      portraitRow.append(clearPortrait);
    }
    fields.append(nameLabel, portraitRow);
    const fontLabel = document.createElement('label'); fontLabel.textContent = 'Шрифт имени и текста';
    const fontSelect = document.createElement('select');
    for (const font of BOARD_FONT_OPTIONS) { const option = document.createElement('option'); option.value = font.value; option.textContent = font.label; fontSelect.append(option); }
    fontSelect.value = sheet.fontFamily || 'default';
    fontSelect.addEventListener('change', () => void runCommand('sheet:update', { id: sheet.id, changes: { fontFamily: fontSelect.value } }));
    fontLabel.append(fontSelect);
    fields.append(fontLabel);
    identitySection.append(fields);
    sheetContent.append(identitySection);
  }

  const active = roomState.system;
  if (!active.id || !active.version || sheet.systemId !== active.id || sheet.systemVersion !== active.version) {
    closeSheetSettingsPanel();
    const mismatch = sheetSection('Лист персонажа', 'sheet-placeholder-section');
    const note = document.createElement('p');
    note.className = 'panel-note';
    note.textContent = 'Лист относится к другой игровой системе.';
    mismatch.append(note);
    sheetContent.append(mismatch);
    return;
  }
  if (!systemHost.instance) {
    const loading = sheetSection('Лист персонажа', 'sheet-placeholder-section');
    const note = document.createElement('p');
    note.className = 'panel-note';
    note.textContent = systemLoadError ?? 'Системный модуль загружается…';
    note.classList.toggle('error-text', Boolean(systemLoadError));
    loading.append(note);
    sheetContent.append(loading);
    return;
  }
  systemHost.renderSheet(sheet, {
    editing,
    canEdit,
    canRoll: readOnlyTokenOverview
      ? false
      : sheet.systemId === 'bleach-wtm' ? canEdit : canPrepareSheetRoll(sheet),
    ...(focus ? { focus: { collection: focus.collection, id: focus.id } } : {}),
  });
  // POW or any other sheet field may change while the settings window is open;
  // refresh its derived values together with the main sheet.
  refreshSheetSettings(sheet);
  if (focus) pendingSheetFocus = undefined;
}

function setNoteMessage(message: string) { select<HTMLElement>('#note-message').textContent = message; }
function clearNoteContent() { select<HTMLElement>('#note-view-body').textContent = ''; select<HTMLElement>('#note-view-images').replaceChildren(); }
function closeNoteDialog() { noteRequestSequence += 1; noteDialog.close(); openNoteId = undefined; editingNoteId = undefined; clearNoteContent(); }

function noteEndpoint(kind: 'board' | 'personal', id: string): string {
  return apiUrl(`${kind === 'personal' ? '/api/personal-notes' : '/api/notes'}/${encodeURIComponent(id)}`);
}

function noteCollectionEndpoint(kind: 'board' | 'personal'): string {
  return apiUrl(kind === 'personal' ? '/api/personal-notes' : '/api/notes');
}

async function openNote(id: string, kind: 'board' | 'personal' = 'board') {
  const requestSequence = ++noteRequestSequence;
  try {
    const response = await fetch(noteEndpoint(kind, id), { cache: 'no-store' });
    if (requestSequence !== noteRequestSequence) return;
    if (!response.ok) {
      if (openNoteId === id) closeNoteDialog();
      else showCanvasMessage('У вас больше нет доступа к этой заметке.', true);
      return;
    }
    const note = (await response.json() as { note: NoteRecord }).note;
    if (requestSequence !== noteRequestSequence) return;
    openNoteId = id; editingNoteId = id; noteDialogMode = 'view'; noteEditorKind = kind;
    select<HTMLElement>('#note-dialog-heading').textContent = note.title;
    select<HTMLElement>('#note-privacy').textContent = kind === 'personal' ? 'Личная заметка · видна владельцу и ведущему' : note.access === 'gm-only' ? 'Только ведущий' : note.access === 'selected-players' ? 'Выбранные игроки' : 'Все игроки';
    select<HTMLTextAreaElement>('#note-body').hidden = true;
    select<HTMLInputElement>('#note-title').hidden = true;
    select<HTMLLabelElement>('label[for="note-title"]').hidden = true;
    select<HTMLLabelElement>('label[for="note-access"]').hidden = true;
    select<HTMLSelectElement>('#note-access').hidden = true;
    select<HTMLLabelElement>('label[for="note-marker-type"]').hidden = true;
    select<HTMLSelectElement>('#note-marker-type').hidden = true;
    select<HTMLLabelElement>('label[for="note-body"]').hidden = true;
    select<HTMLElement>('#note-participants').hidden = true;
    select<HTMLElement>('.note-assets').hidden = true;
    select<HTMLElement>('#note-marker-text-row').hidden = true; select<HTMLElement>('#note-marker-image-row').hidden = true;
    select<HTMLLabelElement>('label[for="note-font-family"]').hidden = true;
    select<HTMLSelectElement>('#note-font-family').hidden = true;
    const body = select<HTMLElement>('#note-view-body'); body.textContent = note.body; body.hidden = false;
    applyBoardFont(body, note.fontFamily);
    const images = select<HTMLElement>('#note-view-images'); images.replaceChildren(); images.hidden = note.images.length === 0;
    for (const asset of note.images) { const image = document.createElement('img'); image.src = assetUrl(asset.id); image.alt = asset.originalName; image.loading = 'lazy'; images.append(image); }
    select<HTMLButtonElement>('#note-save').hidden = true;
    select<HTMLButtonElement>('#note-place-marker').hidden = kind === 'personal';
    const canEdit = kind === 'personal'
      ? identity?.role === 'player' && note.ownerId === identity?.participantId
      : identity?.role === 'gm';
    const edit = select<HTMLButtonElement>('#note-edit'); edit.hidden = !canEdit;
    setNoteMessage('');
    if (!noteDialog.open) noteDialog.showModal();
  } catch { setNoteMessage('Не удалось загрузить заметку. Проверьте соединение.'); }
}

function openNoteEditor(note?: NoteRecord, kind: 'board' | 'personal' = 'board') {
  if (kind === 'board') {
    if (identity?.role !== 'gm') return;
  } else {
    if (identity?.role !== 'player') return;
    if (note && note.ownerId !== identity.participantId) return;
  }
  noteEditorKind = kind;
  noteRequestSequence += 1;
  noteEditorGeneration += 1;
  editingNoteId = note?.id; openNoteId = note?.id; noteDialogMode = 'edit';
  select<HTMLElement>('#note-dialog-heading').textContent = kind === 'personal' ? note ? 'Редактирование личной заметки' : 'Новая личная заметка' : note ? 'Редактирование заметки' : 'Новая заметка';
  select<HTMLElement>('#note-privacy').textContent = kind === 'personal' ? 'Личная заметка · видна владельцу и ведущему' : note ? 'Настройки доступа' : 'Черновик';
  select<HTMLInputElement>('#note-title').value = note?.title || '';
  select<HTMLTextAreaElement>('#note-body').value = note?.body || '';
  select<HTMLSelectElement>('#note-access').value = note?.access || 'gm-only';
  select<HTMLSelectElement>('#note-font-family').value = note?.fontFamily || 'default';
  applyBoardFont(select<HTMLTextAreaElement>('#note-body'), note?.fontFamily);
  const noteFontSelect = select<HTMLSelectElement>('#note-font-family');
  noteFontSelect.onchange = () => applyBoardFont(select<HTMLTextAreaElement>('#note-body'), isBoardFontFamily(noteFontSelect.value) ? noteFontSelect.value : 'default');
  select<HTMLSelectElement>('#note-marker-type').value = kind === 'personal' ? 'text' : note?.markerType || 'text';
  select<HTMLInputElement>('#note-marker-text').value = note?.markerText === note?.title ? '' : note?.markerText || '';
  selectedMarkerAssetId = kind === 'personal' ? undefined : note?.markerAssetId;
  updateMarkerEditorFields();
  select<HTMLInputElement>('#note-title').hidden = false;
  select<HTMLTextAreaElement>('#note-body').hidden = false;
  select<HTMLLabelElement>('label[for="note-title"]').hidden = false;
  select<HTMLLabelElement>('label[for="note-access"]').hidden = kind === 'personal';
  select<HTMLSelectElement>('#note-access').hidden = kind === 'personal';
  select<HTMLLabelElement>('label[for="note-marker-type"]').hidden = kind === 'personal';
  select<HTMLSelectElement>('#note-marker-type').hidden = kind === 'personal';
  if (kind === 'personal') {
    select<HTMLElement>('#note-marker-text-row').hidden = true;
    select<HTMLElement>('#note-marker-image-row').hidden = true;
  }
  select<HTMLLabelElement>('label[for="note-body"]').hidden = false;
  select<HTMLLabelElement>('label[for="note-font-family"]').hidden = false;
  select<HTMLSelectElement>('#note-font-family').hidden = false;
  select<HTMLElement>('#note-view-body').hidden = true; select<HTMLElement>('#note-view-images').hidden = true;
  select<HTMLElement>('.note-assets').hidden = false;
  const participantWrap = select<HTMLElement>('#note-participants'); participantWrap.hidden = true;
  const participantList = select<HTMLElement>('#note-participant-list'); participantList.replaceChildren();
  const participants = roomState?.participants.filter((person) => person.role === 'player') || [];
  for (const person of participants) {
    const label = document.createElement('label'); label.className = 'note-participant-row'; const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.value = person.participantId; checkbox.checked = note?.selectedParticipantIds.includes(person.participantId) || false;
    label.append(checkbox, document.createTextNode(person.name)); participantList.append(label);
  }
  const onlineIds = new Set(participants.map((person) => person.participantId));
  for (const participantId of note?.selectedParticipantIds || []) {
    if (onlineIds.has(participantId)) continue;
    const label = document.createElement('label'); label.className = 'note-participant-row';
    const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.value = participantId; checkbox.checked = true;
    label.append(checkbox, document.createTextNode(`Отключённый участник · ${participantId.slice(0, 8)}`)); participantList.append(label);
  }
  participantWrap.hidden = kind === 'personal' || select<HTMLSelectElement>('#note-access').value !== 'selected-players';
  editingAssetIds = [...(note?.assetIds || [])]; renderNoteAttachments();
  select<HTMLButtonElement>('#note-save').hidden = false;
  select<HTMLButtonElement>('#note-place-marker').hidden = true;
  select<HTMLButtonElement>('#note-edit').hidden = true;
  setNoteMessage(''); if (!noteDialog.open) noteDialog.showModal();
}

function updateMarkerEditorFields() {
  const imageMode = select<HTMLSelectElement>('#note-marker-type').value === 'image';
  select<HTMLElement>('#note-marker-text-row').hidden = imageMode;
  select<HTMLElement>('#note-marker-image-row').hidden = !imageMode;
  const asset = roomState?.assets?.find((entry) => entry.id === selectedMarkerAssetId);
  select<HTMLElement>('#note-marker-image-name').textContent = asset?.originalName || (selectedMarkerAssetId ? 'Выбранное изображение' : 'Изображение не выбрано');
}

function renderNoteAttachments() {
  const selected = select<HTMLElement>('#note-selected-assets'); selected.replaceChildren();
  for (const id of editingAssetIds) {
    const asset = roomState?.assets?.find((entry) => entry.id === id); if (!asset) continue;
    const item = document.createElement('div'); item.className = 'note-attachment-thumb';
    const image = document.createElement('img'); image.src = assetUrl(id); image.alt = asset.originalName; image.title = asset.originalName;
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×'; remove.title = 'Убрать из заметки'; remove.addEventListener('click', () => { editingAssetIds = editingAssetIds.filter((entry) => entry !== id); renderNoteAttachments(); });
    item.append(image, remove); selected.append(item);
  }
}

function renderAssetPicker() {
  const grid = select<HTMLElement>('#asset-picker-grid'); grid.replaceChildren();
  const singleChoice = assetPickerMode === 'marker' || assetPickerMode === 'sheet-portrait' || assetPickerMode === 'ability' || assetPickerMode === 'sheet-item' || assetPickerMode === 'token-image';
  for (const asset of accessibleAssets()) {
    const label = document.createElement('label'); label.className = 'asset-picker-item';
    const input = document.createElement('input'); input.type = singleChoice ? 'radio' : 'checkbox'; input.name = 'asset-picker-selection'; input.value = asset.id;
    input.checked = assetPickerMode === 'marker' ? asset.id === selectedMarkerAssetId
      : assetPickerMode === 'sheet-portrait' ? asset.id === selectedSheetPortraitAssetId
        : assetPickerMode === 'ability' ? asset.id === selectedAbilityAssetId
          : assetPickerMode === 'sheet-item' ? asset.id === selectedSheetItemAssetId
            : assetPickerMode === 'token-image' ? asset.id === selectedTokenAssetId
              : assetPickerMode === 'sheet-gallery' ? selectedSheetGalleryAssetIds.includes(asset.id)
                : editingAssetIds.includes(asset.id);
    const image = document.createElement('img'); image.src = assetUrl(asset.id); image.alt = ''; image.loading = 'lazy';
    const name = document.createElement('span'); name.textContent = asset.originalName; name.title = asset.originalName;
    label.append(input, image, name); grid.append(label);
  }
  if (!accessibleAssets().length) {
    const empty = document.createElement('p'); empty.className = 'panel-note'; empty.textContent = 'Нет доступных изображений. Загрузите новое.';
    grid.append(empty);
  }
}

function openAssetPicker(mode: AssetPickerMode) {
  assetPickerMode = mode;
  if (mode === 'sheet-portrait') {
    selectedSheetPortraitAssetId = roomState?.sheets.find((sheet) => sheet.id === openSheetId)?.portraitAssetId ?? undefined;
  } else if (mode === 'ability') {
    selectedAbilityAssetId = roomState?.sheets.find((sheet) => sheet.id === openSheetId)?.abilities.find((ability) => ability.id === editingAbilityId)?.assetId ?? undefined;
  }
  renderAssetPicker();
  if (!pendingNoteUploads) clearNoteUploadStatuses();
  setAssetPickerLibraryMode();
  if (!assetPickerDialog.open) assetPickerDialog.showModal();
}

let sheetGalleryCropState: { assetId: string; crop: ImageCrop } | undefined;

function renderSheetGallery(): void {
  const grid = select<HTMLElement>('#sheet-gallery-grid');
  grid.replaceChildren();
  const request = sheetGalleryRequest;
  if (!request) return;
  const view = request.getView();
  if (sheetGalleryCropState && (!view.canEdit || !request.crop || !view.images.some((img) => img.assetId === sheetGalleryCropState?.assetId))) {
    sheetGalleryCropState = undefined;
  }
  select<HTMLElement>('#sheet-gallery-heading').textContent = view.images.length
    ? `Изображения персонажа · ${view.images.length}`
    : 'Изображения персонажа';
  const empty = select<HTMLElement>('#sheet-gallery-empty');
  empty.hidden = view.images.length > 0;
  empty.textContent = view.canEdit
    ? 'В галерее пока нет изображений. Добавьте одно или несколько из библиотеки комнаты.'
    : 'К листу пока не прикреплены изображения.';
  select<HTMLButtonElement>('#sheet-gallery-add').hidden = !view.canEdit;

  if (sheetGalleryCropState && view.canEdit && request.crop) {
    const cropTarget = sheetGalleryCropState;
    const editor = document.createElement('div');
    editor.className = 'sheet-gallery-cropper';
    const stage = document.createElement('div');
    stage.className = 'sheet-gallery-crop-stage';
    const stageImg = document.createElement('img');
    stageImg.src = assetUrl(cropTarget.assetId);
    stageImg.alt = '';
    stageImg.draggable = false;
    stage.append(stageImg);

    const side = document.createElement('div');
    side.className = 'sheet-gallery-crop-side';
    const previewWrap = document.createElement('div');
    previewWrap.className = 'sheet-gallery-crop-preview';
    const previewImg = document.createElement('img');
    previewImg.src = assetUrl(cropTarget.assetId);
    previewImg.alt = '';
    previewWrap.append(previewImg);

    const previewLabel = document.createElement('span');
    previewLabel.className = 'panel-note';
    previewLabel.textContent = 'Мини-портрет 1:1';

    const zoomLabel = document.createElement('label');
    zoomLabel.className = 'sheet-gallery-crop-zoom';
    zoomLabel.textContent = `Масштаб: ${cropTarget.crop.zoom.toFixed(2)}×`;
    const zoomInput = document.createElement('input');
    zoomInput.type = 'range';
    zoomInput.min = '1';
    zoomInput.max = '3';
    zoomInput.step = '0.05';
    zoomInput.value = String(cropTarget.crop.zoom);
    zoomLabel.append(zoomInput);

    const hint = document.createElement('span');
    hint.className = 'panel-note';
    hint.textContent = 'Перетащите изображение в квадрате.';

    const syncCropVisuals = (): void => {
      applyImageCropStyle(stageImg, cropTarget.crop);
      applyImageCropStyle(previewImg, cropTarget.crop);
      zoomLabel.firstChild!.textContent = `Масштаб: ${cropTarget.crop.zoom.toFixed(2)}×`;
    };
    syncCropVisuals();

    let dragStart: { x: number; y: number; cx: number; cy: number } | undefined;
    stage.addEventListener('pointerdown', (event) => {
      dragStart = { x: event.clientX, y: event.clientY, cx: cropTarget.crop.x, cy: cropTarget.crop.y };
      stage.setPointerCapture(event.pointerId);
    });
    stage.addEventListener('pointermove', (event) => {
      if (!dragStart) return;
      const dx = (event.clientX - dragStart.x) / 140;
      const dy = (event.clientY - dragStart.y) / 140;
      cropTarget.crop.x = Math.max(0, Math.min(1, dragStart.cx - dx));
      cropTarget.crop.y = Math.max(0, Math.min(1, dragStart.cy - dy));
      syncCropVisuals();
    });
    const endDrag = (): void => { dragStart = undefined; };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);

    zoomInput.addEventListener('input', () => {
      cropTarget.crop.zoom = Math.max(1, Math.min(3, Number.parseFloat(zoomInput.value) || 1));
      syncCropVisuals();
    });

    const buttons = document.createElement('div');
    buttons.className = 'sheet-gallery-crop-actions';
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.textContent = 'Сохранить';
    saveBtn.addEventListener('click', () => {
      const saved = { ...cropTarget.crop };
      const id = cropTarget.assetId;
      sheetGalleryCropState = undefined;
      request.crop?.(id, saved);
      renderSheetGallery();
    });
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'secondary';
    resetBtn.textContent = 'Сбросить';
    resetBtn.addEventListener('click', () => {
      const id = cropTarget.assetId;
      sheetGalleryCropState = undefined;
      request.crop?.(id, null);
      renderSheetGallery();
    });
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'secondary';
    cancelBtn.textContent = 'Отмена';
    cancelBtn.addEventListener('click', () => {
      sheetGalleryCropState = undefined;
      renderSheetGallery();
    });
    buttons.append(saveBtn, resetBtn, cancelBtn);
    side.append(previewWrap, previewLabel, zoomLabel, hint, buttons);
    editor.append(stage, side);
    grid.append(editor);
  }

  for (const image of view.images) {
    const selected = image.assetId === view.selectedAssetId;
    const card = document.createElement('div');
    card.className = `sheet-gallery-card${selected ? ' is-selected' : ''}`;
    const preview = document.createElement('img');
    preview.src = assetUrl(image.assetId);
    preview.alt = '';
    preview.loading = 'lazy';
    const name = document.createElement('span');
    name.className = 'sheet-gallery-name';
    name.textContent = image.label || 'Изображение';
    name.title = name.textContent;
    card.append(preview, name);
    if (selected) {
      const badge = document.createElement('span');
      badge.className = 'sheet-gallery-badge';
      badge.textContent = 'Используется';
      card.append(badge);
    }
    if (view.canEdit) {
      const actions = document.createElement('div');
      actions.className = 'sheet-gallery-card-actions';
      if (!selected) {
        const choose = document.createElement('button');
        choose.type = 'button';
        choose.textContent = 'Выбрать';
        choose.addEventListener('click', () => request.select(image.assetId));
        actions.append(choose);
      }
      if (request.crop) {
        const cropBtn = document.createElement('button');
        cropBtn.type = 'button';
        cropBtn.className = 'secondary';
        cropBtn.textContent = 'Кадрировать';
        cropBtn.addEventListener('click', () => {
          sheetGalleryCropState = {
            assetId: image.assetId,
            crop: image.crop ? { ...image.crop } : { x: 0.5, y: 0.5, zoom: 1 },
          };
          renderSheetGallery();
        });
        actions.append(cropBtn);
      }
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'danger-text';
      remove.textContent = 'Убрать';
      remove.title = 'Открепить изображение от листа';
      remove.addEventListener('click', () => request.remove(image.assetId));
      actions.append(remove);
      card.append(actions);
    }
    grid.append(card);
  }
}

function openSheetGallery(request: SheetGalleryRequest): void {
  sheetGalleryRequest = request;
  sheetGalleryCropState = undefined;
  renderSheetGallery();
  if (!sheetGalleryDialog.open) sheetGalleryDialog.showModal();
}

interface NoteUploadRow {
  file: File;
  item: HTMLLIElement;
  progress: HTMLProgressElement;
  status: HTMLSpanElement;
}

function setUploadRow(row: NoteUploadRow, message: string, state?: 'success' | 'error') {
  row.status.textContent = message;
  row.item.classList.toggle('success', state === 'success');
  row.item.classList.toggle('error', state === 'error');
}

function uploadNoteAsset(file: File, onProgress: (percent: number) => void): Promise<{ asset: NonNullable<BoardSnapshot['assets']>[number]; deduplicated: boolean }> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', apiUrl('/api/assets'));
    request.withCredentials = true;
    request.timeout = 120_000;
    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress(Math.round(event.loaded / event.total * 100));
    });
    request.addEventListener('load', () => {
      let result: { asset?: NonNullable<BoardSnapshot['assets']>[number]; deduplicated?: boolean; error?: string };
      try { result = JSON.parse(request.responseText) as typeof result; }
      catch { reject(new Error('Сервер вернул некорректный ответ.')); return; }
      if (request.status < 200 || request.status >= 300 || !result.asset) {
        reject(new Error(result.error || `Ошибка загрузки (HTTP ${request.status}).`)); return;
      }
      resolve({ asset: result.asset, deduplicated: result.deduplicated === true });
    });
    request.addEventListener('error', () => reject(new Error('Не удалось связаться с сервером.')));
    request.addEventListener('timeout', () => reject(new Error('Истекло время ожидания загрузки.')));
    const data = new FormData(); data.append('image', file);
    request.send(data);
  });
}

async function uploadNoteImageFiles(files: File[]) {
  if (!files.length) return;
  if (!pendingNoteUploads) clearNoteUploadStatuses();
  const targetMode = assetPickerMode;
  const editorGeneration = noteEditorGeneration;
  const sheetEditorGeneration = sheetGeneration;
  const limit = roomState?.maxUploadBytes ?? 25 * 1024 * 1024;
  const rows: NoteUploadRow[] = files.map((file) => {
    const item = document.createElement('li'); item.className = 'note-upload-row';
    const name = document.createElement('span'); name.className = 'note-upload-name'; name.textContent = file.name; name.title = file.name;
    const progress = document.createElement('progress'); progress.max = 100; progress.value = 0; progress.setAttribute('aria-label', `Загрузка ${file.name}`);
    const status = document.createElement('span'); status.className = 'note-upload-result'; status.textContent = file.size > limit ? `Ошибка: превышен лимит ${formatSize(limit)}.` : 'В очереди';
    item.append(name, progress, status); noteImageUploadStatus.append(item);
    const row = { file, item, progress, status };
    if (file.size > limit) { progress.hidden = true; item.classList.add('error'); }
    return row;
  });
  pendingNoteUploads += rows.length;
  let cursor = 0;
  const worker = async () => {
    while (cursor < rows.length) {
      const row = rows[cursor++]!;
      if (row.file.size > limit) continue;
      setUploadRow(row, 'Загрузка · 0%');
      try {
        const result = await uploadNoteAsset(row.file, (percent) => {
          row.progress.value = percent; setUploadRow(row, `Загрузка · ${percent}%`);
        });
        row.progress.value = 100;
        if (roomState) {
          roomState.assets = [...(roomState.assets || []).filter((entry) => entry.id !== result.asset.id), result.asset];
          roomState.availableAssets = [...(roomState.availableAssets || []).filter((entry) => entry.id !== result.asset.id), result.asset];
        }
        const sameEditor = editorGeneration === noteEditorGeneration && noteDialog.open && noteDialogMode === 'edit';
        const sameSheetEditor = sheetEditorGeneration === sheetGeneration && !sheetPanel.hidden;
        const attached = sameEditor && targetMode === 'attachments' && !editingAssetIds.includes(result.asset.id);
        if (sameEditor && targetMode === 'marker') selectedMarkerAssetId = result.asset.id;
        else if (attached) editingAssetIds.push(result.asset.id);
        if (sameSheetEditor && targetMode === 'sheet-portrait') { selectedSheetPortraitAssetId = result.asset.id; renderSheetPanel(); }
        else if (sameSheetEditor && targetMode === 'ability') { selectedAbilityAssetId = result.asset.id; renderSheetPanel(); }
        else if (sameSheetEditor && targetMode === 'sheet-item') { selectedSheetItemAssetId = result.asset.id; renderAssetPicker(); }
        else if (targetMode === 'token-image') { selectedTokenAssetId = result.asset.id; updateTokenDialogPreview(); }
        else if (targetMode === 'sheet-gallery') {
          if (!selectedSheetGalleryAssetIds.includes(result.asset.id)) selectedSheetGalleryAssetIds = [...selectedSheetGalleryAssetIds, result.asset.id];
          renderAssetPicker();
        }
        const resultLabel = result.deduplicated ? 'Уже в библиотеке' : 'Загружено';
        const selectedForSheet = sameSheetEditor && (targetMode === 'sheet-portrait' || targetMode === 'ability' || targetMode === 'sheet-gallery');
        setUploadRow(row, `${resultLabel} · ${selectedForSheet ? 'выбрано для листа' : sameEditor && (targetMode === 'marker' || attached || targetMode === 'attachments' && editingAssetIds.includes(result.asset.id)) ? 'прикреплено к заметке' : 'сохранено в библиотеке'}`, 'success');
        renderAssets(); renderAssetPicker(); renderNoteAttachments(); updateMarkerEditorFields();
      } catch (error) {
        row.progress.hidden = true;
        setUploadRow(row, `Ошибка: ${error instanceof Error ? error.message : 'не удалось загрузить файл.'}`, 'error');
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, rows.length) }, worker));
  pendingNoteUploads = Math.max(0, pendingNoteUploads - rows.length);
}

function hasDraggedFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types || []).includes('Files');
}

function clearNoteUploadStatuses() {
  noteImageUploadStatus.replaceChildren();
  noteDropDepth = 0; noteImageDropZone.classList.remove('drag-over');
}

noteImageDropZone.addEventListener('dragenter', (event) => {
  if (!hasDraggedFiles(event)) return;
  event.preventDefault(); noteDropDepth += 1; noteImageDropZone.classList.add('drag-over');
});
noteImageDropZone.addEventListener('dragover', (event) => {
  if (!hasDraggedFiles(event)) return;
  event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  noteImageDropZone.classList.add('drag-over');
});
noteImageDropZone.addEventListener('dragleave', (event) => {
  if (event.relatedTarget instanceof Node && noteImageDropZone.contains(event.relatedTarget)) return;
  noteDropDepth = Math.max(0, noteDropDepth - 1);
  if (!noteDropDepth) noteImageDropZone.classList.remove('drag-over');
});
noteImageDropZone.addEventListener('drop', (event) => {
  if (!hasDraggedFiles(event)) return;
  event.preventDefault(); event.stopPropagation(); noteDropDepth = 0; noteImageDropZone.classList.remove('drag-over');
  void uploadNoteImageFiles(Array.from(event.dataTransfer?.files || []));
});
noteImageDropZone.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select<HTMLInputElement>('#note-image-upload').click(); }
});

async function uploadNoteImageFilesFromInput(event: Event) {
  const input = event.currentTarget as HTMLInputElement;
  const files = Array.from(input.files || []);
  input.value = '';
  await uploadNoteImageFiles(files);
}

function setAssetPickerUploadMode() {
  select<HTMLElement>('#asset-picker-library').hidden = true;
  select<HTMLElement>('#asset-picker-upload').hidden = false;
  select<HTMLButtonElement>('#asset-picker-add').hidden = true;
  select<HTMLButtonElement>('#asset-picker-library-mode').classList.remove('active');
  select<HTMLButtonElement>('#asset-picker-upload-mode').classList.add('active');
}

function setAssetPickerLibraryMode() {
  select<HTMLElement>('#asset-picker-library').hidden = false;
  select<HTMLElement>('#asset-picker-upload').hidden = true;
  select<HTMLButtonElement>('#asset-picker-add').hidden = false;
  select<HTMLButtonElement>('#asset-picker-library-mode').classList.add('active');
  select<HTMLButtonElement>('#asset-picker-upload-mode').classList.remove('active');
}

async function saveNote() {
  const personal = noteEditorKind === 'personal';
  if (personal ? identity?.role !== 'player' : identity?.role !== 'gm') return;
  if (pendingNoteUploads > 0) { setNoteMessage('Дождитесь завершения загрузки изображений.'); return; }
  const id = editingNoteId;
  const markerType = personal ? 'text' : select<HTMLSelectElement>('#note-marker-type').value;
  if (!personal && markerType === 'image' && !selectedMarkerAssetId) { setNoteMessage('Выберите изображение для графической метки.'); return; }
  const selectedParticipantIds = personal ? [] : Array.from(select<HTMLElement>('#note-participant-list').querySelectorAll<HTMLInputElement>('input:checked'), (input) => input.value);
  const common = {
    title: select<HTMLInputElement>('#note-title').value,
    body: select<HTMLTextAreaElement>('#note-body').value,
    assetIds: editingAssetIds,
    fontFamily: select<HTMLSelectElement>('#note-font-family').value,
  };
  const payload = personal ? common : {
    ...common,
    access: select<HTMLSelectElement>('#note-access').value,
    selectedParticipantIds,
    markerType,
    markerText: select<HTMLInputElement>('#note-marker-text').value,
    ...(markerType === 'image' && selectedMarkerAssetId ? { markerAssetId: selectedMarkerAssetId } : {}),
  };
  try {
    const response = await fetch(id ? noteEndpoint(personal ? 'personal' : 'board', id) : noteCollectionEndpoint(personal ? 'personal' : 'board'), { method: id ? 'PUT' : 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    const result = await response.json() as { note?: NoteRecord; error?: string };
    if (!response.ok) throw new Error(result.error || 'Не удалось сохранить заметку.');
    closeNoteDialog();
    if (personal) {
      if (result.note) upsertPersonalNote(result.note);
      renderNotesPanel();
    } else {
      await refreshNotesList();
      if (!id && result.note) startNotePlacement(result.note.id);
    }
  } catch (error) { setNoteMessage(error instanceof Error ? error.message : 'Ошибка сервера.'); }
}

function startNotePlacement(id: string) {
  if (identity?.role !== 'gm') return;
  if (!activeLayerId || !sceneView()?.layers.some((layer) => layer.id === activeLayerId && !layer.locked)) { showCanvasMessage('Выберите открытый слой для метки.', true); return; }
  notePlacementId = id; notePlacementHint.hidden = false; canvasContainer.style.cursor = 'crosshair';
}

function upsertPersonalNote(note: NoteRecord): void {
  if (!roomState || note.noteType !== 'personal') return;
  const entry: PersonalNoteListItem = {
    id: note.id,
    title: note.title,
    ownerId: note.ownerId || identity?.participantId || '',
    ownerName: note.ownerName || identity?.name || '',
    updatedAt: note.updatedAt,
  };
  roomState.personalNotes = [...(roomState.personalNotes || []).filter((current) => current.id !== note.id), entry];
}

function openPersonalNotesPanel(): void {
  if (!identity) return;
  setSidePanelOpen(notesPanel, true);
  notesPanelMode = 'players';
  refreshNotesListIfVisible();
  renderNotesPanel();
}

function renderNotesPanel(): void {
  if (!identity) return;
  const isGm = identity.role === 'gm';
  if (!isGm) notesPanelMode = 'players';
  notesModes.hidden = !isGm;
  notesModeBoard.classList.toggle('active', notesPanelMode === 'board');
  notesModePlayers.classList.toggle('active', notesPanelMode === 'players');
  notesModeBoard.setAttribute('aria-pressed', String(notesPanelMode === 'board'));
  notesModePlayers.setAttribute('aria-pressed', String(notesPanelMode === 'players'));
  notesBoardSection.hidden = !(isGm && notesPanelMode === 'board');
  notesPersonalSection.hidden = notesPanelMode !== 'players';
  notesPersonalHint.hidden = isGm;
  if (notesPanelMode === 'players') renderPersonalNotesList();
}

function personalNoteEntry(note: PersonalNoteListItem, canManage: boolean, showOwner: boolean): HTMLLIElement {
  const item = document.createElement('li'); item.className = 'note-entry';
  const copy = document.createElement('div'); copy.className = 'note-entry-copy';
  const title = document.createElement('span'); title.className = 'note-entry-title'; title.textContent = note.title; title.title = note.title;
  const meta = document.createElement('span'); meta.className = 'note-entry-meta';
  const timestamp = new Date(note.updatedAt).toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  meta.textContent = showOwner ? `${note.ownerName || 'Игрок'} · ${timestamp}` : timestamp;
  copy.append(title, meta);
  const actions = document.createElement('div'); actions.className = 'note-entry-actions';
  const open = document.createElement('button'); open.type = 'button'; open.textContent = 'Открыть'; open.addEventListener('click', () => void openNote(note.id, 'personal'));
  actions.append(open);
  if (canManage) {
    const edit = document.createElement('button'); edit.type = 'button'; edit.textContent = 'Править';
    edit.addEventListener('click', async () => {
      try {
        const response = await fetch(noteEndpoint('personal', note.id), { cache: 'no-store' });
        if (response.ok) openNoteEditor((await response.json() as { note: NoteRecord }).note, 'personal');
      } catch { showCanvasMessage('Не удалось загрузить заметку.', true); }
    });
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Удалить';
    remove.addEventListener('click', async () => {
      if (!window.confirm(`Удалить личную заметку «${note.title}»?`)) return;
      const response = await fetch(noteEndpoint('personal', note.id), { method: 'DELETE' });
      if (!response.ok || !roomState) return;
      roomState.personalNotes = (roomState.personalNotes || []).filter((current) => current.id !== note.id);
      renderNotesPanel();
    });
    actions.append(edit, remove);
  }
  item.append(copy, actions);
  return item;
}

function renderPersonalNotesList(): void {
  notesPersonalGroups.replaceChildren();
  const notes = roomState?.personalNotes ?? [];
  if (!notes.length) {
    const empty = document.createElement('p'); empty.className = 'panel-note';
    empty.textContent = identity?.role === 'gm' ? 'Игроки ещё не создали личных заметок.' : 'У вас пока нет личных заметок.';
    notesPersonalGroups.append(empty);
    return;
  }
  const isGm = identity?.role === 'gm';
  if (!isGm) {
    const list = document.createElement('ul'); list.className = 'assets-list';
    for (const note of notes) list.append(personalNoteEntry(note, true, false));
    notesPersonalGroups.append(list);
    return;
  }
  const groups = new Map<string, { name: string; notes: PersonalNoteListItem[] }>();
  for (const note of notes) {
    const group = groups.get(note.ownerId) ?? { name: note.ownerName || 'Игрок', notes: [] };
    group.notes.push(note);
    groups.set(note.ownerId, group);
  }
  for (const group of groups.values()) {
    const section = document.createElement('section'); section.className = 'notes-personal-group';
    const heading = document.createElement('h3'); heading.textContent = group.name; section.append(heading);
    const list = document.createElement('ul'); list.className = 'assets-list';
    for (const note of group.notes) list.append(personalNoteEntry(note, false, true));
    section.append(list); notesPersonalGroups.append(section);
  }
}

function refreshNotesListIfVisible(): void {
  if (identity?.role === 'gm' && !notesPanel.hidden) void refreshNotesList();
}

async function refreshNotesList() {
  if (identity?.role !== 'gm') return;
  try {
    const response = await fetch(apiUrl('/api/notes'), { cache: 'no-store' }); if (!response.ok) return;
    const notes = (await response.json() as { notes: NoteListItem[] }).notes; notesList.replaceChildren();
    for (const note of notes) {
      const item = document.createElement('li'); item.className = 'note-entry';
      const title = document.createElement('span'); title.className = 'note-entry-title'; title.textContent = `${note.title} · ${note.access === 'gm-only' ? 'только ведущий' : note.access === 'selected-players' ? 'выбранные игроки' : 'все игроки'}`; title.title = note.title;
      const actions = document.createElement('div'); actions.className = 'note-entry-actions';
      const open = document.createElement('button'); open.type = 'button'; open.textContent = 'Просмотр'; open.addEventListener('click', () => void openNote(note.id));
      const edit = document.createElement('button'); edit.type = 'button'; edit.textContent = 'Править'; edit.addEventListener('click', async () => { try { const res = await fetch(apiUrl(`/api/notes/${encodeURIComponent(note.id)}`), { cache: 'no-store' }); if (res.ok) openNoteEditor((await res.json() as { note: NoteRecord }).note); } catch { showCanvasMessage('Не удалось загрузить заметку.', true); } });
      const place = document.createElement('button'); place.type = 'button'; place.textContent = note.markerId ? 'Переместить метку' : 'Поставить метку'; place.addEventListener('click', () => startNotePlacement(note.id));
      const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Удалить'; remove.addEventListener('click', async () => { if (!window.confirm(`Удалить заметку «${note.title}»?`)) return; const res = await fetch(apiUrl(`/api/notes/${encodeURIComponent(note.id)}`), { method: 'DELETE' }); if (res.ok) void refreshNotesList(); });
      actions.append(open, edit, place, remove); item.append(title, actions); notesList.append(item);
    }
  } catch { /* Keep the current list during a brief network failure. */ }
}

function activeLayerStorageKey(): string {
  return `tabletop-active-layer:${roomStorageScope()}:${location.host}:${currentScene()}`;
}

function setActiveLayer(layerId: string): void {
  if (layerId === activeLayerId) return;
  activeLayerId = layerId;
  localStorage.setItem(activeLayerStorageKey(), layerId);
  clearSelectionOutsideActiveLayer();
  renderLayers();
  if (drawingAllowed()) updateDrawingControls();
  // Rebuild hit areas: only items on the new active layer stay pickable.
  drawObjects();
}

function renderLayerFolders(): void {
  const view = sceneView();
  if (!view) return;
  const folders = view.folders ?? [];
  const collapsedKey = `tabletop-layer-folders:${roomStorageScope()}:${location.host}:${currentScene()}`;
  let collapsed: string[] = [];
  try { collapsed = JSON.parse(localStorage.getItem(collapsedKey) ?? '[]') as string[]; } catch { collapsed = []; }
  const clearLayerDropHighlights = (): void => {
    layersList.querySelectorAll('.drop-before, .drop-after, .is-root-drop-target, .is-folder-drop-target')
      .forEach((element) => element.classList.remove('drop-before', 'drop-after', 'is-root-drop-target', 'is-folder-drop-target'));
  };
  if (layersList.dataset.unifiedDropBound !== 'true') {
    layersList.dataset.unifiedDropBound = 'true';
    let activeDropKey: string | undefined;
    let activeRowElement: HTMLElement | undefined;
    let activeRowPosition: 'before' | 'after' | undefined;
    let activeFolderElement: HTMLElement | undefined;
    let activeFolderZone: 'before' | 'inside' | 'after' | undefined;
    let dragScrollY: number | undefined;
    let dragScrollX: number | undefined;
    let dragScrollFrame: number | undefined;

    const clearLayerDropHighlights = (resetTarget = true): void => {
      layersList.querySelectorAll('.drop-before, .drop-after, .is-root-drop-target, .is-folder-drop-target')
        .forEach((element) => element.classList.remove('drop-before', 'drop-after', 'is-root-drop-target', 'is-folder-drop-target'));
      if (resetTarget) {
        activeDropKey = undefined;
        activeRowElement = undefined;
        activeRowPosition = undefined;
        activeFolderElement = undefined;
        activeFolderZone = undefined;
      }
    };

    const applyDropHighlight = (key: string, element: HTMLElement, position?: 'before' | 'after', inside = false): void => {
      if (activeDropKey === key) {
        if (inside) element.classList.add('is-folder-drop-target');
        else if (position) element.classList.add(position === 'before' ? 'drop-before' : 'drop-after');
        return;
      }
      clearLayerDropHighlights(false);
      activeDropKey = key;
      if (inside) element.classList.add('is-folder-drop-target');
      else if (position) element.classList.add(position === 'before' ? 'drop-before' : 'drop-after');
    };

    const stabilizeRowPosition = (
      element: HTMLElement,
      clientY: number,
      position: 'before' | 'after',
    ): 'before' | 'after' => {
      const rect = element.getBoundingClientRect();
      const middle = rect.top + rect.height / 2;
      if (activeRowElement === element && activeRowPosition && Math.abs(clientY - middle) <= 4) {
        return activeRowPosition;
      }
      activeRowElement = element;
      activeRowPosition = position;
      return position;
    };

    const stabilizeFolderZone = (
      element: HTMLElement,
      zone: 'before' | 'inside' | 'after',
      clientY: number,
    ): 'before' | 'inside' | 'after' => {
      const rect = element.getBoundingClientRect();
      const beforeBoundary = rect.top + rect.height / 3;
      const afterBoundary = rect.top + (rect.height * 2) / 3;
      if (activeFolderElement === element && activeFolderZone
        && ((activeFolderZone === 'before' && clientY <= beforeBoundary + 4)
          || (activeFolderZone === 'inside' && clientY >= beforeBoundary - 4 && clientY <= afterBoundary + 4)
          || (activeFolderZone === 'after' && clientY >= afterBoundary - 4))) {
        return activeFolderZone;
      }
      activeFolderElement = element;
      activeFolderZone = zone;
      return zone;
    };

    const resolveRootDrop = (
      event: DragEvent,
      elements: readonly HTMLElement[],
    ): { insideList: boolean; element?: HTMLElement; position?: 'before' | 'after' } => {
      const listRect = layersList.getBoundingClientRect();
      if (event.clientX < listRect.left || event.clientX > listRect.right
        || event.clientY < listRect.top || event.clientY > listRect.bottom) {
        return { insideList: false };
      }
      if (!elements.length) return { insideList: true };

      if (event.clientY <= elements[0]!.getBoundingClientRect().top) {
        return { insideList: true, element: elements[0], position: 'before' };
      }
      for (let index = 0; index < elements.length - 1; index += 1) {
        const upper = elements[index]!.getBoundingClientRect();
        const lower = elements[index + 1]!.getBoundingClientRect();
        if (event.clientY >= upper.bottom && event.clientY <= lower.top) {
          return { insideList: true, element: elements[index + 1], position: 'before' };
        }
      }
      const last = elements[elements.length - 1]!;
      if (event.clientY >= last.getBoundingClientRect().bottom) {
        return { insideList: true, element: last, position: 'after' };
      }
      for (const element of elements) {
        const rect = element.getBoundingClientRect();
        if (event.clientY >= rect.top && event.clientY <= rect.bottom) {
          const rawPosition = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
          const position = stabilizeRowPosition(element, event.clientY, rawPosition);
          return {
            insideList: true,
            element,
            position,
          };
        }
      }
      return { insideList: true };
    };
    const resolveDrop = (event: DragEvent): { kind: 'none' } | { kind: 'layer'; folderId: string | null; targetId?: string; position?: 'before' | 'after' }
      | { kind: 'folder'; targetId?: string; position?: 'before' | 'after' } => {
      const payload = activeLayerDragPayload ?? event.dataTransfer?.getData('text/plain') ?? '';
      if (!payload.startsWith('layer:') && !payload.startsWith('folder:')) {
        clearLayerDropHighlights();
        return { kind: 'none' };
      }
      const draggedId = payload.slice(payload.indexOf(':') + 1);
      if (!draggedId) {
        clearLayerDropHighlights();
        return { kind: 'none' };
      }
      if (payload.startsWith('folder:')) {
        const rootItems = Array.from(layersList.querySelectorAll<HTMLElement>(':scope > .layer-item:not(.layer-item-in-folder), :scope > .layer-folder-item'))
          .filter((element) => element.dataset.folderId !== draggedId);
        const rootDrop = resolveRootDrop(event, rootItems);
        if (!rootDrop.insideList) {
          clearLayerDropHighlights();
          return { kind: 'none' };
        }
        if (rootDrop.element) {
          const key = `folder-root:${rootDrop.element.dataset.folderId || rootDrop.element.dataset.layerId}:${rootDrop.position}`;
          applyDropHighlight(key, rootDrop.element, rootDrop.position);
        } else {
          applyDropHighlight('folder-root:end', layersList, undefined, false);
          layersList.classList.add('is-root-drop-target');
        }
        if (rootDrop.element) {
          const targetId = rootDrop.element.dataset.folderId || rootDrop.element.dataset.layerId;
          return targetId ? { kind: 'folder', targetId, position: rootDrop.position } : { kind: 'folder' };
        }
        return { kind: 'folder' };
      }

      for (const folderElement of Array.from(layersList.querySelectorAll<HTMLElement>('.layer-folder-item'))) {
        const folderRect = folderElement.getBoundingClientRect();
        if (event.clientX < folderRect.left || event.clientX > folderRect.right
          || event.clientY < folderRect.top || event.clientY > folderRect.bottom) continue;
        const folderId = folderElement.dataset.folderId;
        if (!folderId) continue;
        const header = folderElement.querySelector<HTMLElement>(':scope > .layer-folder-header');
        const headerRect = header?.getBoundingClientRect();
        if (headerRect && event.clientY >= headerRect.top && event.clientY <= headerRect.bottom) {
          const rawZone: 'before' | 'inside' | 'after' = event.clientY < headerRect.top + headerRect.height / 3
            ? 'before'
            : event.clientY > headerRect.top + (headerRect.height * 2) / 3
              ? 'after'
              : 'inside';
          const zone = stabilizeFolderZone(header, rawZone, event.clientY);
          if (zone === 'before') {
            applyDropHighlight(`folder-header:${folderId}:before`, header, 'before');
            return { kind: 'layer', folderId: null, targetId: folderId, position: 'before' };
          }
          if (zone === 'after') {
            applyDropHighlight(`folder-header:${folderId}:after`, header, 'after');
            return { kind: 'layer', folderId: null, targetId: folderId, position: 'after' };
          }
          if (folderElement.dataset.collapsed === 'true') {
            clearLayerDropHighlights();
            return { kind: 'none' };
          }
          applyDropHighlight(`folder-header:${folderId}:inside`, header, undefined, true);
          return { kind: 'layer', folderId };
        }

        if (folderElement.dataset.collapsed === 'true') continue;
        const childrenHost = folderElement.querySelector<HTMLElement>(':scope > .layer-folder-children');
        const children = childrenHost
          ? Array.from(childrenHost.querySelectorAll<HTMLElement>(':scope > .layer-item')).filter((child) => child.dataset.layerId !== draggedId)
          : [];
        for (const child of children) {
          const rect = child.getBoundingClientRect();
          if (event.clientY >= rect.top && event.clientY <= rect.bottom) {
            const rawPosition = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
            const position = stabilizeRowPosition(child, event.clientY, rawPosition);
            applyDropHighlight(`folder-child:${folderId}:${child.dataset.layerId}:${position}`, child, position);
            return { kind: 'layer', folderId, targetId: child.dataset.layerId, position };
          }
        }

        if (childrenHost) {
          const hostRect = childrenHost.getBoundingClientRect();
          if (event.clientY >= hostRect.top && event.clientY <= hostRect.bottom) {
            const first = children[0];
            if (!first) {
              applyDropHighlight(`folder-end:${folderId}:empty`, folderElement, undefined, true);
              return { kind: 'layer', folderId };
            }
            if (event.clientY <= first.getBoundingClientRect().top) {
              applyDropHighlight(`folder-child:${folderId}:${first.dataset.layerId}:before`, first, 'before');
              return { kind: 'layer', folderId, targetId: first.dataset.layerId, position: 'before' };
            }
            for (let index = 1; index < children.length; index += 1) {
              const previous = children[index - 1]!;
              const next = children[index]!;
              if (event.clientY >= previous.getBoundingClientRect().bottom
                && event.clientY <= next.getBoundingClientRect().top) {
                applyDropHighlight(`folder-child:${folderId}:${next.dataset.layerId}:before`, next, 'before');
                return { kind: 'layer', folderId, targetId: next.dataset.layerId, position: 'before' };
              }
            }
            const last = children[children.length - 1];
            if (last) {
              applyDropHighlight(`folder-end:${folderId}:${last.dataset.layerId}`, last, 'after');
              return { kind: 'layer', folderId, targetId: last.dataset.layerId, position: 'after' };
            }
          }
        }
        if (children.length === 0) {
          const bottom = headerRect?.bottom ?? folderRect.top;
          if (headerRect && event.clientY >= bottom && event.clientY <= folderRect.bottom) {
            applyDropHighlight(`folder-end:${folderId}:empty`, folderElement, undefined, true);
            return { kind: 'layer', folderId };
          }
        } else {
          const last = children[children.length - 1];
          if (last && event.clientY >= last.getBoundingClientRect().bottom
            && event.clientY <= folderRect.bottom) {
            applyDropHighlight(`folder-end:${folderId}:${last.dataset.layerId}`, last, 'after');
            return { kind: 'layer', folderId, targetId: last.dataset.layerId, position: 'after' };
          }
        }
      }

      const rootItems = Array.from(layersList.querySelectorAll<HTMLElement>(':scope > .layer-item:not(.layer-item-in-folder), :scope > .layer-folder-item'))
        .filter((element) => element.dataset.layerId !== draggedId && element.dataset.folderId !== draggedId);
      const rootDrop = resolveRootDrop(event, rootItems);
      if (!rootDrop.insideList) {
        clearLayerDropHighlights();
        return { kind: 'none' };
      }
      if (rootDrop.element) {
        const targetId = rootDrop.element.dataset.folderId || rootDrop.element.dataset.layerId;
        const key = `root:${targetId}:${rootDrop.position}`;
        applyDropHighlight(key, rootDrop.element, rootDrop.position);
        return targetId
          ? { kind: 'layer', folderId: null, targetId, position: rootDrop.position }
          : { kind: 'none' };
      }
      applyDropHighlight('root:end', layersList);
      layersList.classList.add('is-root-drop-target');
      return { kind: 'layer', folderId: null };
    };
    const updateDragScroll = (): void => {
      if (dragScrollFrame !== undefined) return;
      const tick = (): void => {
        dragScrollFrame = undefined;
        if (dragScrollX === undefined || dragScrollY === undefined
          || (!activeLayerDragPayload && !layersList.querySelector('.dragging'))) return;
        const panelRect = layersPanel.getBoundingClientRect();
        if (dragScrollX < panelRect.left || dragScrollX > panelRect.right
          || dragScrollY < panelRect.top || dragScrollY > panelRect.bottom) return;
        const edge = 34;
        const topDistance = dragScrollY - panelRect.top;
        const bottomDistance = panelRect.bottom - dragScrollY;
        let delta = 0;
        if (topDistance < edge) delta = -Math.ceil((edge - topDistance) / edge * 10);
        else if (bottomDistance < edge) delta = Math.ceil((edge - bottomDistance) / edge * 10);
        if (delta !== 0) {
          layersPanel.scrollTop += delta;
          const scrollEvent = new DragEvent('dragover', {
            bubbles: true,
            clientX: dragScrollX,
            clientY: dragScrollY,
            dataTransfer: null,
          });
          resolveDrop(scrollEvent);
          dragScrollFrame = window.requestAnimationFrame(tick);
        }
      };
      dragScrollFrame = window.requestAnimationFrame(tick);
    };
    const stopDragScroll = (): void => {
      if (dragScrollFrame !== undefined) window.cancelAnimationFrame(dragScrollFrame);
      dragScrollFrame = undefined;
      dragScrollX = undefined;
      dragScrollY = undefined;
    };
    layersList.addEventListener('dragover', (event) => {
      if (!activeLayerDragPayload && !event.dataTransfer?.getData('text/plain')) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      dragScrollX = event.clientX;
      dragScrollY = event.clientY;
      resolveDrop(event);
      updateDragScroll();
    });
    layersList.addEventListener('dragenter', (event) => {
      if (!activeLayerDragPayload && !event.dataTransfer?.getData('text/plain')) return;
      event.preventDefault();
      resolveDrop(event);
    });
    layersList.addEventListener('dragleave', (event) => {
      const related = event.relatedTarget;
      if (related instanceof Node && layersList.contains(related)) return;
      const rect = layersList.getBoundingClientRect();
      if (event.clientX >= rect.left && event.clientX <= rect.right
        && event.clientY >= rect.top && event.clientY <= rect.bottom) return;
      clearLayerDropHighlights();
    });
    layersList.addEventListener('drop', (event) => {
      const target = resolveDrop(event);
      if (target.kind === 'none') {
        clearLayerDropHighlights();
        stopDragScroll();
        activeLayerDragPayload = undefined;
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      clearLayerDropHighlights();
      stopDragScroll();
      const payload = activeLayerDragPayload ?? event.dataTransfer?.getData('text/plain') ?? '';
      if (target.kind === 'folder') {
        const draggedId = payload.startsWith('folder:') ? payload.slice(7) : '';
        if (draggedId) void runCommand('layer-folder:move', {
          id: draggedId,
          ...(target.targetId ? { targetId: target.targetId } : {}),
          ...(target.position ? { position: target.position } : {}),
        });
      } else {
        const draggedId = payload.startsWith('layer:') ? payload.slice(6) : '';
        if (draggedId) void runCommand('layer:move', {
          id: draggedId,
          folderId: target.folderId,
          ...(target.targetId ? { targetId: target.targetId } : {}),
          ...(target.position ? { position: target.position } : {}),
        });
      }
      activeLayerDragPayload = undefined;
    });
    window.addEventListener('dragend', () => {
      clearLayerDropHighlights();
      stopDragScroll();
    });
    window.addEventListener('drop', () => {
      clearLayerDropHighlights();
      stopDragScroll();
      activeLayerDragPayload = undefined;
    });
  }
  const appendLayer = (layer: BoardSnapshot['layers'][number], container: HTMLElement, inFolder: boolean): void => {
    const item = document.createElement('li');
    item.className = `layer-item${inFolder ? ' layer-item-in-folder' : ''}${layer.id === activeLayerId ? ' active' : ''}`;
    item.dataset.layerId = layer.id;
    item.dataset.folderId = layer.folderId ?? '';
    item.draggable = true;
    item.addEventListener('dragstart', (event) => {
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
      item.classList.add('dragging');
      activeLayerDragPayload = `layer:${layer.id}`;
      event.dataTransfer?.setData('text/plain', `layer:${layer.id}`);
    });
    item.addEventListener('dragend', () => {
      activeLayerDragPayload = undefined;
      item.classList.remove('dragging', 'drop-before', 'drop-after');
      layersList.querySelectorAll('.drop-before, .drop-after, .is-root-drop-target, .is-folder-drop-target')
        .forEach((element) => element.classList.remove('drop-before', 'drop-after', 'is-root-drop-target', 'is-folder-drop-target'));
    });
    const main = document.createElement('div');
    main.className = 'layer-main';
    const choose = document.createElement('button');
    choose.type = 'button';
    choose.className = 'layer-select';
    choose.textContent = layer.name;
    choose.title = layer.name;
    choose.addEventListener('click', () => setActiveLayer(layer.id));
    const visible = document.createElement('button');
    visible.type = 'button';
    visible.className = 'layer-action';
    visible.textContent = layer.visible ? '◉' : '○';
    visible.title = layer.visible ? 'Скрыть слой' : 'Показать слой';
    visible.addEventListener('click', () => void runCommand('layer:update', { id: layer.id, changes: { visible: !layer.visible } }));
    const locked = document.createElement('button');
    locked.type = 'button';
    locked.className = `layer-action layer-lock${layer.locked ? ' is-locked' : ''}`;
    locked.textContent = layer.locked ? '🔒' : '🔓';
    locked.title = layer.locked ? 'Разблокировать слой' : 'Заблокировать слой';
    locked.addEventListener('click', () => void runCommand('layer:update', { id: layer.id, changes: { locked: !layer.locked } }));
    main.append(choose, visible, locked);

    const meta = document.createElement('div');
    meta.className = 'layer-meta';
    const access = document.createElement('select');
    access.setAttribute('aria-label', `Доступ к слою ${layer.name}`);
    for (const [value, label] of [['all-players', 'Виден игрокам'], ['gm-only', 'Только ведущий']] as const) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      access.append(option);
    }
    access.value = layer.audience;
    access.addEventListener('change', () => void runCommand('layer:update', { id: layer.id, changes: { audience: access.value } }));
    const rename = document.createElement('button');
    rename.type = 'button';
    rename.className = 'layer-action';
    rename.textContent = '✎';
    rename.title = 'Переименовать';
    rename.addEventListener('click', () => {
      const name = window.prompt('Название слоя', layer.name);
      if (name?.trim()) void runCommand('layer:update', { id: layer.id, changes: { name: name.trim() } });
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'layer-action';
    remove.textContent = '×';
    remove.title = 'Удалить слой';
    remove.addEventListener('click', () => {
      const count = (view.objects ?? []).filter((object) => object.layerId === layer.id).length
        + (view.stickers ?? []).filter((object) => object.layerId === layer.id).length
        + (view.noteMarkers ?? []).filter((object) => object.layerId === layer.id).length
        + (view.shapes ?? []).filter((object) => object.layerId === layer.id).length;
      const word = russianCountWord(count, 'объект', 'объекта', 'объектов');
      const deleteObjects = count > 0 && window.confirm(`В слое ${count} ${word}. Удалить слой вместе с объектами?`);
      if (count > 0 && !deleteObjects) return;
      void runCommand('layer:delete', { id: layer.id, deleteObjects });
    });
    meta.append(access, rename, remove);
    const state = document.createElement('div');
    state.className = 'layer-state';
    const count = (view.objects ?? []).filter((object) => object.layerId === layer.id).length
      + (view.stickers ?? []).filter((object) => object.layerId === layer.id).length
      + (view.noteMarkers ?? []).filter((object) => object.layerId === layer.id).length
      + (view.shapes ?? []).filter((object) => object.layerId === layer.id).length;
    state.textContent = `${count} ${russianCountWord(count, 'объект', 'объекта', 'объектов')}`;
    item.append(main, meta, state);
    container.append(item);
  };

  const rootLayers = [...view.layers].filter((layer) => !layer.folderId).sort((a, b) => b.orderIndex - a.orderIndex);
  const rootFolders = [...folders].sort((a, b) => b.orderIndex - a.orderIndex);
  const rootItems: Array<{ kind: 'layer' | 'folder'; id: string; orderIndex: number }> = [
    ...rootLayers.map((layer) => ({ kind: 'layer' as const, id: layer.id, orderIndex: layer.orderIndex })),
    ...rootFolders.map((folder) => ({ kind: 'folder' as const, id: folder.id, orderIndex: folder.orderIndex })),
  ].sort((a, b) => b.orderIndex - a.orderIndex);

  for (const root of rootItems) {
    if (root.kind === 'layer') {
      const layer = view.layers.find((entry) => entry.id === root.id);
      if (layer) appendLayer(layer, layersList, false);
      continue;
    }
    const folder = folders.find((entry) => entry.id === root.id);
    if (!folder) continue;
    const folderItem = document.createElement('li');
    folderItem.className = 'layer-folder-item';
    folderItem.dataset.folderId = folder.id;
    folderItem.dataset.collapsed = String(collapsed.includes(folder.id));
    folderItem.draggable = true;
    folderItem.addEventListener('dragstart', (event) => {
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
      folderItem.classList.add('dragging');
      activeLayerDragPayload = `folder:${folder.id}`;
      event.dataTransfer?.setData('text/plain', `folder:${folder.id}`);
    });
    folderItem.addEventListener('dragend', () => {
      activeLayerDragPayload = undefined;
      folderItem.classList.remove('dragging', 'drop-before', 'drop-after');
      layersList.querySelectorAll('.drop-before, .drop-after, .is-root-drop-target, .is-folder-drop-target')
        .forEach((element) => element.classList.remove('drop-before', 'drop-after', 'is-root-drop-target', 'is-folder-drop-target'));
    });
    const header = document.createElement('div');
    header.className = 'layer-folder-header';
    const isCollapsed = collapsed.includes(folder.id);
    const arrow = document.createElement('button');
    arrow.type = 'button';
    arrow.className = 'layer-action layer-folder-arrow';
    arrow.textContent = isCollapsed ? '▸' : '▾';
    arrow.title = isCollapsed ? 'Развернуть папку' : 'Свернуть папку';
    arrow.addEventListener('click', () => {
      const next = collapsed.includes(folder.id) ? collapsed.filter((id) => id !== folder.id) : [...collapsed, folder.id];
      localStorage.setItem(collapsedKey, JSON.stringify(next));
      renderLayers();
    });
    const folderIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    folderIcon.setAttribute('viewBox', '0 0 24 24');
    folderIcon.setAttribute('aria-hidden', 'true');
    folderIcon.classList.add('layer-folder-icon');
    folderIcon.innerHTML = '<path d="M3 7.5h6l1.8-2h10.2v13H3z"/><path d="M3 9.5h18"/>';
    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'layer-folder-name';
    name.textContent = folder.name;
    name.title = folder.name;
    name.addEventListener('click', () => {
      const next = window.prompt('Название папки слоёв', folder.name);
      if (next?.trim()) void runCommand('layer-folder:update', { id: folder.id, changes: { name: next.trim() } });
    });
    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'layer-action';
    eye.textContent = folder.visible ? '◉' : '○';
    eye.title = folder.visible ? 'Скрыть папку' : 'Показать папку';
    eye.addEventListener('click', () => void runCommand('layer-folder:update', { id: folder.id, changes: { visible: !folder.visible } }));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'layer-action';
    remove.textContent = '×';
    remove.title = 'Удалить папку';
    remove.addEventListener('click', () => void runCommand('layer-folder:delete', { id: folder.id }));
    header.append(arrow, folderIcon, name, eye, remove);
    folderItem.append(header);
    const children = document.createElement('ul');
    children.className = 'layer-folder-children';
    children.hidden = isCollapsed;
    for (const layer of [...view.layers].filter((entry) => entry.folderId === folder.id).sort((a, b) => b.orderIndex - a.orderIndex)) {
      appendLayer(layer, children, true);
    }
    folderItem.append(children);
    layersList.append(folderItem);
  }
}

function renderLayers() {
  layersList.replaceChildren();
  if (!roomState || identity?.role !== 'gm') return;
  renderLayerFolders();
}

/** Only fields displayed by the asset list and the "add" availability. */
function assetsStateSignature(): string {
  const assets = roomState?.assets || [];
  const activeLayer = activeLayerId ? sceneView()?.layers.find((layer) => layer.id === activeLayerId) : undefined;
  return [
    currentRoomId ?? '',
    String(roomState?.maxUploadBytes ?? ''),
    activeLayerId ?? '',
    activeLayer && !activeLayer.locked ? '1' : '0',
    ...assets.map((asset) => [asset.id, asset.originalName, asset.size, asset.width, asset.height].join('\u0001')),
  ].join('\u0002');
}

function renderAssets() {
  const assets = roomState?.assets;
  if (!assets || identity?.role !== 'gm') {
    lastAssetsSignature = undefined;
    assetsList.replaceChildren();
    return;
  }
  const signature = assetsStateSignature();
  if (signature === lastAssetsSignature) return;
  lastAssetsSignature = signature;
  assetsList.replaceChildren();
  const limit = roomState?.maxUploadBytes;
  if (limit) select<HTMLElement>('#upload-limit').textContent = `${Math.round(limit / 1024 / 1024)}`;
  for (const asset of assets) {
    const item = document.createElement('li'); item.className = 'asset-item';
    const image = document.createElement('img'); image.className = 'asset-thumb'; image.loading = 'lazy'; image.decoding = 'async'; image.src = assetUrl(asset.id); image.alt = '';
    const text = document.createElement('div'); text.className = 'asset-copy';
    const name = document.createElement('div'); name.className = 'asset-name'; name.textContent = asset.originalName; name.title = asset.originalName;
    const size = document.createElement('div'); size.className = 'asset-size'; size.textContent = `${asset.width} × ${asset.height} · ${formatSize(asset.size)}`;
    text.append(name, size);
    const actions = document.createElement('div');
    actions.className = 'asset-actions';
    const add = document.createElement('button'); add.type = 'button'; add.className = 'asset-add'; add.textContent = 'Добавить';
    add.disabled = !activeLayerId || !sceneView()?.layers.some((layer) => layer.id === activeLayerId && !layer.locked);
    add.addEventListener('click', () => {
      const world = stage ? { x: (stage.width() / 2 - stage.x()) / stage.scaleX(), y: (stage.height() / 2 - stage.y()) / stage.scaleY() } : { x: 0, y: 0 };
      const scale = Math.min(1, 320 / asset.width, 240 / asset.height);
      const width = asset.width * scale; const height = asset.height * scale;
      void runCommand('object:create', { assetId: asset.id, layerId: activeLayerId, x: Math.round(world.x - width / 2), y: Math.round(world.y - height / 2) });
      libraryPanel.hidden = true;
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'asset-delete danger-text';
    remove.textContent = 'Удалить';
    remove.title = 'Удалить изображение из библиотеки';
    remove.addEventListener('click', () => void openAssetDeleteDialog(asset));
    actions.append(add, remove);
    item.append(image, text, actions); assetsList.append(item);
  }
}

const ASSET_USAGE_LABELS: Record<BoardAssetUsage['kind'], string> = {
  'board-object': 'Объекты игровой доски',
  'note-attachment': 'Изображения заметок',
  'note-marker': 'Метки заметок',
  'sheet-portrait': 'Портреты персонажей',
  'sheet-token': 'Изображения токенов',
  'sheet-ability': 'Изображения способностей',
  'sheet-system': 'Изображения на системных листах',
  'dice-reference': 'Изображения в истории',
  'token': 'Токены',
  'catalog-preset': 'Пресеты каталога Nechronica',
};

function renderAssetUsage(usage: BoardAssetUsage[]): void {
  const wrap = select<HTMLElement>('#asset-delete-usage-wrap');
  const list = select<HTMLUListElement>('#asset-delete-usage');
  list.replaceChildren();
  wrap.hidden = usage.length === 0;
  for (const entry of usage) {
    const item = document.createElement('li');
    item.textContent = `${ASSET_USAGE_LABELS[entry.kind]} — ${entry.count}`;
    list.append(item);
  }
  select<HTMLButtonElement>('#asset-delete-confirm').disabled = usage.length > 0;
}

async function openAssetDeleteDialog(asset: BoardAsset): Promise<void> {
  pendingAssetDeleteId = asset.id;
  select<HTMLImageElement>('#asset-delete-thumb').src = assetUrl(asset.id);
  select<HTMLImageElement>('#asset-delete-thumb').alt = asset.originalName;
  select<HTMLElement>('#asset-delete-name').textContent = asset.originalName;
  select<HTMLElement>('#asset-delete-message').textContent = '';
  renderAssetUsage([]);
  if (!assetDeleteDialog.open) assetDeleteDialog.showModal();
  try {
    const response = await fetch(apiUrl(`/api/assets/${encodeURIComponent(asset.id)}/usage`), { cache: 'no-store' });
    const result = await response.json() as { usage?: BoardAssetUsage[]; error?: string };
    if (!response.ok) throw new Error(result.error || 'Не удалось проверить использование изображения.');
    renderAssetUsage(result.usage || []);
  } catch (error) {
    select<HTMLElement>('#asset-delete-message').textContent = error instanceof Error ? error.message : 'Не удалось проверить использование изображения.';
    select<HTMLButtonElement>('#asset-delete-confirm').disabled = true;
  }
}

async function confirmAssetDelete(): Promise<void> {
  if (!pendingAssetDeleteId) return;
  const id = pendingAssetDeleteId;
  const button = select<HTMLButtonElement>('#asset-delete-confirm');
  button.disabled = true;
  try {
    const response = await fetch(apiUrl(`/api/assets/${encodeURIComponent(id)}`), { method: 'DELETE' });
    const result = response.status === 204 ? undefined : await response.json() as { usage?: BoardAssetUsage[]; error?: string };
    if (response.status === 409 && result?.usage?.length) {
      renderAssetUsage(result.usage);
      select<HTMLElement>('#asset-delete-message').textContent = result.error || 'Изображение используется.';
      return;
    }
    if (!response.ok) throw new Error(result?.error || `Не удалось удалить изображение (HTTP ${response.status}).`);
    assetDeleteDialog.close();
    await refreshBoard();
    uploadMessage.textContent = 'Изображение удалено из библиотеки.';
  } catch (error) {
    select<HTMLElement>('#asset-delete-message').textContent = error instanceof Error ? error.message : 'Не удалось удалить изображение.';
    button.disabled = false;
  }
}

function formatSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Safe, non-revealing text for a server-initiated room closure. */
function roomClosedMessage(reason: string): string {
  if (reason === 'disabled') return 'Комната отключена ведущим.';
  if (reason === 'archived') return 'Комната архивирована.';
  return 'Комната больше недоступна.';
}

function closeWorkspace(message: string) {
  imageLoadGeneration += 1;
  imageLoadRedraw.cancel();
  lastSheetsCatalogSignature = undefined;
  lastAssetsSignature = undefined;
  lastTokensLibrarySignature = undefined;
  for (const image of imageCache.values()) {
    image.onload = null;
    image.onerror = null;
  }
  systemActivationKey = undefined;
  systemActivation = undefined;
  systemHost.deactivate();
  resizeObserver?.disconnect();
  stage?.destroy(); stage = undefined; boardLayer = undefined; interactionLayer = undefined; transformer = undefined; cropTransformer = undefined; markerTransformer = undefined; shapeTransformer = undefined;
  markerResizeMode = false; markerResizeOriginal = undefined;
  selectedObjectId = undefined; roomState = undefined; imageCache.clear(); renderedObjects.clear();
  applySystemTheme();
  // Room-local state must not leak into the next room the user joins.
  viewingBattle = false; cropMode = false; lastBoardScene = undefined;
  selectedStickerId = undefined; selectedMarkerId = undefined; selectedShapeId = undefined; activeLayerId = undefined;
  drawingTool = undefined; shapeDrawing = undefined; drawingPanel.hidden = true; drawingToggle.setAttribute('aria-expanded', 'false'); canvasContainer.style.cursor = '';
  renderedStickers.clear(); renderedMarkers.clear(); renderedShapes.clear();
  notePlacementId = undefined; openNoteId = undefined; editingNoteId = undefined;
  noteDialogMode = 'view'; notesPanelMode = 'board'; noteDropDepth = 0; pendingNoteUploads = 0;
  editingAssetIds = []; selectedMarkerAssetId = undefined; pendingAssetDeleteId = undefined;
  assetPickerMode = 'attachments'; selectedSheetPortraitAssetId = undefined; selectedAbilityAssetId = undefined;
  selectedSheetItemAssetId = undefined; sheetAssetPickerRequest = undefined; sheetGeneration += 1;
  pendingSheetRestoreId = undefined; pendingFocusLink = undefined; pendingSheetFocus = undefined; knownDiceRollIds = undefined; unseenDiceRolls = 0;
  camera = { x: 0, y: 0, scale: 1 }; hasRestoredCamera = false; panGesture = undefined; openMenuTrigger = undefined;
  closeSheetRollPanel();
  closeSheetSettingsPanel();
  sheetPanel.hidden = true;
  cocPlayerSidebarOpen = false;
  sheetEmptyState.hidden = true;
  sheetContent.hidden = false;
  sheetCollapse.hidden = false;
  sheetPanel.classList.remove('nechronica-theme', 'is-coc-player-sheet', 'is-coc-empty');
  openSheetId = undefined; editingAbilityId = undefined; pendingRollContext = undefined; openOwnSheetAfterCreate = false;
  sheetDialogMode = DEFAULT_SHEET_PANEL_MODE;
  uiPreferencesParticipantId = undefined;
  sheetsPanel.hidden = true;
  if (leaveDialog.open) leaveDialog.close();
  workspace.hidden = true; loginShell.hidden = false;
  form.reset();
  gmField.hidden = true;
  gmPassword.required = false;
  loginMessage.textContent = message;
}

roleSelect.addEventListener('change', () => {
  gmField.hidden = roleSelect.value !== 'gm';
  gmPassword.required = roleSelect.value === 'gm';
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  loginMessage.textContent = '';
  const fields = new FormData(form);
  try {
    const response = await fetch('/api/session', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: fields.get('name'), roomCode: fields.get('roomCode'), role: fields.get('role'), gmPassword: fields.get('gmPassword') }),
    });
    const result = await response.json() as { identity?: AppIdentity; room?: { id: string }; error?: string };
    if (!response.ok || !result.identity || !result.room) throw new Error(result.error || 'Не удалось подключиться.');
    leaving = false;
    login(result.identity, result.room.id);
  } catch (error) { loginMessage.textContent = error instanceof Error ? error.message : 'Не удалось подключиться.'; }
});

async function leaveRoom(): Promise<void> {
  if (leaving) return;
  leaving = true;
  window.clearTimeout(reconnectTimer);
  socket?.close();
  await fetch(apiUrl('/api/session'), { method: 'DELETE' });
  closeWorkspace('Вы вышли из комнаты.');
  currentRoomId = undefined;
  history.replaceState(null, '', '/');
}

select<HTMLButtonElement>('#leave').addEventListener('click', () => {
  if (!leaveDialog.open) leaveDialog.showModal();
});
select<HTMLButtonElement>('#leave-dialog-cancel').addEventListener('click', () => leaveDialog.close());
select<HTMLButtonElement>('#leave-dialog-close').addEventListener('click', () => leaveDialog.close());
select<HTMLButtonElement>('#leave-dialog-confirm').addEventListener('click', () => {
  leaveDialog.close();
  void leaveRoom();
});
leaveDialog.addEventListener('click', (event) => {
  if (event.target === leaveDialog) leaveDialog.close();
});

document.addEventListener('pointerdown', (event) => {
  if (!activeAttackTrigger) return;
  const target = event.target instanceof Node ? event.target : null;
  if (target && (activeAttackTrigger.contains(target) || nechronicaAttackTooltip.contains(target))) return;
  hideAttackTooltip();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') hideAttackTooltip();
});
window.addEventListener('resize', hideAttackTooltip);
window.addEventListener('scroll', hideAttackTooltip, true);
sheetsRollTools.addEventListener('click', () => openSystemRollTools());
tokensRollTools.addEventListener('click', () => openSystemRollTools());
select<HTMLButtonElement>('#dice-tools-toggle').addEventListener('click', () => {
  if (diceToolsPanel.hidden && isNechronicaRollToolsAvailable()) openSystemRollTools();
  else setFloatingPanelOpen(diceToolsPanel, 'dice-tools', Boolean(diceToolsPanel.hidden));
});
select<HTMLButtonElement>('#dice-history-toggle').addEventListener('click', () => setFloatingPanelOpen(diceHistoryPanel, 'dice-history', Boolean(diceHistoryPanel.hidden)));
select<HTMLButtonElement>('#dice-tools-close').addEventListener('click', () => setFloatingPanelOpen(diceToolsPanel, 'dice-tools', false));
select<HTMLButtonElement>('#dice-history-close').addEventListener('click', () => setFloatingPanelOpen(diceHistoryPanel, 'dice-history', false));
select<HTMLButtonElement>('#dice-tools-reset').addEventListener('click', () => resetFloatingPanelPosition(diceToolsPanel, 'dice-tools', 'left'));
select<HTMLButtonElement>('#dice-history-reset').addEventListener('click', () => resetFloatingPanelPosition(diceHistoryPanel, 'dice-history', 'right'));
select<HTMLButtonElement>('#dice-tools-collapse').addEventListener('click', () => {
  setFloatingPanelCollapsed(diceToolsPanel, 'dice-tools', !diceToolsPanel.classList.contains('is-collapsed'));
});
select<HTMLButtonElement>('#dice-history-collapse').addEventListener('click', () => {
  setFloatingPanelCollapsed(diceHistoryPanel, 'dice-history', !diceHistoryPanel.classList.contains('is-collapsed'));
});
select<HTMLButtonElement>('#initiative-collapse').addEventListener('click', () => {
  setFloatingPanelCollapsed(initiativePanel, 'initiative', !initiativePanel.classList.contains('is-collapsed'));
});
select<HTMLButtonElement>('#initiative-toggle').addEventListener('click', () => setFloatingPanelOpen(initiativePanel, 'initiative', Boolean(initiativePanel.hidden)));
drawingToggle.addEventListener('click', () => {
  if (!drawingAllowed()) return;
  drawingPanel.hidden = !drawingPanel.hidden;
  drawingToggle.setAttribute('aria-expanded', String(!drawingPanel.hidden));
  if (drawingPanel.hidden) {
    setDrawingTool(undefined);
    return;
  }
  raiseFloatingPanel(drawingPanel);
  if (!drawingPanel.style.top) {
    drawingPanel.style.left = '16px';
    drawingPanel.style.top = '76px';
    drawingPanel.style.right = 'auto';
    drawingPanel.style.bottom = 'auto';
  }
  clampFloatingPanel(drawingPanel);
  updateDrawingControls();
});
select<HTMLButtonElement>('#drawing-close').addEventListener('click', () => {
  drawingPanel.hidden = true;
  drawingToggle.setAttribute('aria-expanded', 'false');
  setDrawingTool(undefined);
});
select<HTMLButtonElement>('#drawing-reset').addEventListener('click', () => {
  drawingPanel.style.left = '16px';
  drawingPanel.style.top = '76px';
  drawingPanel.style.right = 'auto';
  drawingPanel.style.bottom = 'auto';
  clampFloatingPanel(drawingPanel);
});
select<HTMLButtonElement>('#drawing-select').addEventListener('click', () => setDrawingTool(undefined));
for (const button of drawingPanel.querySelectorAll<HTMLButtonElement>('[data-drawing-tool]')) {
  button.addEventListener('click', () => setDrawingTool(button.dataset.drawingTool as BoardShapeType));
}
for (const button of drawingPanel.querySelectorAll<HTMLButtonElement>('[data-shape-color]')) {
  button.addEventListener('click', () => {
    const color = button.dataset.shapeColor as BoardShapeColor;
    if (!BOARD_SHAPE_COLORS.includes(color)) return;
    drawingColor = color;
    updateDrawingControls();
  });
}
for (const button of drawingPanel.querySelectorAll<HTMLButtonElement>('[data-shape-width]')) {
  button.addEventListener('click', () => {
    const width = Number(button.dataset.shapeWidth) as (typeof BOARD_SHAPE_STROKE_WIDTHS)[number];
    if (!BOARD_SHAPE_STROKE_WIDTHS.includes(width)) return;
    drawingStrokeWidth = width;
    updateDrawingControls();
  });
}
select<HTMLButtonElement>('#shape-delete').addEventListener('click', deleteSelectedShape);
select<HTMLButtonElement>('#initiative-close').addEventListener('click', () => setFloatingPanelOpen(initiativePanel, 'initiative', false));
select<HTMLButtonElement>('#initiative-reset').addEventListener('click', () => resetFloatingPanelPosition(initiativePanel, 'initiative', 'right'));
select<HTMLButtonElement>('#initiative-generate').addEventListener('click', () => { void runInitiativeCommand('initiative:generate'); });
select<HTMLButtonElement>('#initiative-clear').addEventListener('click', () => { void runInitiativeCommand('initiative:clear'); });
select<HTMLButtonElement>('#initiative-end-round').addEventListener('click', () => { void runInitiativeCommand('initiative:end-round'); });
select<HTMLButtonElement>('#initiative-next-turn').addEventListener('click', () => { void runInitiativeCommand('initiative:next-turn'); });
select<HTMLButtonElement>('#sheets-toggle').addEventListener('click', () => {
  toggleSidePanel(sheetsPanel);
  if (!sheetsPanel.hidden) renderSheetsCatalog();
});
select<HTMLButtonElement>('#coc-sheet-toggle').addEventListener('click', () => {
  if (!isCocPlayer()) return;
  if (cocPlayerSidebarOpen && !sheetPanel.hidden) closeSheetPanel();
  else openCocPlayerSheet();
});
select<HTMLButtonElement>('#sheets-close').addEventListener('click', () => {
  setSidePanelOpen(sheetsPanel, false);
});
select<HTMLButtonElement>('#sheets-catalog').addEventListener('click', () => {
  systemHost.openCatalog();
});
systemCatalogOpen.addEventListener('click', () => {
  if (identity?.role !== 'gm'
    || roomState?.system.fixed !== true
    || (roomState.system.id !== 'nechronica' && roomState.system.id !== 'bleach-wtm')
    || !systemHost.instance?.openCatalog) return;
  systemHost.openCatalog();
  closeMenus();
});
select<HTMLButtonElement>('#tokens-toggle').addEventListener('click', () => {
  if (!tokenSystemEnabled()) return;
  toggleSidePanel(tokensPanel);
  if (!tokensPanel.hidden) {
    activeTokenFolderId = undefined;
    renderTokensLibrary();
  }
});
select<HTMLButtonElement>('#tokens-close').addEventListener('click', () => {
  setSidePanelOpen(tokensPanel, false);
  activeTokenFolderId = undefined;
  renderTokensLibrary();
});
select<HTMLButtonElement>('#token-create').addEventListener('click', () => openTokenDialog('create'));
select<HTMLButtonElement>('#token-create-from-panel').addEventListener('click', () => openTokenDialog('create'));
select<HTMLButtonElement>('#token-folder-create').addEventListener('click', () => {
  if (identity?.role !== 'gm') return;
  const name = window.prompt('Название папки');
  if (name === null) return;
  void runCommand('token:folder:create', { name });
});
select<HTMLButtonElement>('#token-dialog-close').addEventListener('click', () => tokenDialog.close());
select<HTMLButtonElement>('#token-dialog-cancel').addEventListener('click', () => tokenDialog.close());
select<HTMLButtonElement>('#token-dialog-save').addEventListener('click', () => void saveTokenDialog());
tokenDialog.addEventListener('close', () => { editingTokenId = undefined; selectedTokenAssetId = undefined; select<HTMLElement>('#token-dialog-message').textContent = ''; });
select<HTMLButtonElement>('#token-image-pick').addEventListener('click', () => {
  const gallerySheet = tokenDialogGallerySheet();
  if (gallerySheet && systemHost.openTokenImagePicker(gallerySheet.id, (assetId) => {
    selectedTokenAssetId = assetId;
    updateTokenDialogPreview();
  })) return;
  openAssetPicker('token-image');
});
select<HTMLButtonElement>('#token-change-image').addEventListener('click', () => {
  const token = sceneView()?.boardTokens.find((entry) => entry.id === selectedTokenId);
  if (!token?.sheetId) return;
  if (!systemHost.openTokenImagePicker(token.sheetId)) {
    showCanvasMessage('Для этого токена галерея изображений недоступна.', true);
  }
});
const tokenStatusToggle = select<HTMLButtonElement>('#token-status-toggle');
const tokenStatusMenu = select<HTMLElement>('#token-status-menu');
tokenStatusToggle.addEventListener('click', () => {
  const token = sceneView()?.boardTokens.find((entry) => entry.id === selectedTokenId);
  if (!token) return;
  const open = tokenStatusMenu.hidden;
  tokenStatusMenu.hidden = !open;
  tokenStatusToggle.setAttribute('aria-expanded', String(open));
  for (const button of tokenStatusMenu.querySelectorAll<HTMLButtonElement>('button[data-token-status]')) {
    const status = button.dataset.tokenStatus as BleachTokenStatus;
    const active = token.statuses.includes(status);
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
});
for (const button of tokenStatusMenu.querySelectorAll<HTMLButtonElement>('button[data-token-status]')) {
  button.addEventListener('click', () => {
    const token = sceneView()?.boardTokens.find((entry) => entry.id === selectedTokenId);
    const status = button.dataset.tokenStatus as BleachTokenStatus;
    if (!token) return;
    void runCommand('board-token:status:toggle', { id: token.id, status });
  });
}
select<HTMLButtonElement>('#token-duplicate').addEventListener('click', () => {
  const token = sceneView()?.boardTokens.find((entry) => entry.id === selectedTokenId);
  if (!token) return;
  void runCommand('board-token:duplicate', { id: token.id });
});
select<HTMLButtonElement>('#token-remove').addEventListener('click', () => {
  const token = sceneView()?.boardTokens.find((entry) => entry.id === selectedTokenId);
  if (!token || (identity?.role !== 'gm' && token.ownerId !== identity?.participantId)) return;
  void runCommand('board-token:delete', { id: token.id });
});
sheetTokenPlace.addEventListener('click', () => void placeOwnSheetToken());
select<HTMLButtonElement>('#sheet-close').addEventListener('click', closeSheetPanel);
sheetSettingsToggle.addEventListener('click', openSheetSettingsPanel);
sheetSettingsClose.addEventListener('click', closeSheetSettingsPanel);
// A collapsed CoC rail restores the sheet from anywhere on the strip, while
// the arrow button itself keeps its explicit toggle behaviour.
sheetPanel.addEventListener('click', (event) => {
  if (sheetPanel.hidden || !sheetPanel.classList.contains('is-collapsed')) return;
  if (!sheetPanel.classList.contains('is-coc-player-sheet')) return;
  if (event.target instanceof Element && event.target.closest('button')) return;
  setSheetCollapsed(false);
});
select<HTMLButtonElement>('#sheet-roll-close').addEventListener('click', closeSheetRollPanel);
select<HTMLButtonElement>('#sheet-roll-reset').addEventListener('click', resetSheetRollPanelPosition);
sheetCollapse.addEventListener('click', () => setSheetCollapsed(!sheetPanel.classList.contains('is-collapsed')));
sheetNameHeading.addEventListener('click', (event) => {
  if (event.target !== sheetNameHeading) return;
  startSheetHeaderRename();
});
sheetNameHeading.addEventListener('keydown', (event) => {
  if (event.target !== sheetNameHeading) return;
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  startSheetHeaderRename();
});
sheetEditToggle.addEventListener('click', () => {
  sheetDialogMode = toggleSheetMode(sheetDialogMode);
  sheetGeneration += 1;
  renderSheetPanel();
  if (sheetPanelCompact) positionSidebarSheetPanel();
  else clampFloatingPanel(sheetPanel);
  saveSheetPanelPreference();
});
makeFloatingPanelDraggable(diceToolsPanel, 'dice-tools');
makeFloatingPanelDraggable(diceHistoryPanel, 'dice-history');
makeFloatingPanelDraggable(initiativePanel, 'initiative');
makeFloatingPanelDraggable(drawingPanel, 'drawing');
makeFloatingPanelDraggable(sheetPanel, 'sheet');
makeFloatingPanelDraggable(sheetRollPanel, 'sheet-roll');
makeFloatingPanelDraggable(sheetSettingsPanel, 'sheet-settings');
makeFloatingPanelDraggable(soundboardPanel, 'soundboard');

soundboardToggle.addEventListener('click', () => {
  closeMenus();
  const nextOpen = soundboardPanel.hidden;
  soundboardPanel.hidden = !nextOpen;
  soundboardToggle.setAttribute('aria-expanded', String(nextOpen));
  if (nextOpen) {
    renderSoundboard();
    raiseFloatingPanel(soundboardPanel);
    clampFloatingPanel(soundboardPanel);
  }
});
select<HTMLButtonElement>('#soundboard-close').addEventListener('click', () => {
  soundboardPanel.hidden = true;
  soundboardToggle.setAttribute('aria-expanded', 'false');
});
soundboardAddOpen.addEventListener('click', () => {
  if (identity?.role !== 'gm') return;
  resetSoundboardUploadForm();
  showSoundboardDialogMessage('');
  soundboardUploadDialog.showModal();
  soundboardNameInput.focus();
});
select<HTMLButtonElement>('#soundboard-upload-close').addEventListener('click', () => soundboardUploadDialog.close());
select<HTMLButtonElement>('#soundboard-upload-cancel').addEventListener('click', () => soundboardUploadDialog.close());
soundboardUploadDialog.addEventListener('close', () => showSoundboardDialogMessage(''));
soundboardUploadForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const file = soundboardFileInput.files?.[0];
  if (!file) {
    showSoundboardDialogMessage('Выберите MP3-файл.', true);
    soundboardFileInput.focus();
    return;
  }
  const submit = select<HTMLButtonElement>('#soundboard-upload-btn');
  const cancel = select<HTMLButtonElement>('#soundboard-upload-cancel');
  const formData = new FormData();
  if (soundboardNameInput.value.trim()) formData.append('name', soundboardNameInput.value.trim());
  formData.append('audio', file);
  submit.disabled = true;
  cancel.disabled = true;
  showSoundboardDialogMessage('Загрузка…');
  void (async () => {
    try {
      const response = await fetch(apiUrl('/api/soundboard'), {
        method: 'POST',
        body: formData,
      });
      const payload = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) {
        showSoundboardDialogMessage(payload.error || 'Не удалось загрузить звук.', true);
        return;
      }
      resetSoundboardUploadForm();
      soundboardUploadDialog.close();
      showSoundboardMessage('Звук добавлен.');
      void refreshBoard();
    } catch (error) {
      showSoundboardDialogMessage(error instanceof Error ? error.message : 'Не удалось загрузить звук.', true);
    } finally {
      submit.disabled = false;
      cancel.disabled = false;
    }
  })();
});

soundboardFileInput.addEventListener('change', () => {
  const file = soundboardFileInput.files?.[0];
  soundboardFileName.textContent = file ? file.name : 'Файл не выбран';
});

const sendRaiseHand = (urgent: boolean): void => {
  closeHandRaiseMenu();
  if (!openSheetId) return;
  void sendCommand('sheet:hand:raise', { sheetId: openSheetId, urgent }).catch((error) => {
    showCanvasMessage(error instanceof Error ? error.message : 'Не удалось поднять руку.', true);
  });
};

handRaiseToggle.addEventListener('click', (event) => {
  event.stopPropagation();
  const nextOpen = handRaiseMenu.hidden;
  closeMenus();
  handRaiseMenu.hidden = !nextOpen;
  handRaiseToggle.setAttribute('aria-expanded', String(nextOpen));
});
select<HTMLButtonElement>('#hand-raise-normal').addEventListener('click', () => sendRaiseHand(false));
select<HTMLButtonElement>('#hand-raise-urgent').addEventListener('click', () => sendRaiseHand(true));
window.addEventListener('hashchange', () => {
  const link = parseSheetFocusHash(location.hash);
  if (!link) return;
  if (!roomState) {
    pendingFocusLink = link;
    return;
  }
  openSheetFocusLink(link.sheetId, link.collection, link.itemId);
});
window.addEventListener('resize', () => {
  scheduleTopbarLayout();
  for (const [panel, key] of [[diceToolsPanel, 'dice-tools'], [diceHistoryPanel, 'dice-history']] as const) {
    clampFloatingPanel(panel);
    if (identity?.participantId) saveFloatingPanel(panel, identity.participantId, key);
  }
  if (!sheetPanel.hidden) {
    if (sheetPanelCompact) positionSidebarSheetPanel();
    else {
      clampFloatingPanel(sheetPanel);
      saveSheetPanelPreference();
    }
  }
  if (!sheetRollPanel.hidden) {
    clampFloatingPanel(sheetRollPanel);
    saveSheetRollPanelPreference();
  }
  if (!sheetSettingsPanel.hidden) clampFloatingPanel(sheetSettingsPanel);
});
select<HTMLButtonElement>('#layers-collapse').addEventListener('click', () => setLayersCollapsed(true));
layersExpandButton.addEventListener('click', () => setLayersCollapsed(false));
systemSelect.addEventListener('change', () => { systemSave.hidden = identity?.role !== 'gm'; });
systemSave.addEventListener('click', () => {
  if (identity?.role !== 'gm' || roomState?.system.fixed) return;
  const systemId = systemSelect.value;
  const message = 'Игровая система закрепляется за комнатой навсегда. После подтверждения сменить её будет нельзя. Продолжить?';
  if (!window.confirm(message)) return;
  if (systemId === 'none') { void runCommand('room:system:initialize', { systemId: null }); return; }
  const module = findLatestSystemMetadata(systemId);
  if (!module) { showCanvasMessage('Выбранная система недоступна.', true); return; }
  void runCommand('room:system:initialize', { systemId: module.id, version: module.version });
});
function setPlayerPov(enabled: boolean): void {
  if (identity?.role !== 'gm') return;
  void runCommand('room:pov:set', { enabled }).catch((error) => {
    showCanvasMessage(error instanceof Error ? error.message : 'Не удалось переключить режим игрока.', true);
  });
}

playerPovToggle.addEventListener('click', () => setPlayerPov(!playerPov));
playerPovExit.addEventListener('click', () => setPlayerPov(false));

let povDrag: { pointerId: number; offsetX: number; offsetY: number } | undefined;
playerPovGrab.addEventListener('pointerdown', (event) => {
  if (!playerPov) return;
  const rect = playerPovBanner.getBoundingClientRect();
  povDrag = { pointerId: event.pointerId, offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top };
  playerPovGrab.setPointerCapture(event.pointerId);
  event.preventDefault();
});
playerPovGrab.addEventListener('pointermove', (event) => {
  if (!povDrag || povDrag.pointerId !== event.pointerId) return;
  const rect = playerPovBanner.getBoundingClientRect();
  const maxX = Math.max(0, window.innerWidth - rect.width);
  const maxY = Math.max(0, window.innerHeight - rect.height);
  const left = Math.max(0, Math.min(maxX, event.clientX - povDrag.offsetX));
  const top = Math.max(0, Math.min(maxY, event.clientY - povDrag.offsetY));
  playerPovBanner.style.left = `${left}px`;
  playerPovBanner.style.bottom = 'auto';
  playerPovBanner.style.top = `${top}px`;
  playerPovBanner.style.transform = 'none';
});
const stopPovDrag = (event: PointerEvent) => {
  if (povDrag?.pointerId === event.pointerId) povDrag = undefined;
};
playerPovGrab.addEventListener('pointerup', stopPovDrag);
playerPovGrab.addEventListener('pointercancel', stopPovDrag);

battlePreviewToggle.addEventListener('click', () => {
  if (identity?.role !== 'gm' || playerPov || !roomState?.system.capabilities.battleMap) return;
  if (roomState.activeScene === 'battle') {
    showCanvasMessage('Боевая карта уже активна.', true);
    return;
  }
  setViewingBattle(!viewingBattle);
});
battleActivate.addEventListener('click', () => {
  if (identity?.role !== 'gm' || playerPov || !roomState?.system.capabilities.battleMap) return;
  void runCommand('room:scene:set', { scene: 'battle' });
});
battleDeactivate.addEventListener('click', () => {
  if (identity?.role !== 'gm' || playerPov || !roomState?.system.capabilities.battleMap) return;
  viewingBattle = false;
  void runCommand('room:scene:set', { scene: 'board' });
});
select<HTMLButtonElement>('#free-roll').addEventListener('click', () => {
  const count = Number(select<HTMLInputElement>('#free-count').value);
  const sides = Number(select<HTMLSelectElement>('#free-sides').value);
  void runCommand('dice:free', { count, sides });
});

boardBackgroundSelect.addEventListener('change', () => {
  if (identity?.role !== 'gm' || playerPov) { applyBoardBackground(sceneView()?.background); return; }
  const background: BoardBackground = boardBackgroundSelect.value === 'black' ? 'black' : 'gray';
  applyBoardBackground(background);
  void runCommand('room:background:set', { background });
});
select<HTMLButtonElement>('#library-toggle').addEventListener('click', () => { toggleSidePanel(libraryPanel); });
select<HTMLButtonElement>('#library-close').addEventListener('click', () => { setSidePanelOpen(libraryPanel, false); });
select<HTMLButtonElement>('#notes-toggle').addEventListener('click', () => { toggleSidePanel(notesPanel); if (!notesPanel.hidden) { void refreshNotesList(); renderNotesPanel(); } });
select<HTMLButtonElement>('#notes-close').addEventListener('click', () => { setSidePanelOpen(notesPanel, false); });
select<HTMLButtonElement>('#notes-mode-board').addEventListener('click', () => { notesPanelMode = 'board'; refreshNotesListIfVisible(); renderNotesPanel(); });
select<HTMLButtonElement>('#notes-mode-players').addEventListener('click', () => { notesPanelMode = 'players'; renderNotesPanel(); });
select<HTMLButtonElement>('#note-create').addEventListener('click', () => openNoteEditor());
select<HTMLButtonElement>('#personal-note-create').addEventListener('click', () => openNoteEditor(undefined, 'personal'));
select<HTMLButtonElement>('#note-close').addEventListener('click', closeNoteDialog);
noteDialog.addEventListener('close', () => { noteRequestSequence += 1; noteEditorGeneration += 1; openNoteId = undefined; editingNoteId = undefined; noteEditorKind = 'board'; clearNoteContent(); });
select<HTMLButtonElement>('#note-save').addEventListener('click', () => void saveNote());
select<HTMLButtonElement>('#note-edit').addEventListener('click', async () => { if (!openNoteId) return; try { const response = await fetch(noteEndpoint(noteEditorKind, openNoteId), { cache: 'no-store' }); if (response.ok) openNoteEditor((await response.json() as { note: NoteRecord }).note, noteEditorKind); } catch { setNoteMessage('Не удалось загрузить заметку.'); } });
select<HTMLButtonElement>('#note-place-marker').addEventListener('click', () => { if (openNoteId) { const id = openNoteId; closeNoteDialog(); startNotePlacement(id); } });
select<HTMLSelectElement>('#note-access').addEventListener('change', (event) => { select<HTMLElement>('#note-participants').hidden = (event.currentTarget as HTMLSelectElement).value !== 'selected-players'; });
select<HTMLSelectElement>('#note-marker-type').addEventListener('change', updateMarkerEditorFields);
select<HTMLButtonElement>('#note-add-image').addEventListener('click', () => openAssetPicker('attachments'));
select<HTMLButtonElement>('#note-marker-image-pick').addEventListener('click', () => openAssetPicker('marker'));
select<HTMLInputElement>('#note-image-upload').addEventListener('change', (event) => { void uploadNoteImageFilesFromInput(event); });
select<HTMLButtonElement>('#asset-picker-close').addEventListener('click', () => assetPickerDialog.close());
select<HTMLButtonElement>('#asset-picker-cancel').addEventListener('click', () => assetPickerDialog.close());
assetPickerDialog.addEventListener('close', () => { sheetAssetPickerRequest = undefined; sheetGalleryPickerRequest = undefined; });
select<HTMLButtonElement>('#sheet-gallery-close').addEventListener('click', () => sheetGalleryDialog.close());
select<HTMLButtonElement>('#sheet-gallery-cancel').addEventListener('click', () => sheetGalleryDialog.close());
select<HTMLButtonElement>('#sheet-gallery-add').addEventListener('click', () => sheetGalleryRequest?.add());
sheetGalleryDialog.addEventListener('close', () => { sheetGalleryRequest = undefined; });
imageLightboxClose.addEventListener('click', () => imageLightboxDialog.close());
imageLightboxDialog.addEventListener('click', (event) => {
  // The dialog itself fills the viewport; clicks on the dimmed area close it,
  // while clicks on the image or its close button stay inside the frame.
  if (event.target === imageLightboxDialog) imageLightboxDialog.close();
});
imageLightboxDialog.addEventListener('close', () => {
  imageLightboxImage.removeAttribute('src');
  imageLightboxImage.alt = '';
});
select<HTMLButtonElement>('#asset-delete-close').addEventListener('click', () => assetDeleteDialog.close());
select<HTMLButtonElement>('#asset-delete-cancel').addEventListener('click', () => assetDeleteDialog.close());
select<HTMLButtonElement>('#asset-delete-confirm').addEventListener('click', () => void confirmAssetDelete());
assetDeleteDialog.addEventListener('close', () => { pendingAssetDeleteId = undefined; });
select<HTMLButtonElement>('#asset-picker-library-mode').addEventListener('click', setAssetPickerLibraryMode);
select<HTMLButtonElement>('#asset-picker-upload-mode').addEventListener('click', setAssetPickerUploadMode);
select<HTMLButtonElement>('#asset-picker-add').addEventListener('click', () => {
  const values = Array.from(select<HTMLElement>('#asset-picker-grid').querySelectorAll<HTMLInputElement>('input:checked'), (input) => input.value);
  if (assetPickerMode === 'marker') { if (values[0]) selectedMarkerAssetId = values[0]; updateMarkerEditorFields(); }
  else if (assetPickerMode === 'sheet-portrait') {
    if (values[0] && openSheetId) void runCommand('sheet:update', { id: openSheetId, changes: { portraitAssetId: values[0] } });
  } else if (assetPickerMode === 'ability') {
    if (editingAbilityId && openSheetId) void runCommand('sheet:ability:update', { sheetId: openSheetId, id: editingAbilityId, changes: { assetId: values[0] ?? null } });
  } else if (assetPickerMode === 'sheet-item') {
    const request = sheetAssetPickerRequest;
    sheetAssetPickerRequest = undefined;
    request?.select(values[0] ?? null);
  } else if (assetPickerMode === 'sheet-gallery') {
    const request = sheetGalleryPickerRequest;
    sheetGalleryPickerRequest = undefined;
    request?.select(values);
  } else if (assetPickerMode === 'token-image') {
    if (values[0]) { selectedTokenAssetId = values[0]; updateTokenDialogPreview(); }
  } else editingAssetIds = [...new Set([...editingAssetIds, ...values])];
  renderNoteAttachments(); assetPickerDialog.close();
});
select<HTMLButtonElement>('#marker-edit').addEventListener('click', () => { const marker = sceneView()?.noteMarkers.find((entry) => entry.id === selectedMarkerId); if (marker) void openNote(marker.noteId); });
select<HTMLButtonElement>('#marker-resize').addEventListener('click', () => setMarkerResizeMode(!markerResizeMode));
select<HTMLButtonElement>('#marker-delete').addEventListener('click', () => { if (selectedMarkerId) void runCommand('note-marker:delete', { id: selectedMarkerId }).then(refreshNotesListIfVisible); });
select<HTMLButtonElement>('#sticker-create').addEventListener('click', () => { select<HTMLTextAreaElement>('#sticker-new-text').value = ''; stickerCreateDialog.showModal(); });
select<HTMLButtonElement>('#sticker-create-cancel').addEventListener('click', () => stickerCreateDialog.close());
select<HTMLButtonElement>('#sticker-create-confirm').addEventListener('click', () => {
  const text = select<HTMLTextAreaElement>('#sticker-new-text').value.trim(); if (!text || !roomState) return;
  const layer = identity?.role === 'gm' ? (sceneView()?.layers ?? []).find((entry) => entry.id === activeLayerId && !entry.locked) : undefined;
  if (identity?.role === 'gm' && !layer) { showCanvasMessage('Выберите незаблокированный слой для стикера.', true); return; }
  const x = stage ? clampWorld((stage.width() / 2 - stage.x()) / stage.scaleX()) : 0; const y = stage ? clampWorld((stage.height() / 2 - stage.y()) / stage.scaleY()) : 0;
  void runCommand('sticker:create', { ...(layer ? { layerId: layer.id } : {}), text, x, y, fontSize: Number(select<HTMLSelectElement>('#sticker-new-size').value), fontFamily: select<HTMLSelectElement>('#sticker-new-font').value, textColor: select<HTMLSelectElement>('#sticker-new-color').value });
  stickerCreateDialog.close();
});
select<HTMLButtonElement>('#sticker-edit').addEventListener('click', () => { const sticker = sceneView()?.stickers.find((entry) => entry.id === selectedStickerId); if (!sticker) return; const text = window.prompt('Текст стикера', sticker.text); if (text?.trim()) void runCommand('sticker:update', { id: sticker.id, changes: { text: text.trim() } }); });
select<HTMLSelectElement>('#sticker-bg').addEventListener('change', (event) => selectedStickerId && void runCommand('sticker:update', { id: selectedStickerId, changes: { bgColor: (event.currentTarget as HTMLSelectElement).value } }));
select<HTMLSelectElement>('#sticker-text-color').addEventListener('change', (event) => selectedStickerId && void runCommand('sticker:update', { id: selectedStickerId, changes: { textColor: (event.currentTarget as HTMLSelectElement).value } }));
select<HTMLSelectElement>('#sticker-font-size').addEventListener('change', (event) => selectedStickerId && void runCommand('sticker:update', { id: selectedStickerId, changes: { fontSize: Number((event.currentTarget as HTMLSelectElement).value) } }));
select<HTMLSelectElement>('#sticker-font-family').addEventListener('change', (event) => selectedStickerId && void runCommand('sticker:update', { id: selectedStickerId, changes: { fontFamily: (event.currentTarget as HTMLSelectElement).value } }));
select<HTMLButtonElement>('#sticker-duplicate').addEventListener('click', () => selectedStickerId && void runCommand('sticker:duplicate', { id: selectedStickerId }));
select<HTMLButtonElement>('#sticker-delete').addEventListener('click', () => selectedStickerId && void runCommand('sticker:delete', { id: selectedStickerId }));
layerFolderCreate.addEventListener('click', () => {
  const name = window.prompt('Название папки слоёв', 'Новая папка');
  if (name?.trim()) void runCommand('layer-folder:create', { name: name.trim() });
});
select<HTMLButtonElement>('#layer-create').addEventListener('click', () => {
  const name = window.prompt('Название слоя');
  if (name?.trim()) void runCommand('layer:create', { name: name.trim(), audience: 'all-players' });
});
select<HTMLButtonElement>('#duplicate-object').addEventListener('click', () => selectedObjectId && void runCommand('object:duplicate', { id: selectedObjectId }));
select<HTMLButtonElement>('#delete-object').addEventListener('click', () => selectedObjectId && void runCommand('object:delete', { id: selectedObjectId }));
select<HTMLButtonElement>('#object-front').addEventListener('click', () => selectedObjectId && void runCommand('object:order', { id: selectedObjectId, direction: 'front' }));
select<HTMLButtonElement>('#object-back').addEventListener('click', () => selectedObjectId && void runCommand('object:order', { id: selectedObjectId, direction: 'back' }));
select<HTMLButtonElement>('#flip-x').addEventListener('click', () => {
  const item = sceneView()?.objects.find((object) => object.id === selectedObjectId);
  if (item) void runCommand('object:update', { id: item.id, changes: { flipX: !item.flipX } });
});
select<HTMLButtonElement>('#flip-y').addEventListener('click', () => {
  const item = sceneView()?.objects.find((object) => object.id === selectedObjectId);
  if (item) void runCommand('object:update', { id: item.id, changes: { flipY: !item.flipY } });
});
select<HTMLButtonElement>('#crop-toggle').addEventListener('click', () => {
  const item = sceneView()?.objects.find((object) => object.id === selectedObjectId);
  const layer = item && sceneView()?.layers.find((entry) => entry.id === item.layerId);
  if (identity?.role !== 'gm' || !item || !layer || layer.locked) return;
  cropMode = !cropMode;
  drawObjects();
});
select<HTMLButtonElement>('#crop-cancel').addEventListener('click', () => {
  cropMode = false; cropTransformer?.nodes([]); drawObjects();
});
select<HTMLButtonElement>('#crop-confirm').addEventListener('click', confirmCrop);
select<HTMLButtonElement>('#crop-reset').addEventListener('click', () => selectedObjectId && void runCommand('object:update', { id: selectedObjectId, changes: { crop: null } }));
stretchControl.addEventListener('change', () => {
  const item = sceneView()?.objects.find((object) => object.id === selectedObjectId);
  const layer = item && sceneView()?.layers.find((entry) => entry.id === item.layerId);
  if (!item || identity?.role !== 'gm' || layer?.locked) return;
  item.freeStretch = stretchControl.checked;
  const changes: Record<string, unknown> = { freeStretch: item.freeStretch };
  if (!item.freeStretch) {
    const asset = roomState?.assets?.find((entry) => entry.id === item.assetId);
    if (asset) { item.height = Math.max(1, Math.round(item.width / (asset.width / asset.height))); changes.height = item.height; }
  }
  drawObjects();
  void runCommand('object:update', { id: item.id, changes });
});
allowPlayerMoveControl.addEventListener('change', () => selectedObjectId && void runCommand('object:update', { id: selectedObjectId, changes: { allowPlayerMove: allowPlayerMoveControl.checked } }));
selectedLayer.addEventListener('change', () => selectedObjectId && void runCommand('object:update', { id: selectedObjectId, changes: { layerId: selectedLayer.value } }));

async function uploadFiles(files: File[]) {
  uploadInput.value = '';
  if (!files.length) return;
  const limit = roomState?.maxUploadBytes ?? 25 * 1024 * 1024;
  const statuses = files.map((file) => ({ file, result: file.size > limit ? `Ошибка: файл больше лимита ${formatSize(limit)}` : 'Загрузка…' }));
  const renderStatus = () => { uploadMessage.textContent = statuses.map(({ file, result }) => `${file.name}: ${result}`).join('\n'); };
  renderStatus();
  let cursor = 0;
  const worker = async () => {
    while (cursor < statuses.length) {
      const index = cursor++;
      const current = statuses[index]!;
      if (current.file.size > limit) continue;
      const body = new FormData(); body.append('image', current.file);
      try {
        const response = await fetch(apiUrl('/api/assets'), { method: 'POST', body });
        const result = await response.json() as { deduplicated?: boolean; error?: string };
        if (!response.ok) throw new Error(result.error || 'Не удалось загрузить файл.');
        current.result = result.deduplicated ? 'Уже есть в библиотеке (дубликат).' : 'Загружено.';
      } catch (error) { current.result = `Ошибка: ${error instanceof Error ? error.message : 'не удалось загрузить.'}`; }
      renderStatus();
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, statuses.length) }, worker));
}

uploadInput.addEventListener('change', () => { void uploadFiles(Array.from(uploadInput.files || [])); });
uploadDropZone.addEventListener('dragenter', (event) => {
  if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
  event.preventDefault(); uploadDropZone.classList.add('drag-over');
});
uploadDropZone.addEventListener('dragover', (event) => {
  if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
  event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  uploadDropZone.classList.add('drag-over');
});
uploadDropZone.addEventListener('dragleave', (event) => {
  if (event.relatedTarget instanceof Node && uploadDropZone.contains(event.relatedTarget)) return;
  uploadDropZone.classList.remove('drag-over');
});
uploadDropZone.addEventListener('drop', (event) => {
  event.preventDefault(); event.stopPropagation(); uploadDropZone.classList.remove('drag-over');
  void uploadFiles(Array.from(event.dataTransfer?.files || []));
});
uploadDropZone.addEventListener('click', () => uploadInput.click());
uploadDropZone.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); uploadInput.click(); }
});
window.addEventListener('dragover', (event) => {
  if (Array.from(event.dataTransfer?.types || []).includes('Files')) event.preventDefault();
});
window.addEventListener('drop', (event) => {
  if (Array.from(event.dataTransfer?.types || []).includes('Files')) event.preventDefault();
  noteDropDepth = 0; noteImageDropZone.classList.remove('drag-over');
});

async function restoreSession() {
  try {
    const response = await fetch(apiUrl('/api/session'));
    if (!response.ok) return;
    const result = await response.json() as { identity: AppIdentity; room: { id: string } };
    leaving = false;
    login(result.identity, result.room.id);
  } catch { loginMessage.textContent = 'Нет соединения с сервером.'; }
}

themeLightButton.addEventListener('click', () => setThemePreference('light'));
themeDarkButton.addEventListener('click', () => setThemePreference('dark'));

setupMenus();
void restoreSession();

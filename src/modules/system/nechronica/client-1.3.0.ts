import type { BoardFontFamily, CharacterSheet, ImageCrop } from '../../../shared/board.js';
import { BOARD_FONT_OPTIONS, isBoardFontFamily } from '../../../shared/fonts.js';
import type {
  SheetGalleryRequest,
  SheetGalleryView,
  SystemClientContext,
  SystemClientModule,
  SystemSheetRenderOptions,
} from '../../client-contract.js';
import { makeRowButton, makeSheetPortrait, makeStepper, sheetAssetCrop, sheetSection } from '../../../client/sheet-dom.js';
import {
  effectiveNechronicaGallery,
  isBrokenHeart,
  nechronicaSelectedAssetId,
  NECHRONICA_DEFAULT_ABILITY_EFFECT_FONT,
  NECHRONICA_DEFAULT_ABILITY_NAME_FONT,
  NECHRONICA_DEFAULT_BODY_NAME_FONT,
  NECHRONICA_DEFAULT_FETTER_NAME_FONT,
  NECHRONICA_DEFAULT_MEMORY_FONT,
  NechronicaSheetSchemaError,
  parseNechronicaSheetData,
  type NechronicaAbility,
  type NechronicaBodyPart,
  type NechronicaBodyZone,
  type NechronicaDeployment,
  type NechronicaFetter,
  type NechronicaImage,
  type NechronicaMemory,
  type NechronicaSheetData,
} from './schema.js';
import { createNechronicaCatalogUi } from './catalog-ui.js';
import { NechronicaOptimisticSheets } from './optimistic-sheet.js';
import { attachNechronicaApplicationMenu } from './application-menu.js';

const ZONES: readonly NechronicaBodyZone[] = ['head', 'arms', 'torso', 'legs'];
const ZONE_LABELS: Record<NechronicaBodyZone, string> = { head: 'Голова', arms: 'Руки', torso: 'Торс', legs: 'Ноги' };
const DEPLOYMENT_LABELS: Record<NechronicaDeployment, string> = { eden: 'Эдем', elysium: 'Элизиум', limbo: 'Лимбо' };
const TAB_LABELS = ['Способности', 'Тело', 'Узы и безумие', 'Инфо', 'Память'] as const;
type Tab = (typeof TAB_LABELS)[number];
type Collection = 'abilities' | 'body' | 'fetters' | 'memories';

interface EditorState {
  collection: Collection;
  id?: string;
  zone?: NechronicaBodyZone;
  assetId: string | null;
  values: Record<string, string>;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function labeled(labelText: string, control: HTMLElement): HTMLElement {
  const label = el('label', 'nechronica-field');
  label.append(el('span', 'nechronica-field-label', labelText), control);
  return label;
}

function textInput(value: string, maxLength: number, onInput: (value: string) => void): HTMLInputElement {
  const input = el('input');
  input.type = 'text';
  input.maxLength = maxLength;
  input.value = value;
  input.addEventListener('input', () => onInput(input.value));
  return input;
}

function textArea(value: string, maxLength: number, rows: number, onInput: (value: string) => void): HTMLTextAreaElement {
  const area = el('textarea');
  area.maxLength = maxLength;
  area.rows = rows;
  area.value = value;
  area.addEventListener('input', () => onInput(area.value));
  return area;
}

function fontSelect(value: string | undefined, fallback: BoardFontFamily, onChange: (value: BoardFontFamily) => void): HTMLSelectElement {
  const select = el('select');
  for (const font of BOARD_FONT_OPTIONS) {
    const option = el('option', '', font.label);
    option.value = font.value;
    select.append(option);
  }
  select.value = isBoardFontFamily(value) ? value : fallback;
  select.addEventListener('change', () => {
    if (isBoardFontFamily(select.value)) onChange(select.value);
  });
  return select;
}

/**
 * Full Nechronica 1.1.0 sheet.
 *
 * All state lives in this per-room closure. The module never reads globals and
 * sends every mutation through the core command channel, so the server remains
 * the source of truth. Roll mechanics are intentionally still a placeholder.
 */
export function createClientModule(): SystemClientModule {
  let context: SystemClientContext | undefined;
  let controls: HTMLElement | undefined;
  let rollTypeSelect: HTMLSelectElement | undefined;
  let rollButton: HTMLButtonElement | undefined;
  let rollApCostField: HTMLElement | undefined;
  let rollApCostInput: HTMLInputElement | undefined;
  let currentSheet: CharacterSheet | undefined;
  let currentOptions: SystemSheetRenderOptions | undefined;
  let activeTab: Tab = 'Способности';
  let editor: EditorState | undefined;
  const expandedEffects = new Set<string>();
  let randomMemoryLoading = false;
  let awaitingRandomMemory = false;
  let highlightedMemoryId: string | undefined;
  let focusedMemoryId: string | undefined;
  let previousMemoryIds: Set<string> | undefined;
  let headerGalleryButton: HTMLButtonElement | undefined;
  let headerRollToolsButton: HTMLButtonElement | undefined;
  /**
   * Sheet id bound to the current roll-menu opening: an NPC token sheet for
   * the GM or the player's own character sheet. Null means a generic opening
   * where the GM rolls as themselves and AP cost is unavailable.
   */
  let rollContextActorId: string | null = null;

  const services = () => context!.services;
  const catalogUi = createNechronicaCatalogUi({
    services: () => services(),
    sheet: () => currentSheet,
  });

  function send(type: string, data: Record<string, unknown>): void {
    if (!currentSheet) return;
    void services().command(type, { ...data, sheetId: currentSheet.id });
  }

  const optimisticSheets = new NechronicaOptimisticSheets();

  const CARD_FONT_SCALE_MIN = 0.85;
  const CARD_FONT_SCALE_MAX = 1.4;
  const CARD_FONT_SCALE_DEFAULT = 1;

  const clampCardFontScale = (value: number): number =>
    Math.min(CARD_FONT_SCALE_MAX, Math.max(CARD_FONT_SCALE_MIN, Math.round(value * 100) / 100));

  function cardFontScaleKey(sheetId: string): string {
    const scope = context?.services.storageScope() ?? 'default';
    const participantId = context?.identity.participantId ?? 'anonymous';
    return `tabletop:sheet:v1:${scope}:${participantId}:${sheetId}:card-font-scale`;
  }

  function readCardFontScale(sheetId: string): number {
    try {
      const value = Number(localStorage.getItem(cardFontScaleKey(sheetId)));
      return Number.isFinite(value) && value > 0 ? clampCardFontScale(value) : CARD_FONT_SCALE_DEFAULT;
    } catch {
      return CARD_FONT_SCALE_DEFAULT;
    }
  }

  function applyCardFontScale(sheetId: string): void {
    context?.elements.sheet.style.setProperty('--nechronica-card-font-scale', String(readCardFontScale(sheetId)));
  }

  function writeCardFontScale(sheetId: string, value: number): void {
    const scale = clampCardFontScale(value);
    try { localStorage.setItem(cardFontScaleKey(sheetId), String(scale)); } catch { /* optional preference */ }
    context?.elements.sheet.style.setProperty('--nechronica-card-font-scale', String(scale));
  }

  /**
   * Shows a mutation immediately and settles it against the command result.
   * Only this command's mutation is rolled back on failure; other in-flight
   * changes remain visible until their own server frame arrives.
   */
  function sendOptimistic(
    type: string,
    data: Record<string, unknown>,
    mutate: (draft: NechronicaSheetData) => void,
  ): Promise<boolean> {
    const sheet = currentSheet;
    if (!sheet) return Promise.resolve(false);
    const mutationId = optimisticSheets.begin(sheet.id, sheet.systemData, mutate);
    if (mutationId === undefined) {
      return services().command(type, { ...data, sheetId: sheet.id });
    }
    rerender();

    const settle = (ok: boolean): boolean => {
      if (ok) {
        optimisticSheets.confirm(sheet.id, mutationId);
      } else {
        optimisticSheets.reject(sheet.id, mutationId);
        if (currentSheet?.id === sheet.id) rerender();
      }
      return ok;
    };

    let command: Promise<boolean>;
    try {
      command = services().command(type, { ...data, sheetId: sheet.id });
    } catch {
      return Promise.resolve(settle(false));
    }
    return command.then((ok) => settle(ok), () => settle(false));
  }

  function rerender(): void {
    services().renderSheet();
  }

  function revealOptimisticEntry(entry: { hidden?: boolean }): void {
    if (currentSheet?.kind === 'token' && entry.hidden !== false) entry.hidden = false;
  }

  const cropFor = (assetId: string | null): ImageCrop | undefined =>
    currentSheet && assetId ? sheetAssetCrop(currentSheet, assetId) : undefined;

  function framedThumb(assetId: string | null, name: string, className: string, frameClass: string): HTMLElement {
    const frame = el('span', frameClass);
    frame.append(makeSheetPortrait(assetId, name, className, services().assetUrl, cropFor(assetId)));
    return frame;
  }

  const findSheet = (sheetId: string): CharacterSheet | undefined =>
    context?.services.getState().sheets?.find((entry) => entry.id === sheetId);

  const imageLabel = (assetId: string): string =>
    context?.services.getState().assets?.find((entry) => entry.id === assetId)?.originalName || 'Изображение';

  const galleryFor = (sheet: CharacterSheet, data: NechronicaSheetData): NechronicaImage[] =>
    effectiveNechronicaGallery(data, sheet.portraitAssetId, sheet.tokenAssetId);

  const canManage = (sheet: CharacterSheet): boolean => {
    const identity = context?.services.getIdentity();
    if (!identity) return false;
    return identity.role === 'gm' || sheet.assignedPlayerId === identity.participantId;
  };

  const saveGallery = async (
    sheet: CharacterSheet,
    assetIds: readonly string[],
    selectedAssetId: string | null,
    successMessage: string,
  ): Promise<boolean> => {
    if (!context) return false;
    const unique = [...new Set(assetIds)];
    if (sheet.kind === 'token' && (!unique.length || !selectedAssetId)) {
      context.services.message('У токена должно оставаться активное изображение.', true);
      return false;
    }
    if (selectedAssetId && !unique.includes(selectedAssetId)) {
      context.services.message('Активное изображение должно входить в галерею листа.', true);
      return false;
    }
    const result = await context.services.commandResult('sheet:nechronica:images:set', {
      sheetId: sheet.id,
      assetIds: unique,
      selectedAssetId,
    });
    if (result === undefined) return false;
    context.services.message(successMessage);
    return true;
  };

  const openGallery = (initialSheet: CharacterSheet, onSelected?: (assetId: string) => void): void => {
    if (!context) return;
    const view = (): SheetGalleryView => {
      const sheet = findSheet(initialSheet.id) ?? initialSheet;
      let data: NechronicaSheetData;
      try { data = parseNechronicaSheetData(sheet.systemData); }
      catch { return { images: [], selectedAssetId: nechronicaSelectedAssetId(sheet), canEdit: false }; }
      return {
        images: galleryFor(sheet, data).map((image) => ({
          assetId: image.assetId,
          label: imageLabel(image.assetId),
          ...(image.crop ? { crop: image.crop } : {}),
        })),
        selectedAssetId: nechronicaSelectedAssetId(sheet),
        canEdit: canManage(sheet),
      };
    };

    const request: SheetGalleryRequest = {
      getView: view,
      add() {
        const sheet = findSheet(initialSheet.id) ?? initialSheet;
        const data = parseNechronicaSheetData(sheet.systemData);
        const currentIds = galleryFor(sheet, data).map((image) => image.assetId);
        context?.services.openSheetGalleryPicker({
          selectedAssetIds: currentIds,
          select(assetIds) {
            const current = findSheet(initialSheet.id) ?? initialSheet;
            const unique = [...new Set(assetIds)];
            const selected = nechronicaSelectedAssetId(current);
            const nextSelected = selected && unique.includes(selected) ? selected : unique[0] ?? null;
            void saveGallery(current, unique, nextSelected, 'Галерея листа обновлена.');
          },
        });
      },
      select(assetId) {
        const sheet = findSheet(initialSheet.id) ?? initialSheet;
        const data = parseNechronicaSheetData(sheet.systemData);
        const ids = galleryFor(sheet, data).map((image) => image.assetId);
        if (!ids.includes(assetId)) return;
        void (async () => {
          const ok = await saveGallery(sheet, ids, assetId, 'Активное изображение обновлено.');
          if (ok) onSelected?.(assetId);
        })();
      },
      remove(assetId) {
        const sheet = findSheet(initialSheet.id) ?? initialSheet;
        const data = parseNechronicaSheetData(sheet.systemData);
        const images = galleryFor(sheet, data);
        if (!images.some((image) => image.assetId === assetId)) return;
        const remaining = images.filter((image) => image.assetId !== assetId).map((image) => image.assetId);
        const selected = nechronicaSelectedAssetId(sheet);
        if (assetId === selected) {
          if (remaining.length) {
            context?.services.message('Сначала выберите другое изображение активным.', true);
            return;
          }
          if (sheet.kind === 'token') {
            context?.services.message('У токена должно оставаться активное изображение.', true);
            return;
          }
        }
        const nextSelected = assetId === selected ? null : selected;
        void saveGallery(sheet, remaining, nextSelected, 'Изображение откреплено от листа.');
      },
      crop(assetId, nextCrop) {
        const sheet = findSheet(initialSheet.id) ?? initialSheet;
        void (async () => {
          const result = await context?.services.commandResult('sheet:nechronica:image:crop', {
            sheetId: sheet.id,
            assetId,
            crop: nextCrop,
          });
          if (result !== undefined) {
            context?.services.message(nextCrop ? 'Кадрирование сохранено.' : 'Кадрирование сброшено.');
          }
        })();
      },
    };

    context.services.openSheetGallery(request);
  };

  function removeHeaderGalleryButton(): void {
    headerGalleryButton?.remove();
    headerGalleryButton = undefined;
  }

  function removeHeaderRollToolsButton(): void {
    headerRollToolsButton?.remove();
    headerRollToolsButton = undefined;
  }

  function createDiceIcon(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.classList.add('nechronica-header-roll-tools-icon');
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', '3');
    rect.setAttribute('y', '3');
    rect.setAttribute('width', '18');
    rect.setAttribute('height', '18');
    rect.setAttribute('rx', '4');
    svg.append(rect);
    for (const [cx, cy] of [[8.5, 8.5], [12, 12], [15.5, 15.5]] as const) {
      const pip = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      pip.setAttribute('cx', String(cx));
      pip.setAttribute('cy', String(cy));
      pip.setAttribute('r', '1.25');
      pip.setAttribute('fill', 'currentColor');
      pip.setAttribute('stroke', 'none');
      svg.append(pip);
    }
    return svg;
  }

  function renderHeaderRollTools(sheet: CharacterSheet): void {
    const host = context?.elements.sheetHeaderPrimaryActions;
    if (!host) return;
    const identity = services().getIdentity();
    const allowed = identity.role === 'gm'
      || Boolean(sheet.assignedPlayerId && sheet.assignedPlayerId === identity.participantId);
    if (!allowed) {
      removeHeaderRollToolsButton();
      return;
    }
    if (!headerRollToolsButton || headerRollToolsButton.parentElement !== host) {
      headerRollToolsButton?.remove();
      headerRollToolsButton = el('button', 'nechronica-header-roll-tools');
      headerRollToolsButton.type = 'button';
      headerRollToolsButton.append(
        createDiceIcon(),
        el('span', 'nechronica-header-roll-tools-label', 'Броски'),
      );
      host.append(headerRollToolsButton);
    }
    headerRollToolsButton.title = sheet.kind === 'token'
      ? `Открыть меню бросков за ${sheet.characterName || 'NPC'}`
      : 'Открыть меню бросков Nechronica';
    headerRollToolsButton.setAttribute('aria-label', headerRollToolsButton.title);
    headerRollToolsButton.onclick = () => {
      const npcContext = identity.role === 'gm' && sheet.kind === 'token';
      const ownCharacterContext = identity.role === 'player'
        && sheet.kind === 'character'
        && sheet.assignedPlayerId === identity.participantId;
      if (npcContext || ownCharacterContext) services().openRollTools({ actorId: sheet.id });
      else services().openRollTools(undefined);
    };
  }

  function createGalleryIcon(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.classList.add('nechronica-header-gallery-icon');
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', '3');
    rect.setAttribute('y', '3');
    rect.setAttribute('width', '18');
    rect.setAttribute('height', '18');
    rect.setAttribute('rx', '2');
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('cx', '9');
    circle.setAttribute('cy', '9');
    circle.setAttribute('r', '2');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'm21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21');
    svg.append(rect, circle, path);
    return svg;
  }

  function renderHeaderGallery(sheet: CharacterSheet, data: NechronicaSheetData): void {
    const host = context?.elements.sheetHeaderActions;
    if (!host) return;
    if (!headerGalleryButton || headerGalleryButton.parentElement !== host) {
      headerGalleryButton?.remove();
      headerGalleryButton = el('button', 'secondary nechronica-header-gallery');
      headerGalleryButton.type = 'button';
      headerGalleryButton.setAttribute('aria-haspopup', 'dialog');
      host.append(headerGalleryButton);
    }
    const count = galleryFor(sheet, data).length;
    headerGalleryButton.replaceChildren(createGalleryIcon());
    if (count) headerGalleryButton.append(el('span', 'nechronica-header-gallery-count', String(count)));
    headerGalleryButton.title = count ? `Изображения (${count})` : 'Изображения';
    headerGalleryButton.setAttribute('aria-label', count ? `Открыть галерею изображений персонажа: ${count}` : 'Открыть галерею изображений персонажа');
    headerGalleryButton.onclick = () => openGallery(sheet);
  }

  function toggleExpanded(key: string): void {
    if (expandedEffects.has(key)) expandedEffects.delete(key);
    else expandedEffects.add(key);
    rerender();
  }

  function effectCell(text: string, key: string, font?: BoardFontFamily): HTMLElement {
    const wrap = el('div', 'nechronica-effect');
    const long = text.length > 140 || text.includes('\n');
    if (expandedEffects.has(key)) wrap.classList.add('is-expanded');
    const body = el('div', 'nechronica-effect-text nechronica-longtext', text || '—');
    if (font) services().applyFont(body, font);
    wrap.append(body);
    if (long) {
      const toggle = el('button', 'nechronica-effect-toggle', expandedEffects.has(key) ? 'Свернуть' : 'Развернуть');
      toggle.type = 'button';
      toggle.addEventListener('click', (event) => { event.stopPropagation(); toggleExpanded(key); });
      wrap.append(toggle);
    }
    return wrap;
  }

  function itemKey(collection: Collection, id: string, zone?: NechronicaBodyZone): string {
    return `${collection}:${zone ?? ''}:${id}`;
  }

  function openEditor(collection: Collection, zone?: NechronicaBodyZone, item?: NechronicaAbility | NechronicaBodyPart | NechronicaFetter | NechronicaMemory): void {
    if (!item) {
      editor = { collection, zone, assetId: null, values: {} };
      rerender();
      return;
    }
    if (collection === 'abilities') {
      const ability = item as NechronicaAbility;
      editor = {
        collection, zone, id: ability.id, assetId: ability.imageAssetId,
        values: {
          name: ability.name, source: ability.source, type: ability.type, timing: ability.timing,
          cost: ability.cost, range: ability.range, effect: ability.effect,
          nameFontFamily: ability.nameFontFamily ?? NECHRONICA_DEFAULT_ABILITY_NAME_FONT,
          effectFontFamily: ability.effectFontFamily ?? NECHRONICA_DEFAULT_ABILITY_EFFECT_FONT,
        },
      };
    } else if (collection === 'body') {
      const part = item as NechronicaBodyPart;
      editor = {
        collection, zone, id: part.id, assetId: part.imageAssetId,
        values: {
          name: part.name, timing: part.timing, cost: part.cost, range: part.range, effect: part.effect,
          nameFontFamily: part.nameFontFamily ?? NECHRONICA_DEFAULT_BODY_NAME_FONT,
        },
      };
    } else if (collection === 'fetters') {
      const fetter = item as NechronicaFetter;
      editor = {
        collection, zone, id: fetter.id, assetId: fetter.imageAssetId,
        values: {
          target: fetter.target, fetter: fetter.fetter, madness: fetter.madness, description: fetter.description,
          nameFontFamily: fetter.nameFontFamily ?? NECHRONICA_DEFAULT_FETTER_NAME_FONT,
        },
      };
    } else {
      const memory = item as NechronicaMemory;
      editor = {
        collection, zone, id: memory.id, assetId: memory.imageAssetId,
        values: {
          name: memory.name, number: String(memory.number), content: memory.content,
          fontFamily: memory.fontFamily ?? NECHRONICA_DEFAULT_MEMORY_FONT,
        },
      };
    }
    rerender();
  }

  function pickAsset(): void {
    if (!editor) return;
    services().openSheetAssetPicker({
      currentAssetId: editor.assetId,
      select(assetId) {
        if (!editor) return;
        editor.assetId = assetId;
        rerender();
      },
    });
  }

  function saveEditor(): void {
    if (!editor) return;
    const state = editor;
    if (state.collection === 'abilities') {
      const item = {
        imageAssetId: state.assetId,
        name: state.values.name ?? '',
        source: state.values.source ?? '',
        type: state.values.type ?? '',
        timing: state.values.timing ?? '',
        cost: state.values.cost ?? '',
        range: state.values.range ?? '',
        effect: state.values.effect ?? '',
        nameFontFamily: isBoardFontFamily(state.values.nameFontFamily) ? state.values.nameFontFamily : NECHRONICA_DEFAULT_ABILITY_NAME_FONT,
        effectFontFamily: isBoardFontFamily(state.values.effectFontFamily) ? state.values.effectFontFamily : NECHRONICA_DEFAULT_ABILITY_EFFECT_FONT,
      };
      if (state.id) {
        void sendOptimistic('sheet:nechronica:update', { collection: 'abilities', id: state.id, changes: item }, (draft) => {
          const entry = draft.abilities.find((value) => value.id === state.id);
          if (entry) Object.assign(entry, item);
        });
      } else send('sheet:nechronica:create', { collection: 'abilities', item });
    } else if (state.collection === 'body') {
      const item = {
        imageAssetId: state.assetId,
        name: state.values.name ?? '',
        timing: state.values.timing ?? '',
        cost: state.values.cost ?? '',
        range: state.values.range ?? '',
        effect: state.values.effect ?? '',
        nameFontFamily: isBoardFontFamily(state.values.nameFontFamily) ? state.values.nameFontFamily : NECHRONICA_DEFAULT_BODY_NAME_FONT,
      };
      if (state.id) {
        const zone = state.zone;
        void sendOptimistic('sheet:nechronica:update', { collection: 'body', zone, id: state.id, changes: item }, (draft) => {
          if (!zone) return;
          const entry = draft.bodyParts[zone].find((value) => value.id === state.id);
          if (entry) Object.assign(entry, item);
        });
      } else send('sheet:nechronica:create', { collection: 'body', zone: state.zone, item });
    } else if (state.collection === 'fetters') {
      const item = {
        imageAssetId: state.assetId,
        target: state.values.target ?? '',
        fetter: state.values.fetter ?? '',
        madness: state.values.madness ?? '',
        description: state.values.description ?? '',
        nameFontFamily: isBoardFontFamily(state.values.nameFontFamily) ? state.values.nameFontFamily : NECHRONICA_DEFAULT_FETTER_NAME_FONT,
      };
      if (state.id) {
        void sendOptimistic('sheet:nechronica:update', { collection: 'fetters', id: state.id, changes: item }, (draft) => {
          const entry = draft.fetters.find((value) => value.id === state.id);
          if (entry) Object.assign(entry, item);
        });
      } else send('sheet:nechronica:create', { collection: 'fetters', item });
    } else {
      const item = {
        imageAssetId: state.assetId,
        name: state.values.name ?? '',
        number: Number(state.values.number || 0),
        content: state.values.content ?? '',
        fontFamily: isBoardFontFamily(state.values.fontFamily) ? state.values.fontFamily : NECHRONICA_DEFAULT_MEMORY_FONT,
      };
      if (state.id) {
        void sendOptimistic('sheet:nechronica:update', { collection: 'memories', id: state.id, changes: item }, (draft) => {
          const entry = draft.memories.find((value) => value.id === state.id);
          if (entry) Object.assign(entry, item);
        });
      } else send('sheet:nechronica:create', { collection: 'memories', item });
    }
    editor = undefined;
    rerender();
  }

  function editorTitle(): string {
    if (!editor) return '';
    const base = editor.collection === 'abilities' ? 'способности'
      : editor.collection === 'body' ? 'части тела'
        : editor.collection === 'fetters' ? 'узы' : 'воспоминания';
    return editor.id ? `Редактирование ${base}` : `Новая запись: ${base}`;
  }

  function renderEditor(): HTMLElement | undefined {
    if (!editor) return undefined;
    const section = sheetSection(editorTitle(), 'nechronica-editor');
    const assetRow = el('div', 'nechronica-editor-asset');
    assetRow.append(framedThumb(editor.assetId, editor.values.name || 'Изображение', 'nechronica-editor-thumb', 'nechronica-editor-thumb-frame'));
    const assetButton = el('button', 'secondary', editor.assetId ? 'Сменить изображение' : 'Выбрать изображение');
    assetButton.type = 'button';
    assetButton.addEventListener('click', pickAsset);
    assetRow.append(assetButton);
    if (editor.assetId) {
      const clear = el('button', 'secondary danger-text', 'Убрать');
      clear.type = 'button';
      clear.addEventListener('click', () => { if (editor) { editor.assetId = null; rerender(); } });
      assetRow.append(clear);
    }
    section.append(assetRow);

    const fields = el('div', 'nechronica-editor-fields');
    const values = editor.values;
    if (editor.collection === 'abilities') {
      fields.append(
        labeled('Название', textInput(values.name ?? '', 120, (value) => { values.name = value; })),
        labeled('Источник', textInput(values.source ?? '', 120, (value) => { values.source = value; })),
        labeled('Тип', textInput(values.type ?? '', 80, (value) => { values.type = value; })),
        labeled('Тайминг', textInput(values.timing ?? '', 80, (value) => { values.timing = value; })),
        labeled('Цена', textInput(values.cost ?? '', 80, (value) => { values.cost = value; })),
        labeled('Дистанция', textInput(values.range ?? '', 80, (value) => { values.range = value; })),
        labeled('Эффект', textArea(values.effect ?? '', 8000, 5, (value) => { values.effect = value; })),
        labeled('Шрифт названия', fontSelect(values.nameFontFamily, NECHRONICA_DEFAULT_ABILITY_NAME_FONT, (value) => { values.nameFontFamily = value; })),
        labeled('Шрифт эффекта', fontSelect(values.effectFontFamily, NECHRONICA_DEFAULT_ABILITY_EFFECT_FONT, (value) => { values.effectFontFamily = value; })),
      );
    } else if (editor.collection === 'body') {
      fields.append(
        labeled('Название', textInput(values.name ?? '', 120, (value) => { values.name = value; })),
        labeled('Тайминг', textInput(values.timing ?? '', 80, (value) => { values.timing = value; })),
        labeled('Цена', textInput(values.cost ?? '', 80, (value) => { values.cost = value; })),
        labeled('Дистанция', textInput(values.range ?? '', 80, (value) => { values.range = value; })),
        labeled('Эффект', textArea(values.effect ?? '', 8000, 5, (value) => { values.effect = value; })),
        labeled('Шрифт названия', fontSelect(values.nameFontFamily, NECHRONICA_DEFAULT_BODY_NAME_FONT, (value) => { values.nameFontFamily = value; })),
      );
    } else if (editor.collection === 'fetters') {
      fields.append(
        labeled('Имя / Цель', textInput(values.target ?? '', 120, (value) => { values.target = value; })),
        labeled('Уза', textInput(values.fetter ?? '', 120, (value) => { values.fetter = value; })),
        labeled('Безумие', textInput(values.madness ?? '', 120, (value) => { values.madness = value; })),
        labeled('Описание', textArea(values.description ?? '', 8000, 5, (value) => { values.description = value; })),
        labeled('Шрифт названия', fontSelect(values.nameFontFamily, NECHRONICA_DEFAULT_FETTER_NAME_FONT, (value) => { values.nameFontFamily = value; })),
      );
    } else {
      fields.append(
        labeled('Название', textInput(values.name ?? '', 120, (value) => { values.name = value; })),
        labeled('Номер', textInput(values.number ?? '0', 12, (value) => { values.number = value.replace(/[^0-9]/g, ''); })),
        labeled('Описание', textArea(values.content ?? '', 8000, 5, (value) => { values.content = value; })),
        labeled('Шрифт текста', fontSelect(values.fontFamily, NECHRONICA_DEFAULT_MEMORY_FONT, (value) => { values.fontFamily = value; })),
      );
    }
    section.append(fields);

    const actions = el('div', 'nechronica-editor-actions');
    const save = el('button', '', 'Сохранить');
    save.type = 'button';
    save.addEventListener('click', saveEditor);
    const cancel = el('button', 'secondary', 'Отмена');
    cancel.type = 'button';
    cancel.addEventListener('click', () => { editor = undefined; rerender(); });
    actions.append(save, cancel);
    section.append(actions);
    return section;
  }

  function moveItem(collection: Collection, zone: NechronicaBodyZone | undefined, id: string, direction: -1 | 1): void {
    if (!currentSheet) return;
    const data = optimisticSheets.display(currentSheet.id) ?? parseNechronicaSheetData(currentSheet.systemData);
    const ids = collection === 'body' && zone ? data.bodyParts[zone].map((entry) => entry.id)
      : collection === 'abilities' ? data.abilities.map((entry) => entry.id)
        : collection === 'fetters' ? data.fetters.map((entry) => entry.id)
          : data.memories.map((entry) => entry.id);
    const index = ids.indexOf(id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= ids.length) return;
    const next = [...ids];
    [next[index], next[target]] = [next[target]!, next[index]!];
    void sendOptimistic('sheet:nechronica:reorder', { collection, ...(zone ? { zone } : {}), ids: next }, (draft) => {
      reorderDraft(draft, collection, zone, next);
    });
  }

  function reorderDraft(
    draft: NechronicaSheetData,
    collection: Collection,
    zone: NechronicaBodyZone | undefined,
    ids: readonly string[],
  ): void {
    const reorder = <T extends { id: string }>(items: T[]): T[] => {
      const byId = new Map(items.map((item) => [item.id, item]));
      return ids.map((id) => byId.get(id)).filter((item): item is T => Boolean(item));
    };
    if (collection === 'abilities') draft.abilities = reorder(draft.abilities);
    else if (collection === 'body' && zone) draft.bodyParts[zone] = reorder(draft.bodyParts[zone]);
    else if (collection === 'fetters') draft.fetters = reorder(draft.fetters);
    else if (collection === 'memories') draft.memories = reorder(draft.memories);
  }

  function findDraftEntry(
    draft: NechronicaSheetData,
    collection: Collection,
    zone: NechronicaBodyZone | undefined,
    id: string,
  ): NechronicaAbility | NechronicaBodyPart | NechronicaFetter | NechronicaMemory | undefined {
    if (collection === 'abilities') return draft.abilities.find((entry) => entry.id === id);
    if (collection === 'body') return zone ? draft.bodyParts[zone].find((entry) => entry.id === id) : undefined;
    if (collection === 'fetters') return draft.fetters.find((entry) => entry.id === id);
    return draft.memories.find((entry) => entry.id === id);
  }

  function rowActions(
    collection: Collection,
    zone: NechronicaBodyZone | undefined,
    id: string,
    index: number,
    total: number,
    item: NechronicaAbility | NechronicaBodyPart | NechronicaFetter | NechronicaMemory,
  ): HTMLElement {
    const actions = el('div', 'nechronica-row-actions');
    if (collection === 'memories') {
      actions.append(makeRowButton('🔗', 'Скопировать ссылку на воспоминание', () => void copyMemoryLink(id)));
    }
    if (!currentOptions?.editing) return actions;
    if (currentSheet?.kind === 'token' && (collection === 'abilities' || collection === 'body')) {
      const hidden = item.hidden !== false;
      actions.append(makeRowButton(hidden ? '👁' : '🙈', hidden ? 'Показать игрокам' : 'Скрыть от игроков', () => {
        void sendOptimistic('sheet:nechronica:update', { collection, ...(zone ? { zone } : {}), id, changes: { hidden: !hidden } }, (draft) => {
          const entry = findDraftEntry(draft, collection, zone, id);
          if (entry) entry.hidden = !hidden;
        });
      }));
    }
    if (index > 0) actions.append(makeRowButton('↑', 'Переместить выше', () => moveItem(collection, zone, id, -1)));
    if (index < total - 1) actions.append(makeRowButton('↓', 'Переместить ниже', () => moveItem(collection, zone, id, 1)));
    actions.append(makeRowButton('✎', 'Изменить', () => openEditor(collection, zone, item)));
    actions.append(makeRowButton('×', 'Удалить', () => {
      void sendOptimistic('sheet:nechronica:delete', { collection, ...(zone ? { zone } : {}), id }, (draft) => {
        if (collection === 'abilities') draft.abilities = draft.abilities.filter((entry) => entry.id !== id);
        else if (collection === 'body' && zone) draft.bodyParts[zone] = draft.bodyParts[zone].filter((entry) => entry.id !== id);
        else if (collection === 'fetters') draft.fetters = draft.fetters.filter((entry) => entry.id !== id);
        else if (collection === 'memories') draft.memories = draft.memories.filter((entry) => entry.id !== id);
      });
    }, true));
    return actions;
  }

  function header(sheet: CharacterSheet, data: NechronicaSheetData, options: SystemSheetRenderOptions): HTMLElement {
    const headerNode = el('section', 'nechronica-header');
    const stats = el('div', 'nechronica-stats');
    const apValue = (label: string, value: number, key: 'maxAp' | 'currentAp'): HTMLElement => {
      const box = el('div', 'nechronica-stat');
      box.append(el('span', 'nechronica-stat-label', label));
      if (options.canEdit) {
        const min = key === 'currentAp' ? -1_000_000_000 : 0;
        box.append(makeStepper(value, min, 1_000_000_000, label, (next) => {
          void sendOptimistic('sheet:nechronica:ap', { [key]: next }, (draft) => { draft.profile[key] = next; });
        }, key === 'currentAp'
          ? {
            // ± sends a delta so two clients (or the initiative panel) never
            // overwrite each other's concurrent Current AP change with a stale
            // absolute value; manual input still sets the exact value.
            onStep: (delta) => {
              void sendOptimistic('sheet:nechronica:ap', { currentApDelta: delta }, (draft) => {
                draft.profile.currentAp = Math.max(-1_000_000_000, Math.min(1_000_000_000, draft.profile.currentAp + delta));
              });
            },
          }
          : undefined));
      }
      else box.append(el('strong', 'nechronica-stat-value', String(value)));
      return box;
    };
    stats.append(apValue('Maximum AP', data.profile.maxAp, 'maxAp'), apValue('Current AP', data.profile.currentAp, 'currentAp'));

    // NPC token sheets have no Deployment or Favor. The fields stay in the
    // shared schema, but are not rendered for `kind === 'token'`.
    if (sheet.kind !== 'token') {
      const deployment = el('div', 'nechronica-stat');
      deployment.append(el('span', 'nechronica-stat-label', 'Deployment'));
      if (options.editing) {
        const select = el('select');
        const none = el('option', '', 'Не указано'); none.value = '';
        select.append(none);
        for (const value of ['eden', 'elysium', 'limbo'] as const) {
          const option = el('option', '', DEPLOYMENT_LABELS[value]); option.value = value; select.append(option);
        }
        select.value = data.profile.deployment ?? '';
        select.addEventListener('change', () => {
          const deployment = (select.value || null) as NechronicaDeployment | null;
          void sendOptimistic('sheet:nechronica:profile', { deployment }, (draft) => {
            draft.profile.deployment = deployment;
          });
        });
        deployment.append(select);
      } else {
        deployment.append(el('strong', 'nechronica-stat-value', data.profile.deployment ? DEPLOYMENT_LABELS[data.profile.deployment] : '—'));
      }
      stats.append(deployment);

      const favor = el('div', 'nechronica-stat');
      favor.append(el('span', 'nechronica-stat-label', 'Одобрение (Favor)'));
      if (options.editing) {
        favor.append(makeStepper(data.profile.approval, 0, 1_000_000_000, 'Одобрение', (next) => {
          void sendOptimistic('sheet:nechronica:profile', { approval: next }, (draft) => {
            draft.profile.approval = next;
          });
        }));
      } else {
        favor.append(el('strong', 'nechronica-stat-value', String(data.profile.approval)));
      }
      stats.append(favor);
    }
    headerNode.append(stats);

    // The floating panel already owns the portrait and name. Only edit controls
    // live here, so the same information is never rendered twice.
    if (options.editing) {
      const profileEditor = el('div', 'nechronica-profile-editor');
      const nameInput = textInput(sheet.characterName, 80, () => undefined);
      nameInput.className = 'nechronica-name-input';
      nameInput.placeholder = 'Без имени';
      nameInput.setAttribute('aria-label', 'Имя персонажа');
      nameInput.addEventListener('change', () => {
        void services().command('sheet:update', { id: sheet.id, changes: { characterName: nameInput.value } });
      });
      profileEditor.append(labeled('Имя персонажа', nameInput), catalogUi.button());
      headerNode.append(profileEditor);
    }
    return headerNode;
  }

  function renderTabs(tabs: readonly Tab[]): HTMLElement {
    const nav = el('nav', 'nechronica-tabs');
    nav.setAttribute('aria-label', 'Разделы листа Nechronica');
    for (const tab of tabs) {
      const button = el('button', 'nechronica-tab', tab);
      button.type = 'button';
      button.setAttribute('aria-pressed', String(tab === activeTab));
      button.classList.toggle('active', tab === activeTab);
      button.addEventListener('click', () => { activeTab = tab; editor = undefined; rerender(); });
      nav.append(button);
    }
    return nav;
  }

  function toolbar(createLabel: string | undefined, onCreate: (() => void) | undefined, extra: HTMLElement[] = []): HTMLElement {
    const bar = el('div', 'nechronica-toolbar');
    if (currentOptions?.editing && createLabel && onCreate) {
      const create = el('button', '', createLabel);
      create.type = 'button';
      create.addEventListener('click', onCreate);
      bar.append(create);
    }
    for (const node of extra) bar.append(node);
    return bar;
  }

  function resetUsedButton(collection: 'abilities' | 'body', zone?: NechronicaBodyZone): HTMLElement | undefined {
    if (!currentOptions?.canEdit) return undefined;
    const button = el('button', 'secondary', zone ? `Сбросить Used: ${ZONE_LABELS[zone]}` : 'Сбросить Used');
    button.type = 'button';
    button.addEventListener('click', () => {
      void sendOptimistic('sheet:nechronica:reset-used', { collection, ...(zone ? { zone } : {}) }, (draft) => {
        if (collection === 'abilities') {
          for (const ability of draft.abilities) ability.used = false;
          return;
        }
        const zones = zone ? [zone] : ZONES;
        for (const targetZone of zones) {
          for (const part of draft.bodyParts[targetZone]) part.used = false;
        }
      });
    });
    return button;
  }

  function referenceButton(text: string, kind: 'ability' | 'body' | 'fetter' | 'memory', id: string, zone?: NechronicaBodyZone): HTMLButtonElement {
    const button = el('button', 'nechronica-reference-link', text || 'Без названия');
    button.type = 'button';
    button.title = 'Отправить карточку в общую историю';
    const link = (): void => { void send('sheet:nechronica:reference', { kind, id, ...(zone ? { zone } : {}) }); };
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      link();
    });
    return button;
  }

  function applicationReferenceButton(
    text: string,
    kind: 'ability' | 'body',
    id: string,
    entry: NechronicaAbility | NechronicaBodyPart,
    zone?: NechronicaBodyZone,
  ): HTMLButtonElement {
    const button = el('button', 'nechronica-reference-link', text || 'Без названия');
    button.type = 'button';
    button.title = 'Открыть действия записи';
    if (!currentSheet) return button;
    attachNechronicaApplicationMenu({
      button,
      entry,
      sheetId: currentSheet.id,
      collection: kind === 'ability' ? 'abilities' : 'body',
      itemId: id,
      zone,
      services: services(),
      openRoll: () => services().openRollTools({
        actorId: currentSheet?.kind === 'token' || context?.identity.role === 'player' ? currentSheet?.id : null,
      }),
      link: () => void send('sheet:nechronica:reference', { kind, id, ...(zone ? { zone } : {}) }),
    });
    return button;
  }

  async function copyMemoryLink(memoryId: string): Promise<void> {
    if (!currentSheet) return;
    const link = services().memoryLink(currentSheet.id, memoryId);
    try {
      await navigator.clipboard.writeText(link);
      services().message('Ссылка на воспоминание скопирована.');
    } catch {
      window.prompt('Скопируйте ссылку на воспоминание', link);
    }
  }

  function tableShell(headers: string[]): { wrapper: HTMLElement; body: HTMLTableSectionElement } {
    const wrapper = el('div', 'nechronica-table-wrap');
    const table = el('table', 'nechronica-table');
    const thead = el('thead');
    const headRow = el('tr');
    for (const headerText of headers) headRow.append(el('th', '', headerText));
    thead.append(headRow);
    const body = el('tbody');
    table.append(thead, body);
    wrapper.append(table);
    return { wrapper, body };
  }

  function imageCell(assetId: string | null): HTMLTableCellElement {
    const cell = el('td', 'nechronica-image-cell');
    cell.append(framedThumb(assetId, 'Изображение', 'nechronica-row-thumb', 'nechronica-row-thumb-frame'));
    return cell;
  }

  /** Players see a placeholder instead of a hidden NPC record. */
  function isHiddenEntry(entry: { hidden?: boolean }): boolean {
    return currentSheet?.kind === 'token' && entry.hidden !== false && !currentOptions?.canEdit;
  }

  function hiddenRow(colSpan: number, labelText: string): HTMLTableRowElement {
    const row = el('tr', 'nechronica-hidden-row');
    const cell = el('td', 'nechronica-hidden-cell', labelText);
    cell.colSpan = colSpan;
    row.append(cell);
    return row;
  }

  function usedCheckbox(checked: boolean, label: string, onChange: (checked: boolean) => void): HTMLInputElement {
    const input = el('input');
    input.type = 'checkbox';
    input.checked = checked;
    input.disabled = !currentOptions?.canEdit;
    input.setAttribute('aria-label', label);
    input.addEventListener('change', () => onChange(input.checked));
    return input;
  }

  function renderAbilities(data: NechronicaSheetData, options: SystemSheetRenderOptions): HTMLElement {
    const section = sheetSection('Способности', 'nechronica-abilities');
    const reset = resetUsedButton('abilities');
    section.append(toolbar(options.editing ? 'Добавить способность' : undefined, () => openEditor('abilities'), reset ? [reset] : []));
    const editorNode = renderEditor();
    if (editorNode && editor?.collection === 'abilities') section.append(editorNode);
    if (!data.abilities.length) {
      section.append(el('p', 'panel-note', 'Способностей пока нет.'));
      return section;
    }
    const { wrapper, body } = tableShell(['', 'Название', 'Источник', 'Тип', 'Тайминг', 'Цена', 'Дистанция', 'Эффект', 'Used', '']);
    data.abilities.forEach((ability, index) => {
      if (isHiddenEntry(ability)) { body.append(hiddenRow(10, 'Скрытая способность')); return; }
      const row = el('tr', ability.used ? 'is-used' : undefined);
      row.append(imageCell(ability.imageAssetId));
      const nameCell = el('td', 'nechronica-name-cell');
      const nameButton = applicationReferenceButton(ability.name, 'ability', ability.id, ability);
      services().applyFont(nameButton, ability.nameFontFamily);
      nameCell.append(nameButton);
      row.append(nameCell);
      row.append(el('td', '', ability.source || '—'));
      row.append(el('td', '', ability.type || '—'));
      row.append(el('td', '', ability.timing || '—'));
      row.append(el('td', '', ability.cost || '—'));
      row.append(el('td', '', ability.range || '—'));
      const effect = el('td', 'nechronica-effect-cell');
      effect.append(effectCell(ability.effect, itemKey('abilities', ability.id), ability.effectFontFamily));
      row.append(effect);
      const used = el('td', 'nechronica-check-cell');
      used.append(usedCheckbox(ability.used, `Used: ${ability.name}`, (checked) => {
        void sendOptimistic('sheet:nechronica:used', { collection: 'abilities', id: ability.id, used: checked }, (draft) => {
          const entry = draft.abilities.find((item) => item.id === ability.id);
          if (!entry) return;
          entry.used = checked;
          if (checked) revealOptimisticEntry(entry);
        });
      }));
      row.append(used);
      const actions = el('td', 'nechronica-actions-cell');
      actions.append(rowActions('abilities', undefined, ability.id, index, data.abilities.length, ability));
      row.append(actions);
      body.append(row);
    });
    section.append(wrapper);
    return section;
  }

  function renderBody(data: NechronicaSheetData, options: SystemSheetRenderOptions): HTMLElement {
    const section = sheetSection('Тело', 'nechronica-body');
    section.append(toolbar(undefined, undefined, resetUsedButton('body') ? [resetUsedButton('body')!] : []));
    for (const zone of ZONES) {
      const zoneSection = el('section', 'nechronica-zone');
      zoneSection.append(el('h4', 'nechronica-zone-title', ZONE_LABELS[zone]));
      const reset = resetUsedButton('body', zone);
      zoneSection.append(toolbar(options.editing ? 'Добавить' : undefined, () => openEditor('body', zone), reset ? [reset] : []));
      if (editor && editor.collection === 'body' && editor.zone === zone) {
        const editorNode = renderEditor();
        if (editorNode) zoneSection.append(editorNode);
      }
      const parts = data.bodyParts[zone];
      if (!parts.length) {
        zoneSection.append(el('p', 'panel-note', 'Пусто.'));
      } else {
        const { wrapper, body } = tableShell(['', 'Название', 'Тайминг', 'Цена', 'Дистанция', 'Эффект', 'Used', 'Destroyed', '']);
        parts.forEach((part, index) => {
          if (isHiddenEntry(part)) { body.append(hiddenRow(9, 'Неизвестная часть тела')); return; }
          const rowClass = [part.used ? 'is-used' : '', part.destroyed ? 'is-destroyed' : ''].filter(Boolean).join(' ');
          const row = el('tr', rowClass || undefined);
          row.append(imageCell(part.imageAssetId));
          const nameCell = el('td', 'nechronica-name-cell');
          const nameButton = applicationReferenceButton(part.name, 'body', part.id, part, zone);
          services().applyFont(nameButton, part.nameFontFamily);
          nameCell.append(nameButton);
          row.append(nameCell);
          row.append(el('td', '', part.timing || '—'));
          row.append(el('td', '', part.cost || '—'));
          row.append(el('td', '', part.range || '—'));
          const effect = el('td', 'nechronica-effect-cell');
          effect.append(effectCell(part.effect, itemKey('body', part.id, zone)));
          row.append(effect);
          const used = el('td', 'nechronica-check-cell');
          used.append(usedCheckbox(part.used, `Used: ${part.name}`, (checked) => {
            void sendOptimistic('sheet:nechronica:used', { collection: 'body', zone, id: part.id, used: checked }, (draft) => {
              const entry = draft.bodyParts[zone].find((item) => item.id === part.id);
              if (!entry) return;
              entry.used = checked;
              if (checked) revealOptimisticEntry(entry);
            });
          }));
          row.append(used);
          const destroyed = el('td', 'nechronica-check-cell');
          destroyed.append(usedCheckbox(part.destroyed, `Destroyed: ${part.name}`, (checked) => {
            void sendOptimistic('sheet:nechronica:destroyed', { zone, id: part.id, destroyed: checked }, (draft) => {
              const entry = draft.bodyParts[zone].find((item) => item.id === part.id);
              if (!entry) return;
              entry.destroyed = checked;
              if (checked) revealOptimisticEntry(entry);
            });
          }));
          row.append(destroyed);
          const actions = el('td', 'nechronica-actions-cell');
          actions.append(rowActions('body', zone, part.id, index, parts.length, part));
          row.append(actions);
          body.append(row);
        });
        zoneSection.append(wrapper);
      }
      section.append(zoneSection);
    }
    return section;
  }

  function renderFetters(data: NechronicaSheetData, options: SystemSheetRenderOptions): HTMLElement {
    const section = sheetSection('Узы и безумие', 'nechronica-fetters');
    section.append(toolbar(options.editing ? 'Добавить узу' : undefined, () => openEditor('fetters')));
    const editorNode = renderEditor();
    if (editorNode && editor?.collection === 'fetters') section.append(editorNode);
    if (!data.fetters.length) {
      section.append(el('p', 'panel-note', 'Уз пока нет.'));
      return section;
    }
    const { wrapper, body } = tableShell(['', 'Имя / Цель', 'Уза', 'Безумие', 'Описание', 'Очки безумия', '']);
    data.fetters.forEach((fetter, index) => {
      const broken = isBrokenHeart(fetter);
      const row = el('tr', broken ? 'is-broken-heart' : undefined);
      row.append(imageCell(fetter.imageAssetId));
      const nameCell = el('td', 'nechronica-name-cell');
      const nameButton = referenceButton(fetter.target || fetter.fetter, 'fetter', fetter.id);
      services().applyFont(nameButton, fetter.nameFontFamily);
      nameCell.append(nameButton);
      row.append(nameCell);
      row.append(el('td', '', fetter.fetter || '—'));
      row.append(el('td', '', fetter.madness || '—'));
      const description = el('td', 'nechronica-effect-cell');
      description.append(effectCell(fetter.description, itemKey('fetters', fetter.id)));
      row.append(description);
      const boxes = el('td', 'nechronica-madness-cell');
      fetter.spentMadness.forEach((checked, boxIndex) => {
        const input = usedCheckbox(checked, `Очко безумия ${boxIndex + 1}: ${fetter.target || fetter.fetter}`, (next) => {
          void sendOptimistic('sheet:nechronica:madness', { id: fetter.id, index: boxIndex, checked: next }, (draft) => {
            const entry = draft.fetters.find((item) => item.id === fetter.id);
            if (entry) entry.spentMadness[boxIndex] = next;
          });
        });
        input.classList.add('nechronica-madness-box');
        boxes.append(input);
      });
      row.append(boxes);
      const actions = el('td', 'nechronica-actions-cell');
      actions.append(rowActions('fetters', undefined, fetter.id, index, data.fetters.length, fetter));
      row.append(actions);
      body.append(row);
    });
    section.append(wrapper);
    return section;
  }

  function renderInfo(data: NechronicaSheetData, options: SystemSheetRenderOptions): HTMLElement {
    const section = sheetSection('Инфо', 'nechronica-info');
    const notesButton = el('button', 'secondary', 'Открыть заметки персонажа');
    notesButton.type = 'button';
    notesButton.addEventListener('click', () => services().openPersonalNotes());
    section.append(toolbar(undefined, undefined, [notesButton]));

    if (options.editing) {
      const fields = el('div', 'nechronica-info-fields');
      const values: Record<string, string> = {
        position: data.info.position,
        mainClass: data.info.mainClass,
        secondaryClass: data.info.secondaryClass,
        premonition: data.info.premonition,
        armaments: String(data.info.armaments),
        mutations: String(data.info.mutations),
        enhancements: String(data.info.enhancements),
        notes: data.info.notes,
      };
      const update = (key: string, value: string) => { values[key] = value; };
      fields.append(
        labeled('Позиция', textInput(values.position, 120, (value) => update('position', value))),
        labeled('Основной класс', textInput(values.mainClass, 120, (value) => update('mainClass', value))),
        labeled('Побочный класс', textInput(values.secondaryClass, 120, (value) => update('secondaryClass', value))),
        labeled('Предчувствие', textArea(values.premonition, 2000, 3, (value) => update('premonition', value))),
        labeled('Вооружение', textInput(values.armaments, 12, (value) => update('armaments', value.replace(/[^0-9]/g, '')))),
        labeled('Мутации', textInput(values.mutations, 12, (value) => update('mutations', value.replace(/[^0-9]/g, '')))),
        labeled('Улучшения', textInput(values.enhancements, 12, (value) => update('enhancements', value.replace(/[^0-9]/g, '')))),
        labeled('Заметки персонажа', textArea(values.notes, 20000, 6, (value) => update('notes', value))),
      );
      for (const label of fields.querySelectorAll<HTMLElement>('.nechronica-field-label')) {
        services().applyFont(label, 'amatic');
      }
      const save = el('button', '', 'Сохранить');
      save.type = 'button';
      save.addEventListener('click', () => {
        const changes = {
          position: values.position,
          mainClass: values.mainClass,
          secondaryClass: values.secondaryClass,
          premonition: values.premonition,
          armaments: Number(values.armaments || 0),
          mutations: Number(values.mutations || 0),
          enhancements: Number(values.enhancements || 0),
          notes: values.notes,
        };
        void sendOptimistic('sheet:nechronica:info', { changes }, (draft) => {
          Object.assign(draft.info, changes);
        });
      });
      fields.append(save);
      section.append(fields);
      return section;
    }

    const list = el('dl', 'nechronica-info-list');
    const rows: Array<[string, string]> = [
      ['Позиция', data.info.position || '—'],
      ['Основной класс', data.info.mainClass || '—'],
      ['Побочный класс', data.info.secondaryClass || '—'],
      ['Предчувствие', data.info.premonition || '—'],
      ['Вооружение', String(data.info.armaments)],
      ['Мутации', String(data.info.mutations)],
      ['Улучшения', String(data.info.enhancements)],
      ['Заметки персонажа', data.info.notes || '—'],
    ];
    for (const [labelText, value] of rows) {
      const label = el('dt', '', labelText);
      const description = el('dd', '', value);
      services().applyFont(label, 'amatic');
      if (labelText === 'Заметки персонажа') {
        // Long free-form notes stay in the interface font for readability.
        description.classList.add('nechronica-info-notes');
      } else {
        services().applyFont(description, 'amatic');
      }
      list.append(label, description);
    }
    section.append(list);
    return section;
  }

  async function requestRandomMemory(): Promise<void> {
    if (randomMemoryLoading || !currentSheet) return;
    randomMemoryLoading = true;
    awaitingRandomMemory = true;
    highlightedMemoryId = undefined;
    rerender();
    try {
      const ok = await services().command('sheet:nechronica:random-memory', { sheetId: currentSheet.id });
      if (!ok) awaitingRandomMemory = false;
    } catch (error) {
      awaitingRandomMemory = false;
      services().message(error instanceof Error ? error.message : 'Не удалось получить фрагмент воспоминания.', true);
    } finally {
      randomMemoryLoading = false;
      rerender();
    }
  }

  function renderMemories(data: NechronicaSheetData, options: SystemSheetRenderOptions): HTMLElement {
    const section = sheetSection('Память', 'nechronica-memories');
    const randomActions: HTMLElement[] = [];
    if (options.canEdit) {
      const randomButton = el('button', 'secondary', randomMemoryLoading ? 'Получаем фрагмент…' : 'Случайный фрагмент');
      randomButton.type = 'button';
      randomButton.disabled = randomMemoryLoading;
      randomButton.addEventListener('click', () => void requestRandomMemory());
      randomActions.push(randomButton);
    }
    section.append(toolbar(options.editing ? 'Добавить воспоминание' : undefined, () => openEditor('memories'), randomActions));
    const editorNode = renderEditor();
    if (editorNode && editor?.collection === 'memories') section.append(editorNode);
    const currentIds = new Set(data.memories.map((memory) => memory.id));
    const previous = previousMemoryIds;
    const focusId = focusedMemoryId;
    let newMemoryId = highlightedMemoryId;
    let scrollMemoryId: string | undefined;
    if (awaitingRandomMemory && previous) {
      const detected = data.memories.find((memory) => !previous.has(memory.id))?.id;
      if (detected) {
        highlightedMemoryId = detected;
        newMemoryId = detected;
        scrollMemoryId = detected;
        awaitingRandomMemory = false;
      }
    }
    previousMemoryIds = currentIds;
    if (!data.memories.length) {
      if (focusId) {
        focusedMemoryId = undefined;
        services().message('Воспоминание не найдено. Возможно, оно было удалено.', true);
      }
      section.append(el('p', 'panel-note', 'Воспоминаний пока нет.'));
      return section;
    }
    const list = el('div', 'nechronica-memory-list');
    let focusFound = false;
    data.memories.forEach((memory, index) => {
      const item = el('div', 'nechronica-memory has-image');
      item.dataset.memoryId = memory.id;
      if (memory.id === newMemoryId) item.classList.add('is-new');
      if (memory.id === focusId) {
        item.classList.add('is-focused');
        focusFound = true;
      }
      const image = el('div', 'nechronica-memory-image');
      image.append(makeSheetPortrait(memory.imageAssetId, memory.name || 'Воспоминание', 'nechronica-memory-thumb', services().assetUrl, cropFor(memory.imageAssetId)));
      const name = el('div', 'nechronica-memory-name');
      const nameButton = referenceButton(memory.name || 'Воспоминание', 'memory', memory.id);
      services().applyFont(nameButton, memory.fontFamily);
      name.append(nameButton);
      const number = el('span', 'nechronica-memory-number', String(memory.number));
      const text = el('div', 'nechronica-memory-text');
      text.append(effectCell(memory.content, itemKey('memories', memory.id), memory.fontFamily));
      item.append(image, name, number, text, rowActions('memories', undefined, memory.id, index, data.memories.length, memory));
      list.append(item);
    });
    section.append(list);
    if (scrollMemoryId) {
      requestAnimationFrame(() => {
        list.querySelector<HTMLElement>('.nechronica-memory.is-new')?.scrollIntoView({ block: 'nearest' });
      });
    }
    if (focusId) {
      focusedMemoryId = undefined;
      if (!focusFound) {
        services().message('Воспоминание не найдено. Возможно, оно было удалено.', true);
      } else {
        requestAnimationFrame(() => {
          list.querySelector<HTMLElement>(`.nechronica-memory[data-memory-id="${CSS.escape(focusId)}"]`)
            ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        });
      }
    }
    return section;
  }

  function buildRollControls(): HTMLElement {
    const section = el('section', 'dice-roll-controls');
    section.setAttribute('aria-label', 'Броски Nechronica');
    section.append(el('h3', '', 'Броски Nechronica'));

    const type = el('select', 'nechronica-roll-type');
    for (const [value, label] of [['normal', 'Обычный бросок'], ['attack', 'Атака']] as const) {
      const option = el('option', '', label);
      option.value = value;
      type.append(option);
    }
    type.setAttribute('aria-label', 'Тип броска');
    rollTypeSelect = type;
    section.append(labeled('Тип броска', type));

    const bonus = el('input');
    bonus.type = 'number';
    bonus.min = String(-1_000_000_000);
    bonus.max = '1000000000';
    bonus.step = '1';
    bonus.value = '0';
    bonus.className = 'pbta-bonus';
    section.append(labeled('Бонус / штраф', bonus));

    // The AP cost is only usable from a concrete sheet context (GM NPC token
    // or the player's own character sheet); the server rejects it otherwise.
    const apCost = el('input', 'nechronica-ap-cost');
    apCost.type = 'number';
    apCost.min = '0';
    apCost.max = '1000000000';
    apCost.step = '1';
    apCost.value = '0';
    const apCostField = labeled('Стоимость AP', apCost);
    apCostField.classList.add('nechronica-ap-cost-field');
    apCostField.hidden = true;
    section.append(apCostField);
    rollApCostField = apCostField;
    rollApCostInput = apCost;

    const roll = el('button', '', 'Бросить 1d10');
    roll.type = 'button';
    rollButton = roll;
    const syncRollLabel = (): void => {
      roll.textContent = rollTypeSelect?.value === 'attack' ? 'Бросить атаку' : 'Бросить 1d10';
    };
    type.addEventListener('change', syncRollLabel);
    roll.addEventListener('click', () => {
      if (!context) return;
      const value = Number(bonus.value);
      if (!Number.isSafeInteger(value) || Math.abs(value) > 1_000_000_000) {
        context.services.message('Бонус броска должен быть целым числом.', true);
        return;
      }
      const identity = context.services.getIdentity();
      // Players always act as themselves. A GM only carries the NPC context
      // captured when this menu was opened; otherwise the server uses the GM.
      const actorId = identity.role === 'gm' ? rollContextActorId : null;
      const rollType = rollTypeSelect?.value === 'attack' ? 'attack' : 'normal';
      let apCostValue = 0;
      if (rollContextActorId && rollApCostInput) {
        const raw = rollApCostInput.value.trim();
        apCostValue = raw === '' ? 0 : Number(raw);
        if (!Number.isSafeInteger(apCostValue) || apCostValue < 0 || apCostValue > 1_000_000_000) {
          context.services.message('Стоимость AP должна быть целым неотрицательным числом.', true);
          return;
        }
      }
      const rollSheetId = identity.role === 'player' ? rollContextActorId : null;
      void context.services.command('dice:nechronica', {
        bonus: value,
        ...(actorId ? { actorId } : {}),
        ...(rollType === 'attack' ? { rollType: 'attack' } : {}),
        ...(apCostValue > 0 ? { apCost: apCostValue } : {}),
        ...(apCostValue > 0 && rollSheetId ? { sheetId: rollSheetId } : {}),
      });
    });
    section.append(roll);
    return section;
  }

  return {
    ownsProfile: true,

    mount(nextContext) {
      context = nextContext;
      rollContextActorId = null;
      controls = buildRollControls();
      nextContext.elements.rollControlsHome.append(controls);
    },

    dispose() {
      catalogUi.dispose();
      optimisticSheets.clear();
      context?.elements.sheet.style.removeProperty('--nechronica-card-font-scale');
      context?.elements.sheetSettings.replaceChildren();
      removeHeaderGalleryButton();
      removeHeaderRollToolsButton();
      controls?.remove();
      controls = undefined;
      rollTypeSelect = undefined;
      rollButton = undefined;
      rollApCostField = undefined;
      rollApCostInput = undefined;
      rollContextActorId = null;
      context = undefined;
      currentSheet = undefined;
      currentOptions = undefined;
      editor = undefined;
      focusedMemoryId = undefined;
      expandedEffects.clear();
    },

    renderRollControls() {
      if (rollButton && rollTypeSelect) {
        rollButton.textContent = rollTypeSelect.value === 'attack' ? 'Бросить атаку' : 'Бросить 1d10';
      }
      const hasContext = Boolean(rollContextActorId);
      if (rollApCostField) rollApCostField.hidden = !hasContext;
      if (!hasContext && rollApCostInput) rollApCostInput.value = '0';
    },

    setRollActorContext(actorId) {
      rollContextActorId = typeof actorId === 'string' && actorId ? actorId : null;
      if (rollApCostInput) rollApCostInput.value = '0';
    },

    renderSheet(sheet, options) {
      if (!context) return;
      if (currentSheet?.id !== sheet.id) {
        editor = undefined;
        expandedEffects.clear();
        randomMemoryLoading = false;
        awaitingRandomMemory = false;
        highlightedMemoryId = undefined;
        focusedMemoryId = undefined;
        previousMemoryIds = undefined;
      }
      // The overlay is per sheet; drop drafts of a sheet that is no longer
      // rendered so a later server frame cannot resurrect stale values.
      optimisticSheets.syncServer(sheet.id, sheet.systemData);
      // Token sheets keep the character editor but expose no memory or info tabs.
      const tabs: readonly Tab[] = sheet.kind === 'token'
        ? TAB_LABELS.filter((tab) => tab !== 'Инфо' && tab !== 'Память')
        : TAB_LABELS;
      if (!tabs.includes(activeTab)) activeTab = 'Способности';
      if (options.focus?.collection === 'memories' && sheet.kind !== 'token') {
        activeTab = 'Память';
        editor = undefined;
        focusedMemoryId = options.focus.id;
      }
      currentSheet = sheet;
      currentOptions = options;
      applyCardFontScale(sheet.id);
      catalogUi.refresh();
      const container = context.elements.sheet;
      let data: NechronicaSheetData;
      try {
        data = optimisticSheets.display(sheet.id) ?? parseNechronicaSheetData(sheet.systemData);
      } catch (error) {
        removeHeaderGalleryButton();
        removeHeaderRollToolsButton();
        container.replaceChildren();
        const section = sheetSection('Лист персонажа', 'sheet-schema-error');
        const note = el('p', 'panel-note error-text');
        note.textContent = error instanceof NechronicaSheetSchemaError
          ? error.message
          : `Не удалось открыть лист: ${error instanceof Error ? error.message : 'неизвестная ошибка'}.`;
        const hint = el('p', 'panel-note');
        hint.textContent = 'Лист не изменён. Повторите контролируемую миграцию листа после обновления сборки.';
        section.append(note, hint);
        container.append(section);
        return;
      }
      container.replaceChildren();
      renderHeaderGallery(sheet, data);
      renderHeaderRollTools(sheet);
      container.append(header(sheet, data, options), renderTabs(tabs));
      const body = el('div', 'nechronica-tab-body');
      if (activeTab === 'Способности') body.append(renderAbilities(data, options));
      else if (activeTab === 'Тело') body.append(renderBody(data, options));
      else if (activeTab === 'Узы и безумие') body.append(renderFetters(data, options));
      else if (activeTab === 'Инфо') body.append(renderInfo(data, options));
      else body.append(renderMemories(data, options));
      container.append(body);
    },
    renderSheetSettings(sheet) {
      if (!context) return;
      const host = context.elements.sheetSettings;
      host.replaceChildren();
      applyCardFontScale(sheet.id);

      const wrap = el('div', 'nechronica-settings');
      wrap.append(el('h3', 'nechronica-settings-title', 'Масштаб текста карточек'));
      wrap.append(el(
        'p',
        'panel-note nechronica-settings-note',
        'Настройка меняет только текст в карточках способностей, частей тела, воспоминаний и уз. Размеры панели, изображения и таблицы остаются прежними.',
      ));

      const scale = readCardFontScale(sheet.id);
      const row = el('div', 'nechronica-settings-row');
      const range = el('input');
      range.type = 'range';
      range.min = String(CARD_FONT_SCALE_MIN * 100);
      range.max = String(CARD_FONT_SCALE_MAX * 100);
      range.step = '5';
      range.value = String(Math.round(scale * 100));
      range.setAttribute('aria-label', 'Масштаб текста карточек');
      const output = el('output', 'nechronica-settings-value', `${Math.round(scale * 100)}%`);
      output.setAttribute('aria-live', 'polite');

      const apply = (next: number): void => {
        writeCardFontScale(sheet.id, next);
        range.value = String(Math.round(next * 100));
        output.textContent = `${Math.round(next * 100)}%`;
      };
      range.addEventListener('input', () => apply(Number(range.value) / 100));
      row.append(range, output);

      const presets = el('div', 'nechronica-settings-presets');
      for (const percent of [85, 100, 115, 130]) {
        const button = el('button', 'secondary', `${percent}%`);
        button.type = 'button';
        button.setAttribute('aria-pressed', String(Math.round(scale * 100) === percent));
        button.addEventListener('click', () => {
          apply(percent / 100);
          for (const other of presets.querySelectorAll<HTMLButtonElement>('button')) {
            other.setAttribute('aria-pressed', String(other === button));
          }
        });
        presets.append(button);
      }

      const reset = el('button', 'secondary nechronica-settings-reset', 'Сбросить');
      reset.type = 'button';
      reset.addEventListener('click', () => {
        apply(CARD_FONT_SCALE_DEFAULT);
        for (const other of presets.querySelectorAll<HTMLButtonElement>('button')) {
          other.setAttribute('aria-pressed', String(other.textContent === '100%'));
        }
      });

      wrap.append(row, presets, reset);
      host.append(wrap);
    },

    openTokenImagePicker(sheetId: string, onSelected?: (assetId: string) => void): boolean {
      if (!context) return false;
      const sheet = findSheet(sheetId);
      if (!sheet || sheet.systemId !== 'nechronica' || !canManage(sheet)) return false;
      let data: NechronicaSheetData;
      try { data = parseNechronicaSheetData(sheet.systemData); }
      catch { return false; }
      if (!galleryFor(sheet, data).length) return false;
      openGallery(sheet, onSelected);
      return true;
    },
    openCatalog() {
      catalogUi.openList();
    },
  };
}

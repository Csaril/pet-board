import type {
  BleachReactionKind,
  BleachReactionSnapshot,
  BleachRollDetails,
  CharacterSheet,
  DiceRollEntry,
} from '../../../shared/board.js';
import type {
  SheetGalleryRequest,
  SheetGalleryView,
  SystemClientContext,
  SystemClientModule,
  SystemSheetRenderOptions,
} from '../../client-contract.js';
import { makeSheetPortrait, renderBleachRollCard } from '../../../client/sheet-dom.js';
import { bleachWtmSelectedAssetId, type BleachWtmImage } from './schema.js';
import {
  BLEACH_ABILITY_REIATSU_NOTE_LENGTH,
  BLEACH_ABILITY_TAGS_MAX,
  BLEACH_ABILITY_TAG_LENGTH,
} from '../../../shared/bleach-catalog.js';
import {
  BLEACH_WTM_MECHANIC_IDS,
  bleachWtmHasMechanic,
  bleachWtmHasQuincyCombatStyle,
  bleachWtmQuincyEffectLabel,
  bleachWtmQuincyTechniques,
  bleachWtmRollOptionAvailability,
  bleachWtmRollOptions,
  BLEACH_WTM_QUINCY_TECHNIQUE_LIMIT,
  BLEACH_WTM_ROLL_OPTION_DEFINITIONS,
  type BleachWtmRollOptionDefinition,
  type BleachWtmRollOptionField,
} from './mechanics.js';
import {
  BLEACH_WTM_ABILITY_FOLDER_NAME_LIMIT,
  BLEACH_WTM_ATTRIBUTE_DEFINITIONS,
  BLEACH_WTM_CATEGORY_KEYS,
  BLEACH_WTM_CATEGORY_LABELS,
  BLEACH_WTM_EFFECT_COST_LABELS,
  BLEACH_WTM_LIMITS,
  BLEACH_WTM_SKILL_DEFINITIONS,
  BleachWtmSheetSchemaError,
  bleachWtmHasCombo,
  bleachWtmHasDragonScales,
  bleachWtmHasGinto,
  bleachWtmHasRevancha,
  calculateBleachWtmDerived,
  effectiveBleachWtmV4Gallery,
  parseBleachWtmV4SheetData,
  defaultBleachWtmRollPresetOptions,
  type BleachWtmAbility,
  type BleachWtmAbilityFolder,
  type BleachWtmCustomCounter,
  type BleachWtmEffectCostResource,
  type BleachWtmPresetCustomCounterCost,
  type BleachWtmPresetEffectCost,
  type BleachWtmRollPreset,
  type BleachWtmRollPresetOptions,
  type BleachWtmV4SheetData,
} from './schema-1.3.0.js';
import { createBleachCatalogUi } from './catalog-ui.js';
import { BleachOptimisticSheets } from './optimistic-sheet.js';
import {
  BLEACH_DICE_MODIFIER_LIMIT,
  BLEACH_MAX_DICE_COUNT,
  bleachBlockBaseDiceCount,
  bleachDodgeBaseDiceCount,
  computeBleachDiceCount,
  describeBleachAcceptResult,
  describeBleachDodgeResult,
  toggleBleachStatSelection,
  validateBleachRollSelection,
  type BleachStatRef,
} from './roll-1.2.0.js';

const IMAGES_COMMAND = 'sheet:bleach:images:set';
const TABS = ['Приёмы', 'Характеристики', 'Способности', 'Заметки'] as const;
type Tab = (typeof TABS)[number];

const PRESET_STEPS = [1, 5, 10] as const;

/**
 * Visual-only emphasis for the skills that matter most in the Bleach-WTM
 * combat loop. Keys are stable schema keys, never display labels.
 */
const BLEACH_WTM_HIGHLIGHTED_SKILL_KEYS = new Set<string>([
  'melee',
  'ranged',
  'hoho',
  'block',
  'streetwise',
  'worldLore',
  'medicine',
  'reiatsuControl',
  'kidoLore',
  'sensing',
]);

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function labeled(labelText: string, control: HTMLElement, className = 'bleach-wtm-field'): HTMLElement {
  const label = el('label', className);
  label.append(el('span', 'bleach-wtm-field-label', labelText), control);
  return label;
}

/**
 * Bleach-WTM 1.1.0 client module.
 *
 * All room-scoped UI state lives in this per-room closure. Static header,
 * core resource trackers and tabs stay pinned at the top while only the active
 * tab body scrolls.
 */
export function createClientModule(): SystemClientModule {
  let context: SystemClientContext | undefined;
  let ownedNodes: HTMLElement[] = [];
  let currentSheet: CharacterSheet | undefined;
  let activeTab: Tab = 'Приёмы';
  let hpStep = 1;
  let reiatsuStep = 1;
  let revanchaStep = 1;
  let customRollCount = 1;
  let customRollModifier = 0;
  let customReiryokuLevel = 0;
  let componentRollModifier = 0;
  let componentAttackDamageModifier = 0;
  let componentHadoEnabled = false;
  let componentHadoDamage = 0;
  let componentHeiligPfeil = 0;
  let selectedComponents: BleachStatRef[] = [];
  let selectionNotice = '';
  let focusedAbilityId: string | undefined;
  const expandedAbilities = new Set<string>();
  const expandedFolders = new Set<string>();
  let abilitySearchQuery = '';
  let folderEditor: { id?: string; name: string } | undefined;
  let pendingFolderDeleteId: string | undefined;
  let abilityEditor: {
    id?: string;
    name: string;
    description: string;
    imageAssetId: string | null;
    linkedAbilityIds: string[];
    folderId: string | null;
    tags: string;
    reiatsuCostNote: string;
  } | undefined;
  let presetEditor: {
    id?: string;
    name: string;
    abilityIds: string[];
    quincyTechniqueIds: string[];
    selection: BleachStatRef[];
    rollType: 'check' | 'attack';
    options: BleachWtmRollPresetOptions;
    reiatsuCost: number;
    effectCosts: BleachWtmPresetEffectCost[];
    customCounterCosts: BleachWtmPresetCustomCounterCost[];
  } | undefined;
  let presetDialog: HTMLDialogElement | undefined;
  let presetErrorHost: HTMLElement | undefined;
  let expenseEditor: { id?: string; name: string; description: string; amount: number } | undefined;
  let effectEditor: { id?: string; name: string; description: string; source: string } | undefined;
  let showEffectForm = false;
  let customCounterEditor: { id?: string; name: string; current: number; max: string } | undefined;
  let showCustomCounterForm = false;
  let activeTabBody: HTMLElement | undefined;
  let activeTabBodyTab: Tab | undefined;
  const tabScrollPositions = new Map<string, number>();
  const outerScrollPositions = new Map<string, number>();
  let sheetRoot: HTMLElement | undefined;
  let sheetScrollHost: HTMLElement | undefined;
  let savedFieldFocus: { key: string; start: number | null; end: number | null; value: string; draft: boolean } | undefined;
  let headerGalleryButton: HTMLButtonElement | undefined;
  let componentRollController: {
    update(data: BleachWtmV4SheetData, options: SystemSheetRenderOptions): void;
    setSelection(selection: readonly BleachStatRef[]): void;
    close(): void;
  } | undefined;
  let componentRollPosition: { left: number; top: number } | undefined;
  let rollControls: HTMLElement | undefined;
  let toolsSync: (() => void) | undefined;

  const services = () => context!.services;
  const catalogUi = createBleachCatalogUi({
    services: () => services(),
    sheet: () => currentSheet,
  });

  const removeSheetNodes = (): void => {
    for (const node of ownedNodes) node.remove();
    ownedNodes = [];
  };

  const appendSheetNode = (node: HTMLElement): void => {
    ownedNodes.push(node);
    context!.elements.sheet.append(node);
  };

  const scrollKey = (sheetId: string, tab: Tab): string => `${sheetId}:${tab}`;

  const fieldFromEvent = (target: EventTarget | null): HTMLElement | undefined => {
    if (!(target instanceof HTMLElement) || !sheetRoot) return undefined;
    const field = target.closest<HTMLElement>('[data-bleach-field]');
    return field && sheetRoot.contains(field) ? field : undefined;
  };

  const snapshotField = (field: HTMLElement, draft?: boolean): void => {
    const key = field.dataset.bleachField;
    if (!key) return;
    const input = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field : undefined;
    savedFieldFocus = {
      key,
      start: input?.selectionStart ?? null,
      end: input?.selectionEnd ?? null,
      value: input?.value ?? field.textContent ?? '',
      draft: draft ?? (savedFieldFocus?.key === key ? savedFieldFocus.draft : false),
    };
  };

  const onSheetFocusIn = (event: FocusEvent): void => {
    const field = fieldFromEvent(event.target);
    if (field) snapshotField(field);
    else savedFieldFocus = undefined;
  };

  const onSheetFocusOut = (event: FocusEvent): void => {
    const field = fieldFromEvent(event.target);
    if (!field) return;
    // Focus moving to another tracked field is recorded by focusin.
    if (event.relatedTarget instanceof Node && fieldFromEvent(event.relatedTarget)) return;
    const key = field.dataset.bleachField;
    queueMicrotask(() => {
      // A focused field is detached during a full sheet re-render; keep the
      // snapshot so renderSheet can restore focus after rebuilding the DOM.
      if (!field.isConnected) return;
      if (savedFieldFocus?.key !== key) return;
      const active = document.activeElement;
      if (active instanceof Node && field.contains(active)) return;
      if (fieldFromEvent(active)) return;
      savedFieldFocus = undefined;
    });
  };

  const onSheetFieldInput = (event: Event): void => {
    const field = fieldFromEvent(event.target);
    if (field) snapshotField(field);
  };

  const onSheetFieldDraft = (event: Event): void => {
    const field = fieldFromEvent(event.target);
    if (field) snapshotField(field, true);
  };

  const onSheetFieldCommit = (event: Event): void => {
    const field = fieldFromEvent(event.target);
    if (field) snapshotField(field, false);
  };

  const onSelectionChange = (): void => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return;
    const field = fieldFromEvent(active);
    if (field) snapshotField(field);
  };

  const onOuterScroll = (): void => {
    if (!currentSheet || !sheetScrollHost) return;
    // Ignore the temporary clamp to zero while the core clears the sheet body
    // before asking the module to rebuild it.
    if (!context?.elements.sheet.childElementCount) return;
    outerScrollPositions.set(currentSheet.id, sheetScrollHost.scrollTop);
  };

  const restoreFieldFocus = (): void => {
    const snapshot = savedFieldFocus;
    if (!snapshot || !sheetRoot) return;
    const field = [...sheetRoot.querySelectorAll<HTMLElement>('[data-bleach-field]')]
      .find((entry) => entry.dataset.bleachField === snapshot.key);
    if (!(field instanceof HTMLInputElement) && !(field instanceof HTMLTextAreaElement)) return;
    if (field !== document.activeElement) field.focus({ preventScroll: true });
    if (snapshot.draft && field.value !== snapshot.value) field.value = snapshot.value;
    if (snapshot.start === null || snapshot.end === null) return;
    try {
      const max = field.value.length;
      field.setSelectionRange(Math.min(snapshot.start, max), Math.min(snapshot.end, max));
    } catch {
      // Number inputs do not support setSelectionRange in every browser.
    }
  };

  const detachSheetTracking = (): void => {
    if (sheetRoot) {
      sheetRoot.removeEventListener('focusin', onSheetFocusIn);
      sheetRoot.removeEventListener('focusout', onSheetFocusOut);
      sheetRoot.removeEventListener('input', onSheetFieldDraft);
      sheetRoot.removeEventListener('change', onSheetFieldCommit);
      sheetRoot.removeEventListener('keyup', onSheetFieldInput);
      sheetRoot.removeEventListener('click', onSheetFieldInput);
    }
    document.removeEventListener('selectionchange', onSelectionChange);
    sheetScrollHost?.removeEventListener('scroll', onOuterScroll);
    sheetRoot = undefined;
    sheetScrollHost = undefined;
  };

  const findSheet = (sheetId: string): CharacterSheet | undefined =>
    context?.services.getState().sheets?.find((entry) => entry.id === sheetId);

  const imageLabel = (assetId: string): string =>
    context?.services.getState().assets?.find((entry) => entry.id === assetId)?.originalName || 'Изображение';

  const galleryFor = (sheet: CharacterSheet, data: BleachWtmV4SheetData): BleachWtmImage[] =>
    effectiveBleachWtmV4Gallery(data, sheet.portraitAssetId, sheet.tokenAssetId);

  const canManage = (sheet: CharacterSheet): boolean => {
    const identity = context?.services.getIdentity();
    if (!identity) return false;
    return identity.role === 'gm' || sheet.assignedPlayerId === identity.participantId;
  };

  const optimisticSheets = new BleachOptimisticSheets();

  const sendSheetCommand = (type: string, payload: Record<string, unknown>): Promise<boolean> => {
    if (!currentSheet) return Promise.resolve(false);
    return services().command(type, { sheetId: currentSheet.id, ...payload });
  };

  const sendOptimisticSheetCommand = (
    type: string,
    payload: Record<string, unknown>,
    mutate: (draft: BleachWtmV4SheetData) => void,
  ): Promise<boolean> => {
    const sheet = currentSheet;
    if (!sheet) return Promise.resolve(false);
    const mutationId = optimisticSheets.begin(sheet.id, sheet.systemData, mutate);
    if (mutationId === undefined) return sendSheetCommand(type, payload);
    rerender();

    const settle = (ok: boolean): boolean => {
      if (ok) {
        // The acknowledged value stays visible until `sheet:updated`, which
        // the server sends after `command:result` on the same socket.
        optimisticSheets.confirm(sheet.id, mutationId);
      } else {
        // Drop only this command's mutation; every other in-flight change is
        // rebuilt on top of the last authoritative payload.
        optimisticSheets.reject(sheet.id, mutationId);
        if (currentSheet?.id === sheet.id) rerender();
      }
      return ok;
    };

    let command: Promise<boolean>;
    try {
      command = services().command(type, { sheetId: sheet.id, ...payload });
    } catch {
      return Promise.resolve(settle(false));
    }
    // The command contract never rejects, but settling through both handlers
    // keeps the overlay correct if that contract ever changes.
    return command.then(
      (ok) => settle(ok),
      () => settle(false),
    );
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
    const result = await context.services.commandResult(IMAGES_COMMAND, {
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
      let data: BleachWtmV4SheetData;
      try { data = parseBleachWtmV4SheetData(sheet.systemData); }
      catch { return { images: [], selectedAssetId: bleachWtmSelectedAssetId(sheet), canEdit: false }; }
      return {
        images: galleryFor(sheet, data).map((image) => ({
          assetId: image.assetId,
          label: imageLabel(image.assetId),
          ...(image.crop ? { crop: image.crop } : {}),
        })),
        selectedAssetId: bleachWtmSelectedAssetId(sheet),
        canEdit: canManage(sheet),
      };
    };

    const request: SheetGalleryRequest = {
      getView: view,
      add() {
        const sheet = findSheet(initialSheet.id) ?? initialSheet;
        const data = parseBleachWtmV4SheetData(sheet.systemData);
        const currentIds = galleryFor(sheet, data).map((image) => image.assetId);
        context?.services.openSheetGalleryPicker({
          selectedAssetIds: currentIds,
          select(assetIds) {
            const current = findSheet(initialSheet.id) ?? initialSheet;
            const unique = [...new Set(assetIds)];
            const selected = bleachWtmSelectedAssetId(current);
            const nextSelected = selected && unique.includes(selected) ? selected : unique[0] ?? null;
            void saveGallery(current, unique, nextSelected, 'Галерея листа обновлена.');
          },
        });
      },
      select(assetId) {
        const sheet = findSheet(initialSheet.id) ?? initialSheet;
        const data = parseBleachWtmV4SheetData(sheet.systemData);
        const ids = galleryFor(sheet, data).map((image) => image.assetId);
        if (!ids.includes(assetId)) return;
        void (async () => {
          const ok = await saveGallery(sheet, ids, assetId, 'Активное изображение обновлено.');
          if (ok) onSelected?.(assetId);
        })();
      },
      remove(assetId) {
        const sheet = findSheet(initialSheet.id) ?? initialSheet;
        const data = parseBleachWtmV4SheetData(sheet.systemData);
        const images = galleryFor(sheet, data);
        if (!images.some((image) => image.assetId === assetId)) return;
        const remaining = images.filter((image) => image.assetId !== assetId).map((image) => image.assetId);
        const selected = bleachWtmSelectedAssetId(sheet);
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
          const result = await context?.services.commandResult('sheet:bleach:image:crop', {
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

  function rerender(): void {
    services().renderSheet();
  }

  function closeComponentRollPopover(): void {
    componentRollController?.close();
    componentRollController = undefined;
  }

  function removeHeaderGalleryButton(): void {
    headerGalleryButton?.remove();
    headerGalleryButton = undefined;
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
    svg.classList.add('bleach-wtm-header-gallery-icon');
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

  function renderHeaderGallery(sheet: CharacterSheet, data: BleachWtmV4SheetData): void {
    const host = context?.elements.sheetHeaderActions;
    if (!host) return;
    if (!headerGalleryButton || headerGalleryButton.parentElement !== host) {
      headerGalleryButton?.remove();
      headerGalleryButton = el('button', 'secondary bleach-wtm-header-gallery');
      headerGalleryButton.type = 'button';
      headerGalleryButton.setAttribute('aria-haspopup', 'dialog');
      host.append(headerGalleryButton);
    }
    const count = galleryFor(sheet, data).length;
    headerGalleryButton.replaceChildren(createGalleryIcon());
    if (count) headerGalleryButton.append(el('span', 'bleach-wtm-header-gallery-count', String(count)));
    headerGalleryButton.title = count ? `Изображения (${count})` : 'Изображения';
    headerGalleryButton.setAttribute('aria-label', count ? `Открыть галерею изображений персонажа: ${count}` : 'Открыть галерею изображений персонажа');
    headerGalleryButton.onclick = () => openGallery(sheet);
  }

  function selectedComponentsSummary(data: BleachWtmV4SheetData): string {
    return selectedComponents.map((entry) => {
      if (entry.kind === 'attribute') {
        const def = BLEACH_WTM_ATTRIBUTE_DEFINITIONS.find((item) => item.key === entry.key);
        return def ? `${def.label} ${data.attributes[def.key] ?? 0}` : entry.key;
      }
      const def = BLEACH_WTM_SKILL_DEFINITIONS.find((item) => item.key === entry.key);
      return def ? `${def.label} ${data.skills[def.key] ?? 0}` : entry.key;
    }).join(' + ');
  }

  function renderRollTriggerBar(data: BleachWtmV4SheetData, options: SystemSheetRenderOptions): HTMLElement {
    const bar = el('div', 'bleach-wtm-roll-trigger-bar');
    const check = validateBleachRollSelection(selectedComponents, data);
    const summary = el('div', 'bleach-wtm-roll-trigger-summary');
    if (selectedComponents.length) {
      summary.textContent = selectedComponentsSummary(data);
    } else {
      summary.textContent = 'Атрибут + навык или два разных атрибута';
    }
    summary.title = summary.textContent;

    const rollButton = el('button', 'bleach-wtm-roll-trigger', 'Сделать бросок');
    rollButton.type = 'button';
    rollButton.dataset.bleachRollTrigger = 'true';
    rollButton.disabled = !check.ok || !options.canRoll;
    rollButton.setAttribute('aria-haspopup', 'dialog');
    rollButton.setAttribute('aria-expanded', String(Boolean(componentRollController)));
    rollButton.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!check.ok) return;
      const selection = [...selectedComponents];
      openComponentRollPopover(rollButton, data, options, selection);
      selectedComponents = [];
      selectionNotice = '';
      rerender();
    });

    const clearButton = el('button', 'secondary bleach-wtm-roll-trigger-clear', 'Снять выбор');
    clearButton.type = 'button';
    clearButton.disabled = selectedComponents.length === 0;
    clearButton.hidden = selectedComponents.length === 0;
    clearButton.addEventListener('click', () => {
      selectedComponents = [];
      componentRollModifier = 0;
      selectionNotice = '';
      rerender();
    });

    bar.append(rollButton, summary, clearButton);
    if (selectionNotice) bar.append(el('p', 'bleach-wtm-roll-trigger-notice is-error', selectionNotice));
    return bar;
  }

  function openComponentRollPopover(
    anchor: HTMLElement,
    data: BleachWtmV4SheetData,
    options: SystemSheetRenderOptions,
    initialSelection: readonly BleachStatRef[],
    preset?: BleachWtmRollPreset,
  ): void {
    const presetMode = Boolean(preset);
    if (componentRollController && !presetMode) {
      componentRollController.setSelection(initialSelection);
      componentRollController.update(data, options);
      return;
    }
    if (presetMode) closeComponentRollPopover();
    let selection = (preset ? preset.selection : initialSelection).map((entry) => ({ ...entry }));
    let check = validateBleachRollSelection(selection, data);
    let rollType: 'check' | 'attack' = preset?.rollType ?? 'check';
    let selectedQuincyTechniqueIds = bleachWtmHasQuincyCombatStyle(data.abilities)
      ? [...new Set(preset?.quincyTechniqueIds ?? [])]
      : [];
    if (!check.ok || !currentSheet) return;

    const overlay = el('div', 'bleach-wtm-roll-overlay');
    const popover = el('div', 'bleach-wtm-roll-popover');
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', 'Настройка броска по характеристикам');

    const head = el('div', 'bleach-wtm-roll-popover-head');
    const headings = el('div', 'bleach-wtm-roll-popover-headings');
    headings.append(
      el('strong', '', preset ? `Пресет: ${preset.name}` : 'Бросок по характеристикам'),
      el('span', 'bleach-wtm-roll-popover-hint', preset ? 'Настройки сохранены в пресете' : 'Рейреку не расходует Реяцу'),
    );
    const closeButton = el('button', 'icon-button bleach-wtm-roll-popover-close', '×');
    closeButton.type = 'button';
    closeButton.title = 'Закрыть';
    closeButton.setAttribute('aria-label', 'Закрыть настройку броска');
    head.append(headings, closeButton);
    head.title = 'Перетащите окно за шапку';
    popover.append(head);

    const combo = el('div', 'bleach-wtm-roll-popover-combo');
    const comboValue = el('strong', 'bleach-wtm-roll-popover-combo-value');
    combo.append(el('span', 'bleach-wtm-roll-popover-label', 'Выбранная комбинация'), comboValue);
    popover.append(combo);

    const typeRow = el('div', 'bleach-wtm-roll-type');
    const typeLabel = el('span', 'bleach-wtm-roll-popover-label', 'Тип броска');
    const typeSwitch = el('div', 'bleach-wtm-roll-type-switch');
    typeSwitch.setAttribute('role', 'group');
    typeSwitch.setAttribute('aria-label', 'Тип броска');
    const checkButton = el('button', 'bleach-wtm-roll-type-option is-active', 'Проверка');
    checkButton.type = 'button';
    checkButton.setAttribute('aria-pressed', 'true');
    const attackButton = el('button', 'bleach-wtm-roll-type-option', 'Атака');
    attackButton.type = 'button';
    attackButton.setAttribute('aria-pressed', 'false');
    typeSwitch.append(checkButton, attackButton);
    typeRow.append(typeLabel, typeSwitch);
    typeRow.hidden = presetMode;
    popover.append(typeRow);

    const quincyTechniques = bleachWtmQuincyTechniques(data.abilities);
    const quincyField = el('fieldset', 'bleach-wtm-quincy-techniques');
    quincyField.append(el('legend', '', 'Приёмы Квинси'));
    const quincyList = el('div', 'bleach-wtm-quincy-technique-list bleach-wtm-quincy-technique-list-compact');
    for (const technique of quincyTechniques) {
      const label = el('label', 'bleach-wtm-quincy-technique-option');
      const checkbox = el('input');
      checkbox.type = 'checkbox';
      checkbox.value = technique.id;
      checkbox.checked = selectedQuincyTechniqueIds.includes(technique.id);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) {
          if (selectedQuincyTechniqueIds.length >= BLEACH_WTM_QUINCY_TECHNIQUE_LIMIT) {
            checkbox.checked = false;
            return;
          }
          selectedQuincyTechniqueIds = [...selectedQuincyTechniqueIds, technique.id];
        } else {
          selectedQuincyTechniqueIds = selectedQuincyTechniqueIds.filter((id) => id !== technique.id);
        }
        sync();
      });
      const copy = el('span', 'bleach-wtm-quincy-technique-copy');
      copy.append(el('span', 'bleach-wtm-quincy-technique-name', technique.name));
      const effectLabel = bleachWtmQuincyEffectLabel(technique.mechanicId);
      if (effectLabel) copy.append(el('small', 'bleach-wtm-quincy-effect', effectLabel));
      label.title = effectLabel ? `${technique.name} — ${effectLabel}` : technique.name;
      label.append(checkbox, copy);
      quincyList.append(label);
    }
    if (!quincyTechniques.length) {
      quincyList.append(el('span', 'panel-note', 'На листе нет зарегистрированных приёмов Квинси.'));
    }
    quincyField.append(quincyList);
    quincyField.hidden = !bleachWtmHasQuincyCombatStyle(data.abilities);
    popover.append(quincyField);

    const base = el('div', 'bleach-wtm-roll-popover-base');
    popover.append(base);

    const modifierInput = el('input', 'bleach-wtm-roll-popover-modifier');
    modifierInput.type = 'number';
    modifierInput.min = String(-BLEACH_DICE_MODIFIER_LIMIT);
    modifierInput.max = String(BLEACH_DICE_MODIFIER_LIMIT);
    modifierInput.step = '1';
    modifierInput.value = String(componentRollModifier);
    modifierInput.setAttribute('aria-label', 'Модификатор количества кубиков');
    popover.append(labeled('Модификатор кубиков', modifierInput, 'bleach-wtm-field bleach-wtm-roll-popover-field'));

    const attackDamageInput = el('input', 'bleach-wtm-roll-popover-modifier');
    attackDamageInput.type = 'number';
    attackDamageInput.min = String(BLEACH_WTM_LIMITS.modifierMin);
    attackDamageInput.max = String(BLEACH_WTM_LIMITS.modifierMax);
    attackDamageInput.step = '1';
    attackDamageInput.value = String(componentAttackDamageModifier);
    attackDamageInput.setAttribute('aria-label', 'Модификатор урона оружия');
    const attackDamageField = labeled(
      'Модификатор урона оружия',
      attackDamageInput,
      'bleach-wtm-field bleach-wtm-roll-popover-field',
    );
    attackDamageField.hidden = true;
    const attackDamagePreview = el('div', 'bleach-wtm-roll-popover-damage');
    attackDamagePreview.hidden = true;
    popover.append(attackDamageField, attackDamagePreview);

    const optionAvailability = bleachWtmRollOptionAvailability(data.abilities);
    const hasHado = optionAvailability.hado;
    const presetHado = preset?.options.hadoEnabled === true;
    if (!hasHado && !presetMode) {
      componentHadoEnabled = false;
      componentHadoDamage = 0;
    }
    const hadoCheckbox = el('input');
    hadoCheckbox.type = 'checkbox';
    hadoCheckbox.checked = presetMode ? presetHado : componentHadoEnabled;
    hadoCheckbox.disabled = presetMode;
    const hadoRow = el('label', 'bleach-wtm-hado-toggle');
    hadoRow.append(el('span', '', 'Хадо'), hadoCheckbox);
    hadoRow.hidden = !hasHado;
    const hadoInput = el('input', 'bleach-wtm-roll-popover-modifier');
    hadoInput.type = 'number';
    hadoInput.min = String(BLEACH_WTM_LIMITS.modifierMin);
    hadoInput.max = String(BLEACH_WTM_LIMITS.modifierMax);
    hadoInput.step = '1';
    hadoInput.value = String(componentHadoDamage);
    hadoInput.setAttribute('aria-label', 'Урон Хадо');
    const hadoField = labeled('Урон Хадо', hadoInput, 'bleach-wtm-field bleach-wtm-roll-popover-field');
    hadoField.hidden = true;
    popover.append(hadoRow, hadoField);

    const hasHeiligBogen = optionAvailability.heiligPfeil;
    const heiligInput = el('input', 'bleach-wtm-roll-popover-modifier');
    heiligInput.type = 'number';
    heiligInput.min = '0';
    heiligInput.step = '1';
    heiligInput.value = String(componentHeiligPfeil);
    heiligInput.setAttribute('aria-label', 'Дополнительный урон Heilig Pfeil');
    const heiligField = labeled('Heilig Pfeil', heiligInput, 'bleach-wtm-field bleach-wtm-roll-popover-field');
    heiligField.hidden = true;
    popover.append(heiligField);

    const reiryokuValue = el('strong', 'bleach-wtm-roll-popover-reiryoku-value');
    const reiryokuHint = el('span', 'bleach-wtm-roll-popover-hint');
    const reiryoku = el('div', 'bleach-wtm-roll-popover-reiryoku');
    reiryoku.append(
      el('span', 'bleach-wtm-roll-popover-label', 'Рейреку'),
      reiryokuValue,
      reiryokuHint,
    );
    popover.append(reiryoku);

    const total = el('div', 'bleach-wtm-roll-popover-total');
    const error = el('p', 'bleach-wtm-roll-popover-error');
    error.hidden = true;
    popover.append(total, error);

    const actions = el('div', 'bleach-wtm-roll-popover-actions');
    const clearButton = el('button', 'secondary bleach-wtm-roll-popover-clear', 'Снять выбор');
    clearButton.type = 'button';
    clearButton.hidden = presetMode;
    const submit = el('button', 'bleach-wtm-roll-popover-submit', 'Бросить d10');
    submit.type = 'button';
    actions.append(clearButton, submit);
    popover.append(actions);

    let submitting = false;
    let closed = false;

    const readModifier = (): { ok: true; value: number } | { ok: false; error: string } => {
      const raw = modifierInput.value.trim();
      if (!/^[+-]?\d+$/.test(raw)) {
        return { ok: false, error: 'Модификатор должен быть целым числом.' };
      }
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed)) {
        return { ok: false, error: 'Модификатор должен быть целым числом.' };
      }
      if (Math.abs(parsed) > BLEACH_DICE_MODIFIER_LIMIT) {
        return { ok: false, error: `Модификатор должен быть в пределах ±${BLEACH_DICE_MODIFIER_LIMIT}.` };
      }
      return { ok: true, value: parsed };
    };

    const readAttackDamageModifier = (): { ok: true; value: number } | { ok: false; error: string } => {
      const raw = attackDamageInput.value.trim();
      // An empty field means no temporary weapon-damage adjustment.
      if (!raw) return { ok: true, value: 0 };
      if (!/^[+-]?\d+$/.test(raw)) {
        return { ok: false, error: 'Модификатор урона оружия должен быть целым числом.' };
      }
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed)) {
        return { ok: false, error: 'Модификатор урона оружия должен быть целым числом.' };
      }
      if (parsed < BLEACH_WTM_LIMITS.modifierMin || parsed > BLEACH_WTM_LIMITS.modifierMax) {
        return {
          ok: false,
          error: `Модификатор урона оружия должен быть в пределах от ${BLEACH_WTM_LIMITS.modifierMin} до ${BLEACH_WTM_LIMITS.modifierMax}.`,
        };
      }
      return { ok: true, value: parsed };
    };

    const readHadoDamage = (): { ok: true; value: number } | { ok: false; error: string } => {
      const raw = hadoInput.value.trim();
      if (!raw) return { ok: false, error: 'Укажите урон Хадо.' };
      if (!/^[+-]?\d+$/.test(raw)) return { ok: false, error: 'Урон Хадо должен быть целым числом.' };
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed) || parsed < BLEACH_WTM_LIMITS.modifierMin || parsed > BLEACH_WTM_LIMITS.modifierMax) {
        return { ok: false, error: `Урон Хадо должен быть в пределах от ${BLEACH_WTM_LIMITS.modifierMin} до ${BLEACH_WTM_LIMITS.modifierMax}.` };
      }
      return { ok: true, value: parsed };
    };

    const readHeiligPfeil = (): { ok: true; value: number } | { ok: false; error: string } => {
      const raw = heiligInput.value.trim();
      if (!raw) return { ok: true, value: 0 };
      if (!/^\d+$/.test(raw)) return { ok: false, error: 'Heilig Pfeil должен быть неотрицательным целым числом.' };
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed)) return { ok: false, error: 'Некорректное значение Heilig Pfeil.' };
      const limit = Math.min(data.skills.reiatsuControl, data.resources.reiatsu);
      if (parsed > limit) {
        return {
          ok: false,
          error: parsed > data.skills.reiatsuControl
            ? `Heilig Pfeil не может превышать Контроль Реяцу (${data.skills.reiatsuControl}).`
            : `Недостаточно Реяцу. Максимум для расхода: ${limit}.`,
        };
      }
      return { ok: true, value: parsed };
    };

    const sync = (): void => {
      check = validateBleachRollSelection(selection, data);
      clearButton.disabled = selection.length === 0;
      checkButton.classList.toggle('is-active', rollType === 'check');
      checkButton.setAttribute('aria-pressed', String(rollType === 'check'));
      attackButton.classList.toggle('is-active', rollType === 'attack');
      attackButton.setAttribute('aria-pressed', String(rollType === 'attack'));
      const attackMode = rollType === 'attack';
      quincyField.hidden = !attackMode || !bleachWtmHasQuincyCombatStyle(data.abilities);
      attackDamageField.hidden = !attackMode;
      attackDamagePreview.hidden = !attackMode;
      hadoRow.hidden = !attackMode || !hasHado;
      hadoField.hidden = !attackMode || !hasHado || !hadoCheckbox.checked;
      heiligField.hidden = !attackMode || !hasHeiligBogen;
      reiryokuValue.textContent = String(data.reiryokuLevel);
      reiryokuHint.textContent = `Доступно бонусных единиц: ${data.reiryokuLevel}`;
      if (presetMode && attackMode && presetHado && !hasHado) {
        total.textContent = 'Хадо недоступно';
        error.textContent = 'Способность «Применение Хадо» отсутствует на листе. Отключите Хадо в пресете.';
        error.hidden = false;
        submit.textContent = 'Бросить d10';
        submit.disabled = true;
        return;
      }
      if (!check.ok) {
        comboValue.textContent = 'Комбинация не выбрана';
        base.hidden = true;
        total.textContent = 'Бросок недоступен';
        error.textContent = check.error ?? 'Выберите корректную комбинацию показателей.';
        error.hidden = false;
        submit.textContent = 'Бросить d10';
        submit.disabled = true;
        return;
      }
      const first = check.components[0]!;
      const second = check.components[1]!;
      comboValue.textContent = `${first.label} ${first.value} + ${second.label} ${second.value}`;
      base.hidden = false;
      base.textContent = `${first.value} + ${second.value} = ${check.baseDiceCount}d10`;

      if (attackMode) {
        if (hasHeiligBogen) {
          const heilig = readHeiligPfeil();
          if (!heilig.ok) {
            attackDamagePreview.textContent = heilig.error;
            attackDamagePreview.classList.add('is-error');
            total.textContent = `База: ${check.baseDiceCount}d10`;
            error.textContent = heilig.error;
            error.hidden = false;
            submit.disabled = true;
            return;
          }
          componentHeiligPfeil = heilig.value;
        }
        if (hasHado && hadoCheckbox.checked) {
          const hado = readHadoDamage();
          if (!hado.ok) {
            attackDamagePreview.textContent = hado.error;
            attackDamagePreview.classList.add('is-error');
            total.textContent = `База: ${check.baseDiceCount}d10`;
            error.textContent = hado.error;
            error.hidden = false;
            submit.disabled = true;
            return;
          }
          if (!presetMode) {
            componentHadoEnabled = true;
            componentHadoDamage = hado.value;
          }
          attackDamagePreview.classList.remove('is-error');
          attackDamagePreview.textContent = `Хадо заменяет базовый урон оружия: ${hado.value}${componentHeiligPfeil ? ` + Heilig Pfeil ${componentHeiligPfeil}` : ''} + мод. оружия ${data.weaponDamageModifier} = ${hado.value + componentHeiligPfeil + data.weaponDamageModifier}`;
        } else {
          if (!presetMode) componentHadoEnabled = false;
        if (hasHeiligBogen) {
          const attackDamage = readAttackDamageModifier();
          if (!attackDamage.ok) {
            attackDamagePreview.textContent = attackDamage.error;
            attackDamagePreview.classList.add('is-error');
            total.textContent = `База: ${check.baseDiceCount}d10`;
            error.textContent = attackDamage.error;
            error.hidden = false;
            submit.disabled = true;
            return;
          }
          componentAttackDamageModifier = attackDamage.value;
          attackDamagePreview.classList.remove('is-error');
          attackDamagePreview.textContent = `Heilig Bogen 0 + Heilig Pfeil ${componentHeiligPfeil} + мод. оружия ${data.weaponDamageModifier}${attackDamage.value ? ` + мод. атаки ${attackDamage.value}` : ''} = ${componentHeiligPfeil + data.weaponDamageModifier + attackDamage.value}`;
        } else {
        const attackDamage = readAttackDamageModifier();
        if (!attackDamage.ok) {
          attackDamagePreview.textContent = attackDamage.error;
          attackDamagePreview.classList.add('is-error');
          total.textContent = `База: ${check.baseDiceCount}d10`;
          error.textContent = attackDamage.error;
          error.hidden = false;
          submit.disabled = true;
          return;
        }
        componentAttackDamageModifier = attackDamage.value;
        const derived = calculateBleachWtmDerived(data);
        attackDamagePreview.classList.remove('is-error');
        const parts = [
          `Сила ${data.attributes.strength}`,
          `мод. Силы ${data.modifiers.strength}`,
          `оружие ${data.weaponDamageModifier}`,
        ];
        if (derived.weaponDamageBonus) {
          parts.push(`${derived.weaponProfileName ? 'Рука' : 'способность'} ${derived.weaponDamageBonus}`);
        }
        parts.push(`атака ${attackDamage.value}`);
        attackDamagePreview.textContent = `${parts.join(' + ')} = ${derived.weaponDamage + attackDamage.value}`;
        }
        }
      }

      const modifier = readModifier();
      if (!modifier.ok) {
        total.textContent = `База: ${check.baseDiceCount}d10`;
        error.textContent = modifier.error;
        error.hidden = false;
        submit.disabled = true;
        return;
      }
      componentRollModifier = modifier.value;
      const countCheck = computeBleachDiceCount(check.baseDiceCount, modifier.value);
      if (!countCheck.ok) {
        total.textContent = `База: ${check.baseDiceCount}d10`;
        error.textContent = countCheck.error;
        error.hidden = false;
        submit.disabled = true;
        return;
      }
      total.textContent = `Итог: ${countCheck.diceCount}d10`;
      error.hidden = true;
      submit.textContent = submitting ? 'Бросок…' : `Бросить ${countCheck.diceCount}d10`;
      submit.disabled = submitting || !options.canRoll;
    };

    checkButton.addEventListener('click', () => {
      rollType = 'check';
      sync();
    });
    attackButton.addEventListener('click', () => {
      rollType = 'attack';
      sync();
    });
    modifierInput.addEventListener('input', sync);
    attackDamageInput.addEventListener('input', sync);
    hadoCheckbox.addEventListener('change', () => {
      if (presetMode) return;
      componentHadoEnabled = hadoCheckbox.checked;
      sync();
    });
    hadoInput.addEventListener('input', sync);
    heiligInput.addEventListener('input', sync);
    clearButton.addEventListener('click', () => {
      selection = [];
      selectedComponents = [];
      componentRollModifier = 0;
      componentAttackDamageModifier = 0;
      componentHadoEnabled = false;
      componentHadoDamage = 0;
      componentHeiligPfeil = 0;
      attackDamageInput.value = '0';
      heiligInput.value = '0';
      selectionNotice = '';
      rerender();
    });
    submit.addEventListener('click', () => {
      if (submitting || !currentSheet) return;
      check = validateBleachRollSelection(selection, data);
      if (!check.ok) {
        sync();
        return;
      }
      const modifier = readModifier();
      if (!modifier.ok) {
        error.textContent = modifier.error;
        error.hidden = false;
        return;
      }
      const countCheck = computeBleachDiceCount(check.baseDiceCount, modifier.value);
      if (!countCheck.ok) {
        error.textContent = countCheck.error;
        error.hidden = false;
        return;
      }
      let attackDamage = 0;
      let hadoEnabled = false;
      let hadoDamage = 0;
      let heiligPfeil = 0;
      if (rollType === 'attack') {
        const attackDamageCheck = readAttackDamageModifier();
        if (!attackDamageCheck.ok) {
          error.textContent = attackDamageCheck.error;
          error.hidden = false;
          return;
        }
        attackDamage = attackDamageCheck.value;
        if (!presetMode) componentAttackDamageModifier = attackDamage;
        hadoEnabled = presetMode ? presetHado : hasHado && hadoCheckbox.checked;
        if (hadoEnabled) {
          const hadoCheck = readHadoDamage();
          if (!hadoCheck.ok) {
            error.textContent = hadoCheck.error;
            error.hidden = false;
            return;
          }
          hadoDamage = hadoCheck.value;
        }
        if (hasHeiligBogen) {
          const heiligCheck = readHeiligPfeil();
          if (!heiligCheck.ok) {
            error.textContent = heiligCheck.error;
            error.hidden = false;
            return;
          }
          heiligPfeil = heiligCheck.value;
          if (!presetMode) componentHeiligPfeil = heiligPfeil;
        }
      }
      const sheetId = currentSheet.id;
      if (!presetMode) componentRollModifier = modifier.value;
      submitting = true;
      submit.disabled = true;
      submit.textContent = 'Бросок…';
      const command: Record<string, unknown> = presetMode
        ? {
            sheetId,
            presetId: preset!.id,
            diceModifier: modifier.value,
            tokenId: resolveOpenSheetToken(sheetId)?.id,
          }
        : {
            sheetId,
            mode: 'components',
            selection: [...selection],
            diceModifier: modifier.value,
            rollType,
            tokenId: resolveOpenSheetToken(sheetId)?.id,
          };
      if (rollType === 'attack') {
        command.quincyTechniqueIds = selectedQuincyTechniqueIds;
        command.attackDamageModifier = attackDamage;
        if (!presetMode) command.hadoEnabled = hadoEnabled;
        if (hadoEnabled) command.hadoDamage = hadoDamage;
        if (hasHeiligBogen) command.heiligPfeil = heiligPfeil;
      }
      void services().command('dice:bleach', command).then((ok) => {
        if (closed) return;
        submitting = false;
        sync();
        if (!ok) {
          error.textContent = 'Не удалось выполнить бросок. Попробуйте ещё раз.';
          error.hidden = false;
        }
      });
    });

    sync();
    overlay.append(popover);

    const margin = 8;
    const clamp = (value: number, min: number, max: number): number =>
      Math.min(Math.max(value, min), Math.max(min, max));

    const place = (preferred?: { left: number; top: number }): void => {
      const width = popover.offsetWidth;
      const height = popover.offsetHeight;
      const anchorRect = anchor.getBoundingClientRect();
      let left = preferred?.left ?? anchorRect.right - width;
      let top = preferred?.top ?? anchorRect.bottom + 6;
      if (!preferred && top + height > window.innerHeight - margin) {
        top = anchorRect.top - height - 6;
      }
      left = clamp(left, margin, window.innerWidth - width - margin);
      top = clamp(top, margin, window.innerHeight - height - margin);
      popover.style.left = `${Math.round(left)}px`;
      popover.style.top = `${Math.round(top)}px`;
      componentRollPosition = { left, top };
    };

    let drag: { pointerId: number; startX: number; startY: number; left: number; top: number } | undefined;
    const onDragMove = (event: PointerEvent): void => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      event.preventDefault();
      place({
        left: drag.left + event.clientX - drag.startX,
        top: drag.top + event.clientY - drag.startY,
      });
    };
    const onDragEnd = (event: PointerEvent): void => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      drag = undefined;
      popover.classList.remove('is-dragging');
      document.body.classList.remove('bleach-wtm-roll-dragging');
    };
    const onHeadPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0) return;
      const target = event.target;
      if (target instanceof Element && target.closest('button, input, select, textarea, a')) return;
      event.preventDefault();
      const rect = popover.getBoundingClientRect();
      drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        left: rect.left,
        top: rect.top,
      };
      popover.classList.add('is-dragging');
      document.body.classList.add('bleach-wtm-roll-dragging');
    };
    head.addEventListener('pointerdown', onHeadPointerDown);

    const onResize = (): void => place(componentRollPosition);
    window.addEventListener('resize', onResize);
    window.addEventListener('pointermove', onDragMove);
    window.addEventListener('pointerup', onDragEnd);
    window.addEventListener('pointercancel', onDragEnd);

    const focusTrigger = (): void => {
      context?.elements.sheet
        .querySelector<HTMLElement>('[data-bleach-roll-trigger]')
        ?.focus({ preventScroll: true });
    };
    closeButton.addEventListener('click', () => {
      closeComponentRollPopover();
      focusTrigger();
    });

    document.body.append(overlay);
    place(componentRollPosition);

    componentRollController = {
      update(nextData, nextOptions) {
        data = nextData;
        options = nextOptions;
        if (document.activeElement !== modifierInput) {
          modifierInput.value = String(componentRollModifier);
        }
        sync();
      },
      setSelection(nextSelection) {
        selection = nextSelection.map((entry) => ({ ...entry }));
        sync();
      },
      close() {
        if (closed) return;
        closed = true;
        head.removeEventListener('pointerdown', onHeadPointerDown);
        window.removeEventListener('resize', onResize);
        window.removeEventListener('pointermove', onDragMove);
        window.removeEventListener('pointerup', onDragEnd);
        window.removeEventListener('pointercancel', onDragEnd);
        document.body.classList.remove('bleach-wtm-roll-dragging');
        context?.elements.sheet
          .querySelector('[data-bleach-roll-trigger]')
          ?.setAttribute('aria-expanded', 'false');
        overlay.remove();
        componentRollController = undefined;
      },
    };

    modifierInput.focus();
    modifierInput.select();
  }

  function renderResourceTracker(options: {
    title: string;
    current: number;
    max: number;
    min: number;
    step: number;
    onStepChange: (step: number) => void;
    onCommitValue: (nextValue: number) => void;
    onRestore: (maxValue: number) => void;
    canEdit: boolean;
    subtitle: string;
    className: string;
    fieldKey: string;
  }): HTMLElement {
    const card = el('section', `bleach-wtm-tracker ${options.className}`);
    const top = el('div', 'bleach-wtm-tracker-top');
    top.append(el('span', 'bleach-wtm-tracker-label', options.title));
    const ratio = el('strong', 'bleach-wtm-tracker-ratio', `${options.current} / ${options.max}`);
    if (options.current < 0) ratio.classList.add('is-negative');
    top.append(ratio);
    if (options.canEdit) {
      const restore = el('button', 'secondary bleach-wtm-tracker-restore', '↺');
      restore.type = 'button';
      restore.title = `Восстановить: ${options.title}`;
      restore.setAttribute('aria-label', `Восстановить ${options.title.toLowerCase()} до максимума`);
      restore.addEventListener('click', () => options.onRestore(options.max));
      top.append(restore);
    }
    card.append(top);

    if (options.subtitle) {
      card.append(el('div', 'bleach-wtm-tracker-sub', options.subtitle));
    }

    if (options.canEdit) {
      const controls = el('div', 'bleach-wtm-tracker-controls');
      const dec = el('button', 'secondary bleach-wtm-step-btn', '−');
      dec.type = 'button';
      dec.title = `Уменьшить на ${options.step}`;
      dec.addEventListener('click', () => {
        const next = Math.max(options.min, Math.min(options.max, options.current - options.step));
        options.onCommitValue(next);
      });

      const direct = el('input', 'bleach-wtm-resource-input');
      direct.type = 'number';
      direct.dataset.bleachField = options.fieldKey;
      direct.min = String(options.min);
      direct.max = String(options.max);
      direct.value = String(options.current);
      direct.setAttribute('aria-label', `${options.title}: текущее значение`);
      direct.addEventListener('change', () => {
        const parsed = Number.parseInt(direct.value, 10);
        if (!Number.isSafeInteger(parsed)) {
          direct.value = String(options.current);
          return;
        }
        options.onCommitValue(Math.max(options.min, Math.min(options.max, parsed)));
      });

      const inc = el('button', 'secondary bleach-wtm-step-btn', '+');
      inc.type = 'button';
      inc.title = `Увеличить на ${options.step}`;
      inc.addEventListener('click', () => {
        const next = Math.max(options.min, Math.min(options.max, options.current + options.step));
        options.onCommitValue(next);
      });
      controls.append(dec, direct, inc);
      card.append(controls);

      const stepRow = el('div', 'bleach-wtm-step-row');
      stepRow.append(el('span', 'bleach-wtm-step-caption', 'Шаг:'));
      for (const preset of PRESET_STEPS) {
        const btn = el('button', `bleach-wtm-step-preset${options.step === preset ? ' is-active' : ''}`, String(preset));
        btn.type = 'button';
        btn.addEventListener('click', () => {
          options.onStepChange(preset);
          rerender();
        });
        stepRow.append(btn);
      }
      const customStep = el('input', 'bleach-wtm-step-custom');
      customStep.type = 'number';
      customStep.dataset.bleachField = `step:${options.className}`;
      customStep.min = '1';
      customStep.max = '10000';
      customStep.value = String(options.step);
      customStep.title = 'Произвольный шаг изменения';
      customStep.setAttribute('aria-label', `Шаг изменения: ${options.title}`);
      customStep.addEventListener('change', () => {
        const parsed = Number.parseInt(customStep.value, 10);
        if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 10_000) {
          options.onStepChange(parsed);
        }
        rerender();
      });
      stepRow.append(customStep);
      card.append(stepRow);
    }

    return card;
  }

  function renderGintoEffect(
    data: BleachWtmV4SheetData,
    options: SystemSheetRenderOptions,
  ): HTMLElement {
    const row = el('div', 'bleach-wtm-revancha-effect');
    const label = el('div', 'bleach-wtm-revancha-label');
    label.append(el('strong', 'bleach-wtm-revancha-title', 'Гинто'), el('span', 'bleach-wtm-revancha-note', 'Ручной счётчик'));
    row.append(label);
    row.append(el('span', 'bleach-wtm-revancha-ratio', String(data.resources.ginto)));
    if (!options.canEdit) return row;
    const commit = (value: number): void => {
      const next = Math.max(0, value);
      void sendOptimisticSheetCommand('sheet:bleach:resource:set', { ginto: next }, (draft) => {
        draft.resources.ginto = next;
      });
    };
    const controls = el('div', 'bleach-wtm-revancha-controls');
    const dec = el('button', 'secondary bleach-wtm-revancha-step-btn', '−');
    dec.addEventListener('click', () => commit(data.resources.ginto - 1));
    const direct = el('input', 'bleach-wtm-revancha-input');
    direct.type = 'number';
    direct.min = '0';
    direct.value = String(data.resources.ginto);
    direct.setAttribute('aria-label', 'Гинто: текущее значение');
    direct.addEventListener('change', () => {
      const parsed = Number.parseInt(direct.value, 10);
      commit(Number.isSafeInteger(parsed) ? parsed : data.resources.ginto);
    });
    const inc = el('button', 'secondary bleach-wtm-revancha-step-btn', '+');
    inc.addEventListener('click', () => commit(data.resources.ginto + 1));
    controls.append(dec, direct, inc);
    row.append(controls);
    return row;
  }

  function renderDragonScalesEffect(
    data: BleachWtmV4SheetData,
    options: SystemSheetRenderOptions,
  ): HTMLElement {
    const row = el('div', 'bleach-wtm-revancha-effect');
    const label = el('div', 'bleach-wtm-revancha-label');
    label.append(el('strong', 'bleach-wtm-revancha-title', 'Чешуйки дракона'), el('span', 'bleach-wtm-revancha-note', 'Ручной счётчик'));
    row.append(label);
    row.append(el('span', 'bleach-wtm-revancha-ratio', String(data.resources.dragonScales)));
    if (!options.canEdit) return row;

    const commit = (value: number): void => {
      const next = Math.max(0, value);
      void sendOptimisticSheetCommand('sheet:bleach:resource:set', { dragonScales: next }, (draft) => {
        draft.resources.dragonScales = next;
      });
    };
    const controls = el('div', 'bleach-wtm-revancha-controls');
    const dec = el('button', 'secondary bleach-wtm-revancha-step-btn', '−');
    dec.addEventListener('click', () => commit(data.resources.dragonScales - 1));
    const direct = el('input', 'bleach-wtm-revancha-input');
    direct.type = 'number';
    direct.min = '0';
    direct.value = String(data.resources.dragonScales);
    direct.setAttribute('aria-label', 'Чешуйки дракона: текущее значение');
    direct.addEventListener('change', () => {
      const parsed = Number.parseInt(direct.value, 10);
      commit(Number.isSafeInteger(parsed) ? parsed : data.resources.dragonScales);
    });
    const inc = el('button', 'secondary bleach-wtm-revancha-step-btn', '+');
    inc.addEventListener('click', () => commit(data.resources.dragonScales + 1));
    controls.append(dec, direct, inc);
    row.append(controls);
    return row;
  }

  function renderAwakeningsEffect(
    data: BleachWtmV4SheetData,
    options: SystemSheetRenderOptions,
  ): HTMLElement {
    const group = el('div', 'bleach-wtm-awakenings');
    group.append(el('strong', 'bleach-wtm-awakenings-title', 'Пробуждение'));
    const row = el('div', 'bleach-wtm-awakenings-row');
    const items = [
      {
        mechanicId: BLEACH_WTM_MECHANIC_IDS.inoueFirstTransformation,
        field: 'firstTransformation',
        label: 'Первая трансформация',
        active: data.resources.firstTransformation,
      },
      {
        mechanicId: BLEACH_WTM_MECHANIC_IDS.inoueSecondTransformation,
        field: 'secondTransformation',
        label: 'Вторая трансформация',
        active: data.resources.secondTransformation,
      },
    ] as const;
    for (const item of items) {
      if (!bleachWtmHasMechanic(data.abilities, item.mechanicId)) continue;
      const label = el('label', 'bleach-wtm-awakening-toggle');
      const input = el('input');
      input.type = 'checkbox';
      input.checked = item.active;
      input.disabled = !options.canEdit;
      input.setAttribute('aria-label', item.label);
      input.title = item.label;
      label.title = item.label;
      input.addEventListener('change', () => {
        const checked = input.checked;
        void sendOptimisticSheetCommand('sheet:bleach:resource:set', { [item.field]: checked }, (draft) => {
          draft.resources[item.field] = checked;
        });
      });
      label.append(input);
      row.append(label);
    }
    group.append(row);
    return group;
  }

  function renderComboEffect(
    data: BleachWtmV4SheetData,
    options: SystemSheetRenderOptions,
  ): HTMLElement {
    const row = el('div', 'bleach-wtm-revancha-effect');
    const label = el('div', 'bleach-wtm-revancha-label');
    label.append(el('strong', 'bleach-wtm-revancha-title', 'КОМБО'), el('span', 'bleach-wtm-revancha-note', 'Ручной счётчик'));
    row.append(label);
    row.append(el('span', 'bleach-wtm-revancha-ratio', `${data.resources.combo} / 4`));
    if (!options.canEdit) return row;

    const commit = (value: number): void => {
      const next = Math.max(0, Math.min(4, value));
      void sendOptimisticSheetCommand('sheet:bleach:resource:set', { combo: next }, (draft) => {
        draft.resources.combo = next;
      });
    };
    const controls = el('div', 'bleach-wtm-revancha-controls');
    const dec = el('button', 'secondary bleach-wtm-revancha-step-btn', '−');
    dec.addEventListener('click', () => commit(data.resources.combo - 1));
    const direct = el('input', 'bleach-wtm-revancha-input');
    direct.type = 'number';
    direct.min = '0';
    direct.max = '4';
    direct.value = String(data.resources.combo);
    direct.setAttribute('aria-label', 'Комбо: текущее значение');
    direct.addEventListener('change', () => {
      const parsed = Number.parseInt(direct.value, 10);
      commit(Number.isSafeInteger(parsed) ? parsed : data.resources.combo);
    });
    const inc = el('button', 'secondary bleach-wtm-revancha-step-btn', '+');
    inc.addEventListener('click', () => commit(data.resources.combo + 1));
    controls.append(dec, direct, inc);
    row.append(controls);
    return row;
  }

  function renderRevanchaEffect(
    data: BleachWtmV4SheetData,
    derived: ReturnType<typeof calculateBleachWtmDerived>,
    options: SystemSheetRenderOptions,
  ): HTMLElement {
    const row = el('div', 'bleach-wtm-revancha-effect');
    const label = el('div', 'bleach-wtm-revancha-label');
    const note = el('span', 'bleach-wtm-revancha-note', 'Заряды блока');
    note.title = 'Заряды, поглощённые блоком. Максимум равен текущей Реяцу; сбрасывается в начале боя.';
    label.append(el('strong', 'bleach-wtm-revancha-title', 'REVANCHA'), note);
    row.append(label);

    const ratio = el('span', 'bleach-wtm-revancha-ratio', `${data.resources.revancha} / ${derived.maxReiatsu}`);
    if (data.resources.revancha < 0) ratio.classList.add('is-negative');
    row.append(ratio);

    if (!options.canEdit) return row;

    const commit = (value: number): void => {
      const next = Math.max(0, Math.min(derived.maxReiatsu, value));
      void sendOptimisticSheetCommand('sheet:bleach:resource:set', { revancha: next }, (draft) => {
        draft.resources.revancha = next;
      });
    };

    const controls = el('div', 'bleach-wtm-revancha-controls');
    const dec = el('button', 'secondary bleach-wtm-revancha-step-btn', '−');
    dec.type = 'button';
    dec.title = `Уменьшить на ${revanchaStep}`;
    dec.addEventListener('click', () => commit(data.resources.revancha - revanchaStep));

    const direct = el('input', 'bleach-wtm-revancha-input');
    direct.type = 'number';
    direct.dataset.bleachField = 'resource:revancha';
    direct.min = '0';
    direct.max = String(derived.maxReiatsu);
    direct.value = String(data.resources.revancha);
    direct.setAttribute('aria-label', 'Revancha: текущее значение');
    direct.addEventListener('change', () => {
      const parsed = Number.parseInt(direct.value, 10);
      if (!Number.isSafeInteger(parsed)) {
        direct.value = String(data.resources.revancha);
        return;
      }
      commit(parsed);
    });

    const inc = el('button', 'secondary bleach-wtm-revancha-step-btn', '+');
    inc.type = 'button';
    inc.title = `Увеличить на ${revanchaStep}`;
    inc.addEventListener('click', () => commit(data.resources.revancha + revanchaStep));
    controls.append(dec, direct, inc);
    row.append(controls);

    const stepRow = el('div', 'bleach-wtm-revancha-step');
    stepRow.append(el('span', 'bleach-wtm-revancha-step-caption', 'Шаг'));
    for (const preset of PRESET_STEPS) {
      const btn = el('button', `bleach-wtm-step-preset${revanchaStep === preset ? ' is-active' : ''}`, String(preset));
      btn.type = 'button';
      btn.addEventListener('click', () => {
        revanchaStep = preset;
        rerender();
      });
      stepRow.append(btn);
    }
    const customStep = el('input', 'bleach-wtm-step-custom');
    customStep.type = 'number';
    customStep.dataset.bleachField = 'step:revancha';
    customStep.min = '1';
    customStep.max = '10000';
    customStep.value = String(revanchaStep);
    customStep.title = 'Произвольный шаг изменения Revancha';
    customStep.setAttribute('aria-label', 'Шаг изменения Revancha');
    customStep.addEventListener('change', () => {
      const parsed = Number.parseInt(customStep.value, 10);
      if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 10_000) {
        revanchaStep = parsed;
      }
      rerender();
    });
    stepRow.append(customStep);
    row.append(stepRow);

    return row;
  }

  function renderTrackers(data: BleachWtmV4SheetData, options: SystemSheetRenderOptions): HTMLElement {
    const derived = calculateBleachWtmDerived(data);
    const grid = el('div', 'bleach-wtm-trackers');

    grid.append(renderResourceTracker({
      title: 'Здоровье',
      current: data.resources.hp,
      max: derived.maxHp,
      min: 0,
      step: hpStep,
      onStepChange: (next) => { hpStep = next; },
      onCommitValue: (value) => {
        void sendOptimisticSheetCommand('sheet:bleach:resource:set', { hp: value }, (draft) => {
          draft.resources.hp = value;
        });
      },
      onRestore: (value) => {
        void sendOptimisticSheetCommand('sheet:bleach:resource:set', { hp: value }, (draft) => {
          draft.resources.hp = value;
        });
      },
      canEdit: options.canEdit,
      subtitle: derived.hpDamage > 0 ? `Получено урона: ${derived.hpDamage}` : 'Без урона',
      className: 'is-hp',
      fieldKey: 'resource:hp',
    }));

    grid.append(renderResourceTracker({
      title: 'Реяцу',
      current: data.resources.reiatsu,
      max: derived.maxReiatsu,
      min: BLEACH_WTM_LIMITS.resourceMin,
      step: reiatsuStep,
      onStepChange: (next) => { reiatsuStep = next; },
      onCommitValue: (value) => {
        void sendOptimisticSheetCommand('sheet:bleach:resource:set', { reiatsu: value }, (draft) => {
          draft.resources.reiatsu = value;
        });
      },
      onRestore: (value) => {
        void sendOptimisticSheetCommand('sheet:bleach:resource:set', { reiatsu: value }, (draft) => {
          draft.resources.reiatsu = value;
        });
      },
      canEdit: options.canEdit,
      subtitle: derived.reiatsuSpent > 0
        ? `Потрачено: ${derived.reiatsuSpent}${data.resources.reiatsu < 0 ? ' (ушла в минус)' : ''}`
        : 'Полный запас',
      className: 'is-reiatsu',
      fieldKey: 'resource:reiatsu',
    }));

    const reiryokuCard = el('section', 'bleach-wtm-stat-card is-reiryoku');
    reiryokuCard.append(el('span', 'bleach-wtm-stat-label', 'Уровень Рейреку'));
    if (options.editing) {
      const input = el('input', 'bleach-wtm-stat-input');
      input.type = 'number';
      input.dataset.bleachField = 'level:reiryoku';
      input.min = '0';
      input.max = String(BLEACH_WTM_LIMITS.statMax);
      input.value = String(data.reiryokuLevel);
      input.setAttribute('aria-label', 'Уровень Рейреку');
      input.addEventListener('change', () => {
        const parsed = Number.parseInt(input.value, 10);
        if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > BLEACH_WTM_LIMITS.statMax) {
          input.value = String(data.reiryokuLevel);
          return;
        }
        void sendOptimisticSheetCommand('sheet:bleach:stats:update', { reiryokuLevel: parsed }, (draft) => {
          draft.reiryokuLevel = parsed;
        });
      });
      reiryokuCard.append(input);
    } else {
      reiryokuCard.append(el('strong', 'bleach-wtm-stat-value', String(data.reiryokuLevel)));
    }
    reiryokuCard.append(el('span', 'bleach-wtm-stat-hint', 'Бонусные единицы в бросках'));

    const speedCard = el('section', 'bleach-wtm-stat-card is-speed');
    speedCard.append(
      el('span', 'bleach-wtm-stat-label', 'Скорость'),
      el('strong', 'bleach-wtm-stat-value', String(derived.speed)),
    );
    // A restricted NPC projection does not carry attributes, so it must not
    // explain Speed through zeroed Agility.
    if (!data.viewer?.restricted) {
      speedCard.append(el('span', 'bleach-wtm-stat-hint', data.modifiers.speed !== 0
        ? `Ловкость ${data.attributes.agility} ${data.modifiers.speed > 0 ? '+' : '−'} ${Math.abs(data.modifiers.speed)}`
        : `Ловкость (${data.attributes.agility})`));
    }

    const sideStats = el('div', 'bleach-wtm-core-stats');
    sideStats.append(reiryokuCard, speedCard);
    grid.append(sideStats);

    return grid;
  }

  function renderCustomCounterEffect(
    counter: BleachWtmCustomCounter,
    options: SystemSheetRenderOptions,
  ): HTMLElement {
    const row = el('div', 'bleach-wtm-revancha-effect bleach-wtm-custom-counter');
    const label = el('div', 'bleach-wtm-revancha-label');
    label.append(
      el('strong', 'bleach-wtm-revancha-title', counter.name),
      el('span', 'bleach-wtm-revancha-note', counter.max !== null ? `Макс. ${counter.max}` : 'Пользовательский'),
    );
    row.append(label);
    const ratio = counter.max !== null ? `${counter.current} / ${counter.max}` : String(counter.current);
    row.append(el('span', 'bleach-wtm-revancha-ratio', ratio));

    if (options.canEdit) {
      const clampVal = (value: number): number => {
        const clampedMin = Math.max(0, value);
        return counter.max !== null ? Math.min(counter.max, clampedMin) : Math.min(BLEACH_WTM_LIMITS.statMax, clampedMin);
      };
      const commit = (value: number): void => {
        const next = clampVal(value);
        void sendOptimisticSheetCommand('sheet:bleach:custom-counter:update', { id: counter.id, current: next }, (draft) => {
          const target = (draft.customCounters ?? []).find((entry) => entry.id === counter.id);
          if (target) target.current = next;
        });
      };
      const controls = el('div', 'bleach-wtm-revancha-controls');
      const dec = el('button', 'secondary bleach-wtm-revancha-step-btn', '−');
      dec.type = 'button';
      dec.addEventListener('click', () => commit(counter.current - 1));
      const direct = el('input', 'bleach-wtm-revancha-input');
      direct.type = 'number';
      direct.min = '0';
      if (counter.max !== null) direct.max = String(counter.max);
      direct.value = String(counter.current);
      direct.setAttribute('aria-label', `${counter.name}: текущее значение`);
      direct.addEventListener('change', () => {
        const parsed = Number.parseInt(direct.value, 10);
        commit(Number.isSafeInteger(parsed) ? parsed : counter.current);
      });
      const inc = el('button', 'secondary bleach-wtm-revancha-step-btn', '+');
      inc.type = 'button';
      inc.addEventListener('click', () => commit(counter.current + 1));
      controls.append(dec, direct, inc);
      row.append(controls);
    }

    if (options.editing) {
      const editActions = el('div', 'bleach-wtm-custom-counter-actions');
      const editBtn = el('button', 'secondary', 'Изм.');
      editBtn.type = 'button';
      editBtn.title = 'Изменить счётчик';
      editBtn.addEventListener('click', () => {
        showCustomCounterForm = true;
        showEffectForm = false;
        customCounterEditor = {
          id: counter.id,
          name: counter.name,
          current: counter.current,
          max: counter.max === null ? '' : String(counter.max),
        };
        rerender();
      });
      const delBtn = el('button', 'secondary danger-text bleach-wtm-effect-del', '×');
      delBtn.type = 'button';
      delBtn.title = 'Удалить счётчик';
      delBtn.addEventListener('click', () => {
        void sendSheetCommand('sheet:bleach:custom-counter:delete', { id: counter.id });
      });
      editActions.append(editBtn, delBtn);
      row.append(editActions);
    }
    return row;
  }

  function renderQuincyNatureEffect(
    data: BleachWtmV4SheetData,
    derived: ReturnType<typeof calculateBleachWtmDerived>,
    options: SystemSheetRenderOptions,
  ): HTMLElement {
    const row = el('div', 'bleach-wtm-revancha-effect bleach-wtm-quincy-nature');
    const label = el('div', 'bleach-wtm-revancha-label');
    label.append(
      el('strong', 'bleach-wtm-revancha-title', 'Природа Квинси'),
      el('span', 'bleach-wtm-revancha-note', `Контроль Реяцу: +${data.skills.reiatsuControl}`),
    );
    row.append(label);
    if (options.canEdit) {
      const btn = el('button', 'secondary bleach-wtm-quincy-absorb-btn', 'Поглощение Реяцу');
      btn.type = 'button';
      btn.addEventListener('click', () => {
        if (!currentSheet) return;
        void services().commandResult('sheet:bleach:quincy-nature:absorb', {
          sheetId: currentSheet.id,
        }).then((result) => {
          if (!result) return;
          const payload = result as { restored?: number };
          const restored = typeof payload.restored === 'number' ? payload.restored : 0;
          services().message(
            restored > 0
              ? `Поглощение Реяцу: восстановлено ${restored} Реяцу.`
              : `Поглощение Реяцу: восстановлено 0 (запас Реяцу уже максимальный: ${derived.maxReiatsu}).`,
          );
        });
      });
      row.append(btn);
    }
    return row;
  }

  function renderEffectsBar(data: BleachWtmV4SheetData, options: SystemSheetRenderOptions): HTMLElement {
    const bar = el('section', 'bleach-wtm-effects-bar');
    const head = el('div', 'bleach-wtm-effects-head');
    head.append(el('span', 'bleach-wtm-effects-title', 'Особые эффекты'));
    if (options.editing) {
      const headBtns = el('div', 'bleach-wtm-effects-head-actions');
      const addCounterBtn = el('button', 'secondary bleach-wtm-effects-add', showCustomCounterForm && !customCounterEditor?.id ? 'Скрыть' : '＋ Счётчик');
      addCounterBtn.type = 'button';
      addCounterBtn.addEventListener('click', () => {
        showCustomCounterForm = !(showCustomCounterForm && !customCounterEditor?.id);
        showEffectForm = false;
        customCounterEditor = showCustomCounterForm ? { name: '', current: 0, max: '' } : undefined;
        rerender();
      });
      const addBtn = el('button', 'secondary bleach-wtm-effects-add', showEffectForm ? 'Скрыть' : '＋ Эффект');
      addBtn.type = 'button';
      addBtn.addEventListener('click', () => {
        showEffectForm = !showEffectForm;
        showCustomCounterForm = false;
        effectEditor = showEffectForm ? { name: '', description: '', source: '' } : undefined;
        rerender();
      });
      headBtns.append(addCounterBtn, addBtn);
      head.append(headBtns);
    }
    bar.append(head);

    if (options.editing && showCustomCounterForm && customCounterEditor) {
      const cEditor = customCounterEditor;
      const form = el('div', 'bleach-wtm-inline-editor');
      const nameInput = el('input');
      nameInput.type = 'text';
      nameInput.maxLength = BLEACH_WTM_LIMITS.effectName;
      nameInput.value = cEditor.name;
      nameInput.placeholder = 'Название (например, Печати)';
      nameInput.addEventListener('input', () => { cEditor.name = nameInput.value; });

      const currentInput = el('input');
      currentInput.type = 'number';
      currentInput.min = '0';
      currentInput.max = String(BLEACH_WTM_LIMITS.statMax);
      currentInput.value = String(cEditor.current);
      currentInput.addEventListener('input', () => {
        const parsed = Number.parseInt(currentInput.value, 10);
        cEditor.current = Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
      });

      const maxInput = el('input');
      maxInput.type = 'number';
      maxInput.min = '1';
      maxInput.max = String(BLEACH_WTM_LIMITS.statMax);
      maxInput.value = cEditor.max;
      maxInput.placeholder = 'Без максимума';
      maxInput.addEventListener('input', () => { cEditor.max = maxInput.value; });

      const actions = el('div', 'bleach-wtm-inline-editor-actions');
      const save = el('button', '', cEditor.id ? 'Сохранить' : 'Добавить');
      save.type = 'button';
      save.addEventListener('click', () => {
        const trimmed = cEditor.name.trim();
        if (!trimmed) {
          services().message('Введите название счётчика.', true);
          return;
        }
        const rawMax = cEditor.max.trim();
        let maxVal: number | null = null;
        if (rawMax !== '') {
          const parsedMax = Number.parseInt(rawMax, 10);
          if (!Number.isSafeInteger(parsedMax) || parsedMax < 1 || parsedMax > BLEACH_WTM_LIMITS.statMax) {
            services().message('Максимум счётчика должен быть целым числом больше 0.', true);
            return;
          }
          maxVal = parsedMax;
        }
        const promise = cEditor.id
          ? sendSheetCommand('sheet:bleach:custom-counter:update', {
              id: cEditor.id,
              name: trimmed,
              current: cEditor.current,
              max: maxVal,
            })
          : sendSheetCommand('sheet:bleach:custom-counter:create', {
              name: trimmed,
              current: cEditor.current,
              max: maxVal,
            });
        void promise.then((ok) => {
          if (ok) {
            showCustomCounterForm = false;
            customCounterEditor = undefined;
            rerender();
          }
        });
      });
      const cancel = el('button', 'secondary', 'Отмена');
      cancel.type = 'button';
      cancel.addEventListener('click', () => {
        showCustomCounterForm = false;
        customCounterEditor = undefined;
        rerender();
      });
      actions.append(save, cancel);
      form.append(labeled('Название', nameInput), labeled('Текущее', currentInput), labeled('Максимум (необяз.)', maxInput), actions);
      bar.append(form);
    }

    if (options.editing && showEffectForm && effectEditor) {
      const editor = effectEditor;
      const form = el('div', 'bleach-wtm-inline-editor');
      const nameInput = el('input');
      nameInput.type = 'text';
      nameInput.maxLength = BLEACH_WTM_LIMITS.effectName;
      nameInput.value = editor.name;
      nameInput.placeholder = 'Название эффекта';
      nameInput.addEventListener('input', () => { editor.name = nameInput.value; });

      const sourceInput = el('input');
      sourceInput.type = 'text';
      sourceInput.maxLength = BLEACH_WTM_LIMITS.effectSource;
      sourceInput.value = editor.source;
      sourceInput.placeholder = 'Источник (необязательно)';
      sourceInput.addEventListener('input', () => { editor.source = sourceInput.value; });

      const descInput = el('input');
      descInput.type = 'text';
      descInput.maxLength = BLEACH_WTM_LIMITS.effectDescription;
      descInput.value = editor.description;
      descInput.placeholder = 'Краткое описание';
      descInput.addEventListener('input', () => { editor.description = descInput.value; });

      const actions = el('div', 'bleach-wtm-inline-editor-actions');
      const save = el('button', '', 'Добавить');
      save.type = 'button';
      save.addEventListener('click', () => {
        if (!editor.name.trim()) {
          services().message('Введите название особого эффекта.', true);
          return;
        }
        void sendSheetCommand('sheet:bleach:effect:create', {
          name: editor.name.trim(),
          description: editor.description.trim(),
          source: editor.source.trim(),
        }).then((ok) => {
          if (ok) {
            showEffectForm = false;
            effectEditor = undefined;
            rerender();
          }
        });
      });
      const cancel = el('button', 'secondary', 'Отмена');
      cancel.type = 'button';
      cancel.addEventListener('click', () => {
        showEffectForm = false;
        effectEditor = undefined;
        rerender();
      });
      actions.append(save, cancel);
      form.append(labeled('Название', nameInput), labeled('Источник', sourceInput), labeled('Описание', descInput), actions);
      bar.append(form);
    }

    const hasRevancha = bleachWtmHasRevancha(data);
    const hasCombo = bleachWtmHasCombo(data);
    const hasDragonScales = bleachWtmHasDragonScales(data);
    const hasGinto = bleachWtmHasGinto(data);
    const hasAwakenings = bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.inoueFirstTransformation)
      || bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.inoueSecondTransformation);
    const hasQuincyNature = bleachWtmHasMechanic(data.abilities, BLEACH_WTM_MECHANIC_IDS.ishidaQuincyNature);
    const customCounters = data.customCounters ?? [];
    if (!data.effects.length && !customCounters.length && !hasRevancha && !hasCombo && !hasDragonScales && !hasGinto && !hasAwakenings && !hasQuincyNature) {
      bar.append(el('p', 'bleach-wtm-effects-empty', 'Нет активных эффектов'));
      return bar;
    }

    const derivedEffects = calculateBleachWtmDerived(data);
    const list = el('div', 'bleach-wtm-effects-list');
    if (hasRevancha) {
      list.append(renderRevanchaEffect(data, derivedEffects, options));
    }
    if (hasCombo) {
      list.append(renderComboEffect(data, options));
    }
    if (hasDragonScales) {
      list.append(renderDragonScalesEffect(data, options));
    }
    if (hasGinto) {
      list.append(renderGintoEffect(data, options));
    }
    if (hasAwakenings) {
      list.append(renderAwakeningsEffect(data, options));
    }
    if (hasQuincyNature) {
      list.append(renderQuincyNatureEffect(data, derivedEffects, options));
    }
    for (const counter of customCounters) {
      list.append(renderCustomCounterEffect(counter, options));
    }
    for (const effect of data.effects) {
      const chip = el('div', 'bleach-wtm-effect-chip');
      const copy = el('div', 'bleach-wtm-effect-copy');
      copy.append(el('strong', '', effect.name));
      if (effect.source) copy.append(el('span', 'bleach-wtm-effect-source', effect.source));
      if (effect.description) copy.append(el('span', 'bleach-wtm-effect-desc', effect.description));
      chip.append(copy);
      if (options.editing) {
        const del = el('button', 'secondary danger-text bleach-wtm-effect-del', '×');
        del.type = 'button';
        del.title = 'Удалить эффект';
        del.addEventListener('click', () => {
          void sendSheetCommand('sheet:bleach:effect:delete', { id: effect.id });
        });
        chip.append(del);
      }
      list.append(chip);
    }
    bar.append(list);
    return bar;
  }

  function renderTabs(): HTMLElement {
    const nav = el('div', 'bleach-wtm-tabs');
    nav.setAttribute('role', 'tablist');
    for (const tab of TABS) {
      const button = el('button', `bleach-wtm-tab${activeTab === tab ? ' active' : ''}`, tab);
      button.type = 'button';
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(activeTab === tab));
      button.addEventListener('click', () => {
        if (activeTab === tab) return;
        activeTab = tab;
        rerender();
      });
      nav.append(button);
    }
    return nav;
  }

  function assignedCharacterSheet(): { sheet: CharacterSheet; data: BleachWtmV4SheetData } | undefined {
    const identity = services().getIdentity();
    const sheet = services().getState().sheets?.find((entry) =>
      entry.kind === 'character'
      && entry.systemId === context?.system.id
      && entry.systemVersion === context?.system.version
      && entry.assignedPlayerId === identity.participantId);
    if (!sheet) return undefined;
    try {
      return { sheet, data: parseBleachWtmV4SheetData(sheet.systemData) };
    } catch {
      return undefined;
    }
  }

  function resolveOpenSheetToken(sheetId: string) {
    return services().getState().boardTokens?.find((token) => token.sheetId === sheetId);
  }

  function buildRollControls(): HTMLElement {
    const isGm = context?.identity.role === 'gm';
    const section = el('section', 'dice-roll-controls bleach-wtm-tools-roll');
    section.setAttribute('aria-label', 'Свободный бросок Bleach-WTM');
    section.append(el('h3', '', 'Свободный бросок d10'));
    section.append(el(
      'p',
      'panel-note',
      isGm
        ? 'Рейреку задаётся вручную для каждого броска и не берётся из листов персонажей.'
        : 'Рейреку автоматически берётся из вашего назначенного листа персонажа.',
    ));

    const formGrid = el('div', 'bleach-wtm-roll-form');
    const countInput = el('input');
    countInput.type = 'number';
    countInput.min = '1';
    countInput.max = String(BLEACH_MAX_DICE_COUNT);
    countInput.value = String(customRollCount);
    countInput.setAttribute('aria-label', 'Количество d10');

    const modInput = el('input');
    modInput.type = 'number';
    modInput.min = String(-BLEACH_DICE_MODIFIER_LIMIT);
    modInput.max = String(BLEACH_DICE_MODIFIER_LIMIT);
    modInput.value = String(customRollModifier);
    modInput.setAttribute('aria-label', 'Модификатор количества кубиков');

    const reiryokuInput = isGm ? el('input') : null;
    if (reiryokuInput) {
      reiryokuInput.type = 'number';
      reiryokuInput.min = '0';
      reiryokuInput.max = String(BLEACH_WTM_LIMITS.statMax);
      reiryokuInput.value = String(customReiryokuLevel);
      reiryokuInput.setAttribute('aria-label', 'Уровень Рейреку');
    }
    const reiryokuDisplay = isGm ? null : el('div', 'bleach-wtm-tools-reiryoku', '—');
    reiryokuDisplay?.setAttribute('aria-label', 'Уровень Рейреку из назначенного листа');

    const preview = el('div', 'bleach-wtm-roll-preview');
    const rollButton = el('button', 'bleach-wtm-roll-submit', 'Бросить 1d10');
    rollButton.type = 'button';

    const sync = (): void => {
      const gm = context?.identity.role === 'gm';
      const baseError = !Number.isSafeInteger(customRollCount) || customRollCount < 1
        ? 'Количество d10 должно быть целым числом не меньше 1.'
        : null;
      const reiryokuError = gm && (
        !Number.isSafeInteger(customReiryokuLevel)
        || customReiryokuLevel < 0
        || customReiryokuLevel > BLEACH_WTM_LIMITS.statMax
      )
        ? `Уровень Рейреку должен быть целым числом от 0 до ${BLEACH_WTM_LIMITS.statMax}.`
        : null;
      const assigned = gm ? undefined : assignedCharacterSheet();
      if (reiryokuDisplay) reiryokuDisplay.textContent = assigned ? String(assigned.data.reiryokuLevel) : '—';
      const assignedError = gm
        ? null
        : assigned
          ? null
          : 'Нет назначенного листа персонажа — свободный бросок недоступен.';
      const checked = baseError ? null : computeBleachDiceCount(customRollCount, customRollModifier);
      if (baseError || reiryokuError || assignedError || !checked || !checked.ok) {
        preview.textContent = baseError ?? reiryokuError ?? assignedError ?? (checked && !checked.ok ? checked.error : '');
        preview.classList.add('is-error');
        rollButton.disabled = true;
        rollButton.textContent = 'Бросить d10';
        return;
      }
      const reiryoku = gm ? customReiryokuLevel : assigned!.data.reiryokuLevel;
      preview.textContent = `Итого: ${checked.diceCount}d10 · Рейреку: ${reiryoku}${assigned ? ` · ${assigned.sheet.characterName}` : ''}`;
      preview.classList.remove('is-error');
      rollButton.disabled = false;
      rollButton.textContent = `Бросить ${checked.diceCount}d10`;
    };

    countInput.addEventListener('input', () => {
      const parsed = Number.parseInt(countInput.value, 10);
      customRollCount = Number.isSafeInteger(parsed) ? parsed : 0;
      sync();
    });
    modInput.addEventListener('input', () => {
      const raw = modInput.value.trim();
      const parsed = raw === '' ? 0 : Number.parseInt(raw, 10);
      customRollModifier = Number.isSafeInteger(parsed) ? parsed : 0;
      sync();
    });
    reiryokuInput?.addEventListener('input', () => {
      const parsed = Number.parseInt(reiryokuInput.value, 10);
      customReiryokuLevel = Number.isSafeInteger(parsed) ? parsed : -1;
      sync();
    });
    rollButton.addEventListener('click', () => {
      const gm = context?.identity.role === 'gm';
      if (!Number.isSafeInteger(customRollCount) || customRollCount < 1) {
        services().message('Количество d10 должно быть целым числом не меньше 1.', true);
        return;
      }
      if (gm && (
        !Number.isSafeInteger(customReiryokuLevel)
        || customReiryokuLevel < 0
        || customReiryokuLevel > BLEACH_WTM_LIMITS.statMax
      )) {
        services().message(`Уровень Рейреку должен быть целым числом от 0 до ${BLEACH_WTM_LIMITS.statMax}.`, true);
        return;
      }
      const checked = computeBleachDiceCount(customRollCount, customRollModifier);
      if (!checked.ok) {
        services().message(checked.error, true);
        return;
      }
      if (gm) {
        void services().command('dice:bleach', {
          mode: 'custom',
          count: customRollCount,
          diceModifier: customRollModifier,
          reiryokuLevel: customReiryokuLevel,
        });
        return;
      }
      const assigned = assignedCharacterSheet();
      if (!assigned) {
        services().message('Нет назначенного листа персонажа — свободный бросок недоступен.', true);
        sync();
        return;
      }
      void services().command('dice:bleach', {
        sheetId: assigned.sheet.id,
        mode: 'custom',
        count: customRollCount,
        diceModifier: customRollModifier,
      });
    });

    sync();
    formGrid.append(labeled('Количество d10', countInput));
    if (reiryokuInput) formGrid.append(labeled('Уровень Рейреку', reiryokuInput));
    if (reiryokuDisplay) formGrid.append(labeled('Уровень Рейреку', reiryokuDisplay));
    formGrid.append(
      labeled('Модификатор кубиков', modInput),
      preview,
      rollButton,
    );
    section.append(formGrid);

    const fixedBox = el('div', 'bleach-wtm-fixed-damage-box');
    fixedBox.append(el('strong', 'bleach-wtm-fixed-damage-title', 'Нанести урон'));
    let fixedDamageValue = 10;
    const damageInput = el('input');
    damageInput.type = 'number';
    damageInput.min = '1';
    damageInput.max = '10000';
    damageInput.step = '1';
    damageInput.value = '10';
    damageInput.setAttribute('aria-label', 'Фиксированный урон');
    const damageBtn = el('button', 'secondary bleach-wtm-fixed-damage-btn', 'Нанести 10 урона');
    damageBtn.type = 'button';
    const syncFixed = (): void => {
      const valid = Number.isSafeInteger(fixedDamageValue) && fixedDamageValue >= 1 && fixedDamageValue <= 10_000;
      const gm = context?.identity.role === 'gm';
      const assigned = gm ? undefined : assignedCharacterSheet();
      damageBtn.disabled = !valid || (!gm && !assigned);
      damageBtn.textContent = valid ? `Нанести ${fixedDamageValue} урона` : 'Нанести урон';
    };
    damageInput.addEventListener('input', () => {
      const parsed = Number.parseInt(damageInput.value, 10);
      fixedDamageValue = Number.isSafeInteger(parsed) ? parsed : 0;
      syncFixed();
    });
    damageBtn.addEventListener('click', () => {
      if (!Number.isSafeInteger(fixedDamageValue) || fixedDamageValue < 1 || fixedDamageValue > 10_000) {
        services().message('Урон должен быть целым числом от 1 до 10000.', true);
        return;
      }
      const gm = context?.identity.role === 'gm';
      const assigned = gm ? undefined : assignedCharacterSheet();
      if (!gm && !assigned) {
        services().message('Нет назначенного листа персонажа.', true);
        return;
      }
      void services().command('dice:bleach', {
        mode: 'fixed-damage',
        damage: fixedDamageValue,
        ...(assigned ? { sheetId: assigned.sheet.id } : {}),
      });
    });
    fixedBox.append(labeled('Урон', damageInput), damageBtn);
    section.append(fixedBox);

    toolsSync = () => {
      sync();
      syncFixed();
    };
    syncFixed();
    return section;
  }

  /** Counters that actually exist on this character's special-effects bar. */
  function availableEffectCostResources(data: BleachWtmV4SheetData): BleachWtmEffectCostResource[] {
    const result: BleachWtmEffectCostResource[] = [];
    if (bleachWtmHasRevancha(data)) result.push('revancha');
    if (bleachWtmHasCombo(data)) result.push('combo');
    if (bleachWtmHasDragonScales(data)) result.push('dragonScales');
    if (bleachWtmHasGinto(data)) result.push('ginto');
    return result;
  }

  /**
   * Drops costs whose counter disappeared from the sheet and keeps the list
   * unique and valid. Current values are never copied into the preset.
   */
  function normalizePresetEffectCosts(data: BleachWtmV4SheetData): BleachWtmPresetEffectCost[] {
    const editor = presetEditor;
    if (!editor) return [];
    const available = availableEffectCostResources(data);
    const seen = new Set<BleachWtmEffectCostResource>();
    return editor.effectCosts.filter((cost) => {
      if (!available.includes(cost.resource) || seen.has(cost.resource)) return false;
      if (!Number.isSafeInteger(cost.amount) || cost.amount < 1 || cost.amount > BLEACH_WTM_LIMITS.statMax) return false;
      seen.add(cost.resource);
      return true;
    });
  }

  function presetSelectionLabel(data: BleachWtmV4SheetData, selection: readonly BleachStatRef[]): string {
    return selection.map((entry) => {
      if (entry.kind === 'attribute') {
        return BLEACH_WTM_ATTRIBUTE_DEFINITIONS.find((item) => item.key === entry.key)?.label ?? entry.key;
      }
      return BLEACH_WTM_SKILL_DEFINITIONS.find((item) => item.key === entry.key)?.label ?? entry.key;
    }).join(' + ');
  }

  function resetPresetOptionField(options: BleachWtmRollPresetOptions, field: BleachWtmRollOptionField): void {
    if (field.kind === 'toggle') options.hadoEnabled = field.defaultValue;
    else if (field.key === 'hadoDamage') options.hadoDamage = field.defaultValue;
    else options.heiligPfeil = field.defaultValue;
  }

  function sanitizePresetOptions(data: BleachWtmV4SheetData, editor: NonNullable<typeof presetEditor>): void {
    const available = new Set(bleachWtmRollOptions(data.abilities).map((definition) => definition.id));
    for (const definition of BLEACH_WTM_ROLL_OPTION_DEFINITIONS) {
      if (available.has(definition.id)) continue;
      for (const field of definition.fields) resetPresetOptionField(editor.options, field);
    }
    if (editor.rollType !== 'attack') {
      editor.options.attackDamageModifier = 0;
      editor.options.hadoEnabled = false;
      editor.options.hadoDamage = 0;
      editor.options.heiligPfeil = 0;
    }
    if (!editor.options.hadoEnabled) editor.options.hadoDamage = 0;
    editor.options.heiligPfeil = Math.min(editor.options.heiligPfeil, data.skills.reiatsuControl);
  }

  function presetStatKey(ref: BleachStatRef): string {
    return `${ref.kind}:${ref.key}`;
  }

  function presetStatFromKey(value: string): BleachStatRef | null {
    const separator = value.indexOf(':');
    if (separator < 0) return null;
    const kind = value.slice(0, separator);
    const key = value.slice(separator + 1);
    if ((kind !== 'attribute' && kind !== 'skill') || !key) return null;
    return { kind, key };
  }

  function presetSelectionAt(selection: readonly BleachStatRef[], index: number): BleachStatRef | undefined {
    return selection[index];
  }

  function buildPresetStatSelect(
    data: BleachWtmV4SheetData,
    editor: NonNullable<typeof presetEditor>,
    index: 0 | 1,
    refresh: () => void,
  ): HTMLSelectElement {
    const select = document.createElement('select');
    select.className = 'bleach-wtm-preset-stat-select';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Выберите параметр';
    select.append(placeholder);
    const current = presetSelectionAt(editor.selection, index);
    const other = presetSelectionAt(editor.selection, index === 0 ? 1 : 0);
    for (const kind of ['attribute', 'skill'] as const) {
      const definitions = kind === 'attribute' ? BLEACH_WTM_ATTRIBUTE_DEFINITIONS : BLEACH_WTM_SKILL_DEFINITIONS;
      const group = document.createElement('optgroup');
      group.label = kind === 'attribute' ? 'Атрибуты' : 'Навыки';
      for (const definition of definitions) {
        const ref: BleachStatRef = { kind, key: definition.key };
        const option = document.createElement('option');
        option.value = presetStatKey(ref);
        option.textContent = definition.label;
        option.title = definition.label;
        option.disabled = Boolean(other && !validateBleachRollSelection([ref, other], data).ok);
        option.selected = Boolean(current && current.kind === kind && current.key === definition.key);
        group.append(option);
      }
      select.append(group);
    }
    select.value = current ? presetStatKey(current) : '';
    select.title = current
      ? (current.kind === 'attribute'
        ? BLEACH_WTM_ATTRIBUTE_DEFINITIONS.find((definition) => definition.key === current.key)?.label
        : BLEACH_WTM_SKILL_DEFINITIONS.find((definition) => definition.key === current.key)?.label) ?? ''
      : 'Выберите параметр';
    if (index === 1) select.disabled = !presetSelectionAt(editor.selection, 0);
    select.addEventListener('change', () => {
      const next = [...editor.selection];
      const ref = presetStatFromKey(select.value);
      if (index === 0) {
        if (ref) next[0] = ref;
        else next.shift();
        if (next.length > 1 && !validateBleachRollSelection([next[0]!, next[1]!], data).ok) next.pop();
      } else if (ref) {
        if (next.length) next[1] = ref;
        else next.push(ref);
      } else {
        next.splice(1, 1);
      }
      editor.selection = next;
      refresh();
    });
    return select;
  }

  function buildPresetNumberInput(
    value: number,
    min: number,
    max: number,
    onChange: (value: number) => void,
  ): HTMLInputElement {
    const input = el('input');
    input.type = 'number';
    input.min = String(min);
    input.max = String(max);
    input.step = '1';
    input.value = String(value);
    input.addEventListener('input', () => {
      const raw = input.value.trim();
      if (!raw) {
        onChange(0);
        return;
      }
      const parsed = Number(raw);
      if (Number.isSafeInteger(parsed)) onChange(parsed);
    });
    return input;
  }

  function renderPresetEditor(
    data: BleachWtmV4SheetData,
    refresh: () => void,
  ): HTMLElement {
    const editor = presetEditor!;
    editor.abilityIds = editor.abilityIds.filter((id) => !id || data.abilities.some((ability) => ability.id === id));
    editor.effectCosts = normalizePresetEffectCosts(data);
    sanitizePresetOptions(data, editor);

    const form = el('div', 'bleach-wtm-preset-editor-form');

    const nameInput = el('input');
    nameInput.type = 'text';
    nameInput.maxLength = BLEACH_WTM_LIMITS.presetName;
    nameInput.value = editor.name;
    nameInput.placeholder = 'Название пресета';
    nameInput.addEventListener('input', () => { editor.name = nameInput.value; });

    const typeSelect = document.createElement('select');
    for (const [value, label] of [['check', 'Проверка'], ['attack', 'Атака']] as const) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      typeSelect.append(option);
    }
    typeSelect.value = editor.rollType;
    typeSelect.addEventListener('change', () => {
      editor.rollType = typeSelect.value === 'attack' ? 'attack' : 'check';
      if (editor.rollType !== 'attack') editor.quincyTechniqueIds = [];
      sanitizePresetOptions(data, editor);
      refresh();
    });

    const reiatsuCostInput = buildPresetNumberInput(
      editor.reiatsuCost,
      0,
      BLEACH_WTM_LIMITS.statMax,
      (value) => { editor.reiatsuCost = value; },
    );
    const reiatsuCostField = labeled('Стоимость Реяцу', reiatsuCostInput);
    reiatsuCostField.title = 'Списывается при использовании пресета. 0 — без затрат.';

    const fields = el('div', 'bleach-wtm-preset-fields');
    fields.append(
      labeled('Название пресета', nameInput),
      labeled('Тип броска', typeSelect),
      reiatsuCostField,
    );

    const selectionBox = el('div', 'bleach-wtm-preset-selection');
    selectionBox.append(el('span', 'bleach-wtm-field-label', 'Параметры броска'));
    const statRow = el('div', 'bleach-wtm-preset-stat-selects');
    statRow.append(
      labeled('Первый параметр', buildPresetStatSelect(data, editor, 0, refresh)),
      labeled('Второй параметр', buildPresetStatSelect(data, editor, 1, refresh)),
    );
    selectionBox.append(statRow);
    const validation = validateBleachRollSelection(editor.selection, data);
    const selectionHint = el('p', 'bleach-wtm-preset-stat-hint');
    selectionHint.setAttribute('aria-live', 'polite');
    if (editor.selection.length && !validation.ok) {
      const message = validation.error ?? 'Некорректная комбинация.';
      selectionHint.textContent = message;
      selectionHint.title = message;
      selectionHint.classList.add('is-visible');
    }
    selectionBox.append(selectionHint);

    const modifierBox = el('div', 'bleach-wtm-preset-modifiers');
    modifierBox.append(el('span', 'bleach-wtm-field-label', 'Модификаторы'));
    const modifierGrid = el('div', 'bleach-wtm-preset-modifier-grid');
    const diceModifierInput = buildPresetNumberInput(
      editor.options.diceModifier,
      -BLEACH_DICE_MODIFIER_LIMIT,
      BLEACH_DICE_MODIFIER_LIMIT,
      (value) => { editor.options.diceModifier = value; },
    );
    modifierGrid.append(labeled('Модификатор кубиков', diceModifierInput));
    if (editor.rollType === 'attack') {
      const attackDamageInput = buildPresetNumberInput(
        editor.options.attackDamageModifier,
        BLEACH_WTM_LIMITS.modifierMin,
        BLEACH_WTM_LIMITS.modifierMax,
        (value) => { editor.options.attackDamageModifier = value; },
      );
      modifierGrid.append(labeled('Модификатор урона оружия', attackDamageInput));
    }
    modifierBox.append(modifierGrid);

    const effectCostBox = el('div', 'bleach-wtm-preset-effects');
    effectCostBox.append(el('span', 'bleach-wtm-field-label', 'Расход особых эффектов'));
    effectCostBox.append(el(
      'p',
      'panel-note',
      'Списывается с текущих счётчиков листа при использовании пресета. Значение в пресете не сохраняется.',
    ));
    const availableEffectCosts = availableEffectCostResources(data);
    const customCounters = data.customCounters ?? [];
    const customById = new Map(customCounters.map((counter) => [counter.id, counter]));
    editor.customCounterCosts = editor.customCounterCosts.filter((cost) => customById.has(cost.counterId));
    const totalAvailableSlots = availableEffectCosts.length + customCounters.length;
    const totalUsedSlots = editor.effectCosts.length + editor.customCounterCosts.length;
    if (!totalAvailableSlots) {
      effectCostBox.append(el('p', 'panel-note', 'На листе нет доступных счётчиков особых эффектов.'));
    } else {
      const effectSlots = el('div', 'bleach-wtm-preset-effect-slots');
      const allOptions: Array<{ key: string; label: string }> = [
        ...availableEffectCosts.map((resource) => ({ key: `sys:${resource}`, label: BLEACH_WTM_EFFECT_COST_LABELS[resource] })),
        ...customCounters.map((counter) => ({ key: `custom:${counter.id}`, label: counter.name })),
      ];
      const usedKeys = new Set([
        ...editor.effectCosts.map((entry) => `sys:${entry.resource}`),
        ...editor.customCounterCosts.map((entry) => `custom:${entry.counterId}`),
      ]);
      const appendSlotRow = (
        currentKey: string,
        amount: number,
        label: string,
        onKeyChange: (nextKey: string) => void,
        onAmountChange: (value: number) => void,
        onRemove: () => void,
      ): void => {
        const row = el('div', 'bleach-wtm-preset-effect-slot');
        const select = document.createElement('select');
        select.title = 'Счётчик особого эффекта';
        select.setAttribute('aria-label', 'Счётчик особого эффекта');
        for (const opt of allOptions) {
          if (opt.key !== currentKey && usedKeys.has(opt.key)) continue;
          const option = document.createElement('option');
          option.value = opt.key;
          option.textContent = opt.label;
          option.selected = opt.key === currentKey;
          select.append(option);
        }
        select.value = currentKey;
        select.addEventListener('change', () => onKeyChange(select.value));
        const amountInput = buildPresetNumberInput(amount, 1, BLEACH_WTM_LIMITS.statMax, onAmountChange);
        amountInput.title = `Сколько «${label}» списать при использовании`;
        amountInput.setAttribute('aria-label', `Количество: ${label}`);
        const remove = el('button', 'bleach-wtm-preset-effect-remove', '×');
        remove.type = 'button';
        remove.title = 'Удалить расход';
        remove.setAttribute('aria-label', 'Удалить расход счётчика');
        remove.addEventListener('click', onRemove);
        row.append(select, amountInput, remove);
        effectSlots.append(row);
      };

      const switchSlotKey = (kind: 'sys' | 'custom', index: number, nextKey: string): void => {
        const currentAmount = kind === 'sys' ? editor.effectCosts[index]!.amount : editor.customCounterCosts[index]!.amount;
        if (kind === 'sys') editor.effectCosts.splice(index, 1);
        else editor.customCounterCosts.splice(index, 1);
        if (nextKey.startsWith('sys:')) {
          const res = nextKey.slice(4) as BleachWtmEffectCostResource;
          if (availableEffectCosts.includes(res)) editor.effectCosts.push({ resource: res, amount: currentAmount });
        } else if (nextKey.startsWith('custom:')) {
          const cid = nextKey.slice(7);
          if (customById.has(cid)) editor.customCounterCosts.push({ counterId: cid, amount: currentAmount });
        }
        refresh();
      };

      editor.effectCosts.forEach((cost, index) => {
        appendSlotRow(
          `sys:${cost.resource}`,
          cost.amount,
          BLEACH_WTM_EFFECT_COST_LABELS[cost.resource],
          (nextKey) => switchSlotKey('sys', index, nextKey),
          (val) => { cost.amount = val; },
          () => { editor.effectCosts.splice(index, 1); refresh(); },
        );
      });
      editor.customCounterCosts.forEach((cost, index) => {
        const counter = customById.get(cost.counterId);
        if (!counter) return;
        appendSlotRow(
          `custom:${cost.counterId}`,
          cost.amount,
          counter.name,
          (nextKey) => switchSlotKey('custom', index, nextKey),
          (val) => { cost.amount = val; },
          () => { editor.customCounterCosts.splice(index, 1); refresh(); },
        );
      });
      effectCostBox.append(effectSlots);
      const add = el('button', 'secondary bleach-wtm-preset-effect-add', '＋ Добавить расход');
      add.type = 'button';
      add.disabled = totalUsedSlots >= totalAvailableSlots;
      add.addEventListener('click', () => {
        const unused = allOptions.find((opt) => !usedKeys.has(opt.key));
        if (!unused) return;
        if (unused.key.startsWith('sys:')) {
          editor.effectCosts.push({ resource: unused.key.slice(4) as BleachWtmEffectCostResource, amount: 1 });
        } else {
          editor.customCounterCosts.push({ counterId: unused.key.slice(7), amount: 1 });
        }
        refresh();
      });
      effectCostBox.append(add);
    }

    const mechanicDefinitions = bleachWtmRollOptions(data.abilities)
      .filter((definition) => definition.context === editor.rollType);
    let mechanicsBox: HTMLElement | null = null;
    if (mechanicDefinitions.length) {
      mechanicsBox = el('div', 'bleach-wtm-preset-mechanics');
      mechanicsBox.append(el('span', 'bleach-wtm-field-label', 'Дополнительные игровые механики'));
      const mechanicsScroll = el('div', 'bleach-wtm-preset-mechanics-scroll');
      for (const definition of mechanicDefinitions) {
        const block = el('div', 'bleach-wtm-preset-option');
        for (const field of definition.fields) {
          if (field.kind === 'toggle') {
            const checkbox = el('input');
            checkbox.type = 'checkbox';
            checkbox.checked = editor.options.hadoEnabled;
            checkbox.addEventListener('change', () => {
              editor.options.hadoEnabled = checkbox.checked;
              if (!checkbox.checked) editor.options.hadoDamage = 0;
              refresh();
            });
            const row = el('label', 'bleach-wtm-hado-toggle bleach-wtm-preset-option-toggle');
            row.append(el('span', '', field.label), checkbox);
            block.append(row);
            continue;
          }
          if (field.enabledBy === 'hadoEnabled' && !editor.options.hadoEnabled) continue;
          const max = field.maxFromSkill
            ? Math.min(field.max, data.skills[field.maxFromSkill])
            : field.max;
          const value = field.key === 'hadoDamage' ? editor.options.hadoDamage : editor.options.heiligPfeil;
          const input = buildPresetNumberInput(value, field.min, max, (next) => {
            if (field.key === 'hadoDamage') editor.options.hadoDamage = next;
            else editor.options.heiligPfeil = next;
          });
          const fieldBox = labeled(field.label, input);
          if (field.hint) fieldBox.append(el('span', 'bleach-wtm-preset-option-hint', field.hint));
          if (field.key === 'heiligPfeil') {
            fieldBox.append(el(
              'span',
              'bleach-wtm-preset-option-hint',
              `Максимум по Контролю Реяцу: ${data.skills.reiatsuControl}. Сейчас доступно Реяцу: ${data.resources.reiatsu}.`,
            ));
          }
          block.append(fieldBox);
        }
        if (block.childElementCount) mechanicsScroll.append(block);
      }
      if (mechanicsScroll.childElementCount) mechanicsBox.append(mechanicsScroll);
      else mechanicsBox = null;
    }

    const abilityBox = el('div', 'bleach-wtm-preset-abilities');
    abilityBox.append(el('span', 'bleach-wtm-field-label', 'Способности для чата'));
    abilityBox.append(el('p', 'panel-note', 'Попадут в карточку броска. На расчёт броска не влияют.'));
    if (!data.abilities.length) {
      abilityBox.append(el('p', 'panel-note', 'На листе пока нет способностей.'));
    } else {
      const slots = el('div', 'bleach-wtm-preset-ability-slots');
      editor.abilityIds.forEach((id, index) => {
        const row = el('div', 'bleach-wtm-preset-ability-slot');
        const select = document.createElement('select');
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = 'Выбрать способность';
        select.append(placeholder);
        for (const ability of data.abilities) {
          if (ability.id !== id && editor.abilityIds.includes(ability.id)) continue;
          const option = document.createElement('option');
          option.value = ability.id;
          option.textContent = ability.name || 'Способность';
          option.title = ability.name || 'Способность';
          option.selected = ability.id === id;
          select.append(option);
        }
        select.value = id;
        select.title = data.abilities.find((ability) => ability.id === id)?.name || 'Выбрать способность';
        select.addEventListener('change', () => {
          editor.abilityIds[index] = select.value;
          refresh();
        });
        const remove = el('button', 'bleach-wtm-preset-ability-slot-remove', '×');
        remove.type = 'button';
        remove.title = 'Удалить слот';
        remove.setAttribute('aria-label', 'Удалить слот способности');
        remove.addEventListener('click', () => {
          editor.abilityIds.splice(index, 1);
          refresh();
        });
        row.append(select, remove);
        slots.append(row);
      });
      abilityBox.append(slots);
      const add = el('button', 'secondary bleach-wtm-preset-ability-add', '＋ Добавить способность');
      add.type = 'button';
      add.disabled = editor.abilityIds.length >= data.abilities.length;
      add.addEventListener('click', () => {
        if (editor.abilityIds.length >= data.abilities.length) return;
        editor.abilityIds.push('');
        refresh();
      });
      abilityBox.append(add);
    }

    form.append(fields, selectionBox, modifierBox, effectCostBox);
    if (mechanicsBox) form.append(mechanicsBox);
    if (editor.rollType === 'attack' && bleachWtmHasQuincyCombatStyle(data.abilities)) {
      const techniques = bleachWtmQuincyTechniques(data.abilities);
      const quincyBox = el('fieldset', 'bleach-wtm-preset-quincy');
      quincyBox.append(el('legend', '', 'Приёмы Квинси для атаки'));
      const list = el('div', 'bleach-wtm-quincy-technique-list');
      if (!techniques.length) {
        list.append(el('span', 'panel-note', 'На листе нет зарегистрированных приёмов Квинси.'));
      }
      for (const technique of techniques) {
        const label = el('label', 'bleach-wtm-quincy-technique-option');
        const checkbox = el('input');
        checkbox.type = 'checkbox';
        checkbox.checked = editor.quincyTechniqueIds.includes(technique.id);
        checkbox.addEventListener('change', () => {
          if (checkbox.checked) {
            if (editor.quincyTechniqueIds.length >= BLEACH_WTM_QUINCY_TECHNIQUE_LIMIT) {
              checkbox.checked = false;
              return;
            }
            editor.quincyTechniqueIds = [...editor.quincyTechniqueIds, technique.id];
          } else {
            editor.quincyTechniqueIds = editor.quincyTechniqueIds.filter((id) => id !== technique.id);
          }
        });
        const text = el('span', '', technique.name);
        const effect = bleachWtmQuincyEffectLabel(technique.mechanicId);
        if (effect) text.append(el('small', 'bleach-wtm-quincy-effect', effect));
        label.append(checkbox, text);
        list.append(label);
      }
      quincyBox.append(list);
      form.append(quincyBox);
    }
    form.append(abilityBox);
    return form;
  }

  /**
   * Preset validation runs inside a native modal dialog, which sits in the
   * browser top layer. The global canvas message would be painted underneath
   * it, so preset errors are shown in a dedicated banner inside the dialog.
   * The existing texts and validation flow stay unchanged.
   */
  function showPresetError(message: string): void {
    if (!presetErrorHost) {
      services().message(message, true);
      return;
    }
    presetErrorHost.textContent = message;
    presetErrorHost.hidden = false;
  }

  function clearPresetError(): void {
    if (!presetErrorHost) return;
    presetErrorHost.textContent = '';
    presetErrorHost.hidden = true;
  }

  function presetOptionsForSave(
    data: BleachWtmV4SheetData,
    editor: NonNullable<typeof presetEditor>,
  ): BleachWtmRollPresetOptions | null {
    sanitizePresetOptions(data, editor);
    const options = editor.options;
    if (
      !Number.isSafeInteger(options.diceModifier)
      || Math.abs(options.diceModifier) > BLEACH_DICE_MODIFIER_LIMIT
    ) {
      showPresetError(`Модификатор кубиков должен быть целым числом в пределах ±${BLEACH_DICE_MODIFIER_LIMIT}.`);
      return null;
    }
    if (editor.rollType === 'attack') {
      if (
        !Number.isSafeInteger(options.attackDamageModifier)
        || options.attackDamageModifier < BLEACH_WTM_LIMITS.modifierMin
        || options.attackDamageModifier > BLEACH_WTM_LIMITS.modifierMax
      ) {
        showPresetError(
          `Модификатор урона должен быть в пределах от ${BLEACH_WTM_LIMITS.modifierMin} до ${BLEACH_WTM_LIMITS.modifierMax}.`,
        );
        return null;
      }
      if (options.hadoEnabled && (
        !Number.isSafeInteger(options.hadoDamage)
        || options.hadoDamage < BLEACH_WTM_LIMITS.modifierMin
        || options.hadoDamage > BLEACH_WTM_LIMITS.modifierMax
      )) {
        showPresetError('Укажите корректный урон Хадо.');
        return null;
      }
      if (
        !Number.isSafeInteger(options.heiligPfeil)
        || options.heiligPfeil < 0
        || options.heiligPfeil > data.skills.reiatsuControl
      ) {
        showPresetError(`Heilig Pfeil не может превышать Контроль Реяцу (${data.skills.reiatsuControl}).`);
        return null;
      }
    }
    return { ...options };
  }

  async function savePresetEditor(data: BleachWtmV4SheetData): Promise<boolean> {
    const editor = presetEditor;
    if (!editor) return false;
    clearPresetError();
    const name = editor.name.trim();
    if (!name) {
      showPresetError('Введите название пресета.');
      return false;
    }
    const current = validateBleachRollSelection(editor.selection, data);
    if (!current.ok) {
      showPresetError(current.error ?? 'Выберите корректную комбинацию.');
      return false;
    }
    const options = presetOptionsForSave(data, editor);
    if (!options) return false;
    if (
      !Number.isSafeInteger(editor.reiatsuCost)
      || editor.reiatsuCost < 0
      || editor.reiatsuCost > BLEACH_WTM_LIMITS.statMax
    ) {
      showPresetError('Стоимость Реяцу должна быть целым неотрицательным числом.');
      return false;
    }
    const abilityIds = editor.abilityIds.filter((id) => data.abilities.some((ability) => ability.id === id));
    const effectCosts: BleachWtmPresetEffectCost[] = [];
    const availableEffectCosts = new Set(availableEffectCostResources(data));
    const usedEffectCosts = new Set<BleachWtmEffectCostResource>();
    for (const cost of editor.effectCosts) {
      const label = BLEACH_WTM_EFFECT_COST_LABELS[cost.resource];
      if (!availableEffectCosts.has(cost.resource)) {
        showPresetError(`Счётчик «${label}» больше не доступен на листе. Удалите этот расход.`);
        return false;
      }
      if (usedEffectCosts.has(cost.resource)) {
        showPresetError(`Счётчик «${label}» указан в пресете более одного раза.`);
        return false;
      }
      if (!Number.isSafeInteger(cost.amount) || cost.amount < 1 || cost.amount > BLEACH_WTM_LIMITS.statMax) {
        showPresetError(`Количество для «${label}» должно быть целым положительным числом.`);
        return false;
      }
      usedEffectCosts.add(cost.resource);
      effectCosts.push({ resource: cost.resource, amount: cost.amount });
    }
    const customCounterCosts: BleachWtmPresetCustomCounterCost[] = [];
    const customById = new Map((data.customCounters ?? []).map((entry) => [entry.id, entry]));
    const usedCustomIds = new Set<string>();
    for (const cost of editor.customCounterCosts) {
      const counter = customById.get(cost.counterId);
      if (!counter) {
        showPresetError('Пользовательский счётчик больше не доступен на листе. Удалите этот расход.');
        return false;
      }
      if (usedCustomIds.has(cost.counterId)) {
        showPresetError(`Счётчик «${counter.name}» указан в пресете более одного раза.`);
        return false;
      }
      if (!Number.isSafeInteger(cost.amount) || cost.amount < 1 || cost.amount > BLEACH_WTM_LIMITS.statMax) {
        showPresetError(`Количество для «${counter.name}» должно быть целым положительным числом.`);
        return false;
      }
      usedCustomIds.add(cost.counterId);
      customCounterCosts.push({ counterId: cost.counterId, amount: cost.amount });
    }
    const payload = {
      name,
      abilityIds,
      selection: editor.selection.map((entry) => ({ ...entry })),
      rollType: editor.rollType,
      options,
      reiatsuCost: editor.reiatsuCost,
      effectCosts,
      customCounterCosts,
      quincyTechniqueIds: editor.rollType === 'attack'
        && bleachWtmHasQuincyCombatStyle(data.abilities)
        ? [...new Set(editor.quincyTechniqueIds)].filter((id) =>
          bleachWtmQuincyTechniques(data.abilities).some((technique) => technique.id === id))
        : [],
    };
    const ok = editor.id
      ? await sendSheetCommand('sheet:bleach:preset:update', { id: editor.id, changes: payload })
      : await sendSheetCommand('sheet:bleach:preset:create', payload);
    if (!ok) {
      showPresetError('Не удалось сохранить пресет. Проверьте данные и попробуйте ещё раз.');
    }
    return ok;
  }

  function closePresetDialog(): void {
    const dialog = presetDialog;
    presetDialog = undefined;
    presetEditor = undefined;
    presetErrorHost = undefined;
    if (dialog) {
      if (dialog.open) dialog.close();
      dialog.remove();
    }
  }

  function openPresetDialog(data: BleachWtmV4SheetData, preset?: BleachWtmRollPreset): void {
    closePresetDialog();
    presetEditor = preset
      ? {
          id: preset.id,
          name: preset.name,
          abilityIds: preset.abilityIds?.length
            ? [...preset.abilityIds]
            : preset.abilityId ? [preset.abilityId] : [],
          quincyTechniqueIds: [...(preset.quincyTechniqueIds ?? [])],
          selection: preset.selection.map((entry) => ({ ...entry })),
          rollType: preset.rollType,
          options: { ...defaultBleachWtmRollPresetOptions(), ...preset.options },
          reiatsuCost: preset.reiatsuCost ?? 0,
          effectCosts: (preset.effectCosts ?? []).map((cost) => ({ ...cost })),
          customCounterCosts: (preset.customCounterCosts ?? []).map((cost) => ({ ...cost })),
        }
      : {
          name: '',
          abilityIds: [],
          quincyTechniqueIds: [],
          selection: [],
          rollType: 'check',
          options: defaultBleachWtmRollPresetOptions(),
          reiatsuCost: 0,
          effectCosts: [],
          customCounterCosts: [],
        };
    sanitizePresetOptions(data, presetEditor);

    const dialog = document.createElement('dialog');
    dialog.className = 'bleach-wtm-preset-dialog';
    const head = el('div', 'bleach-wtm-preset-dialog-head');
    const titles = el('div', 'bleach-wtm-preset-dialog-titles');
    titles.append(
      el('p', 'eyebrow', 'Bleach-WTM'),
      el('h2', '', preset ? 'Редактировать пресет' : 'Новый пресет'),
      el('p', 'panel-note', 'Готовое действие: комбинация, модификаторы и способности сохраняются вместе.'),
    );
    const close = el('button', 'icon-button', '×');
    close.type = 'button';
    close.title = 'Закрыть';
    close.setAttribute('aria-label', 'Закрыть редактор пресета');
    close.addEventListener('click', closePresetDialog);
    head.append(titles, close);

    const body = el('div', 'bleach-wtm-preset-dialog-body');
    const footer = el('div', 'bleach-wtm-preset-dialog-actions');
    const error = el('p', 'bleach-wtm-preset-dialog-error');
    error.hidden = true;
    error.setAttribute('role', 'alert');
    presetErrorHost = error;
    const cancel = el('button', 'secondary', 'Отмена');
    cancel.type = 'button';
    cancel.addEventListener('click', closePresetDialog);
    const save = el('button', '', 'Сохранить');
    save.type = 'button';
    footer.append(error, cancel, save);

    const refresh = (): void => {
      const top = body.scrollTop;
      const mechanicsTop = body.querySelector<HTMLElement>('.bleach-wtm-preset-mechanics-scroll')?.scrollTop ?? 0;
      const abilitiesTop = body.querySelector<HTMLElement>('.bleach-wtm-preset-ability-slots')?.scrollTop ?? 0;
      body.replaceChildren(renderPresetEditor(data, refresh));
      body.scrollTop = top;
      const mechanics = body.querySelector<HTMLElement>('.bleach-wtm-preset-mechanics-scroll');
      if (mechanics) mechanics.scrollTop = mechanicsTop;
      const abilities = body.querySelector<HTMLElement>('.bleach-wtm-preset-ability-slots');
      if (abilities) abilities.scrollTop = abilitiesTop;
    };
    refresh();

    let saving = false;
    save.addEventListener('click', () => {
      if (saving) return;
      saving = true;
      save.disabled = true;
      void savePresetEditor(data).then((ok) => {
        saving = false;
        if (!ok) {
          save.disabled = false;
          return;
        }
        closePresetDialog();
        rerender();
      });
    });

    dialog.append(head, body, footer);
    dialog.addEventListener('close', () => {
      if (presetDialog !== dialog) return;
      presetDialog = undefined;
      presetEditor = undefined;
      presetErrorHost = undefined;
      dialog.remove();
    });
    document.body.append(dialog);
    presetDialog = dialog;
    dialog.showModal();
  }

  function renderPresetCard(
    data: BleachWtmV4SheetData,
    options: SystemSheetRenderOptions,
    preset: BleachWtmRollPreset,
  ): HTMLElement {
    const card = el('article', 'bleach-wtm-preset-card');
    const head = el('div', 'bleach-wtm-preset-head');
    const titleWrap = el('div', 'bleach-wtm-preset-title');
    titleWrap.append(el('strong', 'bleach-wtm-preset-name', preset.name || 'Без названия'));
    const badges = el('div', 'bleach-wtm-preset-badges');
    badges.append(el('span', `bleach-wtm-preset-type is-${preset.rollType}`, preset.rollType === 'attack' ? 'Атака' : 'Проверка'));
    if ((preset.reiatsuCost ?? 0) > 0) {
      badges.append(el('span', 'bleach-wtm-preset-option-badge', `Реяцу ${preset.reiatsuCost}`));
    }
    if (preset.options.diceModifier) {
      badges.append(el('span', 'bleach-wtm-preset-option-badge', `Кубики ${preset.options.diceModifier > 0 ? '+' : ''}${preset.options.diceModifier}`));
    }
    if (preset.rollType === 'attack' && preset.options.attackDamageModifier) {
      badges.append(el(
        'span',
        'bleach-wtm-preset-option-badge',
        `Урон ${preset.options.attackDamageModifier > 0 ? '+' : ''}${preset.options.attackDamageModifier}`,
      ));
    }
    if (preset.rollType === 'attack' && preset.options.hadoEnabled) {
      badges.append(el('span', 'bleach-wtm-preset-hado-badge', preset.options.hadoDamage
        ? `Хадо ${preset.options.hadoDamage}`
        : 'Хадо'));
    }
    if (preset.rollType === 'attack' && preset.options.heiligPfeil) {
      badges.append(el('span', 'bleach-wtm-preset-option-badge', `Heilig Pfeil ${preset.options.heiligPfeil}`));
    }
    for (const cost of preset.effectCosts ?? []) {
      badges.append(el(
        'span',
        'bleach-wtm-preset-effect-badge',
        `${BLEACH_WTM_EFFECT_COST_LABELS[cost.resource]} −${cost.amount}`,
      ));
    }
    for (const cost of preset.customCounterCosts ?? []) {
      const counter = (data.customCounters ?? []).find((entry) => entry.id === cost.counterId);
      if (!counter) continue;
      badges.append(el(
        'span',
        'bleach-wtm-preset-effect-badge',
        `${counter.name} −${cost.amount}`,
      ));
    }
    titleWrap.append(badges);
    head.append(titleWrap);

    const actions = el('div', 'bleach-wtm-preset-actions');
    const runBtn = el('button', 'bleach-wtm-preset-run', 'Бросок');
    runBtn.type = 'button';
    runBtn.disabled = !options.canRoll;
    runBtn.addEventListener('click', () => {
      if (!currentSheet || !options.canRoll) return;
      void services().command('dice:bleach', {
        sheetId: currentSheet.id,
        presetId: preset.id,
        tokenId: resolveOpenSheetToken(currentSheet.id)?.id,
      });
    });
    actions.append(runBtn);
    if (options.editing && options.canEdit) {
      const editBtn = el('button', 'secondary', 'Изм.');
      editBtn.type = 'button';
      editBtn.addEventListener('click', () => openPresetDialog(data, preset));
      const delBtn = el('button', 'secondary danger-text', '×');
      delBtn.type = 'button';
      delBtn.title = 'Удалить пресет';
      delBtn.addEventListener('click', () => {
        void sendSheetCommand('sheet:bleach:preset:delete', { id: preset.id });
      });
      actions.append(editBtn, delBtn);
    }
    head.append(actions);
    card.append(head);

    const formula = el('div', 'bleach-wtm-preset-formula');
    formula.textContent = presetSelectionLabel(data, preset.selection);
    card.append(formula);

    const abilityIds = preset.abilityIds?.length
      ? preset.abilityIds
      : preset.abilityId ? [preset.abilityId] : [];
    const abilities = [...new Set(abilityIds)]
      .map((id) => data.abilities.find((entry) => entry.id === id))
      .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
    if (abilities.length) {
      const main = el('div', 'bleach-wtm-preset-main-ability');
      main.append(el('span', 'bleach-wtm-preset-main-label', 'Способности для чата'));
      const names = el('div', 'bleach-wtm-preset-ability-names');
      for (const ability of abilities) {
        names.append(el('span', 'bleach-wtm-preset-ability-name', ability.name || 'Способность'));
      }
      main.append(names);
      card.append(main);
    }
    return card;
  }

  function renderTechniquesTab(data: BleachWtmV4SheetData, options: SystemSheetRenderOptions): HTMLElement {
    const wrap = el('div', 'bleach-wtm-techniques');

    const head = el('div', 'bleach-wtm-techniques-head');
    const headings = el('div', 'bleach-wtm-techniques-headings');
    headings.append(
      el('h3', '', 'Готовые приёмы'),
      el('p', 'panel-note', 'Сохранённый способ запуска обычного броска. Все значения пересчитываются по текущему листу.'),
    );
    head.append(headings);
    if (options.editing && options.canEdit) {
      const addBtn = el('button', 'bleach-wtm-preset-add', '＋ Пресет');
      addBtn.type = 'button';
      addBtn.addEventListener('click', () => openPresetDialog(data));
      head.append(addBtn);
    }
    wrap.append(head);

    const presets = [...(data.presets ?? [])].sort((left, right) => left.orderIndex - right.orderIndex);
    if (!presets.length) {
      wrap.append(el('p', 'panel-note', options.editing && options.canEdit
        ? 'Пресетов пока нет. Нажмите «＋ Пресет», чтобы сохранить комбинацию.'
        : 'Пресетов пока нет.'));
      return wrap;
    }
    const list = el('div', 'bleach-wtm-presets-list');
    const canReorder = options.editing && options.canEdit;
    let draggingPresetId: string | undefined;
    const clearDropMarks = () => {
      for (const node of list.querySelectorAll('.is-drop-before, .is-drop-after')) {
        node.classList.remove('is-drop-before', 'is-drop-after');
      }
    };
    for (const preset of presets) {
      const card = renderPresetCard(data, options, preset);
      card.dataset.presetId = preset.id;
      if (canReorder) {
        card.draggable = true;
        const head = card.querySelector<HTMLElement>('.bleach-wtm-preset-head');
        if (head) {
          const grip = el('span', 'bleach-wtm-preset-drag', '⋮⋮');
          grip.title = 'Перетащить для изменения порядка';
          grip.setAttribute('aria-hidden', 'true');
          head.prepend(grip);
        }
        card.addEventListener('dragstart', (event) => {
          const target = event.target;
          if (target instanceof HTMLElement && target.closest('button, input, select, textarea, a')) {
            event.preventDefault();
            return;
          }
          draggingPresetId = preset.id;
          card.classList.add('is-dragging');
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', preset.id);
          }
        });
        card.addEventListener('dragend', () => {
          draggingPresetId = undefined;
          card.classList.remove('is-dragging', 'is-drop-before', 'is-drop-after');
          clearDropMarks();
        });
        card.addEventListener('dragover', (event) => {
          if (!draggingPresetId || draggingPresetId === preset.id) return;
          event.preventDefault();
          if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
          const rect = card.getBoundingClientRect();
          const before = event.clientY < rect.top + rect.height / 2;
          card.classList.toggle('is-drop-before', before);
          card.classList.toggle('is-drop-after', !before);
        });
        card.addEventListener('dragleave', () => {
          card.classList.remove('is-drop-before', 'is-drop-after');
        });
        card.addEventListener('drop', (event) => {
          if (!draggingPresetId || draggingPresetId === preset.id) return;
          event.preventDefault();
          const rect = card.getBoundingClientRect();
          const before = event.clientY < rect.top + rect.height / 2;
          const movingId = draggingPresetId;
          draggingPresetId = undefined;
          card.classList.remove('is-drop-before', 'is-drop-after');
          const ids = presets.map((entry) => entry.id);
          const fromIndex = ids.indexOf(movingId);
          if (fromIndex < 0) return;
          ids.splice(fromIndex, 1);
          let toIndex = ids.indexOf(preset.id);
          if (toIndex < 0) return;
          if (!before) toIndex += 1;
          ids.splice(toIndex, 0, movingId);
          void sendOptimisticSheetCommand('sheet:bleach:preset:reorder', { orderedIds: ids }, (draft) => {
            const byId = new Map((draft.presets ?? []).map((entry) => [entry.id, entry]));
            draft.presets = ids
              .map((id, idx) => {
                const item = byId.get(id);
                return item ? { ...item, orderIndex: idx } : undefined;
              })
              .filter((entry): entry is BleachWtmRollPreset => Boolean(entry));
          });
        });
      }
      list.append(card);
    }
    wrap.append(list);
    return wrap;
  }

  function toggleComponentSelection(ref: BleachStatRef): void {
    selectedComponents = toggleBleachStatSelection(selectedComponents, ref);
    selectionNotice = '';
    rerender();
  }

  function renderStatsTab(data: BleachWtmV4SheetData, options: SystemSheetRenderOptions): HTMLElement {
    const wrap = el('div', 'bleach-wtm-stats-tab');

    if (options.editing) {
      const modCard = el('section', 'bleach-wtm-panel-card');
      modCard.append(el('h3', '', 'Ситуационные модификаторы'));
      const modGrid = el('div', 'bleach-wtm-modifiers-grid');
      const modifierFields: Array<{ key: keyof BleachWtmV4SheetData['modifiers']; label: string }> = [
        { key: 'hp', label: 'Модификатор здоровья' },
        { key: 'reiatsu', label: 'Модификатор Реяцу' },
        { key: 'speed', label: 'Модификатор скорости' },
        { key: 'strength', label: 'Модификатор Силы' },
      ];
      for (const field of modifierFields) {
        const input = el('input');
        input.type = 'number';
        input.dataset.bleachField = `modifier:${field.key}`;
        input.min = String(BLEACH_WTM_LIMITS.modifierMin);
        input.max = String(BLEACH_WTM_LIMITS.modifierMax);
        input.value = String(data.modifiers[field.key]);
        input.addEventListener('change', () => {
          const parsed = Number.parseInt(input.value, 10);
          if (!Number.isSafeInteger(parsed) || parsed < BLEACH_WTM_LIMITS.modifierMin || parsed > BLEACH_WTM_LIMITS.modifierMax) {
            input.value = String(data.modifiers[field.key]);
            return;
          }
          void sendOptimisticSheetCommand('sheet:bleach:stats:update', { modifiers: { [field.key]: parsed } }, (draft) => {
            draft.modifiers[field.key] = parsed;
          });
        });
        modGrid.append(labeled(field.label, input));
      }
      modCard.append(modGrid);
      wrap.append(modCard);
    } else if (data.modifiers.hp || data.modifiers.reiatsu || data.modifiers.speed || data.modifiers.strength) {
      const activeMods: string[] = [];
      if (data.modifiers.hp) activeMods.push(`Здоровье ${data.modifiers.hp > 0 ? '+' : ''}${data.modifiers.hp}`);
      if (data.modifiers.reiatsu) activeMods.push(`Реяцу ${data.modifiers.reiatsu > 0 ? '+' : ''}${data.modifiers.reiatsu}`);
      if (data.modifiers.speed) activeMods.push(`Скорость ${data.modifiers.speed > 0 ? '+' : ''}${data.modifiers.speed}`);
      if (data.modifiers.strength) activeMods.push(`Сила ${data.modifiers.strength > 0 ? '+' : ''}${data.modifiers.strength}`);
      const modSummary = el('div', 'bleach-wtm-modifiers-summary', `Ситуационные модификаторы: ${activeMods.join(' · ')}`);
      wrap.append(modSummary);
    }

    const renderGroupGrid = (
      heading: string,
      kind: 'attribute' | 'skill',
      itemsByCategory: Record<'physical' | 'social' | 'mental', ReadonlyArray<{ key: string; label: string; value: number }>>,
    ): HTMLElement => {
      const section = el('section', `bleach-wtm-stats-section is-${kind === 'attribute' ? 'attributes' : 'skills'}`);
      section.append(el('h3', '', heading));
      const columns = el('div', 'bleach-wtm-category-columns');
      for (const category of BLEACH_WTM_CATEGORY_KEYS) {
        const col = el('div', 'bleach-wtm-category-col');
        col.append(el('h4', 'bleach-wtm-category-title', BLEACH_WTM_CATEGORY_LABELS[category]));
        const list = el('div', 'bleach-wtm-stat-rows');
        for (const item of itemsByCategory[category]) {
          const isSelected = selectedComponents.some((entry) => entry.kind === kind && entry.key === item.key);
          const isHighlightedSkill = kind === 'skill' && BLEACH_WTM_HIGHLIGHTED_SKILL_KEYS.has(item.key);
          const row = el('div', `bleach-wtm-stat-row${isSelected ? ' is-selected' : ''}${isHighlightedSkill ? ' is-key-skill' : ''}`);
          const selectBtn = el('button', 'bleach-wtm-stat-select', item.label);
          selectBtn.type = 'button';
          selectBtn.setAttribute('aria-pressed', String(isSelected));
          selectBtn.addEventListener('click', () => toggleComponentSelection({ kind, key: item.key }));
          row.append(selectBtn);

          if (options.editing) {
            const input = el('input', 'bleach-wtm-stat-value-input');
            input.type = 'number';
            input.dataset.bleachField = `stat:${kind}:${item.key}`;
            input.min = '0';
            input.max = String(BLEACH_WTM_LIMITS.statMax);
            input.value = String(item.value);
            input.setAttribute('aria-label', item.label);
            input.addEventListener('change', () => {
              const raw = input.value.trim();
              const parsed = raw === '' ? 0 : Number.parseInt(raw, 10);
              if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > BLEACH_WTM_LIMITS.statMax) {
                input.value = String(item.value);
                return;
              }
              input.value = String(parsed);
              void sendOptimisticSheetCommand(
                'sheet:bleach:stats:update',
                { [kind === 'attribute' ? 'attributes' : 'skills']: { [item.key]: parsed } },
                (draft) => {
                  if (kind === 'attribute') {
                    draft.attributes[item.key as keyof typeof draft.attributes] = parsed;
                  } else {
                    draft.skills[item.key as keyof typeof draft.skills] = parsed;
                  }
                },
              );
            });
            row.append(input);
          } else {
            row.append(el('span', 'bleach-wtm-stat-val', String(item.value)));
          }
          list.append(row);
        }
        col.append(list);
        columns.append(col);
      }
      section.append(columns);
      return section;
    };

    const attrGroups = {
      physical: BLEACH_WTM_ATTRIBUTE_DEFINITIONS.filter((d) => d.category === 'physical').map((d) => ({ key: d.key, label: d.label, value: data.attributes[d.key] })),
      social: BLEACH_WTM_ATTRIBUTE_DEFINITIONS.filter((d) => d.category === 'social').map((d) => ({ key: d.key, label: d.label, value: data.attributes[d.key] })),
      mental: BLEACH_WTM_ATTRIBUTE_DEFINITIONS.filter((d) => d.category === 'mental').map((d) => ({ key: d.key, label: d.label, value: data.attributes[d.key] })),
    };
    const skillGroups = {
      physical: BLEACH_WTM_SKILL_DEFINITIONS.filter((d) => d.category === 'physical').map((d) => ({ key: d.key, label: d.label, value: data.skills[d.key] })),
      social: BLEACH_WTM_SKILL_DEFINITIONS.filter((d) => d.category === 'social').map((d) => ({ key: d.key, label: d.label, value: data.skills[d.key] })),
      mental: BLEACH_WTM_SKILL_DEFINITIONS.filter((d) => d.category === 'mental').map((d) => ({ key: d.key, label: d.label, value: data.skills[d.key] })),
    };

    wrap.append(
      renderGroupGrid('Атрибуты', 'attribute', attrGroups),
      renderGroupGrid('Навыки', 'skill', skillGroups),
    );
    wrap.prepend(renderRollTriggerBar(data, options));

    return wrap;
  }

  function renderAbilitiesTab(data: BleachWtmV4SheetData, options: SystemSheetRenderOptions): HTMLElement {
    const wrap = el('div', 'bleach-wtm-abilities-tab');
    const folders: readonly BleachWtmAbilityFolder[] = data.abilityFolders ?? [];
    const folderById = new Map(folders.map((folder) => [folder.id, folder]));

    const toolbar = el('div', 'bleach-wtm-toolbar');
    if (options.editing && options.canEdit) {
      toolbar.append(catalogUi.button());
    }
    if (options.editing) {
      const addBtn = el('button', 'secondary', abilityEditor && !abilityEditor.id ? 'Скрыть форму' : '＋ Добавить способность');
      addBtn.type = 'button';
      addBtn.addEventListener('click', () => {
        abilityEditor = abilityEditor && !abilityEditor.id
          ? undefined
          : { name: '', description: '', imageAssetId: null, linkedAbilityIds: [], folderId: null, tags: '', reiatsuCostNote: '' };
        rerender();
      });
      toolbar.append(addBtn);
    }
    if (options.editing && options.canEdit) {
      const addFolderBtn = el('button', 'secondary', folderEditor && !folderEditor.id ? 'Скрыть папку' : '＋ Папка');
      addFolderBtn.type = 'button';
      addFolderBtn.addEventListener('click', () => {
        folderEditor = folderEditor && !folderEditor.id ? undefined : { name: '' };
        pendingFolderDeleteId = undefined;
        rerender();
      });
      toolbar.append(addFolderBtn);
    }
    if (toolbar.children.length) wrap.append(toolbar);

    if (options.editing && options.canEdit && folderEditor) {
      const fEditor = folderEditor;
      const form = el('div', 'bleach-wtm-editor-card bleach-wtm-folder-editor');
      form.append(el('h3', '', fEditor.id ? 'Переименовать папку' : 'Новая папка'));
      const nameInput = el('input');
      nameInput.type = 'text';
      nameInput.maxLength = BLEACH_WTM_ABILITY_FOLDER_NAME_LIMIT;
      nameInput.value = fEditor.name;
      nameInput.placeholder = 'Название папки';
      nameInput.dataset.bleachField = 'ability-folder-name';
      nameInput.addEventListener('input', () => { fEditor.name = nameInput.value; });

      const actions = el('div', 'bleach-wtm-editor-actions');
      const saveBtn = el('button', '', fEditor.id ? 'Сохранить' : 'Создать');
      saveBtn.type = 'button';
      saveBtn.addEventListener('click', () => {
        const trimmed = fEditor.name.trim();
        if (!trimmed) {
          services().message('Введите название папки.', true);
          return;
        }
        const promise = fEditor.id
          ? sendSheetCommand('sheet:bleach:ability-folder:rename', { id: fEditor.id, name: trimmed })
          : sendSheetCommand('sheet:bleach:ability-folder:create', { name: trimmed });
        void promise.then((ok) => {
          if (ok) {
            folderEditor = undefined;
            rerender();
          }
        });
      });
      const cancelBtn = el('button', 'secondary', 'Отмена');
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', () => {
        folderEditor = undefined;
        rerender();
      });
      actions.append(saveBtn, cancelBtn);
      form.append(labeled('Название папки', nameInput), actions);
      wrap.append(form);
    }

    if (options.editing && abilityEditor) {
      const editor = abilityEditor;
      const form = el('div', 'bleach-wtm-editor-card');
      form.append(el('h3', '', editor.id ? 'Редактировать способность' : 'Новая способность'));

      const nameInput = el('input');
      nameInput.type = 'text';
      nameInput.maxLength = BLEACH_WTM_LIMITS.abilityName;
      nameInput.value = editor.name;
      nameInput.placeholder = 'Название способности';
      nameInput.addEventListener('input', () => { editor.name = nameInput.value; });

      const folderSelect = el('select', 'bleach-wtm-ability-folder-select');
      const noFolderOption = el('option', '', 'Несортированные');
      noFolderOption.value = '';
      folderSelect.append(noFolderOption);
      for (const folder of folders) {
        const option = el('option', '', folder.name);
        option.value = folder.id;
        folderSelect.append(option);
      }
      folderSelect.value = editor.folderId ?? '';
      folderSelect.addEventListener('change', () => {
        editor.folderId = folderSelect.value || null;
      });

      const tagsInput = el('input', 'bleach-wtm-ability-tags-input');
      tagsInput.type = 'text';
      tagsInput.maxLength = (BLEACH_ABILITY_TAG_LENGTH + 2) * BLEACH_ABILITY_TAGS_MAX;
      tagsInput.value = editor.tags;
      tagsInput.placeholder = 'Например: Прием Квинси, Атака';
      tagsInput.addEventListener('input', () => { editor.tags = tagsInput.value; });

      const reiatsuNoteInput = el('input', 'bleach-wtm-ability-reiatsu-note-input');
      reiatsuNoteInput.type = 'text';
      reiatsuNoteInput.maxLength = BLEACH_ABILITY_REIATSU_NOTE_LENGTH;
      reiatsuNoteInput.value = editor.reiatsuCostNote;
      reiatsuNoteInput.placeholder = 'Например: 2 или x';
      reiatsuNoteInput.addEventListener('input', () => { editor.reiatsuCostNote = reiatsuNoteInput.value; });

      const metaRow = el('div', 'bleach-wtm-ability-meta-fields');
      metaRow.append(
        labeled('Папка', folderSelect),
        labeled('Стоимость Реяцу', reiatsuNoteInput),
      );

      const descInput = el('textarea');
      descInput.rows = 4;
      descInput.maxLength = BLEACH_WTM_LIMITS.abilityDescription;
      descInput.value = editor.description;
      descInput.placeholder = 'Описание способности';
      descInput.addEventListener('input', () => { editor.description = descInput.value; });

      const imageRow = el('div', 'bleach-wtm-editor-image-row');
      imageRow.append(makeSheetPortrait(editor.imageAssetId, editor.name || 'Способность', 'bleach-wtm-ability-thumb', services().assetUrl));
      const pickBtn = el('button', 'secondary', 'Выбрать изображение');
      pickBtn.type = 'button';
      pickBtn.addEventListener('click', () => {
        services().openSheetAssetPicker({
          currentAssetId: editor.imageAssetId,
          select(assetId) {
            editor.imageAssetId = assetId;
            rerender();
          },
        });
      });
      imageRow.append(pickBtn);
      if (editor.imageAssetId) {
        const clearImg = el('button', 'secondary danger-text', 'Убрать');
        clearImg.type = 'button';
        clearImg.addEventListener('click', () => {
          editor.imageAssetId = null;
          rerender();
        });
        imageRow.append(clearImg);
      }

      const linkedBox = el('div', 'bleach-wtm-ability-links');
      linkedBox.append(el('span', 'bleach-wtm-field-label', 'Связанные способности'));
      const candidates = data.abilities.filter((entry) => entry.id !== editor.id);
      if (!candidates.length) {
        linkedBox.append(el('p', 'panel-note', 'На листе пока нет других способностей для связи.'));
      } else {
        const linkedGrid = el('div', 'bleach-wtm-ability-links-grid');
        for (const candidate of candidates) {
          const row = el('label', 'bleach-wtm-ability-link');
          const checkbox = el('input');
          checkbox.type = 'checkbox';
          checkbox.checked = editor.linkedAbilityIds.includes(candidate.id);
          checkbox.addEventListener('change', () => {
            if (checkbox.checked) {
              if (!editor.linkedAbilityIds.includes(candidate.id)) {
                editor.linkedAbilityIds.push(candidate.id);
              }
            } else {
              editor.linkedAbilityIds = editor.linkedAbilityIds.filter((id) => id !== candidate.id);
            }
          });
          row.append(checkbox, el('span', '', candidate.name || 'Способность'));
          linkedGrid.append(row);
        }
        linkedBox.append(linkedGrid);
        linkedBox.append(el('p', 'panel-note', 'Связи показываются вместе с броском пресета и не запускают отдельные механики.'));
      }

      const actions = el('div', 'bleach-wtm-editor-actions');
      const saveBtn = el('button', '', editor.id ? 'Сохранить' : 'Добавить');
      saveBtn.type = 'button';
      saveBtn.addEventListener('click', () => {
        const trimmedName = editor.name.trim();
        if (!trimmedName) {
          services().message('Введите название способности.', true);
          return;
        }
        const tags = editor.tags
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean)
          .filter((tag) => tag.length <= BLEACH_ABILITY_TAG_LENGTH)
          .filter((tag) => tag.toLocaleLowerCase() !== 'игромехан')
          .filter((tag, index, list) => list.findIndex((entry) => entry.toLowerCase() === tag.toLowerCase()) === index)
          .slice(0, BLEACH_ABILITY_TAGS_MAX);
        const reiatsuCostNote = editor.reiatsuCostNote.trim().slice(0, BLEACH_ABILITY_REIATSU_NOTE_LENGTH);
        const folderId = editor.folderId;
        const meta = {
          tags,
          reiatsuCostNote: reiatsuCostNote || null,
          folderId,
        };
        const promise = editor.id
          ? sendSheetCommand('sheet:bleach:ability:update', {
              id: editor.id,
              changes: {
                name: trimmedName,
                description: editor.description,
                imageAssetId: editor.imageAssetId,
                linkedAbilityIds: [...editor.linkedAbilityIds],
                ...meta,
              },
            })
          : sendSheetCommand('sheet:bleach:ability:create', {
              name: trimmedName,
              description: editor.description,
              imageAssetId: editor.imageAssetId,
              linkedAbilityIds: [...editor.linkedAbilityIds],
              ...meta,
            });
        void promise.then((ok) => {
          if (ok) {
            abilityEditor = undefined;
            rerender();
          }
        });
      });
      const cancelBtn = el('button', 'secondary', 'Отмена');
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', () => {
        abilityEditor = undefined;
        rerender();
      });
      actions.append(saveBtn, cancelBtn);
      form.append(
        labeled('Название', nameInput),
        metaRow,
        labeled('Теги (через запятую)', tagsInput),
        imageRow,
        labeled('Описание', descInput),
        actions,
      );
      wrap.append(form);
    }

    const focusId = focusedAbilityId;
    if (!data.abilities.length && !folders.length) {
      if (focusId) {
        focusedAbilityId = undefined;
        services().message('Способность не найдена. Возможно, она была удалена.', true);
      }
      wrap.append(el('p', 'panel-note', 'Способности пока не добавлены.'));
      return wrap;
    }

    if (focusId) {
      const target = data.abilities.find((entry) => entry.id === focusId);
      if (target?.folderId && folderById.has(target.folderId)) {
        expandedFolders.add(target.folderId);
      }
    }

    const searchRow = el('div', 'bleach-wtm-ability-search-row');
    const searchInput = el('input', 'bleach-wtm-ability-search');
    searchInput.type = 'search';
    searchInput.placeholder = 'Поиск способностей…';
    searchInput.value = abilitySearchQuery;
    searchInput.dataset.bleachField = 'ability-search';
    searchInput.setAttribute('aria-label', 'Поиск способностей');
    searchRow.append(searchInput);
    wrap.append(searchRow);

    const resultsHost = el('div', 'bleach-wtm-abilities-results');
    wrap.append(resultsHost);

    let focusFound = false;
    let draggingAbility: { id: string; groupKey: string } | undefined;

    const renderAbilityCard = (ability: BleachWtmAbility, folderBadgeName?: string, groupKey?: string): HTMLElement => {
      const card = el('article', 'bleach-wtm-ability-card');
      card.dataset.abilityId = ability.id;
      if (ability.id === focusId) {
        card.classList.add('is-focused');
        focusFound = true;
      }

      const head = el('div', 'bleach-wtm-ability-head');
      if (options.editing && options.canEdit && groupKey) {
        card.draggable = true;
        const grip = el('span', 'bleach-wtm-ability-drag', '⋮⋮');
        grip.title = 'Перетащить для изменения порядка';
        grip.setAttribute('aria-hidden', 'true');
        head.append(grip);
        card.addEventListener('dragstart', (event) => {
          const target = event.target;
          if (target instanceof HTMLElement && target.closest('button, input, select, textarea, a')) {
            event.preventDefault();
            return;
          }
          draggingAbility = { id: ability.id, groupKey };
          card.classList.add('is-dragging');
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', ability.id);
          }
        });
        card.addEventListener('dragend', () => {
          draggingAbility = undefined;
          card.classList.remove('is-dragging', 'is-drop-before', 'is-drop-after');
          for (const node of resultsHost.querySelectorAll('.is-drop-before, .is-drop-after')) {
            node.classList.remove('is-drop-before', 'is-drop-after');
          }
        });
        card.addEventListener('dragover', (event) => {
          if (!draggingAbility || draggingAbility.groupKey !== groupKey || draggingAbility.id === ability.id) return;
          event.preventDefault();
          if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
          const rect = card.getBoundingClientRect();
          const before = event.clientY < rect.top + rect.height / 2;
          card.classList.toggle('is-drop-before', before);
          card.classList.toggle('is-drop-after', !before);
        });
        card.addEventListener('dragleave', () => {
          card.classList.remove('is-drop-before', 'is-drop-after');
        });
        card.addEventListener('drop', (event) => {
          if (!draggingAbility || draggingAbility.groupKey !== groupKey || draggingAbility.id === ability.id) return;
          event.preventDefault();
          const rect = card.getBoundingClientRect();
          const before = event.clientY < rect.top + rect.height / 2;
          const movingId = draggingAbility.id;
          draggingAbility = undefined;
          card.classList.remove('is-drop-before', 'is-drop-after');
          const ids = data.abilities.map((entry) => entry.id);
          const fromIndex = ids.indexOf(movingId);
          if (fromIndex < 0) return;
          ids.splice(fromIndex, 1);
          let toIndex = ids.indexOf(ability.id);
          if (toIndex < 0) return;
          if (!before) toIndex += 1;
          ids.splice(toIndex, 0, movingId);
          void sendOptimisticSheetCommand('sheet:bleach:ability:reorder', { orderedIds: ids }, (draft) => {
            const byId = new Map(draft.abilities.map((entry) => [entry.id, entry]));
            draft.abilities = ids
              .map((id, idx) => {
                const item = byId.get(id);
                return item ? { ...item, orderIndex: idx } : undefined;
              })
              .filter((entry): entry is BleachWtmAbility => Boolean(entry));
          });
        });
      }
      head.append(makeSheetPortrait(ability.imageAssetId, ability.name, 'bleach-wtm-ability-thumb', services().assetUrl));
      const titleWrap = el('div', 'bleach-wtm-ability-title');
      const title = el('strong', 'bleach-wtm-ability-name', ability.name);
      titleWrap.append(title);
      const badges = el('div', 'bleach-wtm-ability-badges');
      if (ability.tier !== null) {
        badges.append(el('span', 'bleach-wtm-ability-tier', `Tier ${ability.tier}`));
      }
      if (ability.mechanicId) {
        badges.append(el('span', 'bleach-wtm-mechanic-badge', 'Игромех'));
      }
      if (ability.reiatsuCostNote) {
        badges.append(el('span', 'bleach-wtm-ability-reiatsu-note', `Реяцу: ${ability.reiatsuCostNote}`));
      }
      for (const tag of ability.tags ?? []) {
        badges.append(el('span', 'bleach-wtm-ability-tag', tag));
      }
      if (folderBadgeName) {
        badges.append(el('span', 'bleach-wtm-ability-folder-badge', `Папка: ${folderBadgeName}`));
      }
      if (badges.children.length) titleWrap.append(badges);
      head.append(titleWrap);

      const headActions = el('div', 'bleach-wtm-ability-actions');
      if (options.canEdit) {
        const refBtn = el('button', 'secondary', 'Ссылка');
        refBtn.type = 'button';
        refBtn.title = 'Отправить ссылку на способность в общую историю';
        refBtn.addEventListener('click', () => {
          void sendSheetCommand('sheet:bleach:ability:reference', { id: ability.id });
        });
        headActions.append(refBtn);
      }
      if (options.editing) {
        const editBtn = el('button', 'secondary', 'Изм.');
        editBtn.type = 'button';
        editBtn.addEventListener('click', () => {
          abilityEditor = {
            id: ability.id,
            name: ability.name,
            description: ability.description,
            imageAssetId: ability.imageAssetId,
            linkedAbilityIds: [...(ability.linkedAbilityIds ?? [])],
            folderId: ability.folderId && folderById.has(ability.folderId) ? ability.folderId : null,
            tags: (ability.tags ?? []).join(', '),
            reiatsuCostNote: ability.reiatsuCostNote ?? '',
          };
          rerender();
        });
        const delBtn = el('button', 'secondary danger-text', '×');
        delBtn.type = 'button';
        delBtn.title = 'Удалить способность';
        delBtn.addEventListener('click', () => {
          void sendSheetCommand('sheet:bleach:ability:delete', { id: ability.id });
        });
        headActions.append(editBtn, delBtn);
      }
      head.append(headActions);
      card.append(head);

      const linkedNames = (ability.linkedAbilityIds ?? [])
        .map((id) => data.abilities.find((entry) => entry.id === id)?.name)
        .filter((name): name is string => Boolean(name));
      if (linkedNames.length) {
        const linked = el('div', 'bleach-wtm-ability-linked');
        linked.append(el('span', 'bleach-wtm-ability-linked-label', 'Связанные:'), el('span', '', linkedNames.join(' · ')));
        card.append(linked);
      }

      const descText = ability.description.trim();
      const expanded = expandedAbilities.has(ability.id);
      const desc = el('div', `bleach-wtm-ability-desc${expanded ? ' is-expanded' : ''}`, descText || 'Описание отсутствует.');
      card.append(desc);
      if (descText.length > 140 || descText.includes('\n')) {
        const toggle = el('button', 'secondary bleach-wtm-expand-btn', expanded ? 'Свернуть' : 'Развернуть');
        toggle.type = 'button';
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.addEventListener('click', () => {
          if (expanded) expandedAbilities.delete(ability.id);
          else expandedAbilities.add(ability.id);
          renderAbilityResults();
        });
        card.append(toggle);
      }
      return card;
    };

    const renderAbilityResults = (): void => {
      resultsHost.replaceChildren();
      focusFound = false;
      const query = abilitySearchQuery.trim().toLowerCase();

      if (query) {
        const matched = data.abilities.filter((ability) => {
          return ability.name.toLowerCase().includes(query)
            || ability.description.toLowerCase().includes(query)
            || (ability.mechanicId !== null && 'игромех'.includes(query))
            || (ability.tags ?? []).some((tag) => tag.toLowerCase().includes(query));
        });
        if (!matched.length) {
          resultsHost.append(el('p', 'panel-note', `Ничего не найдено по запросу «${abilitySearchQuery.trim()}».`));
          return;
        }
        const list = el('div', 'bleach-wtm-abilities-list');
        for (const ability of matched) {
          const folderName = ability.folderId ? folderById.get(ability.folderId)?.name : undefined;
          list.append(renderAbilityCard(ability, folderName));
        }
        resultsHost.append(list);
        return;
      }

      const unsorted = data.abilities.filter((ability) => !ability.folderId || !folderById.has(ability.folderId));
      const unsortedSection = el('section', 'bleach-wtm-ability-group');
      const unsortedHead = el('div', 'bleach-wtm-ability-group-head');
      unsortedHead.append(
        el('h4', '', 'Несортированные способности'),
      );
      unsortedSection.append(unsortedHead);
      if (!unsorted.length) {
        unsortedSection.append(el('p', 'panel-note', folders.length ? 'Нет несортированных способностей.' : 'Способности пока не добавлены.'));
      } else {
        const list = el('div', 'bleach-wtm-abilities-list');
        for (const ability of unsorted) list.append(renderAbilityCard(ability, undefined, '__unsorted__'));
        unsortedSection.append(list);
      }
      resultsHost.append(unsortedSection);

      if (folders.length) {
        const foldersSection = el('section', 'bleach-wtm-ability-folders');
        for (const folder of folders) {
          const folderAbilities = data.abilities.filter((ability) => ability.folderId === folder.id);
          const isOpen = expandedFolders.has(folder.id);
          const folderCard = el('section', `bleach-wtm-folder${isOpen ? ' is-open' : ''}`);
          folderCard.dataset.folderId = folder.id;

          const head = el('div', 'bleach-wtm-folder-head');
          const toggleBtn = el('button', 'bleach-wtm-folder-toggle');
          toggleBtn.type = 'button';
          toggleBtn.setAttribute('aria-expanded', String(isOpen));
          toggleBtn.append(
            el('span', 'bleach-wtm-folder-caret', isOpen ? '▾' : '▸'),
            el('span', 'bleach-wtm-folder-name', folder.name),
          );
          toggleBtn.addEventListener('click', () => {
            if (expandedFolders.has(folder.id)) expandedFolders.delete(folder.id);
            else expandedFolders.add(folder.id);
            renderAbilityResults();
          });
          head.append(toggleBtn);

          if (options.editing && options.canEdit) {
            const folderActions = el('div', 'bleach-wtm-folder-actions');
            const renameBtn = el('button', 'secondary', 'Изм.');
            renameBtn.type = 'button';
            renameBtn.title = 'Переименовать папку';
            renameBtn.addEventListener('click', () => {
              folderEditor = { id: folder.id, name: folder.name };
              pendingFolderDeleteId = undefined;
              rerender();
            });
            const deleteBtn = el('button', 'secondary danger-text', '×');
            deleteBtn.type = 'button';
            deleteBtn.title = 'Удалить папку';
            deleteBtn.addEventListener('click', () => {
              pendingFolderDeleteId = pendingFolderDeleteId === folder.id ? undefined : folder.id;
              renderAbilityResults();
            });
            folderActions.append(renameBtn, deleteBtn);
            head.append(folderActions);
          }
          folderCard.append(head);

          if (options.editing && options.canEdit && pendingFolderDeleteId === folder.id) {
            const confirm = el('div', 'bleach-wtm-folder-confirm');
            confirm.append(el('span', '', `Удалить папку «${folder.name}»? Способности вернутся в несортированные.`));
            const yes = el('button', 'danger-text', 'Удалить');
            yes.type = 'button';
            yes.addEventListener('click', () => {
              pendingFolderDeleteId = undefined;
              expandedFolders.delete(folder.id);
              void sendSheetCommand('sheet:bleach:ability-folder:delete', { id: folder.id });
            });
            const no = el('button', 'secondary', 'Отмена');
            no.type = 'button';
            no.addEventListener('click', () => {
              pendingFolderDeleteId = undefined;
              renderAbilityResults();
            });
            confirm.append(yes, no);
            folderCard.append(confirm);
          }

          if (isOpen) {
            const body = el('div', 'bleach-wtm-folder-body');
            if (!folderAbilities.length) {
              body.append(el('p', 'panel-note', 'В этой папке пока нет способностей.'));
            } else {
              const list = el('div', 'bleach-wtm-abilities-list');
              for (const ability of folderAbilities) list.append(renderAbilityCard(ability, undefined, folder.id));
              body.append(list);
            }
            if (options.editing) {
              const footer = el('div', 'bleach-wtm-folder-footer');
              const addInFolderBtn = el('button', 'secondary bleach-wtm-folder-add-btn', '＋ Добавить способность');
              addInFolderBtn.type = 'button';
              addInFolderBtn.addEventListener('click', () => {
                abilityEditor = { name: '', description: '', imageAssetId: null, linkedAbilityIds: [], folderId: null, tags: '', reiatsuCostNote: '' };
                rerender();
              });
              footer.append(addInFolderBtn);
              body.append(footer);
            }
            folderCard.append(body);
          }

          foldersSection.append(folderCard);
        }
        resultsHost.append(foldersSection);
      }
    };

    searchInput.addEventListener('input', () => {
      abilitySearchQuery = searchInput.value;
      renderAbilityResults();
    });

    renderAbilityResults();

    if (focusId) {
      focusedAbilityId = undefined;
      if (!focusFound) {
        services().message('Способность не найдена. Возможно, она была удалена.', true);
      } else {
        requestAnimationFrame(() => {
          resultsHost.querySelector<HTMLElement>(`.bleach-wtm-ability-card[data-ability-id="${CSS.escape(focusId)}"]`)
            ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        });
      }
    }

    return wrap;
  }

  function renderNotesTab(data: BleachWtmV4SheetData, options: SystemSheetRenderOptions): HTMLElement {
    const derived = calculateBleachWtmDerived(data);
    const wrap = el('div', 'bleach-wtm-notes-tab');

    // Block 1: Опыт
    const expCard = el('section', 'bleach-wtm-panel-card');
    expCard.append(el('h3', '', 'Опыт'));

    const expSummary = el('div', 'bleach-wtm-exp-summary');
    const availableBlock = el('div', 'bleach-wtm-exp-box');
    availableBlock.append(el('span', 'bleach-wtm-stat-label', 'Имеющийся опыт'));
    if (options.canEdit) {
      const availableInput = el('input', 'bleach-wtm-exp-input');
      availableInput.type = 'number';
      availableInput.min = '0';
      availableInput.max = String(BLEACH_WTM_LIMITS.experienceMax);
      availableInput.value = String(data.experienceAvailable);
      availableInput.setAttribute('aria-label', 'Имеющийся опыт');
      availableInput.addEventListener('change', () => {
        const parsed = Number.parseInt(availableInput.value, 10);
        if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > BLEACH_WTM_LIMITS.experienceMax) {
          availableInput.value = String(data.experienceAvailable);
          return;
        }
        void sendOptimisticSheetCommand('sheet:bleach:stats:update', { experienceAvailable: parsed }, (draft) => {
          draft.experienceAvailable = parsed;
        });
      });
      availableBlock.append(availableInput);
    } else {
      availableBlock.append(el('strong', 'bleach-wtm-stat-value', String(data.experienceAvailable)));
    }

    const spentBlock = el('div', 'bleach-wtm-exp-box');
    spentBlock.append(
      el('span', 'bleach-wtm-stat-label', 'Потраченный опыт'),
      el('strong', 'bleach-wtm-stat-value', String(derived.experienceSpent)),
    );
    expSummary.append(availableBlock, spentBlock);
    expCard.append(expSummary);

    if (options.canEdit) {
      const toolbar = el('div', 'bleach-wtm-toolbar');
      const addExpense = el('button', 'secondary', expenseEditor && !expenseEditor.id ? 'Скрыть форму' : '＋ Расход опыта');
      addExpense.type = 'button';
      addExpense.addEventListener('click', () => {
        expenseEditor = expenseEditor && !expenseEditor.id
          ? undefined
          : { name: '', description: '', amount: 0 };
        rerender();
      });
      toolbar.append(addExpense);
      expCard.append(toolbar);
    }

    if (options.canEdit && expenseEditor) {
      const editor = expenseEditor;
      const form = el('div', 'bleach-wtm-editor-card');
      form.append(el('h4', '', editor.id ? 'Редактировать расход опыта' : 'Новый расход опыта'));
      const nameInput = el('input');
      nameInput.type = 'text';
      nameInput.maxLength = BLEACH_WTM_LIMITS.expenseName;
      nameInput.value = editor.name;
      nameInput.addEventListener('input', () => { editor.name = nameInput.value; });

      const amountInput = el('input');
      amountInput.type = 'number';
      amountInput.min = '0';
      amountInput.max = String(BLEACH_WTM_LIMITS.experienceMax);
      amountInput.value = String(editor.amount);
      amountInput.addEventListener('input', () => {
        const parsed = Number.parseInt(amountInput.value, 10);
        editor.amount = Number.isSafeInteger(parsed) ? parsed : 0;
      });

      const descInput = el('textarea');
      descInput.rows = 2;
      descInput.maxLength = BLEACH_WTM_LIMITS.expenseDescription;
      descInput.value = editor.description;
      descInput.addEventListener('input', () => { editor.description = descInput.value; });

      const actions = el('div', 'bleach-wtm-editor-actions');
      const saveBtn = el('button', '', editor.id ? 'Сохранить' : 'Добавить');
      saveBtn.type = 'button';
      saveBtn.addEventListener('click', () => {
        const trimmedName = editor.name.trim();
        if (!trimmedName) {
          services().message('Введите название расхода опыта.', true);
          return;
        }
        if (!Number.isSafeInteger(editor.amount) || editor.amount < 0 || editor.amount > BLEACH_WTM_LIMITS.experienceMax) {
          services().message('Количество опыта должно быть целым неотрицательным числом.', true);
          return;
        }
        const promise = editor.id
          ? sendSheetCommand('sheet:bleach:experience:update', {
              id: editor.id,
              changes: { name: trimmedName, description: editor.description, amount: editor.amount },
            })
          : sendSheetCommand('sheet:bleach:experience:create', {
              name: trimmedName,
              description: editor.description,
              amount: editor.amount,
            });
        void promise.then((ok) => {
          if (ok) {
            expenseEditor = undefined;
            rerender();
          }
        });
      });
      const cancelBtn = el('button', 'secondary', 'Отмена');
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', () => {
        expenseEditor = undefined;
        rerender();
      });
      actions.append(saveBtn, cancelBtn);
      form.append(labeled('Название', nameInput), labeled('Потраченный опыт', amountInput), labeled('Описание', descInput), actions);
      expCard.append(form);
    }

    if (!data.experienceExpenses.length) {
      expCard.append(el('p', 'panel-note', 'Записей о расходах опыта пока нет.'));
    } else {
      const tableWrap = el('div', 'bleach-wtm-table-wrap');
      const table = el('table', 'bleach-wtm-exp-table');
      const thead = el('thead');
      const headRow = el('tr');
      headRow.append(el('th', '', 'Название'), el('th', '', 'Описание'), el('th', '', 'Опыт'));
      if (options.canEdit) headRow.append(el('th', '', 'Действия'));
      thead.append(headRow);
      table.append(thead);

      const tbody = el('tbody');
      for (const expense of data.experienceExpenses) {
        const row = el('tr');
        row.append(
          el('td', 'bleach-wtm-exp-name', expense.name),
          el('td', 'bleach-wtm-exp-desc', expense.description || '—'),
          el('td', 'bleach-wtm-exp-amount', String(expense.amount)),
        );
        if (options.canEdit) {
          const actionsTd = el('td', 'bleach-wtm-exp-actions');
          const editBtn = el('button', 'secondary', 'Изм.');
          editBtn.type = 'button';
          editBtn.addEventListener('click', () => {
            expenseEditor = {
              id: expense.id,
              name: expense.name,
              description: expense.description,
              amount: expense.amount,
            };
            rerender();
          });
          const delBtn = el('button', 'secondary danger-text', '×');
          delBtn.type = 'button';
          delBtn.title = 'Удалить запись';
          delBtn.addEventListener('click', () => {
            void sendSheetCommand('sheet:bleach:experience:delete', { id: expense.id });
          });
          actionsTd.append(editBtn, delBtn);
          row.append(actionsTd);
        }
        tbody.append(row);
      }
      table.append(tbody);
      tableWrap.append(table);
      expCard.append(tableWrap);
    }
    wrap.append(expCard);

    // Block 2: Урон оружия
    const weaponCard = el('section', 'bleach-wtm-panel-card');
    weaponCard.append(el('h3', '', 'Урон оружия'));
    const weaponGrid = el('div', 'bleach-wtm-weapon-grid');

    const strBox = el('div', 'bleach-wtm-weapon-item');
    strBox.append(el('span', 'bleach-wtm-stat-label', 'Текущая Сила'), el('strong', '', String(data.attributes.strength)));

    const modBox = el('div', 'bleach-wtm-weapon-item');
    modBox.append(el('span', 'bleach-wtm-stat-label', 'Ситуационный мод. Силы'), el('strong', '', String(data.modifiers.strength)));

    const dmgModBox = el('div', 'bleach-wtm-weapon-item');
    if (options.canEdit) {
      const dmgInput = el('input', 'bleach-wtm-weapon-mod-input');
      dmgInput.type = 'number';
      dmgInput.dataset.bleachField = 'weapon:damageModifier';
      dmgInput.min = String(BLEACH_WTM_LIMITS.modifierMin);
      dmgInput.max = String(BLEACH_WTM_LIMITS.modifierMax);
      dmgInput.value = String(data.weaponDamageModifier);
      dmgInput.setAttribute('aria-label', 'Модификатор урона');
      dmgInput.addEventListener('change', () => {
        const parsed = Number.parseInt(dmgInput.value, 10);
        if (!Number.isSafeInteger(parsed) || parsed < BLEACH_WTM_LIMITS.modifierMin || parsed > BLEACH_WTM_LIMITS.modifierMax) {
          dmgInput.value = String(data.weaponDamageModifier);
          return;
        }
        void sendOptimisticSheetCommand('sheet:bleach:stats:update', { weaponDamageModifier: parsed }, (draft) => {
          draft.weaponDamageModifier = parsed;
        });
      });
      dmgModBox.append(labeled('Модификатор урона', dmgInput));
    } else {
      dmgModBox.append(el('span', 'bleach-wtm-stat-label', 'Модификатор урона'), el('strong', '', String(data.weaponDamageModifier)));
    }

    const totalBox = el('div', 'bleach-wtm-weapon-total');
    totalBox.append(
      el('span', 'bleach-wtm-stat-label', 'Итоговый урон'),
      el('strong', 'bleach-wtm-weapon-total-value', String(derived.weaponDamage)),
    );

    weaponGrid.append(strBox, modBox, dmgModBox, totalBox);
    weaponCard.append(weaponGrid);
    wrap.append(weaponCard);

    return wrap;
  }

  const DEFENDER_REQUIRED_MESSAGE = 'Откройте лист своего персонажа или подходящего токена, чтобы выполнить защитную реакцию';

  function resolveDefender(): { sheet: CharacterSheet; data: BleachWtmV4SheetData } | undefined {
    const state = services().getState();
    const identity = services().getIdentity();
    const sheet = state.openSheetId ? state.sheets?.find((entry) => entry.id === state.openSheetId) : undefined;
    if (!sheet || sheet.systemId !== context?.system.id || sheet.systemVersion !== context?.system.version) {
      services().message(DEFENDER_REQUIRED_MESSAGE, true);
      return undefined;
    }
    if (identity.role !== 'gm' && (sheet.kind !== 'character' || sheet.assignedPlayerId !== identity.participantId)) {
      services().message(DEFENDER_REQUIRED_MESSAGE, true);
      return undefined;
    }
    try {
      return { sheet, data: parseBleachWtmV4SheetData(sheet.systemData) };
    } catch {
      services().message(DEFENDER_REQUIRED_MESSAGE, true);
      return undefined;
    }
  }

  function reactionKindLabel(kind: BleachReactionKind): string {
    return kind === 'block' ? 'Блок' : kind === 'dodge' ? 'Уклонение' : 'Принять';
  }

  function reactionBaseDice(data: BleachWtmV4SheetData, kind: BleachReactionKind): number {
    if (kind === 'block') {
      const derived = calculateBleachWtmDerived(data);
      return bleachBlockBaseDiceCount({
        weaponDamage: derived.blockWeaponDamage,
        block: data.skills.block,
        blockDiceBonus: derived.blockDiceBonus,
      });
    }
    if (kind === 'dodge') {
      return bleachDodgeBaseDiceCount({ agility: data.attributes.agility, hoho: data.skills.hoho });
    }
    return 0;
  }

  function openReactionPopover(attack: DiceRollEntry, kind: 'block' | 'dodge'): void {
    const snapshot = attack.bleachAttack;
    if (!snapshot) return;
    const defender = resolveDefender();
    if (!defender) return;
    const baseDice = reactionBaseDice(defender.data, kind);

    const overlay = el('div', 'bleach-reaction-overlay');
    const popover = el('div', 'bleach-reaction-popover');
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', `Защитная реакция: ${reactionKindLabel(kind)}`);
    popover.append(el('h3', 'bleach-reaction-title', reactionKindLabel(kind)));

    const meta = el('div', 'bleach-reaction-meta');
    meta.append(
      el('span', '', `Атакует: ${snapshot.characterName}`),
      el('span', '', `Защищается: ${defender.sheet.characterName || 'Без имени'}`),
    );
    popover.append(meta);

    const derived = calculateBleachWtmDerived(defender.data);
    const formulas = el('div', 'bleach-reaction-formulas');
    const rollFormula = el('span', 'bleach-reaction-formula');
    if (kind === 'block') {
      const abilityLabel = derived.weaponProfileName ? 'Рука' : 'способность';
      const parts = [`Сила ${defender.data.attributes.strength}`];
      if (defender.data.modifiers.strength) parts.push(`мод. Силы ${defender.data.modifiers.strength}`);
      if (defender.data.weaponDamageModifier) parts.push(`урон ${defender.data.weaponDamageModifier}`);
      if (derived.weaponDamageBonus) parts.push(`${abilityLabel} ${derived.weaponDamageBonus}`);
      parts.push(`Блок ${defender.data.skills.block}`, 'база 1');
      if (derived.blockDiceBonus) parts.push(`бонус ${abilityLabel.toLowerCase()} ${derived.blockDiceBonus}`);
      rollFormula.textContent = `Кубики: ${parts.join(' + ')} = ${baseDice}d10`;
    } else {
      rollFormula.textContent = `Кубики: Ловкость ${defender.data.attributes.agility} + Хохо ${defender.data.skills.hoho} = ${baseDice}d10`;
    }
    const damageFormula = el('span', 'bleach-reaction-formula is-result');
    if (kind === 'block') {
      damageFormula.textContent = `Урон: ${snapshot.successes} + ${snapshot.weaponDamage} − успехи блока, минимум 1.`;
    } else {
      const margin = snapshot.successes - derived.speed;
      const failedDamage = Math.max(0, snapshot.successes + snapshot.weaponDamage - derived.speed);
      damageFormula.textContent = `Уклонение: успехи > ${snapshot.successes} − ${derived.speed} = ${margin} — урон 0. Иначе: ${snapshot.successes} + ${snapshot.weaponDamage} − ${derived.speed} = ${failedDamage}.`;
    }
    formulas.append(rollFormula, damageFormula);
    popover.append(formulas);

    const modifierInput = el('input');
    modifierInput.type = 'number';
    modifierInput.min = String(-BLEACH_DICE_MODIFIER_LIMIT);
    modifierInput.max = String(BLEACH_DICE_MODIFIER_LIMIT);
    modifierInput.step = '1';
    modifierInput.value = '0';
    popover.append(labeled('Модификатор кубиков', modifierInput, 'bleach-wtm-field bleach-reaction-field'));

    const preview = el('strong', 'bleach-reaction-preview');
    const reiryoku = el('span', 'bleach-reaction-reiryoku', `Рейреку: ${defender.data.reiryokuLevel} · не расходуется`);
    const previewRow = el('div', 'bleach-reaction-total-row');
    previewRow.append(preview, reiryoku);
    const error = el('p', 'panel-note error-text');
    error.hidden = true;
    const actions = el('div', 'bleach-reaction-form-actions');
    const cancel = el('button', 'secondary bleach-reaction-form-cancel', 'Отмена');
    cancel.type = 'button';
    const submit = el('button', 'bleach-reaction-form-submit', `Бросить ${reactionKindLabel(kind)}`);
    submit.type = 'button';
    actions.append(cancel, submit);
    popover.append(previewRow, error, actions);
    overlay.append(popover);

    const readModifier = (): number | undefined => {
      const parsed = Number.parseInt(modifierInput.value, 10);
      if (!Number.isSafeInteger(parsed) || Math.abs(parsed) > BLEACH_DICE_MODIFIER_LIMIT) {
        error.textContent = `Модификатор должен быть целым числом в пределах ±${BLEACH_DICE_MODIFIER_LIMIT}.`;
        error.hidden = false;
        return undefined;
      }
      return parsed;
    };

    const sync = (): void => {
      const modifier = readModifier();
      if (modifier === undefined) {
        preview.textContent = '';
        submit.disabled = true;
        return;
      }
      const check = computeBleachDiceCount(baseDice, modifier);
      if (!check.ok) {
        preview.textContent = check.error;
        preview.classList.add('is-error');
        submit.disabled = true;
        return;
      }
      preview.textContent = `Итог: ${check.diceCount}d10`;
      preview.classList.remove('is-error');
      error.hidden = true;
      submit.disabled = false;
    };

    let submitting = false;
    cancel.addEventListener('click', () => overlay.remove());
    modifierInput.addEventListener('input', sync);
    submit.addEventListener('click', () => {
      if (submitting) return;
      const modifier = readModifier();
      if (modifier === undefined) return;
      const check = computeBleachDiceCount(baseDice, modifier);
      if (!check.ok) {
        error.textContent = check.error;
        error.hidden = false;
        return;
      }
      submitting = true;
      submit.disabled = true;
      submit.textContent = 'Бросок…';
      const tokenId = resolveOpenSheetToken(defender.sheet.id)?.id;
      void services().command('sheet:bleach:reaction:create', {
        sheetId: defender.sheet.id,
        tokenId,
        attackId: attack.id,
        kind,
        diceModifier: modifier,
      }).then((ok) => {
        submitting = false;
        if (ok) {
          overlay.remove();
          return;
        }
        submit.disabled = false;
        submit.textContent = `Бросить ${reactionKindLabel(kind)}`;
        error.textContent = 'Не удалось выполнить защитную реакцию.';
        error.hidden = false;
      });
    });

    sync();
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) overlay.remove();
    });
    document.body.append(overlay);
    modifierInput.focus();
    modifierInput.select();
  }

  function acceptAttack(attack: DiceRollEntry): void {
    const defender = resolveDefender();
    if (!defender || !attack.bleachAttack) return;
    void services().command('sheet:bleach:reaction:create', {
      sheetId: defender.sheet.id,
      tokenId: resolveOpenSheetToken(defender.sheet.id)?.id,
      attackId: attack.id,
      kind: 'accept',
    });
  }

  function renderReactionActions(attack: DiceRollEntry): HTMLElement {
    const actions = el('div', 'bleach-reaction-actions');
    const kinds: readonly BleachReactionKind[] = attack.bleachAttack?.undodgeable
      ? ['block', 'accept']
      : ['block', 'dodge', 'accept'];
    for (const kind of kinds) {
      const button = el('button', `secondary bleach-reaction-action is-${kind}`, reactionKindLabel(kind));
      button.type = 'button';
      if (kind === 'block' && attack.bleachAttack?.unblockable) {
        button.disabled = true;
        button.title = 'Эту атаку нельзя заблокировать: применён Durchschlag.';
        button.setAttribute('aria-label', `${reactionKindLabel(kind)} недоступен для этой атаки`);
        button.classList.add('is-unavailable');
      }
      button.addEventListener('click', () => {
        if (kind === 'accept') acceptAttack(attack);
        else openReactionPopover(attack, kind);
      });
      actions.append(button);
    }
    return actions;
  }

  function reactionRollDetails(reaction: BleachReactionSnapshot): BleachRollDetails {
    return {
      mode: 'custom',
      label: reactionKindLabel(reaction.kind),
      characterName: reaction.characterName,
      isNpc: reaction.isNpc,
      components: [],
      baseDiceCount: reaction.baseDiceCount,
      diceModifier: reaction.diceModifier,
      diceCount: reaction.diceCount,
      reiryokuLevel: reaction.reiryokuLevel ?? 0,
      reiryokuUsed: reaction.reiryokuUsed ?? 0,
      reiryokuRemaining: reaction.reiryokuRemaining ?? reaction.reiryokuLevel ?? 0,
      successes: reaction.successes,
      criticalFailures: reaction.criticalFailures,
      criticalSuccesses: reaction.criticalSuccesses,
      dice: reaction.dice.map((entry) => ({ ...entry })),
    };
  }

  function renderReactionCard(roll: DiceRollEntry): HTMLElement {
    const reaction = roll.bleachReaction!;
    const card = el('article', `bleach-reaction-card is-${reaction.kind}${reaction.status === 'cancelled' ? ' is-cancelled' : ''}`);
    const head = el('div', 'bleach-reaction-card-head');
    head.append(el('strong', '', `${reactionKindLabel(reaction.kind)} · ${reaction.characterName}`));
    if (reaction.status === 'cancelled') head.append(el('span', 'bleach-reaction-status', 'Отменена'));
    card.append(head);

    if (reaction.kind !== 'accept') card.append(renderBleachRollCard(reactionRollDetails(reaction)));

    const details = el('div', 'bleach-reaction-details');
    const actorLine = reaction.userId === roll.authorId
      ? reaction.userName
      : `${roll.authorName} за ${reaction.userName}`;
    details.append(el('span', '', `Защищающийся: ${actorLine}`));

    if (reaction.kind === 'block') {
      const rawDamage = reaction.attackSuccesses + reaction.attackWeaponDamage - reaction.successes;
      details.append(
        el('span', '', `Атака: ${reaction.attackSuccesses} успехов · урон оружия ${reaction.attackWeaponDamage}`),
        el('span', '', `Блок: ${reaction.successes} успехов`),
        el('strong', 'bleach-reaction-damage', `Входящий урон: ${reaction.incomingDamage}`),
      );
      if (rawDamage < 1) {
        details.append(el('span', '', `Применён минимум урона: 1 (расчёт ${rawDamage}).`));
      }
    } else if (reaction.kind === 'dodge') {
      const speed = reaction.speed;
      if (speed === null) {
        details.append(
          el('span', '', `Атака: ${reaction.attackSuccesses} успехов · урон оружия ${reaction.attackWeaponDamage}`),
          el('span', '', `Скорость защищающегося: —`),
          el('span', '', `Уклонение: ${reaction.successes} успехов`),
          el('strong', 'bleach-reaction-damage', `Входящий урон: ${reaction.incomingDamage}`),
        );
      } else {
        const resolution = describeBleachDodgeResult(
          reaction.attackSuccesses,
          reaction.attackWeaponDamage,
          reaction.successes,
          speed,
        );
        details.append(
          el('span', '', `Атака: ${reaction.attackSuccesses} успехов`),
          el('span', '', `Скорость: ${speed}`),
          el('span', '', `Уклонение: ${reaction.successes} успехов`),
          el('span', '', resolution.condition),
          el('span', '', `Результат: ${resolution.result}`),
          el('strong', 'bleach-reaction-damage', `Входящий урон: ${resolution.damage}`),
        );
      }
    } else {
      const parentAttack = (services().getState().diceRolls ?? []).find((entry) => entry.id === reaction.attackId)?.bleachAttack;
      const speed = reaction.speed;
      if (parentAttack?.fixedDamage) {
        details.append(
          el('span', '', 'Бросок не выполняется, Рейреку не расходуется.'),
          el('span', '', `Фиксированный урон: ${reaction.attackWeaponDamage}`),
          el('strong', 'bleach-reaction-damage', `Входящий урон: ${reaction.incomingDamage}`),
        );
      } else if (speed === null) {
        details.append(
          el('span', '', 'Бросок не выполняется, Рейреку не расходуется.'),
          el('span', '', `Атака: ${reaction.attackSuccesses} успехов · урон оружия ${reaction.attackWeaponDamage}`),
          el('span', '', 'Скорость защищающегося: —'),
          el('strong', 'bleach-reaction-damage', `Входящий урон: ${reaction.incomingDamage}`),
        );
      } else {
        const resolution = describeBleachAcceptResult(
          reaction.attackSuccesses,
          reaction.attackWeaponDamage,
          speed,
        );
        details.append(
          el('span', '', 'Бросок не выполняется, Рейреку не расходуется.'),
          el('span', '', `Атака: ${reaction.attackSuccesses} успехов · урон оружия ${reaction.attackWeaponDamage}`),
          el('span', '', `Скорость: ${speed}`),
          el('span', '', resolution.formula),
          el('strong', 'bleach-reaction-damage', `Входящий урон: ${resolution.damage}`),
        );
      }
    }

    if (reaction.revanchaGained) {
      details.append(el('span', 'bleach-reaction-revancha', `Получено Revancha: ${reaction.revanchaGained}`));
    }
    if (reaction.hierroReduced) {
      details.append(el('span', 'bleach-reaction-hierro', `Иерро снизило урон на ${reaction.hierroReduced}.`));
    }
    if (reaction.status === 'cancelled' && reaction.cancelledByName) {
      details.append(el('span', 'bleach-reaction-cancelled-by', `Отменил: ${reaction.cancelledByName}`));
    }
    card.append(details);
    return card;
  }

  function renderAttackCard(roll: DiceRollEntry): HTMLElement {
    const attack = roll.bleachAttack!;
    const card = el('article', `bleach-attack-card${attack.fixedDamage ? ' is-fixed-damage' : ''}`);
    if (attack.fixedDamage) {
      const summary = el('div', 'bleach-attack-summary');
      summary.append(el('strong', '', `Атака: ${attack.label || 'Неизбежная опасность'}`));
      const metrics = el('div', 'bleach-fixed-damage-metrics');
      metrics.append(
        el('span', '', 'Кубики: 0'),
        el('span', '', 'Успехи: 0'),
        el('strong', 'bleach-fixed-damage-value', `Урон: ${attack.weaponDamage}`),
      );
      const restriction = el('div', 'bleach-fixed-damage-restriction', 'Уклонение невозможно');
      card.append(summary, metrics, restriction);
    } else {
      const summary = el('div', 'bleach-attack-summary');
      summary.append(
        el('strong', '', 'АТАКА ·'),
        el('span', '', `Урон оружия: ${attack.weaponDamage}`),
      );
      card.append(summary);
      if (roll.bleachRoll) card.append(renderBleachRollCard(roll.bleachRoll));
    }
    card.append(renderReactionActions(roll));

    const reactions = (services().getState().diceRolls ?? [])
      .filter((entry) => entry.bleachReaction?.attackId === roll.id)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    if (reactions.length) {
      const list = el('div', 'bleach-reaction-list');
      const heading = el('strong', 'bleach-reaction-list-title', `Реакции (${reactions.length})`);
      list.append(heading);
      for (const reaction of reactions) list.append(renderReactionCard(reaction));
      card.append(list);
    }
    return card;
  }

  function renderRollEntry(roll: DiceRollEntry): HTMLElement | undefined {
    if (roll.bleachAttack) return renderAttackCard(roll);
    if (roll.bleachReaction) return renderReactionCard(roll);
    return undefined;
  }

  const renderSheet = (sheet: CharacterSheet, options: SystemSheetRenderOptions): void => {
    if (!context) return;
    if (currentSheet && activeTabBody?.isConnected) {
      tabScrollPositions.set(
        scrollKey(currentSheet.id, activeTabBodyTab ?? activeTab),
        activeTabBody.scrollTop,
      );
    }
    if (currentSheet?.id !== sheet.id) {
      closeComponentRollPopover();
      closePresetDialog();
      selectedComponents = [];
      componentRollModifier = 0;
      componentAttackDamageModifier = 0;
      selectionNotice = '';
      abilityEditor = undefined;
      expenseEditor = undefined;
      effectEditor = undefined;
      showEffectForm = false;
      focusedAbilityId = undefined;
      expandedAbilities.clear();
      expandedFolders.clear();
      abilitySearchQuery = '';
      folderEditor = undefined;
      pendingFolderDeleteId = undefined;
      savedFieldFocus = undefined;
    }
    if (options.focus?.collection === 'abilities') {
      activeTab = 'Способности';
      abilityEditor = undefined;
      focusedAbilityId = options.focus.id;
    }

    currentSheet = sheet;
    catalogUi.refresh();
    removeSheetNodes();

    let data: BleachWtmV4SheetData;
    optimisticSheets.syncServer(sheet.id, sheet.systemData);
    try {
      data = optimisticSheets.display(sheet.id) ?? parseBleachWtmV4SheetData(sheet.systemData);
    } catch (error) {
      closeComponentRollPopover();
      removeHeaderGalleryButton();
      const box = el('section', 'bleach-wtm-sheet bleach-wtm-error-card');
      const msg = error instanceof BleachWtmSheetSchemaError
        ? error.message
        : `Не удалось открыть лист: ${error instanceof Error ? error.message : 'неизвестная ошибка'}.`;
      box.append(el('p', 'panel-note error-text', msg));
      appendSheetNode(box);
      return;
    }

    const restricted = data.viewer?.restricted === true;
    const root = el('div', `bleach-wtm-sheet${restricted ? ' is-restricted-npc' : ''}`);
    const stickyTop = el('div', 'bleach-wtm-sticky-top');
    if (restricted) {
      // Players only get the public combat panel of an NPC token. There are
      // no tabs, effects, gallery or editing controls to render.
      removeHeaderGalleryButton();
      activeTabBody = undefined;
      activeTabBodyTab = undefined;
      stickyTop.append(renderTrackers(data, { ...options, editing: false, canEdit: false }));
      root.append(stickyTop);
      appendSheetNode(root);
      return;
    }
    stickyTop.append(
      renderTrackers(data, options),
      renderEffectsBar(data, options),
      renderTabs(),
    );
    renderHeaderGallery(sheet, data);

    const tabBody = el('div', 'bleach-wtm-tab-body');
    activeTabBody = tabBody;
    const bodyTab = activeTab;
    activeTabBodyTab = bodyTab;
    tabBody.addEventListener('scroll', () => {
      if (currentSheet) tabScrollPositions.set(scrollKey(currentSheet.id, bodyTab), tabBody.scrollTop);
    });
    if (activeTab === 'Приёмы') tabBody.append(renderTechniquesTab(data, options));
    else if (activeTab === 'Характеристики') tabBody.append(renderStatsTab(data, options));
    else if (activeTab === 'Способности') tabBody.append(renderAbilitiesTab(data, options));
    else tabBody.append(renderNotesTab(data, options));

    root.append(stickyTop, tabBody);
    appendSheetNode(root);

    if (!options.focus) {
      const savedTabTop = tabScrollPositions.get(scrollKey(sheet.id, activeTab));
      if (savedTabTop !== undefined) tabBody.scrollTop = savedTabTop;
    }
    if (sheetScrollHost) {
      sheetScrollHost.scrollTop = outerScrollPositions.get(sheet.id) ?? 0;
    }
    restoreFieldFocus();
    componentRollController?.update(data, options);
  };

  return {
    ownsProfile: true,

    mount(nextContext) {
      detachSheetTracking();
      context = nextContext;
      rollControls = buildRollControls();
      nextContext.elements.rollControlsHome.append(rollControls);
      sheetRoot = nextContext.elements.sheet;
      sheetRoot.addEventListener('focusin', onSheetFocusIn);
      sheetRoot.addEventListener('focusout', onSheetFocusOut);
      sheetRoot.addEventListener('input', onSheetFieldDraft);
      sheetRoot.addEventListener('change', onSheetFieldCommit);
      sheetRoot.addEventListener('keyup', onSheetFieldInput);
      sheetRoot.addEventListener('click', onSheetFieldInput);
      document.addEventListener('selectionchange', onSelectionChange);
      sheetScrollHost = sheetRoot.closest<HTMLElement>('.sheet-panel-body') ?? undefined;
      sheetScrollHost?.addEventListener('scroll', onOuterScroll, { passive: true });
    },

    dispose() {
      closeComponentRollPopover();
      closePresetDialog();
      catalogUi.dispose();
      detachSheetTracking();
      removeHeaderGalleryButton();
      removeSheetNodes();
      rollControls?.remove();
      rollControls = undefined;
      toolsSync = undefined;
      context = undefined;
      currentSheet = undefined;
      selectedComponents = [];
      savedFieldFocus = undefined;
      activeTabBody = undefined;
      activeTabBodyTab = undefined;
      abilityEditor = undefined;
      expenseEditor = undefined;
      effectEditor = undefined;
      focusedAbilityId = undefined;
      expandedAbilities.clear();
      expandedFolders.clear();
      abilitySearchQuery = '';
      folderEditor = undefined;
      pendingFolderDeleteId = undefined;
      optimisticSheets.clear();
    },

    closeTransientUi() {
      closeComponentRollPopover();
      closePresetDialog();
    },

    renderRollControls() {
      toolsSync?.();
    },

    renderSheet,

    renderRollEntry,

    openTokenImagePicker(sheetId: string, onSelected?: (assetId: string) => void): boolean {
      if (!context) return false;
      const sheet = findSheet(sheetId);
      if (!sheet || sheet.systemId !== 'bleach-wtm' || !canManage(sheet)) return false;
      let data: BleachWtmV4SheetData;
      try { data = parseBleachWtmV4SheetData(sheet.systemData); }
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
